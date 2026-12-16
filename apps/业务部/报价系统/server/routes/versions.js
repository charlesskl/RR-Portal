const router = require('express').Router();
const { getDb } = require('../services/db');
const { recalculate } = require('../services/calculator');
const crypto = require('crypto');
const { loadJazModel, parseJazJson } = require('../services/jaz-storage');
const { calculateJazModel } = require('../services/jaz-model');
const { translateJazModel, visibleText } = require('../services/jaz-translation');

// Complete JAZ cost document endpoints.
router.get('/:id/jaz', (req, res) => {
  try {
    const version = getDb().prepare('SELECT format_type FROM QuoteVersion WHERE id = ?').get(req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });
    if (version.format_type !== 'jaz') return res.status(400).json({ error: '此版本不是 JAZ 报客表' });
    res.json(loadJazModel(getDb(), req.params.id));
  } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// Section name → table mapping (list sections)
const LIST_SECTIONS = {
  'mold-parts': 'MoldPart',
  'hardware': 'HardwareItem',
  'electronics': 'ElectronicItem',
  'packaging': 'PackagingItem',
  'body-accessory': 'BodyAccessory',
  'vq-supplement': 'VQSupplement',
  'raw-material': 'RawMaterial',
  'sewing-detail': 'SewingDetail',
  'rotocast': 'RotocastItem',
  'spin-transport': 'SpinTransportRow',
};

// Singleton sections (one record per version)
const SINGLETON_SECTIONS = {
  'electronic-summary': 'ElectronicSummary',
  'painting': 'PaintingDetail',
  'transport': 'TransportConfig',
  'mold-cost': 'MoldCost',
  'dimensions': 'ProductDimension',
};

// All section tables for full version load
const ALL_SECTION_TABLES = {
  mold_parts: 'MoldPart',
  hardware_items: 'HardwareItem',
  electronic_items: 'ElectronicItem',
  electronic_summary: 'ElectronicSummary',
  painting_detail: 'PaintingDetail',
  packaging_items: 'PackagingItem',
  transport_config: 'TransportConfig',
  mold_cost: 'MoldCost',
  product_dimension: 'ProductDimension',
  material_prices: 'MaterialPrice',
  machine_prices: 'MachinePrice',
  body_accessories: 'BodyAccessory',
  vq_supplements: 'VQSupplement',
  raw_materials: 'RawMaterial',
  sewing_details: 'SewingDetail',
  rotocast_items: 'RotocastItem',
  spin_transport_rows: 'SpinTransportRow',
};

// Helper: get columns for a table (excluding id and version_id)
function getEditableColumns(db, table) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  return cols
    .filter(c => c.name !== 'id' && c.name !== 'version_id')
    .map(c => c.name);
}

// Helper: verify version exists
function getVersion(db, id) {
  return db.prepare('SELECT * FROM QuoteVersion WHERE id = ?').get(id);
}

// ─── Version CRUD ────────────────────────────────────────────

