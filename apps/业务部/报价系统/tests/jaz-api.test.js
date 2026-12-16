const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baojia-jaz-api-'));
process.env.DATA_PATH = dataDir;
const { initDb } = require('../server/services/db');
const { createJazModel } = require('../server/services/jaz-model');
const { importJazModel } = require('../server/services/jaz-storage');
const express = require('express');
let db, server, base;

before(async () => {
  db = initDb();
  const app = express();
  app.use(express.json());
  app.use('/api/import', require('../server/routes/import'));
  app.use('/api/products', require('../server/routes/products'));
  app.use('/api/versions', require('../server/routes/versions'));
  app.use('/api/export', require('../server/routes/export'));
  server = await new Promise((resolve, reject) => {
    const s = app.listen(0, '127.0.0.1', error => error ? reject(error) : resolve(s));
    s.on('error', reject);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (db) db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
beforeEach(() => db.prepare('DELETE FROM Product').run());

async function json(url, method = 'GET', body) {
  const res = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
function example(item = 'JAZ-TEST') {
  const m = createJazModel({ item_no: item, product_description: 'Synthetic example' });
  Object.assign(m.pricing, { mode: 'detail', fx_hkd_per_usd: 7.8, fx_rmb_per_hkd: .84, injection_factor: .98,
    main_multiplier: 1.164, electronic_multiplier: 1.08, divisor: .98, surcharge_hkd: .5, mold_amortization_usd: .2 });
  m.blocks.plastic = [{ description: 'Shell', quantity: 1, weight_g: 10, loss_factor: 1.03, material_hkd_per_g: .1, machine_hkd: 2, target_qty: 3200 }];
  m.blocks.purchased = [{ description: 'Screw', quantity: 2, unit_price_hkd: 3 }];
  m.blocks.electronic = [{ description: 'LED', quantity: 2, unit_price_hkd: 1, pricing_group: 'main' },
    { description: 'PCBA', quantity: 1, unit_price_hkd: 4, pricing_group: 'special' }];
  m.blocks.labor = [{ description: 'Assembly', quantity: 1, unit_price_hkd: 5 }];
  return m;
}

test('JAZ new product has a draft, saves edited costs, calculates and duplicates independently', async () => {
  const created = await json('/api/products', 'POST', { item_no: 'JAZ-TEST', client: 'JAZ', format_type: 'jaz' });
  assert.equal(created.status, 201);
  const id = created.body.versionId;
  let version = await json(`/api/versions/${id}`);
  assert.equal(version.body.format_type, 'jaz');
  assert.equal(version.body.jaz.header.item_no, 'JAZ-TEST');
  assert.equal(version.body.jazSummary.is_draft, true);
  assert.equal((await fetch(base + `/api/export/${id}`)).status, 400);
  const model = example();
  assert.equal((await json(`/api/versions/${id}/jaz`, 'PUT', { jaz_json: model })).status, 200);
  db.prepare('INSERT INTO MoldPart (version_id, description, material_cost_hkd) VALUES (?, ?, ?)').run(id, 'Legacy placeholder', 99);
  const calc = await json(`/api/versions/${id}/calculate`);
  assert.equal(db.prepare('SELECT material_cost_hkd FROM MoldPart WHERE version_id = ?').get(id).material_cost_hkd, 99);
  assert.equal(calc.status, 200);
  const expected = (((1.03+6+2+1.96+5)/.98 + .5) * 1.164 + 4/.98 * 1.08) / .98 / 7.8 + .2;
  assert.ok(Math.abs(calc.body.totals.final_usd - expected) < 1e-12);
  const copy = await json(`/api/versions/${id}/duplicate`, 'POST', {});
  assert.equal(copy.status, 201);
  assert.equal(copy.body.format_type, 'jaz');
  assert.equal(copy.body.source_sheet, null);
  const reimported = importJazModel(db, { model: example(), sheetName: 'Main' });
  const copyAgain = await json(`/api/versions/${reimported.versionId}/duplicate`, 'POST', {});
  assert.equal(copyAgain.status, 201);
  assert.equal(importJazModel(db, { model: example(), sheetName: 'Main' }).versionId, reimported.versionId);
  model.pricing.main_multiplier = 1.3;
  await json(`/api/versions/${copy.body.id}/params`, 'PUT', { jaz_json: model });
  version = await json(`/api/versions/${id}`);
  assert.equal(version.body.jaz.pricing.main_multiplier, 1.164);
  const exportRes = await fetch(base + `/api/export/${id}`);
  assert.equal(exportRes.status, 200);
  assert.match(exportRes.headers.get('content-disposition'), /JAZ_PCE_JAZ-TEST/);
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await exportRes.arrayBuffer()));
  assert.ok(Math.abs(wb.getWorksheet('PCE').getCell('Q131').result - expected) < 1e-12);
});

test('invalid JAZ JSON is rejected without changing saved costs; other formats reject JAZ data', async () => {
  const imported = importJazModel(db, { model: example(), sheetName: 'Main' });
  const previous = db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id = ?').get(imported.versionId).jaz_json;
  for (const bad of ['{broken', { ...example(), pricing: { ...example().pricing, fx_hkd_per_usd: 0 } }]) {
    const res = await json(`/api/versions/${imported.versionId}/params`, 'PUT', { jaz_json: bad });
    assert.equal(res.status, 400);
    assert.equal(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id = ?').get(imported.versionId).jaz_json, previous);
  }
  const tomy = await json('/api/products', 'POST', { item_no: 'TOMY-TEST', client: 'TOMY' });
  assert.equal(tomy.status, 201);
  assert.equal(tomy.body.versionId, undefined);
  const id = db.prepare("INSERT INTO QuoteVersion (product_id, format_type) VALUES (?, 'injection')").run(tomy.body.id).lastInsertRowid;
  assert.equal((await json(`/api/versions/${id}/params`, 'PUT', { jaz_json: example() })).status, 400);
});

test('import cannot take another customer’s product or overwrite a non-JAZ source version', () => {
  const id = db.prepare("INSERT INTO Product (item_no, client) VALUES ('JAZ-TEST', 'TOMY')").run().lastInsertRowid;
  assert.throws(() => importJazModel(db, { model: example(), sheetName: 'Main' }), e => e.status === 409);
  assert.equal(db.prepare('SELECT client FROM Product WHERE id = ?').get(id).client, 'TOMY');
  assert.equal(db.prepare('SELECT count(*) AS n FROM QuoteVersion').get().n, 0);
  db.prepare("UPDATE Product SET client = 'JAZ' WHERE id = ?").run(id);
  const vid = db.prepare("INSERT INTO QuoteVersion (product_id, source_sheet, format_type) VALUES (?, 'Main', 'spin')").run(id).lastInsertRowid;
  db.prepare('INSERT INTO MoldPart (version_id, description) VALUES (?, ?)').run(vid, 'Existing part');
  assert.throws(() => importJazModel(db, { model: example(), sheetName: 'Main' }), e => e.status === 409);
  assert.equal(db.prepare('SELECT description FROM MoldPart WHERE version_id = ?').get(vid).description, 'Existing part');
});

test('same-sheet JAZ reimport is atomic and other source versions remain unchanged', () => {
  const first = importJazModel(db, { model: example(), sheetName: 'Main' });
  const other = importJazModel(db, { model: example(), sheetName: 'Alternative' });
  const model = example();
  model.pricing.main_multiplier = 1.5;
  const again = importJazModel(db, { model, sheetName: 'Main' });
  assert.equal(again.versionId, first.versionId);
  assert.equal(db.prepare('SELECT count(*) AS n FROM QuoteVersion').get().n, 2);
  assert.equal(JSON.parse(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id = ?').get(other.versionId).jaz_json).pricing.main_multiplier, 1.164);
  assert.equal(db.prepare('SELECT is_latest FROM QuoteVersion WHERE id = ?').get(first.versionId).is_latest, 1);
});


test('an incomplete saved draft stays editable and cannot export a false price', async () => {
  const created = await json('/api/products', 'POST', { item_no: 'JAZ-PARTIAL', client: 'JAZ' });
  const id = created.body.versionId;
  const m = createJazModel({ item_no: 'JAZ-PARTIAL' });
  m.blocks.purchased = [{ description: 'Pending price', quantity: 1 }];
  assert.equal((await json(`/api/versions/${id}/params`, 'PUT', { jaz_json: m })).status, 200);
  const loaded = await json(`/api/versions/${id}`);
  assert.equal(loaded.status, 200);
  assert.equal(loaded.body.jaz.blocks.purchased[0].description, 'Pending price');
  assert.equal(loaded.body.jazSummary, null);
  assert.match(loaded.body.jazCalculationError, /unit_price_hkd/);
  assert.equal((await fetch(base + `/api/export/${id}`)).status, 400);
});


test('saved JAZ quote identity and customer boundaries cannot drift into a legacy format', async () => {
  const v = importJazModel(db, { model: example(), sheetName: 'Main' });
  const changed = example('WRONG-ITEM');
  const save = await json(`/api/versions/${v.versionId}/params`, 'PUT', { jaz_json: changed });
  assert.equal(save.status, 400);
  assert.equal(JSON.parse(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id = ?').get(v.versionId).jaz_json).header.item_no, 'JAZ-TEST');
  assert.equal((await json(`/api/products/${v.productId}`, 'PUT', { client: 'TOMY' })).status, 409);
  assert.equal((await json(`/api/products/${v.productId}`, 'PUT', { item_no: 'WRONG-ITEM' })).status, 409);
  assert.equal((await json(`/api/products/${v.productId}`, 'PUT', { client: 'JAZWARES' })).status, 200);
  const legacy = await json('/api/products', 'POST', { item_no: 'LEGACY-TEST', client: 'TOMY' });
  db.prepare("INSERT INTO QuoteVersion (product_id, format_type) VALUES (?, 'spin')").run(legacy.body.id);
  assert.equal((await json(`/api/products/${legacy.body.id}`, 'PUT', { client: 'JAZ' })).status, 409);
  assert.equal((await json(`/api/products/${legacy.body.id}`, 'PUT', { client: 'Spin Master' })).status, 200);
});


test('location preview writes nothing, changed files are rejected, and confirmed import uses verified locations',async()=>{
  const {fixture}=require('./helpers/jaz-fixture');const bytes=await fixture().xlsx.writeBuffer();
  function form(){const f=new FormData();f.append('file',new Blob([bytes]),'synthetic.xlsx');return f;}
  const previewResponse=await fetch(base+'/api/import/jaz-preview',{method:'POST',body:form()});
  assert.equal(previewResponse.status,200);const preview=await previewResponse.json();assert.equal(preview.canImport,true,preview.error);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Product').get().n,0);
  const missing=form();missing.append('force_format','jaz');
  assert.equal((await fetch(base+'/api/import',{method:'POST',body:missing})).status,409);
  for (const [client, format] of [['TOMY','jaz'], ['JAZ','spin']]) {
    const mixed=form();mixed.append('client',client);mixed.append('force_format',format);mixed.append('sourceHash',preview.sourceHash);
    assert.equal((await fetch(base+'/api/import',{method:'POST',body:mixed})).status,400);
  }
  const bad=form();bad.append('force_format','jaz');bad.append('sourceHash','different-file');
  assert.equal((await fetch(base+'/api/import',{method:'POST',body:bad})).status,409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Product').get().n,0);
  const confirmed=form();confirmed.append('force_format','jaz');confirmed.append('sheetName',preview.sheetName);confirmed.append('layout',JSON.stringify(preview.layout));confirmed.append('sourceHash',preview.sourceHash);
  const response=await fetch(base+'/api/import',{method:'POST',body:confirmed});assert.equal(response.status,200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM Product').get().n,1);
  const imported=await response.json();
  const version=await json(`/api/versions/${imported.versionId}`);
  assert.equal(version.body.jaz.pricing.machine_cost_basis,'template_hourly');
  assert.equal(version.body.jazSummary.totals.final_usd,preview.quote.price_usd);
  const ExcelJS=require('exceljs'), wb=new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(await (await fetch(base+`/api/export/${imported.versionId}`)).arrayBuffer()));
  assert.equal(wb.getWorksheet('PCE').getCell('J10').formula,'I10*H10/3600/F10');
});

test('customer item number edits save per version and export to both forms without changing source identity or price', async () => {
  const imported=importJazModel(db,{model:example(),sheetName:'Main'});
  const copy=await json(`/api/versions/${imported.versionId}/duplicate`,'POST',{});
  const previous=await json(`/api/versions/${imported.versionId}`);
  const model=previous.body.jaz;
  model.header.customer_item_no='  CUSTOMER-001  ';
  assert.equal((await json(`/api/versions/${imported.versionId}/params`,'PUT',{jaz_json:model})).status,200);
  const updated=await json(`/api/versions/${imported.versionId}`);
  assert.equal(updated.body.jaz.header.customer_item_no,'CUSTOMER-001');
  assert.equal(updated.body.jaz.header.item_no,'JAZ-TEST');
  assert.equal(updated.body.product.item_no,'JAZ-TEST');
  assert.equal(updated.body.jazSummary.totals.final_usd,previous.body.jazSummary.totals.final_usd);
  assert.equal((await json(`/api/versions/${copy.body.id}`)).body.jaz.header.customer_item_no,undefined);
  const exported=await fetch(base+`/api/export/${imported.versionId}`);
  assert.match(exported.headers.get('content-disposition'),/JAZ_PCE_CUSTOMER-001/);
  const ExcelJS=require('exceljs'),wb=new ExcelJS.Workbook();await wb.xlsx.load(Buffer.from(await exported.arrayBuffer()));
  assert.equal(wb.getWorksheet('PCE').getCell('C6').value,'CUSTOMER-001');
  assert.equal(wb.getWorksheet('VQF(CN)').getCell('B11').value,'CUSTOMER-001');
  model.header.customer_item_no=123;
  assert.equal((await json(`/api/versions/${imported.versionId}/params`,'PUT',{jaz_json:model})).status,400);
  assert.equal((await json(`/api/versions/${imported.versionId}`)).body.jaz.header.customer_item_no,'CUSTOMER-001');
  model.header.customer_item_no='';
  assert.equal((await json(`/api/versions/${imported.versionId}/params`,'PUT',{jaz_json:model})).status,200);
  await wb.xlsx.load(Buffer.from(await (await fetch(base+`/api/export/${imported.versionId}`)).arrayBuffer()));
  assert.equal(wb.getWorksheet('PCE').getCell('C6').value,'JAZ-TEST');
  assert.equal(wb.getWorksheet('VQF(CN)').getCell('B11').value,'JAZ-TEST');
});

test('an older open editor preserves newly verified spray counts while explicit count edits take effect', async () => {
  const m=example();m.blocks.decoration=[{description:'Paint and labour',quantity:1,unit_price_hkd:17}];
  const oldEditor=structuredClone(m);m.decoration_operations={clamp:11,print:0,wipe:12,edge:16,spray:10};
  const imported=importJazModel(db,{model:m,sheetName:'Main'});
  oldEditor.header.product_description='Edited before refresh';
  assert.equal((await json(`/api/versions/${imported.versionId}/params`,'PUT',{jaz_json:oldEditor})).status,200);
  const loaded=await json(`/api/versions/${imported.versionId}`);
  assert.deepEqual(loaded.body.jaz.decoration_operations,m.decoration_operations);
  const ExcelJS=require('exceljs'),wb=new ExcelJS.Workbook();await wb.xlsx.load(Buffer.from(await (await fetch(base+`/api/export/${imported.versionId}`)).arrayBuffer()));
  assert.equal(wb.getWorksheet('PCE').getCell('M39').value,49);
  const price=wb.getWorksheet('PCE').getCell('Q131').result;
  loaded.body.jaz.decoration_operations.print=1;
  assert.equal((await json(`/api/versions/${imported.versionId}/params`,'PUT',{jaz_json:loaded.body.jaz})).status,200);
  await wb.xlsx.load(Buffer.from(await (await fetch(base+`/api/export/${imported.versionId}`)).arrayBuffer()));
  assert.equal(wb.getWorksheet('PCE').getCell('M39').value,50);
  assert.equal(wb.getWorksheet('PCE').getCell('Q131').result,price);
});

test('each product exports its own spray total and unknown counts never become one or a copied case total', async () => {
  const cases=[['ITEM-A',{clamp:11,print:0,wipe:12,edge:16,spray:10},49],['ITEM-B',{clamp:5,print:6,wipe:46,edge:4,spray:5},66],['ITEM-C',{clamp:1,print:2,wipe:0,edge:0,spray:4},7]];
  const saved=[];
  for(const [item,operations,count] of cases){
    const m=example(item);m.blocks.decoration=[{description:'Spray',quantity:1,unit_price_hkd:4.44}];
    if(item!=='ITEM-C')m.decoration_operations=operations;
    const result=importJazModel(db,{model:m,sheetName:'Main'});saved.push(result);
    if(item==='ITEM-C'){
      const missing=await fetch(base+`/api/export/${result.versionId}`);assert.equal(missing.status,400);assert.match((await missing.json()).error,/ITEM-C.*喷油次数/);
      m.decoration_operations=operations;assert.equal((await json(`/api/versions/${result.versionId}/params`,'PUT',{jaz_json:m})).status,200);
    }
    const ExcelJS=require('exceljs'),wb=new ExcelJS.Workbook();await wb.xlsx.load(Buffer.from(await(await fetch(base+`/api/export/${result.versionId}`)).arrayBuffer()));
    const p=wb.getWorksheet('PCE');assert.equal(p.getCell('M39').value,count);assert.ok(Math.abs(p.getCell('N39').result-4.44/.98/7.8/count)<1e-12);assert.ok(Math.abs(p.getCell('Q48').result-4.44/.98/7.8)<1e-12);
  }
  const changed=(await json(`/api/versions/${saved[0].versionId}`)).body.jaz;changed.decoration_operations.print=1;
  await json(`/api/versions/${saved[0].versionId}/params`,'PUT',{jaz_json:changed});
  const other=(await json(`/api/versions/${saved[1].versionId}`)).body.jaz.decoration_operations;
  assert.deepEqual(other,cases[1][1],'editing one item must not overwrite another item’s operations');
});

test('material edits rematch common USD/kg and unknown materials keep an explicit source or manual price', async () => {
  const m=example();m.blocks.plastic[0].material='PP';
  const v=importJazModel(db,{model:m,sheetName:'Main'});
  let data=(await json(`/api/versions/${v.versionId}`)).body;
  assert.equal(data.jaz.blocks.plastic[0].material_usd_per_kg,1.7);
  assert.equal(data.jaz.blocks.plastic[0].material_hkd_per_g,.1);
  data.jaz.blocks.plastic[0].material='ABS';
  await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz});
  data=(await json(`/api/versions/${v.versionId}`)).body;
  assert.equal(data.jaz.blocks.plastic[0].material_usd_per_kg,2.0439);
  const ExcelJS=require('exceljs'),w=new ExcelJS.Workbook();await w.xlsx.load(Buffer.from(await(await fetch(base+`/api/export/${v.versionId}`)).arrayBuffer()));
  assert.equal(w.getWorksheet('PCE').getCell('M10').value,2.0439);
  assert.ok(Math.abs(w.getWorksheet('PCE').getCell('Q10').result-10*1.03*2.0439/1000)<1e-12);
  assert.equal(w.getWorksheet('PCE').getCell('Q131').result,data.jazSummary.totals.final_usd);
  data.jaz.blocks.plastic[0].material='PC';
  await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz});
  data=(await json(`/api/versions/${v.versionId}`)).body;
  assert.equal(data.jaz.blocks.plastic[0].material_price_source,'source');
  assert.ok(Math.abs(data.jaz.blocks.plastic[0].material_usd_per_kg-.1*1000/.98/7.8)<1e-12);
  data.jaz.blocks.plastic[0].material_usd_per_kg=3.3;data.jaz.blocks.plastic[0].material_price_source='manual';
  await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz});
  await w.xlsx.load(Buffer.from(await(await fetch(base+`/api/export/${v.versionId}`)).arrayBuffer()));assert.equal(w.getWorksheet('PCE').getCell('M10').value,3.3);
});

test('cycle seconds derive from each row target and ignore cached/manual cycle values', async () => {
  const {withJazTemplateFormulas}=require('../server/services/jaz-model');
  const m=example();Object.assign(m.blocks.plastic[0],{machine_type:'10A',sets_per_toy:1,target_qty:3200,cycle_time_sec:999});
  const v=importJazModel(db,{model:withJazTemplateFormulas(m),sheetName:'Main'});
  let data=(await json(`/api/versions/${v.versionId}`)).body;
  assert.equal(data.jaz.blocks.plastic[0].cycle_time_sec,25.9875);
  const oldPrice=data.jazSummary.totals.final_usd;
  data.jaz.blocks.plastic[0].target_qty=3000;data.jaz.blocks.plastic[0].cycle_time_sec=888;
  await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz});
  data=(await json(`/api/versions/${v.versionId}`)).body;assert.equal(data.jaz.blocks.plastic[0].cycle_time_sec,27.72);
  assert.ok(Math.abs(data.jazSummary.totals.machine_usd-8.05*27.72/3600)<1e-12);assert.ok(data.jazSummary.totals.final_usd>oldPrice);
  const ExcelJS=require('exceljs'),w=new ExcelJS.Workbook();await w.xlsx.load(Buffer.from(await(await fetch(base+`/api/export/${v.versionId}`)).arrayBuffer()));
  assert.equal(w.getWorksheet('PCE').getCell('H10').formula,'60*60*22/3000*1.05');
  assert.equal(w.getWorksheet('PCE').getCell('Q131').result,data.jazSummary.totals.final_usd);
  for(const target of [0,null]){
    data.jaz.blocks.plastic[0].target_qty=target;
    assert.equal((await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz})).status,200);
    const partial=(await json(`/api/versions/${v.versionId}`)).body;assert.equal(partial.jazSummary,null);assert.match(partial.jazCalculationError,/target_qty/);
    assert.equal((await fetch(base+`/api/export/${v.versionId}`)).status,400);
  }
});


