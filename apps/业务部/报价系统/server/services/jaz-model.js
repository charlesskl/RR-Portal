'use strict';

// JAZ is an independent quote format. Prices in this model are unmarked HKD
// costs; neither the SPIN parser nor the legacy calculator is used here.
const JAZ_BLOCKS = Object.freeze(['plastic', 'decoration', 'purchased', 'electronic', 'fabric', 'packaging', 'transport', 'labor']);
const PRICE_FIELDS = ['fx_hkd_per_usd', 'fx_rmb_per_hkd', 'injection_factor', 'main_multiplier', 'electronic_multiplier', 'divisor', 'surcharge_hkd', 'mold_amortization_usd', 'template_markup_pct'];
const ROW_NUMBERS = ['nominated_unit_rmb', 'nominated_fx_rmb_per_usd', 'pcba_summary_hkd', 'quantity', 'unit_price_hkd', 'weight_g', 'loss_factor', 'material_hkd_per_g', 'material_usd_per_kg', 'machine_hkd', 'cavity_count', 'sets_per_toy', 'target_qty', 'cycle_time_sec', 'mold_cost_rmb', 'machine_hourly_usd'];
const { findJazMachineBasis } = require('./jaz-machine-basis');
const { OPERATION_KEYS } = require('./jaz-decoration');
const { costUsd } = require('./jaz-currency');
const { sourcePcba, applyPcbaSummary } = require('./jaz-pcba');
const { nominatedElectronic, applyNominatedElectronics } = require('./jaz-nominated-electronic');
const { isProductionFixture } = require('./jaz-labor');
const { materialRate, applyJazMaterialBasis } = require('./jaz-material-basis');

// Source-file reconciliation keeps its original arithmetic. Persisted and
// exported customer quotations apply the agreed HKD cost conversions.
function withJazDecorationConversion(input) {
  const model = validateJazModel(input);
  model.pricing.decoration_conversion = 'divide_098_78';
  return model;
}

function withJazCustomerPricing(input, { preserveElectronicBasis = false } = {}) {
  const model = withJazDecorationConversion(input);
  model.pricing.material_conversion = 'divide_098_78';
  model.pricing.service_conversion = 'divide_098_78';
  model.pricing.labor_cost_basis = 'exclude_production_fixture';
  applyTargetCycles(applyJazMaterialBasis(model));
  // Final versions retain the electronic rules stored when they were confirmed.
  return preserveElectronicBasis ? model : applyNominatedElectronics(applyPcbaSummary(model));
}

function targetCycleSeconds(targetQty) {
  return typeof targetQty === 'number' && Number.isFinite(targetQty) && targetQty > 0 ? 60 * 60 * 22 / targetQty * 1.05 : null;
}
function applyTargetCycles(model) {
  model.pricing.cycle_time_basis = 'target_qty_22h_105';
  for (const row of model.blocks.plastic) row.cycle_time_sec = targetCycleSeconds(row.target_qty);
  return model;
}

// Keep source reconciliation in detail mode; apply the agreed customer form
// formulas only after the original workbook has passed that reconciliation.
function withJazTemplateFormulas(input) {
  const model = validateJazModel(input);
  model.pricing.mode = 'template';
  model.pricing.machine_cost_basis = 'template_hourly';
  model.pricing.template_markup_pct = 0.15;
  model.pricing.material_weight_basis = 'with_loss';
  model.pricing.decoration_conversion = 'divide_098_78';
  for (const row of model.blocks.plastic) {
    if (row.source?.source_loss_factor != null) row.loss_factor = row.source.source_loss_factor;
  }
  model.source ||= {};
  model.source.calculation_policy = 'jaz-pce-template-v1';
  model.source.notes = [...(model.source.notes || []).filter(note => !/JAZ原样板公式/.test(note)), '报客表按JAZ原样板公式计算，保留料损耗重量；原明细加价、找数、附加税及摊模费不另计入最终价。'];
  return withJazCustomerPricing(model);
}

function templateMachineRate(row) {
  return findJazMachineBasis(row.machine_type)?.rate_usd_per_hour ?? row.machine_hourly_usd;
}

function invalid(message) {
  const error = new Error(`JAZ: ${message}`);
  error.code = 'JAZ_MODEL_INVALID';
  error.status = 400;
  return error;
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function checkJson(value, path = 'model', seen = new Set()) {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid(`${path} 必须为有限数字`);
    return;
  }
  if (typeof value !== 'object' || (!Array.isArray(value) && !object(value))) throw invalid(`${path} 不是有效JSON值`);
  if (seen.has(value)) throw invalid(`${path} 不可循环引用`);
  seen.add(value);
  for (const [key, child] of Object.entries(value)) checkJson(child, `${path}.${key}`, seen);
  seen.delete(value);
}