// GET /:id — full version data
router.get('/:id', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const params  = db.prepare('SELECT * FROM QuoteParams WHERE version_id = ?').get(req.params.id);
    const product = db.prepare('SELECT * FROM Product WHERE id = ?').get(version.product_id);

    const result = { ...version, product: product || null, params: params || null };
    if (version.format_type === 'jaz') {
      result.jaz = loadJazModel(db, req.params.id);
      try { result.jazSummary = calculateJazModel(result.jaz); }
      catch (err) {
        if (err.status !== 400) throw err;
        result.jazSummary = null;
        result.jazCalculationError = err.message;
      }
    }
    for (const [key, table] of Object.entries(ALL_SECTION_TABLES)) {
      const rows = db.prepare(`SELECT * FROM ${table} WHERE version_id = ?`).all(req.params.id);
      // Singleton sections return single object or null
      if (['electronic_summary', 'painting_detail', 'transport_config', 'mold_cost', 'product_dimension'].includes(key)) {
        result[key] = rows[0] || null;
      } else {
        result[key] = rows;
      }
    }
    // Ensure spin_transport_rows is always included (explicit fallback)
    if (!('spin_transport_rows' in result)) {
      result.spin_transport_rows = db.prepare('SELECT * FROM SpinTransportRow WHERE version_id = ?').all(req.params.id);
    }
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT /:id — update version metadata
router.put('/:id', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const UPDATABLE = ['status', 'version_name', 'quote_date', 'item_rev', 'prepared_by',
      'quote_rev', 'fty_delivery_date', 'body_no', 'bd_prepared_by', 'bd_date', 'body_cost_revision'];
    const sets = [];
    const vals = [];
    for (const field of UPDATABLE) {
      if (req.body[field] !== undefined) { sets.push(`${field} = ?`); vals.push(req.body[field]); }
    }
    if (sets.length === 0) return res.status(400).json({ error: 'No fields to update' });

    sets.push("updated_at = datetime('now')");
    vals.push(req.params.id);
    const update = db.prepare(`UPDATE QuoteVersion SET ${sets.join(', ')} WHERE id = ?`);
    if (version.format_type === 'jaz' && req.body.status === 'final' && version.status !== 'final') {
      db.transaction(() => {
        const model = loadJazModel(db, version.id);
        if (model.pricing.pcba_cost_basis || model.pricing.nominated_electronic_basis) {
          // A legacy draft may first be upgraded by opening it. Freeze the
          // displayed electronics only on explicit confirmation, never on GET.
          calculateJazModel(model);
          const saved = db.prepare('SELECT jaz_json FROM QuoteParams WHERE version_id=?').get(version.id);
          const raw = JSON.parse(saved.jaz_json);
          raw.blocks.electronic = model.blocks.electronic;
          for (const key of ['pcba_cost_basis', 'nominated_electronic_basis']) {
            if (model.pricing[key]) raw.pricing[key] = model.pricing[key];
          }
          db.prepare('UPDATE QuoteParams SET jaz_json=? WHERE version_id=?').run(JSON.stringify(raw), version.id);
        }
        update.run(...vals);
      })();
    } else update.run(...vals);

    const updated = getVersion(db, req.params.id);
    res.json(updated);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// DELETE /:id — delete version (CASCADE)
router.delete('/:id', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    db.prepare('DELETE FROM QuoteVersion WHERE id = ?').run(req.params.id);
    res.json({ message: 'Version deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /:id/duplicate — deep copy version
router.post('/:id/duplicate', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const newName = (version.version_name || 'v1') + ' (copy)';

    const dup = db.transaction(() => {
      // Copy QuoteVersion
      const vResult = db.prepare(`
        INSERT INTO QuoteVersion (product_id, version_name, source_sheet, date_code, quote_date, status,
          item_rev, prepared_by, quote_rev, fty_delivery_date, body_no, bd_prepared_by, bd_date, body_cost_revision,
          format_type)
        VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(version.product_id, newName, version.format_type === 'jaz' ? null : version.source_sheet, version.date_code, version.quote_date,
        version.item_rev, version.prepared_by, version.quote_rev, version.fty_delivery_date,
        version.body_no, version.bd_prepared_by, version.bd_date, version.body_cost_revision,
        version.format_type);
      const newId = vResult.lastInsertRowid;

      // Copy QuoteParams
      const params = db.prepare('SELECT * FROM QuoteParams WHERE version_id = ?').get(req.params.id);
      if (params) {
        const cols = getEditableColumns(db, 'QuoteParams');
        const vals = cols.map(c => params[c]);
        db.prepare(`INSERT INTO QuoteParams (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(newId, ...vals);
      }

      // Copy all section tables
      const allTables = { ...ALL_SECTION_TABLES };
      // QuoteParams already handled above, skip MaterialPrice/MachinePrice — they're in ALL_SECTION_TABLES
      for (const [, table] of Object.entries(allTables)) {
        const rows = db.prepare(`SELECT * FROM ${table} WHERE version_id = ?`).all(req.params.id);
        if (rows.length === 0) continue;
        const cols = getEditableColumns(db, table);
        const stmt = db.prepare(`INSERT INTO ${table} (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`);
        for (const row of rows) {
          stmt.run(newId, ...cols.map(c => row[c]));
        }
      }

      return newId;
    })();

    const newVersion = getVersion(db, dup);
    res.status(201).json(newVersion);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Params endpoints ────────────────────────────────────────

// GET /:id/params
router.get('/:id/params', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const params = db.prepare('SELECT * FROM QuoteParams WHERE version_id = ?').get(req.params.id);
    const materialPrices = db.prepare('SELECT * FROM MaterialPrice WHERE version_id = ?').all(req.params.id);
    const machinePrices = db.prepare('SELECT * FROM MachinePrice WHERE version_id = ?').all(req.params.id);

    res.json({
      params: params || null,
      material_prices: materialPrices,
      machine_prices: machinePrices,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /:id/params
router.put(['/:id/params', '/:id/jaz'], (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const existing = db.prepare('SELECT * FROM QuoteParams WHERE version_id = ?').get(req.params.id);
    const cols = getEditableColumns(db, 'QuoteParams');
    const body = { ...req.body };
    if (req.path.endsWith('/jaz') && (version.format_type !== 'jaz' || body.jaz_json === undefined)) {
      return res.status(400).json({ error: '请提交 JAZ 报客表资料' });
    }
    if (body.jaz_json !== undefined) {
      if (version.format_type !== 'jaz') return res.status(400).json({ error: 'JAZ 资料只能保存到 JAZ 版本' });
      if (version.status === 'final') return res.status(409).json({ error: 'JAZ 报价已定稿，请先复制版本或改为草稿' });
      const model = parseJazJson(body.jaz_json);
      const product = db.prepare('SELECT item_no FROM Product WHERE id = ?').get(version.product_id);
      if (model.header.item_no !== product.item_no) return res.status(400).json({ error: 'JAZ 版本货号必须与所属产品一致' });
      // Tabs opened before operation counts were introduced must not erase
      // counts that have since been verified/imported on this version.
      if (!Object.hasOwn(model, 'decoration_operations') && existing?.jaz_json) {
        const previous = parseJazJson(existing.jaz_json);
        if (previous.decoration_operations) model.decoration_operations = previous.decoration_operations;
      }
      body.jaz_json = JSON.stringify(model);
    }

    if (existing) {
      const sets = [];
      const vals = [];
      for (const col of cols) {
        if (body[col] !== undefined) {
          sets.push(`${col} = ?`);
          vals.push(body[col]);
        }
      }
      if (sets.length > 0) {
        vals.push(req.params.id);
        db.prepare(`UPDATE QuoteParams SET ${sets.join(', ')} WHERE version_id = ?`).run(...vals);
      }
    } else {
      const valArr = cols.map(c => body[c] !== undefined ? body[c] : null);
      db.prepare(`INSERT INTO QuoteParams (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(req.params.id, ...valArr);
    }

    const updated = db.prepare('SELECT * FROM QuoteParams WHERE version_id = ?').get(req.params.id);
    res.json(updated);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// PUT /:id/material-prices — bulk replace
router.put('/:id/material-prices', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const items = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Body must be an array' });

    const cols = getEditableColumns(db, 'MaterialPrice');
    db.transaction(() => {
      db.prepare('DELETE FROM MaterialPrice WHERE version_id = ?').run(req.params.id);
      const stmt = db.prepare(`INSERT INTO MaterialPrice (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`);
      for (const item of items) {
        stmt.run(req.params.id, ...cols.map(c => item[c] !== undefined ? item[c] : null));
      }
    })();

    const rows = db.prepare('SELECT * FROM MaterialPrice WHERE version_id = ?').all(req.params.id);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /:id/machine-prices — bulk replace
router.put('/:id/machine-prices', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const items = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Body must be an array' });

    const cols = getEditableColumns(db, 'MachinePrice');
    db.transaction(() => {
      db.prepare('DELETE FROM MachinePrice WHERE version_id = ?').run(req.params.id);
      const stmt = db.prepare(`INSERT INTO MachinePrice (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`);
      for (const item of items) {
        stmt.run(req.params.id, ...cols.map(c => item[c] !== undefined ? item[c] : null));
      }
    })();

    const rows = db.prepare('SELECT * FROM MachinePrice WHERE version_id = ?').all(req.params.id);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Section data CRUD ───────────────────────────────────────

// GET /:id/sections/:section
router.get('/:id/sections/:section', (req, res) => {
  try {
    const db = getDb();
    const { id, section } = req.params;
    const version = getVersion(db, id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const table = LIST_SECTIONS[section] || SINGLETON_SECTIONS[section];
    if (!table) return res.status(400).json({ error: `Unknown section: ${section}` });

    const rows = db.prepare(`SELECT * FROM ${table} WHERE version_id = ?`).all(id);

    if (SINGLETON_SECTIONS[section]) {
      res.json(rows[0] || null);
    } else {
      res.json(rows);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /:id/sections/:section — add item (list sections only)
router.post('/:id/sections/:section', (req, res) => {
  try {
    const db = getDb();
    const { id, section } = req.params;
    const version = getVersion(db, id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const table = LIST_SECTIONS[section];
    if (!table) {
      if (SINGLETON_SECTIONS[section]) {
        return res.status(400).json({ error: `${section} is a singleton section, use PUT` });
      }
      return res.status(400).json({ error: `Unknown section: ${section}` });
    }

    const cols = getEditableColumns(db, table);
    const body = req.body;
    const vals = cols.map(c => body[c] !== undefined ? body[c] : null);

    const result = db.prepare(
      `INSERT INTO ${table} (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`
    ).run(id, ...vals);

    const created = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(result.lastInsertRowid);
    res.status(201).json(created);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT /:id/sections/:section/:itemId — update item
router.put('/:id/sections/:section/:itemId', (req, res) => {
  try {
    const db = getDb();
    const { id, section, itemId } = req.params;
    const version = getVersion(db, id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const table = LIST_SECTIONS[section] || SINGLETON_SECTIONS[section];
    if (!table) return res.status(400).json({ error: `Unknown section: ${section}` });

    // For singleton sections, itemId is the record id
    const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND version_id = ?`).get(itemId, id);

    if (!existing && SINGLETON_SECTIONS[section]) {
      // Upsert: create if not exists for singleton
      const cols = getEditableColumns(db, table);
      const body = req.body;
      const vals = cols.map(c => body[c] !== undefined ? body[c] : null);
      const result = db.prepare(
        `INSERT INTO ${table} (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`
      ).run(id, ...vals);
      const created = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(result.lastInsertRowid);
      return res.json(created);
    }

    if (!existing) return res.status(404).json({ error: 'Item not found' });

    const cols = getEditableColumns(db, table);
    const body = req.body;
    const sets = [];
    const vals = [];
    for (const col of cols) {
      if (body[col] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(body[col]);
      }
    }
    if (sets.length === 0) return res.status(400).json({ error: 'No fields to update' });

    vals.push(itemId, id);
    db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ? AND version_id = ?`).run(...vals);

    const updated = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND version_id = ?`).get(itemId, id);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /:id/sections/:section/:itemId — delete item (list sections only)
router.delete('/:id/sections/:section/:itemId', (req, res) => {
  try {
    const db = getDb();
    const { id, section, itemId } = req.params;
    const version = getVersion(db, id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const table = LIST_SECTIONS[section];
    if (!table) {
      if (SINGLETON_SECTIONS[section]) {
        return res.status(400).json({ error: `${section} is a singleton section, cannot delete individual items` });
      }
      return res.status(400).json({ error: `Unknown section: ${section}` });
    }

    const existing = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND version_id = ?`).get(itemId, id);
    if (!existing) return res.status(404).json({ error: 'Item not found' });

    db.prepare(`DELETE FROM ${table} WHERE id = ? AND version_id = ?`).run(itemId, id);
    res.json({ message: 'Item deleted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Singleton section PUT (no itemId needed) ────────────────

// PUT /:id/sections/:section (for singleton sections — upsert)
router.put('/:id/sections/:section', (req, res) => {
  try {
    const db = getDb();
    const { id, section } = req.params;
    const version = getVersion(db, id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const table = SINGLETON_SECTIONS[section];
    if (!table) return res.status(400).json({ error: `${section} is not a singleton section` });

    const cols = getEditableColumns(db, table);
    const body = req.body;
    const existing = db.prepare(`SELECT * FROM ${table} WHERE version_id = ?`).get(id);

    if (existing) {
      const sets = [];
      const vals = [];
      for (const col of cols) {
        if (body[col] !== undefined) {
          sets.push(`${col} = ?`);
          vals.push(body[col]);
        }
      }
      if (sets.length > 0) {
        vals.push(id);
        db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE version_id = ?`).run(...vals);
      }
    } else {
      const vals = cols.map(c => body[c] !== undefined ? body[c] : null);
      db.prepare(`INSERT INTO ${table} (version_id, ${cols.join(', ')}) VALUES (?, ${cols.map(() => '?').join(', ')})`).run(id, ...vals);
    }

    const updated = db.prepare(`SELECT * FROM ${table} WHERE version_id = ?`).get(id);
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── Calculate endpoint ──────────────────────────────────────

// GET /:id/calculate
router.get('/:id/calculate', (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const result = recalculate(req.params.id);
    res.json(result);
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ─── Auto-translate all Chinese names for a version ──────────

// POST /:id/translate-all
router.post('/:id/translate-all', async (req, res) => {
  try {
    const db = getDb();
    const version = getVersion(db, req.params.id);
    if (!version) return res.status(404).json({ error: 'Version not found' });
    const vid = req.params.id;
    if (version.format_type === 'jaz') {
      if (version.status === 'final') return res.status(409).json({ error: 'JAZ 报价已定稿，可直接导出双语表；保存翻译请先改为草稿' });
      const translated = await translateJazModel(loadJazModel(db, vid));
      // Translation can take time. Re-read the current document so concurrent
      // cost/header edits are never overwritten by this text-only operation.
      db.transaction(() => {
        const latest = getVersion(db, vid);
        if (!latest) throw Object.assign(new Error('Version not found'), { status: 404 });
        if (latest.status === 'final') throw Object.assign(new Error('JAZ 报价已定稿，翻译未写入；可直接导出双语表'), { status: 409 });
        if (latest.format_type !== 'jaz') throw Object.assign(new Error('报价类型已更改，请重新打开'), { status: 409 });
        const current = loadJazModel(db, vid);
        const translations = translated.model.translations;
        const keys = visibleText(current);
        if (keys.length !== translated.total || keys.some(k => !Object.hasOwn(translations, k))) {
          throw Object.assign(new Error('报价名称已更改，翻译未写入，请重新翻译'), { status: 409 });
        }
        // loadJazModel normalizes historical prices/cycles for display. Never persist
        // that derived document as a side effect of the translation action.
        const cache = { ...(current.translations || {}), ...translations };
        db.prepare("UPDATE QuoteParams SET jaz_json = json_set(jaz_json, '$.translations', json(?)) WHERE version_id = ?")
          .run(JSON.stringify(cache), vid);
      })();
      return res.json({ translated: translated.translated, total: translated.total });
    }

    // 用阿里云百炼（Bailian）OpenAI 兼容端点 + Qwen 文本模型做翻译。
    // API key 由 docker-compose 注入（BAOJIA_BAILIAN_API_KEY → 容器内 BAILIAN_API_KEY），
    // 与 paiji / peise 共用同一把 key 的 per-app 前缀惯例。
    // 注: PR #97 / #108 两次 sync 把这块退回成百度 API,但 ECS 从未配过 BAIDU 凭据,导致翻译静默失败。
    async function translate(text) {
      const apiKey = process.env.BAILIAN_API_KEY;
      if (!apiKey) throw new Error('BAILIAN_API_KEY 未配置');
      const baseUrl = (process.env.BAILIAN_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').replace(/\/$/, '');
      const model = process.env.BAILIAN_TEXT_MODEL || 'qwen-turbo';
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: '你是玩具/模具/包装制造业术语专业翻译。把中文短语译成简洁的英文物料名。只输出翻译结果，不要加引号、解释、前缀。' },
            { role: 'user', content: text },
          ],
          temperature: 0,
        }),
      });
      if (!resp.ok) {
        const body = await resp.text().catch(() => '');
        throw new Error(`Bailian ${resp.status}: ${body.slice(0, 200)}`);
      }
      const data = await resp.json();
      const out = data?.choices?.[0]?.message?.content?.trim();
      if (!out) throw new Error('Bailian returned empty translation');
      return out;
    }

    // 需要翻译的行：eng 为空，或「中文含 '/' 但 eng 丢了斜杠」——
    // 后者自愈 PR #160 之前翻译、整串发给 LLM 被合并掉斜杠的旧数据（eng 非空会被永久跳过）。
    // 含 '/' 的行在下方 per-row 逻辑会走拆分/逐段翻译/重拼，重译后即带回斜杠（幂等：下次不再命中）。
    const need = (src, eng = 'eng_name') =>
      `(${eng} IS NULL OR ${eng} = '' OR (${src} LIKE '%/%' AND ${eng} NOT LIKE '%/%'))`;
    const batches = [
      { table: 'MoldPart',       field: 'description', sql: `SELECT id, description FROM MoldPart       WHERE version_id=? AND ${need('description')} ORDER BY sort_order` },
      { table: 'HardwareItem',   field: 'name',        sql: `SELECT id, name        FROM HardwareItem   WHERE version_id=? AND ${need('name')} ORDER BY sort_order` },
      { table: 'PackagingItem',  field: 'name',        sql: `SELECT id, name        FROM PackagingItem  WHERE version_id=? AND ${need('name')} ORDER BY sort_order` },
      { table: 'PackagingItem',  field: 'remark',      engField: 'remark_eng', sql: `SELECT id, remark FROM PackagingItem WHERE version_id=? AND remark IS NOT NULL AND remark != '' AND ${need('remark', 'remark_eng')} ORDER BY sort_order` },
      { table: 'ElectronicItem', field: 'part_name',   sql: `SELECT id, part_name   FROM ElectronicItem WHERE version_id=? AND ${need('part_name')} ORDER BY sort_order` },
      { table: 'SewingDetail',   field: 'fabric_name', sql: `SELECT id, fabric_name FROM SewingDetail   WHERE version_id=? AND ${need('fabric_name')} ORDER BY sort_order` },
      { table: 'RawMaterial',    field: 'material_name', sql: `SELECT id, material_name FROM RawMaterial WHERE version_id=? AND ${need('material_name')} ORDER BY sort_order` },
      { table: 'RawMaterial',    field: 'spec',          engField: 'spec_eng', sql: `SELECT id, spec FROM RawMaterial WHERE version_id=? AND category='fabric' AND spec IS NOT NULL AND spec != '' AND ${need('spec', 'spec_eng')} ORDER BY sort_order` },
      { table: 'RotocastItem',   field: 'name',          sql: `SELECT id, name FROM RotocastItem WHERE version_id=? AND ${need('name')} ORDER BY sort_order` },
      { table: 'BodyAccessory',  field: 'description',   sql: `SELECT id, description FROM BodyAccessory WHERE version_id=? AND ${need('description')} ORDER BY sort_order` },
    ];

    // Fixed translation overrides (Chinese keyword → fixed English)
    const FIXED_TRANSLATIONS = {
      '杂费': 'Dennison',
      '外箱': 'Master Carton K3A',
      '平卡': 'Inner B33',
    };
    function fixedTranslate(text) {
      for (const [key, val] of Object.entries(FIXED_TRANSLATIONS)) {
        if (text.includes(key)) return val;
      }
      return null;
    }

    let total = 0;
    const cache = {}; // text → translated, avoid duplicate API calls
    for (const b of batches) {
      const rows = db.prepare(b.sql).all(vid);
      if (!rows.length) continue;
      const update = db.prepare(`UPDATE ${b.table} SET ${b.engField || 'eng_name'} = ? WHERE id = ?`);
      for (const row of rows) {
        const text = row[b.field];
        if (!text) continue;
        // Check fixed overrides first
        const fixed = fixedTranslate(text);
        if (fixed) {
          update.run(fixed, row.id);
          total++;
          continue;
        }
        // Skip if already English (no Chinese characters)
        if (!/[\u4e00-\u9fff]/.test(text)) {
          update.run(text, row.id);
          total++;
          continue;
        }
        try {
          if (cache[text] === undefined) {
            // Preserve "/" separators: split, translate each part, rejoin
            if (text.includes('/')) {
              const parts = text.split('/').map(s => s.trim());
              const translated = await Promise.all(parts.map(async p => {
                if (!p) return '';
                if (!/[一-鿿]/.test(p)) return p;
                if (cache[p] !== undefined) return cache[p];
                cache[p] = await translate(p);
                return cache[p];
              }));
              cache[text] = translated.join('/');
            } else {
              cache[text] = await translate(text);
            }
          }
          update.run(cache[text], row.id);
          total++;
        } catch (_) { /* skip on error */ }
      }
    }

    res.json({ translated: total });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

// POST /:id/translate-sewing (kept for backward compat)
router.post('/:id/translate-sewing', async (req, res) => {
  req.url = `/${req.params.id}/translate-all`;
  res.redirect(307, `/api/versions/${req.params.id}/translate-all`);
});

// ─── Merge / Unmerge sewing product segments ────────────────────────────────
router.post('/:id/merge-sewing', (req, res) => {
  const db = getDb();
  const versionId = req.params.id;
  const { product_names, group_name } = req.body;
  if (!Array.isArray(product_names) || product_names.length < 2) {
    return res.status(400).json({ error: 'Need at least 2 product_names to merge' });
  }
  const gn = group_name || product_names.join(' + ');
  const placeholders = product_names.map(() => '?').join(',');
  db.prepare(
    `UPDATE SewingDetail SET merge_group = ? WHERE version_id = ? AND (product_name IN (${placeholders}) OR sub_product IN (${placeholders}))`
  ).run(gn, versionId, ...product_names, ...product_names);
  res.json({ ok: true, merge_group: gn });
});

router.delete('/:id/merge-sewing', (req, res) => {
  const db = getDb();
  const versionId = req.params.id;
  const { merge_group } = req.body || {};
  if (merge_group) {
    db.prepare('UPDATE SewingDetail SET merge_group = NULL WHERE version_id = ? AND merge_group = ?').run(versionId, merge_group);
  } else {
    db.prepare('UPDATE SewingDetail SET merge_group = NULL WHERE version_id = ?').run(versionId);
  }
  res.json({ ok: true });
});

// GET merge groups for a version
router.get('/:id/merge-sewing', (req, res) => {
  const db = getDb();
  const rows = db.prepare(
    'SELECT DISTINCT merge_group, product_name, sub_product FROM SewingDetail WHERE version_id = ? AND merge_group IS NOT NULL ORDER BY merge_group'
  ).all(req.params.id);
  // Group by merge_group
  const groups = {};
  for (const r of rows) {
    const key = r.sub_product || r.product_name;
    if (!groups[r.merge_group]) groups[r.merge_group] = [];
    if (!groups[r.merge_group].includes(key)) groups[r.merge_group].push(key);
  }
  res.json(groups);
});

module.exports = router;