test('existing HKD material inputs reprice on load and remain unchanged after repeated saves and export',async()=>{
  const m=example('CURRENCY-ALL');m.blocks.plastic[0].material='ABS';
  m.blocks.fabric=[{description:'Fabric',quantity:2,unit_price_hkd:3}];
  m.blocks.packaging=[{description:'Box',quantity:0,unit_price_hkd:4}];
  m.blocks.transport=[{description:'Transport',quantity:2,unit_price_hkd:3.822}];
  const v=importJazModel(db,{model:m,sheetName:'Main'});
  // Simulate a model persisted before the conversion policy was introduced.
  db.prepare('UPDATE QuoteParams SET jaz_json=? WHERE version_id=?').run(JSON.stringify(m),v.versionId);
  let first;
  for(let i=0;i<3;i++){
    const data=(await json(`/api/versions/${v.versionId}`)).body;
    assert.equal(data.jaz.pricing.material_conversion,'divide_098_78');
    assert.equal(data.jaz.pricing.service_conversion,'divide_098_78');
    for(const key of ['purchased','electronic','fabric','packaging','transport']) {
      assert.deepEqual(data.jaz.blocks[key],m.blocks[key]);
      const hkd=m.blocks[key].reduce((s,r)=>s+r.quantity*r.unit_price_hkd,0);
      assert.ok(Math.abs(data.jazSummary.blocks[key].total_usd-hkd/.98/7.8)<1e-12);
    }
    assert.deepEqual(data.jaz.blocks.labor,m.blocks.labor);
    assert.ok(Math.abs(data.jazSummary.blocks.labor.rows[0].amount_usd-5/.98/7.8)<1e-12);
    if(i===0)first=data.jazSummary.totals.final_usd;
    else assert.equal(data.jazSummary.totals.final_usd,first);
    assert.equal((await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz})).status,200);
  }
  const ExcelJS=require('exceljs'),w=new ExcelJS.Workbook();await w.xlsx.load(Buffer.from(await(await fetch(base+`/api/export/${v.versionId}`)).arrayBuffer()));
  assert.equal(w.getWorksheet('PCE').getCell('Q131').result,first);
  assert.equal(w.getWorksheet('PCE').getCell('M10').value,2.0439);
});