function number(value, path, required = false, positive = false) {
  if (value == null && !required) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (positive && value === 0)) {
    throw invalid(`${path} 必须为${positive ? '正' : '非负'}有限数字`);
  }
}

function createJazModel(header = {}) {
  return {
    schema_version: 1,
    header: { ...header },
    pricing: {
      mode: 'detail', fx_hkd_per_usd: 7.8, fx_rmb_per_hkd: 0.84,
      injection_factor: 1, main_multiplier: 1.164, electronic_multiplier: 1.08,
      divisor: 0.98, surcharge_hkd: 0, mold_amortization_usd: 0, template_markup_pct: 0.15,
    },
    blocks: Object.fromEntries(JAZ_BLOCKS.map(key => [key, []])),
  };
}

function validateJazModel(input, { complete = false } = {}) {
  if (!object(input)) throw invalid('model 必须为JSON对象');
  checkJson(input);
  if (input.schema_version !== 1) throw invalid('不支持的 schema_version');
  for (const key of ['header', 'pricing', 'blocks']) if (input[key] != null && !object(input[key])) throw invalid(`${key} 必须为对象`);
  const model = JSON.parse(JSON.stringify(input));
  model.header ||= {};
  model.pricing ||= {};
  model.blocks ||= {};
  const { header, pricing, blocks } = model;
  if (model.decoration_operations != null) {
    if (!object(model.decoration_operations)) throw invalid('decoration_operations 必须为对象');
    for (const key of OPERATION_KEYS) {
      const value = model.decoration_operations[key];
      if (value != null && (!Number.isSafeInteger(value) || value < 0)) throw invalid(`decoration_operations.${key} 必须为非负整数`);
    }
  }
  for (const key of Object.keys(blocks)) if (!JAZ_BLOCKS.includes(key)) throw invalid(`不支持的成本分组 ${key}；混装须另建明确模型`);
  for (const [key, value] of Object.entries(header)) {
    if (value != null && typeof value === 'object') {
      if (!['retail_box_dimensions_in', 'master_carton_dimensions_in'].includes(key) || !Array.isArray(value) || value.length !== 3) throw invalid(`header.${key} 必须为文本或数值字段`);
      value.forEach((v, index) => number(v, `header.${key}[${index}]`));
    }
    if (typeof value === 'number' && value < 0) throw invalid(`header.${key} 不可为负数`);
  }
  for (const key of ['item_no', 'customer_item_no', 'product_description', 'quote_date', 'quote_no', 'vendor', 'vendor_name', 'manufacturer', 'client', 'customer', 'customer_name', 'payment_terms', 'delivery_terms', 'country_of_origin', 'packaging_description', 'currency']) {
    if (header[key] != null && typeof header[key] !== 'string') throw invalid(`header.${key} 必须为文本`);
  }
  if (typeof header.customer_item_no === 'string') header.customer_item_no = header.customer_item_no.trim();
  for (const key of ['moq', 'case_pack']) number(header[key], `header.${key}`);
  for (const key of ['fcl_price_usd', 'lcl_price_usd']) number(header[key], `header.${key}`);
  if (header.has_electronics != null && typeof header.has_electronics !== 'boolean') throw invalid('header.has_electronics 必须为boolean或留空');
  if (header.lcl_same_as_fcl != null && typeof header.lcl_same_as_fcl !== 'boolean') throw invalid('header.lcl_same_as_fcl 必须为boolean');
  if (header.mixed === true || header.assortment === true) throw invalid('当前JAZ仅支持单品，尚不支持混装');
  if (pricing.mode != null && !['detail', 'template'].includes(pricing.mode)) throw invalid('pricing.mode 必须为 detail 或 template');
  if (pricing.decoration_conversion != null && pricing.decoration_conversion !== 'divide_098_78') throw invalid('喷油换算口径无效');
  if (pricing.material_conversion != null && pricing.material_conversion !== 'divide_098_78') throw invalid('物料换算口径无效');
  if (pricing.service_conversion != null && pricing.service_conversion !== 'divide_098_78') throw invalid('人工及运输换算口径无效');
  if (pricing.labor_cost_basis != null && pricing.labor_cost_basis !== 'exclude_production_fixture') throw invalid('人工费用口径无效');
  if (pricing.nominated_electronic_basis != null && pricing.nominated_electronic_basis !== 'original_rmb') throw invalid('客指定供应商电子件口径无效');
  if (pricing.pcba_cost_basis != null && pricing.pcba_cost_basis !== 'marked_summary') throw invalid('PCBA 汇总金额口径无效');
  if (pricing.material_price_basis != null && pricing.material_price_basis !== 'jaz_common_2024_c') throw invalid('材料料价口径无效');
  if (pricing.cycle_time_basis != null && pricing.cycle_time_basis !== 'target_qty_22h_105') throw invalid('周期计算口径无效');
  if (pricing.machine_cost_basis != null && !['source', 'template_hourly'].includes(pricing.machine_cost_basis)) throw invalid('机工计算口径无效');
  if (pricing.machine_cost_basis === 'template_hourly' && pricing.mode !== 'template') throw invalid('样板机工公式须使用样板报价口径');
  for (const key of PRICE_FIELDS) number(pricing[key], `pricing.${key}`, false, ['fx_hkd_per_usd', 'fx_rmb_per_hkd', 'divisor'].includes(key));
  if (model.tooling != null) {
    if (!object(model.tooling)) throw invalid('tooling 必须为对象');
    const fields = ['quoted_tooling_usd', 'computed_tooling_hkd', 'reference_tooling_usd', 'tooling_fx_hkd_per_usd', 'customer_subsidy_usd', 'subsidy_fx_hkd_per_usd', 'amortization_units', 'amortization_fx_hkd_per_usd'];
    for (const field of fields) number(model.tooling[field], `tooling.${field}`, false, /fx_hkd_per_usd|amortization_units/.test(field));
    if (complete && pricing.mode === 'detail') {
      const t = model.tooling;
      for (const field of ['computed_tooling_hkd', 'customer_subsidy_usd', 'subsidy_fx_hkd_per_usd', 'amortization_units', 'amortization_fx_hkd_per_usd']) number(t[field], `tooling.${field}`, true, /fx_hkd_per_usd|amortization_units/.test(field));
      const amort = (t.computed_tooling_hkd - t.customer_subsidy_usd * t.subsidy_fx_hkd_per_usd) / t.amortization_units / t.amortization_fx_hkd_per_usd;
      if (amort < 0 || Math.abs(amort - pricing.mold_amortization_usd) > 1e-7 * Math.max(1, Math.abs(amort))) throw invalid('tooling 分摊公式与 pricing.mold_amortization_usd 不一致');
    }
  }
  let rowCount = 0;
  for (const key of JAZ_BLOCKS) {
    if (blocks[key] == null) blocks[key] = [];
    if (!Array.isArray(blocks[key])) throw invalid(`blocks.${key} 必须为数组`);
    blocks[key].forEach((row, index) => {
      const path = `blocks.${key}[${index}]`;
      if (!object(row)) throw invalid(`${path} 必须为对象`);
      if (row.description != null && typeof row.description !== 'string') throw invalid(`${path}.description 必须为文本`);
      if (row.pcba_summary_hkd != null && (key !== 'electronic' || !sourcePcba(row) || row.quantity !== 1)) throw invalid('PCBA 汇总金额只能用于用量为 1 的源电子汇总行');
      if (row.material_price_source != null && !['common_basis', 'manual', 'source'].includes(row.material_price_source)) throw invalid(`${path}.material_price_source 无效`);
      if (row.derived != null) throw invalid(`${path} 不可保存派生机工行；由plastic自动汇总`);
      if (row.pricing_group != null && !['main', 'special'].includes(row.pricing_group)) throw invalid(`${path}.pricing_group 无效`);
      if (row.pricing_group === 'special' && key !== 'electronic') throw invalid(`${path} 仅电子分组允许单独加价`);
      for (const field of ROW_NUMBERS) number(row[field], `${path}.${field}`);
      if (complete) {
        if (!row.description?.trim()) throw invalid(`${path}.description 不能为空`);
        const nominated = key === 'electronic' && pricing.nominated_electronic_basis === 'original_rmb' && nominatedElectronic(row);
        if (nominated) {
          number(row.nominated_unit_rmb, `${path}.nominated_unit_rmb（客指定供应商原始人民币单价）`, true);
          number(row.nominated_fx_rmb_per_usd, `${path}.nominated_fx_rmb_per_usd（人民币兑美元）`, true, true);
        }
        const required = key === 'plastic' ? ['quantity', 'weight_g', 'loss_factor', ...(pricing.material_price_basis === 'jaz_common_2024_c' ? [] : ['material_hkd_per_g']), ...(pricing.machine_cost_basis === 'template_hourly' ? [] : ['machine_hkd'])] : nominated ? ['quantity'] : ['quantity', 'unit_price_hkd'];
        for (const field of required) number(row[field], `${path}.${field}`, true);
        if (key === 'plastic' && pricing.material_price_basis === 'jaz_common_2024_c') number(materialRate(row, pricing.fx_hkd_per_usd || 1, pricing.material_conversion === 'divide_098_78').usd_per_kg, `${path}.material_usd_per_kg`, true);
        if (key === 'plastic' && pricing.cycle_time_basis === 'target_qty_22h_105') number(row.target_qty, `${path}.target_qty（目标数）`, true, true);
        if (key === 'plastic' && pricing.machine_cost_basis === 'template_hourly') {
          number(templateMachineRate(row), `${path}.machine_hourly_usd（请确认机型或小时费率）`, true);
          number(pricing.cycle_time_basis === 'target_qty_22h_105' ? targetCycleSeconds(row.target_qty) : row.cycle_time_sec, `${path}.cycle_time_sec（周期秒）`, true);
          number(row.sets_per_toy, `${path}.sets_per_toy（模数）`, true, true);
        }
      }
      rowCount++;
    });
  }
  if (complete) {
    if (!header.item_no?.trim()) throw invalid('header.item_no 不能为空');
    if (!rowCount) throw invalid('至少需要一项费用后才能导出');
    if (!pricing.mode) throw invalid('请选择 pricing.mode');
    const fields = pricing.mode === 'template'
      ? ['fx_hkd_per_usd', 'injection_factor', 'template_markup_pct']
      : ['fx_hkd_per_usd', 'injection_factor', 'main_multiplier', 'electronic_multiplier', 'divisor', 'surcharge_hkd', 'mold_amortization_usd'];
    for (const field of fields) number(pricing[field], `pricing.${field}`, true, ['fx_hkd_per_usd', 'divisor'].includes(field));
  }
  return model;
}

