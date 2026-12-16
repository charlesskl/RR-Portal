const { createJazModel, withJazTemplateFormulas, withJazCustomerPricing } = require('./jaz-model');

function badRequest(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function isJazClient(client) {
  return /^(jaz|jazware|jazwares)$/i.test(String(client || '').trim());
}

function parseJazJson(value, options) {
  let model = value;
  if (typeof value === 'string') {
    try { model = JSON.parse(value); } catch (_) { throw badRequest('JAZ 报价资料不是有效 JSON'); }
  }
  try { return withJazCustomerPricing(model, options); }
  catch (err) { throw badRequest(err.message); }
}

function loadJazModel(db, versionId) {
  const params = db.prepare(`SELECT p.jaz_json, v.status FROM QuoteParams p
    JOIN QuoteVersion v ON v.id=p.version_id WHERE p.version_id=?`).get(versionId);
  if (!params?.jaz_json) throw badRequest('该 JAZ 版本尚未填写报价资料');
  return parseJazJson(params.jaz_json, { preserveElectronicBasis: params.status === 'final' });
}

function createJazDraft(db, product) {
  const model = withJazTemplateFormulas(createJazModel({ item_no: product.item_no, product_description: product.item_desc || '', vendor_name: product.vendor || '' }));
  const result = db.prepare(`INSERT INTO QuoteVersion (product_id, version_name, status, format_type, is_latest)
    VALUES (?, 'JAZ v1', 'draft', 'jaz', 1)`).run(product.id);
  const versionId = Number(result.lastInsertRowid);
  db.prepare('INSERT INTO QuoteParams (version_id, jaz_json) VALUES (?, ?)').run(versionId, JSON.stringify(model));
  return versionId;
}

// Keep all writes atomic: a rejected import must not move another customer's product
// or remove any existing version's detail rows.
function importJazModel(db, parsed, fields = {}) {
  const model = parseJazJson(parsed.model);
  const itemNo = String(model.header.item_no || fields.item_no || '').trim();
  if (!itemNo) throw badRequest('JAZ 报价明细缺少货号');
  model.header.item_no = itemNo;
  const sheetName = String(parsed.sheetName || '').trim();
  if (!sheetName) throw badRequest('JAZ 报价明细缺少来源工作表');
  const date = String(model.header.quote_date || '');
  const now = new Date().toISOString();

  return db.transaction(() => {
    const matches = db.prepare('SELECT * FROM Product WHERE item_no = ?').all(itemNo);
    if (matches.some(p => !isJazClient(p.client))) {
      throw badRequest('此货号已属于其他客户，请更正货号后导入，避免覆盖原报价', 409);
    }
    if (matches.length > 1) throw badRequest('该货号存在多个 JAZ 产品，请先确认对应产品', 409);
    let product = matches[0];
    if (!product) {
      const result = db.prepare(`INSERT INTO Product (item_no, item_desc, vendor, client, created_at, updated_at)
        VALUES (?, ?, ?, 'JAZ', ?, ?)`).run(itemNo, model.header.product_description || null, fields.vendor || model.header.vendor_name || model.header.vendor || null, now, now);
      product = db.prepare('SELECT * FROM Product WHERE id = ?').get(result.lastInsertRowid);
    }
    const versions = db.prepare('SELECT * FROM QuoteVersion WHERE product_id = ? AND source_sheet = ?').all(product.id, sheetName);
    if (versions.length > 1 || versions.some(v => v.format_type !== 'jaz')) {
      throw badRequest('该来源工作表已有不同格式或多个版本，请先确认版本', 409);
    }
    let versionId;
    if (versions[0]) {
      if (versions[0].status === 'final') {
        throw badRequest('该工作表对应的 JAZ 报价已定稿，不能覆盖。请另存为不同工作表名称，或先将原版改为草稿。', 409);
      }
      versionId = versions[0].id;
      db.prepare(`UPDATE QuoteVersion SET version_name = ?, date_code = ?, quote_date = ?, status = 'draft', updated_at = ? WHERE id = ?`)
        .run(date || sheetName, date, date, now, versionId);
      const params = db.prepare('SELECT id FROM QuoteParams WHERE version_id = ?').get(versionId);
      if (params) db.prepare('UPDATE QuoteParams SET jaz_json = ? WHERE version_id = ?').run(JSON.stringify(model), versionId);
      else db.prepare('INSERT INTO QuoteParams (version_id, jaz_json) VALUES (?, ?)').run(versionId, JSON.stringify(model));
    } else {
      const result = db.prepare(`INSERT INTO QuoteVersion (product_id, version_name, source_sheet, date_code, quote_date, status, format_type, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'draft', 'jaz', ?, ?)`)
        .run(product.id, date || sheetName, sheetName, date, date, now, now);
      versionId = Number(result.lastInsertRowid);
      db.prepare('INSERT INTO QuoteParams (version_id, jaz_json) VALUES (?, ?)').run(versionId, JSON.stringify(model));
    }
    db.prepare(`UPDATE Product SET item_desc = COALESCE(NULLIF(?, ''), item_desc), updated_at = ? WHERE id = ?`)
      .run(model.header.product_description || '', now, product.id);
    db.prepare('UPDATE QuoteVersion SET is_latest = 0 WHERE product_id = ?').run(product.id);
    db.prepare('UPDATE QuoteVersion SET is_latest = 1 WHERE id = ?').run(versionId);
    return { success: true, productId: product.id, versionId, sheetName, format_type: 'jaz', warnings: parsed.warnings || [],
      summary: Object.fromEntries(Object.entries(model.blocks).map(([key, rows]) => [key, rows.length])) };
  })();
}

module.exports = { isJazClient, parseJazJson, loadJazModel, createJazDraft, importJazModel };