test('assembly and inspection export together while fixture edits stay saved and never affect the customer price',async()=>{
  const {withJazTemplateFormulas}=require('../server/services/jaz-model');const m=example('LABOR-RULE');
  Object.assign(m.blocks.plastic[0],{machine_type:'10A',sets_per_toy:1});
  m.blocks.labor=[{description:'装工人工（半成品）',quantity:1,unit_price_hkd:8},{description:'装工人工（包装）',quantity:2,unit_price_hkd:3},{description:'拆查货',quantity:1,unit_price_hkd:2},{description:'生产夹具',quantity:1,unit_price_hkd:10}];
  const v=importJazModel(db,{model:withJazTemplateFormulas(m),sheetName:'Main'});let data=(await json(`/api/versions/${v.versionId}`)).body;
  assert.deepEqual(data.jaz.blocks.labor,m.blocks.labor);assert.equal(data.jazSummary.blocks.labor.rows[3].excluded_from_quote,true);
  const original=data.jazSummary.totals.final_usd,ExcelJS=require('exceljs'),w=new ExcelJS.Workbook();
  await w.xlsx.load(Buffer.from(await(await fetch(base+`/api/export/${v.versionId}`)).arrayBuffer()));const p=w.getWorksheet('PCE');
  assert.ok(Math.abs(p.getCell('Q117').result-16/.98/7.8)<1e-12);
  assert.equal(p.getCell('Q107').value,null);assert.equal(p.getCell('Q118').value,null);assert.equal(p.getCell('C118').value,null);
  assert.ok(Math.abs(p.getCell('Q119').result-16/.98/7.8-data.jazSummary.totals.machine_usd)<1e-12);
  assert.equal(p.getCell('Q131').result,original);
  data.jaz.blocks.labor[3].unit_price_hkd=1000;delete data.jaz.pricing.labor_cost_basis;
  assert.equal((await json(`/api/versions/${v.versionId}/params`,'PUT',{jaz_json:data.jaz})).status,200);
  data=(await json(`/api/versions/${v.versionId}`)).body;assert.equal(data.jaz.blocks.labor[3].unit_price_hkd,1000);assert.equal(data.jazSummary.totals.final_usd,original);
});