function calculateJazModel(input) {
  let model = validateJazModel(input);
  const hasRows = JAZ_BLOCKS.some(key => model.blocks[key].length);
  if (hasRows) model = validateJazModel(model, { complete: true });
  const pricing = model.pricing;
  const fx = pricing.fx_hkd_per_usd || 1;
  const blocks = {};
  let machineRaw = 0, machineUsd = 0;
  for (const key of JAZ_BLOCKS) {
    const rows = model.blocks[key].map(row => {
      let amount;
      const extras = {};
      if (key === 'plastic') {
        const common = pricing.material_price_basis === 'jaz_common_2024_c';
        const rate = common ? materialRate(row, fx, pricing.material_conversion === 'divide_098_78').usd_per_kg : row.material_hkd_per_g * 1000 / fx;
        amount = common ? row.quantity * row.weight_g * row.loss_factor * rate / 1000 * fx : row.quantity * row.weight_g * row.loss_factor * row.material_hkd_per_g;
        extras.material_hkd = amount;
        extras.material_usd_per_kg = rate;
        const cycle = pricing.cycle_time_basis === 'target_qty_22h_105' ? targetCycleSeconds(row.target_qty) : row.cycle_time_sec;
        if (pricing.cycle_time_basis === 'target_qty_22h_105') extras.cycle_time_sec = cycle;
        const hourly = pricing.machine_cost_basis === 'template_hourly';
        extras.machine_hkd_raw = hourly
          ? templateMachineRate(row) * cycle / 3600 / row.sets_per_toy * fx
          : row.quantity * row.machine_hkd;
        extras.machine_hkd_adjusted = extras.machine_hkd_raw * (hourly ? 1 : pricing.injection_factor);
        extras.material_usd = amount / fx;
        extras.machine_usd = hourly ? extras.machine_hkd_adjusted / fx : costUsd(extras.machine_hkd_adjusted, pricing, 'labor');
        machineUsd += extras.machine_usd;
        machineRaw += extras.machine_hkd_raw;
      } else if (key === 'electronic' && pricing.nominated_electronic_basis === 'original_rmb' && nominatedElectronic(row)) {
        extras.nominated_electronic_applied = true;
        extras.nominated_unit_usd = row.nominated_unit_rmb / row.nominated_fx_rmb_per_usd;
        amount = row.quantity * (row.unit_price_hkd ?? extras.nominated_unit_usd * fx);
      } else if (key === 'electronic' && pricing.pcba_cost_basis === 'marked_summary' && row.pcba_summary_hkd != null) {
        amount = row.pcba_summary_hkd;
        extras.unit_price_hkd = amount;
        extras.pcba_summary_applied = true;
      } else amount = row.quantity * row.unit_price_hkd;
      if (!Number.isFinite(amount)) throw invalid(`blocks.${key} 金额溢出`);
      const usd = extras.nominated_electronic_applied ? row.quantity * extras.nominated_unit_usd : extras.pcba_summary_applied ? amount / 0.98 / 7.8 : costUsd(amount, pricing, key);
      const excluded = key === 'labor' && pricing.labor_cost_basis === 'exclude_production_fixture' && isProductionFixture(row.description);
      if (key === 'labor') {
        extras.excluded_from_quote = excluded;
        if (excluded) Object.assign(extras, { source_amount_hkd: amount, source_amount_usd: usd });
      }
      return { ...row, pricing_group: row.pricing_group || 'main', ...extras, amount_hkd: excluded ? 0 : amount, amount_usd: excluded ? 0 : usd };
    });
    blocks[key] = { rows, total_hkd: rows.reduce((sum, row) => sum + row.amount_hkd, 0), total_usd: 0 };
  }
  const machineHkd = hasRows ? machineRaw * (pricing.machine_cost_basis === 'template_hourly' ? 1 : pricing.injection_factor) : 0;
  if (model.blocks.plastic.length) {
    const row = { description: 'Injection machine / labour', quantity: 1, unit_price_hkd: machineHkd, pricing_group: 'main', derived: 'injection', amount_hkd: machineHkd, amount_usd: machineUsd };
    blocks.labor.rows.push(row);
    blocks.labor.total_hkd += machineHkd;
  }
  for (const block of Object.values(blocks)) block.total_usd = block.rows.reduce((sum, row) => sum + row.amount_usd, 0);
  const rawHkd = Object.values(blocks).reduce((sum, block) => sum + block.total_hkd, 0);
  const specialHkd = blocks.electronic.rows.filter(row => row.pricing_group === 'special').reduce((sum, row) => sum + row.amount_hkd, 0);
  const specialUsd = blocks.electronic.rows.filter(row => row.pricing_group === 'special').reduce((sum, row) => sum + row.amount_usd, 0);
  const summaryPcbaUsd = blocks.electronic.rows.filter(row => row.pcba_summary_applied).reduce((sum, row) => sum + row.amount_usd, 0);
  const rawUsd = Object.values(blocks).reduce((sum, block) => sum + block.total_usd, 0);
  const mainHkd = (rawUsd - specialUsd) * fx;
  let finalUsd = 0;
  let afterMarkupHkd = 0;
  let beforeAmortUsd = 0;
  if (hasRows && pricing.mode === 'detail') {
    afterMarkupHkd = (mainHkd + pricing.surcharge_hkd) * pricing.main_multiplier + (specialUsd - summaryPcbaUsd) * fx * pricing.electronic_multiplier + summaryPcbaUsd * fx;
    beforeAmortUsd = afterMarkupHkd / pricing.divisor / fx;
    finalUsd = beforeAmortUsd + pricing.mold_amortization_usd;
  } else if (hasRows) {
    finalUsd = (rawUsd - blocks.purchased.total_usd) * (1 + pricing.template_markup_pct) + blocks.purchased.total_usd;
    beforeAmortUsd = finalUsd;
    afterMarkupHkd = finalUsd * fx;
  }
  const totals = { raw_hkd: rawHkd, raw_usd: rawUsd, main_hkd: mainHkd, main_usd: mainHkd / fx, special_hkd: specialHkd, special_usd: specialUsd, machine_raw_hkd: machineRaw, machine_hkd: machineHkd, machine_usd: machineUsd, surcharge_hkd: hasRows ? (pricing.surcharge_hkd || 0) : 0, after_markup_hkd: afterMarkupHkd, before_amortization_usd: beforeAmortUsd, mold_amortization_usd: hasRows && pricing.mode === 'detail' ? pricing.mold_amortization_usd : 0, final_usd: finalUsd };
  if (Object.values(totals).some(value => !Number.isFinite(value))) throw invalid('合计金额溢出');
  return { schema_version: 1, header: model.header, pricing, blocks, totals, is_draft: !hasRows };
}

module.exports = { JAZ_BLOCKS, createJazModel, createEmptyJazModel: createJazModel, validateJazModel, calculateJazModel, withJazTemplateFormulas, withJazDecorationConversion, withJazCustomerPricing };
