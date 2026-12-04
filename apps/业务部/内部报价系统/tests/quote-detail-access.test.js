'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

test('报价和核价完整明细只允许业务、工程访问，其他部门管理员也不能绕过', { timeout: 60000 }, async t => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'quote-detail-access-'));
  const database = path.join(temporary, 'test.db');
  const password = 'synthetic-detail-access';
  const socket = net.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const child = spawn(process.execPath, ['backend/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'test', DB_DRIVER: 'sqlite', DB_FILE: database,
      DATABASE_URL: '', PORT: String(port), HOST: '127.0.0.1',
      SESSION_SECRET: password, ADMIN_INITIAL_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let db;
  t.after(async () => {
    db?.close();
    if (child.exitCode === null) {
      const done = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await done;
    }
    fs.rmSync(temporary, { recursive: true, force: true });
  });
  let errors = '';
  child.stderr.on('data', value => { errors += value; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timeout: ' + errors)), 15000);
    child.stdout.on('data', value => {
      if (String(value).includes('listening on')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(Error(`server exit ${code}: ${errors}`)); });
  });
  db = new DatabaseSync(database);
  let cookie = '';
  async function api(url, method = 'GET', body) {
    if (['PUT', 'DELETE'].includes(method) && url.endsWith('/output-cell')) {
      const layout = await api(url.replace(/output-cell$/, 'output-layout'));
      body = { ...body, base_revision: layout.data.revision };
    }
    const response = await fetch(`http://127.0.0.1:${port}/api${url}`, {
      method, headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) cookie = cookies.map(value => value.split(';')[0]).join('; ');
    const data = response.headers.get('content-type')?.includes('json')
      ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data };
  }
  assert.equal((await api('/auth/login', 'POST', { username: 'admin', password })).status, 200);
  const quote = await api('/quotes', 'POST', { quote_no: 'ACCESS-Q', product_name: 'Synthetic', customer: 'TEST', qty: 1000 });
  assert.equal(quote.status, 200);
  const task = await api('/verifications', 'POST', { quote_no: 'ACCESS-V', product_name: 'Synthetic', customer: 'TEST', qty: 1000 });
  assert.equal(task.status, 201);
  const id = quote.data.id, version = task.data.version_id;
  const routes = [
    [`/quotes/${id}/output-layout`, 'GET'],
    [`/quotes/${id}/output-cell`, 'PUT'], [`/quotes/${id}/output-cell`, 'DELETE'],
    [`/quotes/${id}/output-export`, 'GET'], [`/quotes/${id}/export`, 'GET'],
    [`/verifications/versions/${version}/output-layout`, 'GET'],
    [`/verifications/versions/${version}/output-cell`, 'PUT'],
    [`/verifications/versions/${version}/output-cell`, 'DELETE'],
    [`/verifications/versions/${version}/export`, 'GET'],
  ];
  for (const dept of ['electronic', 'molding', 'painting', 'slush', 'sewing', 'assembly']) {
    await t.test(`${dept} is denied on every full-detail route`, async () => {
      db.prepare("UPDATE users SET dept=? WHERE username='admin'").run(dept);
      assert.equal((await api('/auth/me')).data.can_view_quote_detail, false);
      for (const [url, method] of routes) {
        const result = await api(url, method, method === 'GET' ? undefined : {});
        assert.equal(result.status, 403, `${dept}: ${method} ${url}`);
        assert.match(result.data.error, /仅限业务部和工程部/);
      }
      assert.equal((await api(`/quotes/${id}`)).status, 200, 'ordinary department page stays accessible');
    });
  }
  db.prepare("UPDATE quote_sections SET status='approved' WHERE quote_id=?").run(id);
  db.prepare("UPDATE quote_verification_sections SET status='approved' WHERE version_id=?").run(version);
  for (const dept of ['sales', 'engineering']) {
    await t.test(`${dept} can preview and export both quotation and verification`, async () => {
      db.prepare("UPDATE users SET dept=? WHERE username='admin'").run(dept);
      db.prepare("UPDATE quote_sections SET status='approved' WHERE quote_id=?").run(id);
      assert.equal((await api('/auth/me')).data.can_view_quote_detail, true);
      for (const [url, method] of routes.filter(([, method]) => method === 'GET')) {
        assert.equal((await api(url)).status, 200, `${dept}: ${url}`);
      }
      const save = await api(`/quotes/${id}/output-cell`, 'PUT', {
        sheet_name: '报价明细', cell_address: 'C2', value: 9,
      });
      assert.equal(save.status, 200, JSON.stringify(save.data));
      assert.equal((await api(`/quotes/${id}/output-cell`, 'DELETE', {
        sheet_name: '报价明细', cell_address: 'C2',
      })).status, 200);
    });
  }
  for (const dept of ['sales', 'engineering']) {
    await t.test(`${dept} edits approved parameters in the table and only reopens their source department`, async () => {
      db.prepare("UPDATE users SET dept=? WHERE username='admin'").run(dept);
      db.prepare("UPDATE quote_verification_versions SET status='ready' WHERE id=?").run(version);
      db.prepare("UPDATE quote_verification_sections SET status='approved', reviewed_by='Synthetic reviewer', reviewed_at='2026-11-25' WHERE version_id=?").run(version);
      const before = await api(`/verifications/versions/${version}/output-layout`);
      const cell = before.data.sheets.find(sheet => sheet.name === '报价明细').cells.find(cell => cell.address === 'C2');
      assert.equal(cell.editable, true);
      const changed = await api(`/verifications/versions/${version}/output-cell`, 'PUT', {
        sheet_name: '报价明细', cell_address: 'C2', value: 9,
      });
      assert.equal(changed.status, 200, JSON.stringify(changed.data));
      assert.equal(changed.data.source_dept, 'molding');
      const source = db.prepare("SELECT * FROM quote_verification_sections WHERE version_id=? AND dept='molding'").get(version);
      assert.equal(source.status, 'filled');
      assert.equal(source.reviewed_by, null);
      assert.equal(source.reviewed_at, null);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM quote_verification_sections WHERE version_id=? AND status='approved'").get(version).n, 7);
      assert.equal(db.prepare('SELECT status FROM quote_verification_versions WHERE id=?').get(version).status, 'in_review');
      const after = await api(`/verifications/versions/${version}/output-layout`);
      assert.equal(after.data.can_export, false);
      assert.equal(after.data.approved_count, 7);
      const price = after.data.sheets.find(sheet => sheet.name === '报价明细').cells.find(cell => cell.address === 'C4');
      assert.ok(Math.abs(Number(price.rawValue) - 9 / 454) < 0.0001);
      const audit = JSON.parse(db.prepare("SELECT detail FROM audit_log WHERE action='verification_output_edit' ORDER BY id DESC LIMIT 1").get().detail);
      assert.equal(audit.review_reopened, true);
      assert.equal(audit.previous_reviewed_by, 'Synthetic reviewer');
    });
  }
  await t.test('装配、喷油参数在报价和核价表内保存到真实来源，两项喷油费用和合计同步重算', async () => {
    const q = await api('/quotes', 'POST', { quote_no: 'SOURCE-PARAM-Q', product_name: 'Synthetic parameters', customer: 'TEST', qty: 5000 });
    const v = await api('/verifications', 'POST', { quote_no: 'SOURCE-PARAM-V', product_name: 'Synthetic parameters', customer: 'TEST', qty: 5000 });
    assert.equal(q.status, 200);
    assert.equal(v.status, 201);
    for (const [base, table, key, target, overrides] of [
      [`/quotes/${q.data.id}`, 'quote_sections', 'quote_id', q.data.id, 'quote_output_overrides'],
      [`/verifications/versions/${v.data.version_id}`, 'quote_verification_sections', 'version_id', v.data.version_id, 'quote_verification_output_overrides'],
    ]) {
      const assembly = { assembly_base_rate: 240, assembly_step_groups: [
        { product: '排拉工序', qty: 1000, team: 1, steps: [{ name: '装嵌', count: 2 }] },
      ], packaging_labor: [{ name: '包装人工', qty: 1, unit_price: 0.2 }] };
      const painting = { painting_items: [{ name: '主体', spray_qty: 2, spray_unit: 0.5,
        spray_qty_raw: '1+1', spray_unit_raw: '1/2', pad_qty: 1, pad_unit: 0.2 }] };
      const molding = { injection_loss_pct: 0, product_mix_ratios: { a: 1, b: 3 }, injection: [
        { name: '甲', product_group_id: 'a', material: 'PVC', weight_g: 10, material_unit_price: 0.02, shot_price: 0.4 },
        { name: '乙', product_group_id: 'b', material: 'PVC', weight_g: 30, material_unit_price: 0.02, shot_price: 0.8 },
      ] };
      const sales = { header: { fx_rmb_hkd: 0.85, fx_hkd_usd: 7.75 }, shipping: { markup_x: 1.2,
        sew_markup_x: 1.11, elec_markup_x: 1.15, surtax_markup_x: 1.2, divisor: 0.98,
        scenarios: [{ name: '出厂价', is_factory: true }] } };
      for (const [dept, payload] of [['assembly', assembly], ['painting', painting], ['molding', molding], ['sales', sales]]) {
        db.prepare(`UPDATE ${table} SET payload_json=? WHERE ${key}=? AND dept=?`).run(JSON.stringify(payload), target, dept);
      }
      const approve = () => db.prepare(`UPDATE ${table} SET status='approved',reviewed_by='Reviewer',reviewed_at='2026-12-04' WHERE ${key}=?`).run(target);
      const find = (layout, label) => {
        const sheet = layout.sheets.find(s => s.name === '报价明细');
        const row = sheet.cells.find(c => c.value === label && (c.column === 3 || label === '直接成本合计')).row;
        return sheet.cells.find(c => c.column === 4 && c.row === row);
      };
      const params = cell => Object.fromEntries(cell.calculation.fields.map(f => [f.id, f.value]));
      const save = (cell, parameters) => api(`${base}/output-cell`, 'PUT', { sheet_name: '报价明细', cell_address: cell.address, parameters });
      approve();
      const beforeRows = db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target);
      let layout = (await api(`${base}/output-layout`)).data;
      assert.deepEqual(db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target), beforeRows);
      assert.equal(layout.sheets.find(s => s.name === '报价明细').columnCount, 20);
      const ratioSave = await api(`${base}/output-cell`, 'PUT', { sheet_name: '报价明细', cell_address: 'O11', value: 3 });
      assert.equal(ratioSave.status, 200, JSON.stringify(ratioSave.data));
      const moldSource = db.prepare(`SELECT * FROM ${table} WHERE ${key}=? AND dept='molding'`).get(target);
      assert.equal(JSON.parse(moldSource.payload_json).product_mix_ratios.a, 3);
      assert.equal(moldSource.status, 'filled');
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${key}=? AND status='approved'`).get(target).n, 7);
      layout = (await api(`${base}/output-layout`)).data;
      assert.ok(Math.abs(find(layout, '国内料价').rawValue - 0.4) < 1e-10);
      const detailSheet = layout.sheets.find(s => s.name === '报价明细');
      const markupLabel = detailSheet.cells.find(c => c.value === '车缝码点');
      const markupCell = detailSheet.cells.find(c => c.row === markupLabel.row && c.column === markupLabel.column + 1);
      const markupSave = await api(`${base}/output-cell`, 'PUT', { sheet_name: '报价明细', cell_address: markupCell.address, value: 1.18 });
      assert.equal(markupSave.status, 200, JSON.stringify(markupSave.data));
      const salesSource = db.prepare(`SELECT * FROM ${table} WHERE ${key}=? AND dept='sales'`).get(target);
      assert.equal(JSON.parse(salesSource.payload_json).shipping.sew_markup_x, 1.18);
      assert.equal(salesSource.status, 'filled');
      approve();
      let cell = find(layout, '排拉工序');
      const input = params(cell);
      input[cell.calculation.fields.find(f => f.path.at(-1) === 'qty').id] = 2000;
      let response = await save(cell, input);
      assert.equal(response.status, 200, JSON.stringify(response.data));
      assert.equal(response.data.source_dept, 'assembly');
      let section = db.prepare(`SELECT * FROM ${table} WHERE ${key}=? AND dept='assembly'`).get(target);
      assert.equal(JSON.parse(section.payload_json).assembly_step_groups[0].qty, 2000);
      assert.equal(JSON.parse(section.payload_json).assembly_step_groups[0].steps[0].count, 2, 'arrays and siblings preserved');
      assert.equal(section.status, 'filled');
      assert.equal(section.reviewed_by, null);
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${key}=? AND status='approved'`).get(target).n, 7);
      layout = (await api(`${base}/output-layout`)).data;
      assert.ok(Math.abs(find(layout, '排拉工序').rawValue - 0.24) < 1e-10);
      cell = find(layout, '包装人工');
      const packagingInput = params(cell);
      packagingInput[cell.calculation.fields.find(f => f.path.at(-1) === 'unit_price').id] = 0.3;
      response = await save(cell, packagingInput);
      assert.equal(response.status, 200, JSON.stringify(response.data));
      assert.equal(JSON.parse(db.prepare(`SELECT payload_json FROM ${table} WHERE ${key}=? AND dept='assembly'`).get(target).payload_json).packaging_labor[0].unit_price, 0.3);
      for (const label of ['喷油人工', '油漆']) {
        approve();
        layout = (await api(`${base}/output-layout`)).data;
        cell = find(layout, label);
        const paintingInput = params(cell);
        const newPrice = label === '喷油人工' ? 0.8 : 1;
        paintingInput[cell.calculation.fields.find(f => f.path.at(-1) === 'spray_unit').id] = newPrice;
        response = await save(cell, paintingInput);
        assert.equal(response.status, 200, JSON.stringify(response.data));
        section = db.prepare(`SELECT * FROM ${table} WHERE ${key}=? AND dept='painting'`).get(target);
        const source = JSON.parse(section.payload_json);
        assert.equal(source.painting_items[0].spray_unit, newPrice);
        assert.equal(source.painting_items[0].spray_unit_raw, String(newPrice));
        assert.equal(source.painting_items[0].spray_qty_raw, '1+1', 'unchanged source expression preserved');
        assert.equal(section.status, 'filled');
        assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${key}=? AND status='approved'`).get(target).n, 7);
        const after = (await api(`${base}/output-layout`)).data;
        assert.ok(Math.abs(find(after, '喷油人工').rawValue - (2 * newPrice + 0.2) * 0.7) < 1e-10);
        assert.ok(Math.abs(find(after, '油漆').rawValue - (2 * newPrice + 0.2) * 0.3) < 1e-10);
        assert.ok(find(after, '直接成本合计').rawValue > find(layout, '直接成本合计').rawValue);
        assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${overrides} WHERE ${key}=?`).get(target).n, 0, 'source save does not leave an output-only correction');
      }
      const snapshot = db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target);
      response = await save(cell, { ...params(cell), p0: '' });
      assert.equal(response.status, 400);
      assert.deepEqual(db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target), snapshot);
    }
  });
  await t.test('统一印尼比例从明细表保存后同步到所有报价和核价部门', async () => {
    for (const [url, table, key, target] of [
      [`/quotes/${id}/output-cell`, 'quote_sections', 'quote_id', id],
      [`/verifications/versions/${version}/output-cell`, 'quote_verification_sections', 'version_id', version],
    ]) {
      db.prepare(`UPDATE ${table} SET status='approved', reviewed_by='Synthetic reviewer', reviewed_at='2026-11-26' WHERE ${key}=?`).run(target);
      const save = await api(url, 'PUT', { sheet_name: '报价明细', cell_address: 'O7', value: 8 });
      assert.equal(save.status, 200, JSON.stringify(save.data));
      const sections = db.prepare(`SELECT dept,payload_json,status,reviewed_by FROM ${table} WHERE ${key}=?`).all(target);
      for (const section of sections.filter(section => section.dept !== 'assembly')) {
        assert.equal(JSON.parse(section.payload_json).indo_pct, 8, section.dept);
        assert.equal(section.status, 'filled', section.dept);
        assert.equal(section.reviewed_by, null, section.dept);
      }
      assert.equal(sections.find(section => section.dept === 'assembly').status, 'approved');
      const zero = await api(url, 'PUT', { sheet_name: '报价明细', cell_address: 'O7', value: 0 });
      assert.equal(zero.status, 200, JSON.stringify(zero.data));
      const after = db.prepare(`SELECT payload_json FROM ${table} WHERE ${key}=? AND dept='sales'`).get(target);
      assert.equal(JSON.parse(after.payload_json).indo_pct, 0);
      assert.equal((await api(url, 'PUT', { sheet_name: '报价明细', cell_address: 'O7', value: -1 })).status, 400);
    }
    const quoteData = await api(`/quotes/${id}`);
    assert.equal(quoteData.data.quotation_rates.indo_pct, 0);
  });
  await t.test('unified freight requires every affected department and rolls back corrupt sources', async () => {
    for (const [url,table,key,target] of [
      [`/quotes/${id}/output-cell`,'quote_sections','quote_id',id],
      [`/verifications/versions/${version}/output-cell`,'quote_verification_sections','version_id',version],
    ]) {
      db.prepare("UPDATE user_perms SET can_edit=0 WHERE menu='喷油部'").run();
      const before=db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target);
      const layout=await api(url.replace('output-cell','output-layout'));
      assert.equal(layout.data.sheets.find(s=>s.name==='报价明细').cells.find(c=>c.address==='O7').editable,false);
      assert.equal((await api(url,'PUT',{sheet_name:'报价明细',cell_address:'O7',value:8})).status,403);
      assert.deepEqual(db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target),before);
      db.prepare("UPDATE user_perms SET can_edit=1 WHERE menu='喷油部'").run();
      const prior=db.prepare(`SELECT * FROM ${table} WHERE ${key}=? AND dept='sewing'`).get(target);
      db.prepare(`UPDATE ${table} SET payload_json='[]' WHERE id=?`).run(prior.id);
      const corrupt=db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target);
      const audits=db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
      assert.equal((await api(url,'PUT',{sheet_name:'报价明细',cell_address:'O7',value:9})).status,409);
      assert.deepEqual(db.prepare(`SELECT * FROM ${table} WHERE ${key}=? ORDER BY id`).all(target),corrupt);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n,audits);
      db.prepare(`UPDATE ${table} SET payload_json=? WHERE id=?`).run(prior.payload_json,prior.id);
    }
  });
  await t.test('editing permissions and completed-version locks still apply', async () => {
    db.prepare("UPDATE user_perms SET can_edit=0 WHERE menu='啤机部'").run();
    const denied = await api(`/verifications/versions/${version}/output-cell`, 'PUT', {
      sheet_name: '报价明细', cell_address: 'C2', value: 11,
    });
    assert.equal(denied.status, 403);
    db.prepare("UPDATE user_perms SET can_edit=1 WHERE menu='啤机部'").run();
    db.prepare("UPDATE quote_verification_versions SET status='completed' WHERE id=?").run(version);
    for (const method of ['PUT', 'DELETE']) {
      assert.equal((await api(`/verifications/versions/${version}/output-cell`, method, {
        sheet_name: '报价明细', cell_address: 'C2', value: 11,
      })).status, 409);
    }
    const locked = await api(`/verifications/versions/${version}/output-layout`);
    assert.equal(locked.data.can_edit_output, false);
    assert.equal(JSON.parse(db.prepare("SELECT value_json FROM quote_verification_output_overrides WHERE version_id=? AND cell_address='C2'").get(version).value_json).value, 9);
  });
});