test('final JAZ quotes retain manual edits on reimport and reject stale saves until reopened', async () => {
  const original = importJazModel(db, { model: example(), sheetName: 'Main' });
  const url = '/api/versions/' + original.versionId;
  const model = (await json(url)).body.jaz;
  model.header.customer_item_no = 'CUSTOMER-LOCKED';
  assert.equal((await json(url + '/params', 'PUT', { jaz_json: model })).status, 200);
  assert.equal((await json(url, 'PUT', { status: 'final' })).status, 200);
  const before = (await json(url)).body;
  assert.equal(before.status, 'final');
  assert.equal(before.jaz.header.customer_item_no, 'CUSTOMER-LOCKED');
  assert.throws(() => importJazModel(db, { model: example(), sheetName: 'Main' }), e => e.status === 409);
  for (const route of ['/params', '/jaz']) {
    assert.equal((await json(url + route, 'PUT', { jaz_json: example() })).status, 409);
  }
  assert.equal((await json(url + '/translate-all', 'POST', {})).status, 409);
  const after = (await json(url)).body;
  assert.equal(after.status, 'final');
  assert.deepEqual(after.jaz, before.jaz);
  assert.equal((await fetch(base + '/api/export/' + original.versionId)).status, 200);
  assert.equal((await json(url, 'PUT', { status: 'draft' })).status, 200);
  assert.equal((await json(url + '/params', 'PUT', { jaz_json: model })).status, 200);
  assert.equal(importJazModel(db, { model: example(), sheetName: 'Main' }).versionId, original.versionId);
});

test('JAZ translation action persists only English text and export includes both languages',async()=>{
  const m=example('JAZ-BILINGUAL');m.blocks.plastic[0].description='前壳';m.blocks.plastic[0].mold_no='M01';
  m.blocks.purchased[0].description='螺丝';m.header.packaging_method='开窗盒';
  const imported=importJazModel(db,{model:m,sheetName:'Main'});
  const id=imported.versionId;const before=(await json(`/api/versions/${id}/calculate`)).body.totals;
  const original=JSON.parse(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(id).jaz_json);
  const translated=await json(`/api/versions/${id}/translate-all`,'POST',{});
  assert.equal(translated.status,200);assert.equal(translated.body.total,3);
  const saved=JSON.parse(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(id).jaz_json);
  assert.equal(saved.translations['前壳'],'Front shell');delete saved.translations;assert.deepEqual(saved,original);
  assert.deepEqual((await json(`/api/versions/${id}/calculate`)).body.totals,before);
  const ExcelJS=require('exceljs'),wb=new ExcelJS.Workbook();
  const exported=await fetch(base+`/api/export/${id}`);assert.equal(exported.status,200);
  await wb.xlsx.load(Buffer.from(await exported.arrayBuffer()));
  assert.equal(wb.getWorksheet('PCE').getCell('B10').value,'前壳\nFront shell');
  assert.equal(wb.getWorksheet('PCE').getCell('A51').value,'螺丝\nScrews');
  assert.equal(wb.getWorksheet('tool plan').getCell('C5').value,'Front shell');
  assert.equal(wb.getWorksheet('tool plan').getCell('D5').value,'前壳');
  assert.equal(wb.getWorksheet('PCE').getCell('Q131').result,before.final_usd);
});

test('translation retains concurrent edits and cannot write a quote finalized during the service request', {timeout: 5000}, async t=>{
  const nativeFetch=global.fetch, oldKey=process.env.BAILIAN_API_KEY;
  process.env.BAILIAN_API_KEY='synthetic-test-key';
  t.after(()=>{global.fetch=nativeFetch;if(oldKey===undefined)delete process.env.BAILIAN_API_KEY;else process.env.BAILIAN_API_KEY=oldKey;});
  for(const change of ['price','final','rename']){
    const m=example('TRANSLATE-RACE-'+change);m.blocks.plastic[0].description='自定义测试部件';
    const v=importJazModel(db,{model:m,sheetName:'Main'});const url=`/api/versions/${v.versionId}`;
    let entered,release;const started=new Promise(resolve=>entered=resolve), response=new Promise(resolve=>release=resolve);
    global.fetch=(url,options)=>{
      if(String(url).startsWith('http://127.0.0.1:'))return nativeFetch(url,options);
      entered();return response;
    };
    const pending=json(url+'/translate-all','POST',{});await started;
    if(change==='final')assert.equal((await json(url,'PUT',{status:'final'})).status,200);
    else{
      const current=(await json(url)).body.jaz;
      if(change==='rename') current.blocks.plastic[0].description='新零件';
      else current.blocks.purchased[0].unit_price_hkd=7;
      assert.equal((await json(url+'/jaz','PUT',{jaz_json:current})).status,200);
    }
    const before=db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(v.versionId).jaz_json;
    release({ok:true,json:async()=>({choices:[{message:{content:'["Custom test part"]'}}]})});
    const result=await pending;assert.equal(result.status,change==='price'?200:409);
    const saved=db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(v.versionId).jaz_json;
    if(change!=='price')assert.equal(saved,before);
    else{
      const parsed=JSON.parse(saved);assert.equal(parsed.blocks.purchased[0].unit_price_hkd,7);
      assert.equal(parsed.translations['自定义测试部件'],'Custom test part');delete parsed.translations;
      assert.deepEqual(parsed,JSON.parse(before));
    }
    global.fetch=nativeFetch;
  }
});

test('saving translations must not migrate a legacy draft or rewrite its stored price and cycle',async()=>{
  const model=example('JAZ-LEGACY');
  model.blocks.plastic[0].description='前壳';
  const {versionId}=importJazModel(db,{model,sheetName:'Main'});
  const load=()=>JSON.parse(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(versionId).jaz_json);
  const legacy=load();
  delete legacy.pricing.cycle_time_basis;
  delete legacy.pricing.material_conversion;
  legacy.blocks.plastic[0].cycle_time_sec=77;
  db.prepare('UPDATE QuoteParams SET jaz_json=? WHERE version_id=?').run(JSON.stringify(legacy),versionId);
  const result=await json('/api/versions/'+versionId+'/translate-all','POST',{});
  assert.equal(result.status,200);
  const next=load();
  assert.equal(next.translations['前壳'],'Front shell');
  delete next.translations;
  assert.deepEqual(next,legacy);
});

test('legacy final electronics export at confirmed prices, drafts require RMB before finalizing', async () => {
  const {versionId:id} = importJazModel(db, {model:example(),sheetName:'Legacy'});
  const url = '/api/versions/' + id;
  const m = example();
  m.blocks.electronic[0].description = 'LED customer-nominated supplier';
  m.blocks.electronic[1].source = {cells:{marked_amount_hkd:'D70'}};
  const original = JSON.stringify(m);
  db.prepare('UPDATE QuoteParams SET jaz_json=? WHERE version_id=?').run(original,id);
  db.prepare("UPDATE QuoteVersion SET status='final' WHERE id=?").run(id);
  const readPrice = async () => (await json(url)).body.jazSummary.blocks.electronic.total_usd;
  const exported = async () => {
    const response = await fetch(base+'/api/export/'+id);
    assert.equal(response.status,200);
    const w = new (require('exceljs').Workbook)();
    await w.xlsx.load(Buffer.from(await response.arrayBuffer()));
    return w.getWorksheet('PCE').getCell('Q68').result;
  };
  assert.ok(Math.abs(await readPrice() - 6/.98/7.8)<1e-10);
  assert.equal(await exported(),await readPrice());
  assert.equal(db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(id).jaz_json,original);
  assert.equal((await json(url,'PUT',{status:'draft'})).status,200);
  assert.equal((await json(url,'PUT',{status:'final'})).status,400);
  const draft = (await json(url)).body;
  assert.equal(draft.status,'draft');
  draft.jaz.blocks.electronic[0].nominated_unit_rmb = 3.5;
  assert.equal((await json(url+'/jaz','PUT',{jaz_json:draft.jaz})).status,200);
  const price = await readPrice();
  assert.ok(Math.abs(price - (1+4*1.08/.98/7.8))<1e-10);
  assert.equal((await json(url,'PUT',{status:'final'})).status,200);
  assert.equal(await readPrice(),price);
  assert.equal(await exported(),price);
});
