'use strict';

const path = require('node:path');
const ExcelJS = require('exceljs');
const { calculateJazModel, validateJazModel, withJazCustomerPricing } = require('./jaz-model');
const { findJazMachineBasis } = require('./jaz-machine-basis');
const { usesCostConversion, costUsd } = require('./jaz-currency');
const { decorationOperationCount } = require('./jaz-decoration');
const { laborTemplateRow, fabricMetadata, electronicDisplayRows, preserveTemplateNormalFont } = require('./jaz-template-format');

const { checkPackagingArea } = require('./jaz-packaging-format');
const { applyJazBilingual } = require('./jaz-bilingual-format');

const TEMPLATE = path.join(__dirname, '../templates/JAZ-PCE-template.xlsx');
const BLOCKS = {
  plastic: { start: 10, end: 35, total: 36, summary: 121 },
  decoration: { start: 39, end: 47, total: 48, summary: 122 },
  purchased: { start: 51, end: 57, total: 58, summary: 123 },
  electronic: { start: 61, end: 67, total: 68, summary: 124 },
  fabric: { start: 71, end: 77, total: 78, summary: 125 },
  packaging: { start: 82, end: 90, total: 91, summary: 126 },
  transport: { start: 94, end: 99, total: 100, summary: 127 },
};
const PARAM = "'报价参数'!";
const blank = value => value === undefined || value === null || value === '';

function inputError(message) {
  return Object.assign(new Error(message), { status: 400, code: 'JAZ_INPUT' });
}
function number(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw inputError(`${label}不是有效数字`);
  return value;
}
function text(sheet, address, value) {
  if (!blank(value) && !['string', 'number', 'boolean'].includes(typeof value)) throw inputError(`${address}须为文本或数字`);
  sheet.getCell(address).value = blank(value) ? null : String(value);
}
function numeric(sheet, address, value) {
  sheet.getCell(address).value = blank(value) ? null : number(value, address);
}
function formula(sheet, address, expression, result) {
  sheet.getCell(address).value = { formula: expression, result: number(result, address) };
}
function agrees(actual, expected, label) {
  if (Math.abs(actual - expected) > 1e-8 * Math.max(1, Math.abs(expected))) {
    throw inputError(`${label}与报价明细不一致`);
  }
}
function clearRange(sheet, start, end, first = 1, last = 17) {
  for (let row = start; row <= end; row++) {
    for (let col = first; col <= last; col++) sheet.getCell(row, col).value = null;
  }
}
function quotationDate(value) {
  if (blank(value)) return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const source = String(value).trim();
  const date = /^\d{8}$/.test(source)
    ? `${source.slice(0, 4)}-${source.slice(4, 6)}-${source.slice(6, 8)}` : source;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw inputError('报价日期须为YYYY-MM-DD');
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) throw inputError('报价日期无效');
  return parsed;
}

function removeParameterSheet(workbook, parameters) {
  // Build with the existing parameter model, then inline only its numeric
  // inputs and arithmetic. Keep customer-sheet references live so editing
  // weights, quantities, cycle times or markup in Excel still recalculates.
  const resolving = new Set();
  const reference = /(?<![A-Za-z0-9_])(?:(?:'([^']+)'|([A-Za-z_][A-Za-z0-9_]*))!)?(\$?[A-Z]{1,3}\$?[1-9][0-9]*)(?![A-Za-z0-9_])/g;
  function expand(expression, owner) {
    return expression.replace(reference, (match, quoted, plain, address) => {
      if ((quoted || plain || owner) !== parameters.name) return match;
      return `(${resolve(address.replace(/\$/g, ''))})`;
    });
  }
  function resolve(address) {
    if (resolving.has(address)) throw inputError('报价参数公式存在循环引用');
    const cell = parameters.getCell(address);
    if (!cell.formula) return String(number(cell.value, `报价参数!${address}`));
    resolving.add(address);
    try { return expand(cell.formula, parameters.name); }
    finally { resolving.delete(address); }
  }
  for (const sheet of workbook.worksheets) {
    if (sheet.id === parameters.id) continue;
    sheet.eachRow(row => row.eachCell(cell => {
      if (cell.formula) cell.value = { formula: expand(cell.formula, sheet.name), result: cell.result };
    }));
  }
  workbook.removeWorksheet(parameters.id);
}

async function buildJazWorkbook(model, options = {}) {
  model = withJazCustomerPricing(model, { preserveElectronicBasis: options.preserveElectronicBasis });
  validateJazModel(model, { complete: true });
  const calculated = calculateJazModel(model);
  if (calculated.is_draft) throw inputError('空白JAZ草稿不能导出报价单');
  const pricing = calculated.pricing || model.pricing;
  const header = calculated.header || model.header || {};
  const customerItemNo = header.customer_item_no?.trim() || header.item_no;
  const fx = number(pricing.fx_hkd_per_usd, '港币兑美元汇率');
  const blocks = calculated.blocks;
  for (const [key, block] of Object.entries(BLOCKS)) {
    if (blocks[key].rows.length > block.end - block.start + 1) {
      throw inputError(`JAZ模板${key}最多容纳${block.end - block.start + 1}行，请拆分报价后导出`);
    }
  }
  const labor = blocks.labor.rows.filter(row => row.derived !== 'injection' && !row.excluded_from_quote);
  if (blocks.labor.rows.filter(row => row.derived === 'injection').length > 1) throw inputError('注塑人工派生行重复');
  if (labor.length > 14) throw inputError('JAZ模板人工明细最多容纳14行，请拆分报价后导出');
  const toolPlan = blocks.plastic.rows.filter(row => !blank(row.mold_no));
  if (toolPlan.length > 25) throw inputError('JAZ模具计划最多容纳25行，请拆分报价后导出');

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(options.templatePath || TEMPLATE);
  const pce = workbook.getWorksheet('PCE');
  const vqf = workbook.getWorksheet('VQF(CN)');
  const tools = workbook.getWorksheet('tool plan');
  const parameters = workbook.getWorksheet('报价参数') || workbook.getWorksheet('Sheet3');
  if (!pce || !vqf || !tools || !parameters) throw inputError('JAZ模板缺少VQF、PCE、模具计划或报价参数页');
  checkPackagingArea(pce); // Check before clearRange erases the template data.
  parameters.name = '报价参数';
  // ExcelJS reads this template rule as containsText/notContainsBlanks, then
  // serializes the latter as an invalid operator. Keep its exact formula/style
  // using the standard expression rule so Excel need not repair the worksheet.
  for (const formatting of pce.conditionalFormattings || []) {
    if (formatting.ref !== 'A9:Q9') continue;
    for (const rule of formatting.rules || []) {
      if (rule.type === 'containsText' && rule.operator === 'notContainsBlanks'
          && rule.formulae?.length) {
        rule.type = 'expression';
        delete rule.operator;
      }
    }
  }
  // This is a dedicated blank parameter sheet, never a business source sheet.
  parameters.eachRow(row => row.eachCell(cell => { cell.value = null; }));

  const inputs = [
    ['报价口径', pricing.mode === 'template' ? 'JAZ样板公式' : '报价明细口径'],
    ['港币 / 美元', fx],
    ['人民币 / 港币', pricing.fx_rmb_per_hkd],
    ['注塑人工系数', pricing.injection_factor],
    ['主体加价倍率', pricing.main_multiplier],
    ['特殊电子加价倍率', pricing.electronic_multiplier],
    ['找数', pricing.divisor],
    ['附加费用 HKD', pricing.surcharge_hkd],
    ['独立模具摊费 USD', pricing.mold_amortization_usd],
    ['样板加价比例', pricing.template_markup_pct],
  ];
  inputs.forEach(([label, value], index) => {
    text(parameters, `A${index + 1}`, label);
    parameters.getCell(index + 1, 2).value = blank(value) ? null : value;
  });
  if (model.tooling) {
    const tooling = model.tooling;
    const fields = [
      ['客户报价模费 USD', 'quoted_tooling_usd'], ['原表计算模费 HKD', 'computed_tooling_hkd'],
      ['原表参考模费 USD', 'reference_tooling_usd'], ['参考模费港币 / 美元', 'tooling_fx_hkd_per_usd'],
      ['客户补贴 USD', 'customer_subsidy_usd'], ['补贴港币 / 美元', 'subsidy_fx_hkd_per_usd'],
      ['分摊数量', 'amortization_units'], ['分摊港币 / 美元', 'amortization_fx_hkd_per_usd'],
    ];
    text(parameters, 'O1', '模具摊费来源'); text(parameters, 'P1', '原表金额 / 参数');
    fields.forEach(([label, key], index) => {
      text(parameters, `O${index + 2}`, label); numeric(parameters, `P${index + 2}`, tooling[key]);
    });
    formula(parameters, 'B9', '(P3-P6*P7)/P8/P9', pricing.mold_amortization_usd);
    parameters.getColumn('O').width = 29; parameters.getColumn('P').width = 24;
  }
  text(parameters, 'O12', '机台参考基数'); text(parameters, 'P12', '2024.03.18（C列常用价）');
  const templateHourly = pricing.machine_cost_basis === 'template_hourly';
  const laborDivisor = usesCostConversion(pricing, 'labor') ? '/0.98/7.8' : `/${PARAM}$B$2`;
  text(parameters, 'O13', '机工金额口径'); text(parameters, 'P13', templateHourly ? 'JAZ样板：小时费率×周期秒÷3600÷模数' : '保留原报价明细机工，未按参考时费重算');
  parameters.getCell('P13').alignment = { wrapText: true, vertical: 'middle' };
  parameters.getRow(13).height = 42;
  ['注塑明细', '原机工 HKD/件', '损耗系数', '净重 g', '材料 HKD/g'].forEach((label, index) => text(parameters, `${String.fromCharCode(68 + index)}1`, label));
  ['费用明细', '原单价 HKD', '加价分组', '用量'].forEach((label, index) => text(parameters, `${String.fromCharCode(74 + index)}1`, label));
  let sourceRow = 2;
  const specialCells = [], summaryCells = [];
  const quotedUnitUsd = (item, key) => item.nominated_electronic_applied ? item.nominated_unit_rmb / item.nominated_fx_rmb_per_usd : costUsd(item.unit_price_hkd, pricing, key);
  const unitFormula = (item, label, key) => {
    const row = sourceRow++;
    text(parameters, `J${row}`, label);
    numeric(parameters, `K${row}`, item.unit_price_hkd);
    text(parameters, `L${row}`, item.pricing_group || 'main');
    if (item.nominated_electronic_applied) return `(${item.nominated_unit_rmb})/${item.nominated_fx_rmb_per_usd}`;
    return usesCostConversion(pricing, key) ? `${PARAM}K${row}/0.98/7.8` : `${PARAM}K${row}/${PARAM}$B$2`;
  };

  for (const [key, block] of Object.entries(BLOCKS)) {
    // Electronic rows 65–67 contain fixed specification labels, not fee rows.
    clearRange(pce, block.start, key === 'electronic' ? 64 : block.end);
    let rows = blocks[key].rows;
    if (key === 'decoration' && (model.decoration_operations || blocks.decoration.total_hkd > 0)) {
      const count = decorationOperationCount(model.decoration_operations);
      if (count == null) throw inputError(`货号 ${header.item_no} 未读取到完整喷油次数，请在喷油区补齐夹、印、抹油、边、散枪次数后导出`);
      if (!count && blocks.decoration.total_hkd > 0) throw inputError('喷油费用非零时，喷油总次数须大于0');
      // Oil and labour are already included in this block. Present their total
      // once, converting the raw HKD total by /0.98/7.8 before allocating it.
      rows = rows.length ? [{ description: 'Example: Plate:', quantity: count, unit_price_hkd: count ? blocks.decoration.total_hkd / count : 0, amount_usd: blocks.decoration.total_usd }] : [];
    }
    if (key === 'electronic') rows = electronicDisplayRows(rows);
    if (key === 'transport') rows = rows.length ? [{ description: 'Yan Tian FCL', quantity: 1,
      unit_price_hkd: blocks.transport.total_hkd, amount_usd: blocks.transport.total_usd }] : [];
    rows.forEach((item, index) => {
      const row = item.export_row || block.start + index;
      if (key === 'plastic') {
        const source = index + 2;
        const machineBasis = findJazMachineBasis(item.machine_type);
        text(parameters, `D${source}`, item.description);
        numeric(parameters, `E${source}`, item.machine_hkd);
        numeric(parameters, `F${source}`, item.loss_factor);
        numeric(parameters, `G${source}`, item.weight_g);
        numeric(parameters, `H${source}`, item.material_hkd_per_g);
        const fields = { A: blank(item.part_no) ? `T${String(index + 1).padStart(2, '0')}` : item.part_no, B: item.description, C: null,
          D: machineBasis?.label || item.machine_type, E: item.method || 'INJ', K: item.material };
        for (const [col, value] of Object.entries(fields)) text(pce, `${col}${row}`, value);
        for (const [col, value] of Object.entries({ F: item.sets_per_toy, G: item.cavity_count,
          H: item.cycle_time_sec, I: machineBasis?.rate_usd_per_hour ?? item.machine_hourly_usd })) numeric(pce, `${col}${row}`, value);
        if (pricing.cycle_time_basis === 'target_qty_22h_105') formula(pce, `H${row}`, `60*60*22/${item.target_qty}*1.05`, item.cycle_time_sec);
        formula(pce, `J${row}`, templateHourly ? `I${row}*H${row}/3600/F${row}` : `P${row}*${PARAM}E${source}*${PARAM}$B$4${laborDivisor}`, item.machine_usd);
        formula(pce, `L${row}`, `${PARAM}G${source}*${PARAM}F${source}`, item.weight_g * item.loss_factor);
        numeric(pce, `M${row}`, item.material_usd_per_kg);
        formula(pce, `N${row}`, `M${row}/2.2`, item.material_usd_per_kg / 2.2);
        formula(pce, `O${row}`, `M${row}*L${row}/1000`, item.weight_g * item.loss_factor * item.material_usd_per_kg / 1000);
        numeric(pce, `P${row}`, item.quantity);
        formula(pce, `Q${row}`, `O${row}*P${row}`, item.amount_usd);
      } else if (key === 'fabric') {
        if (row !== 77) text(pce, `A${row}`, item.description);
        const unitCol = row === 77 ? 'O' : 'N';
        if (row === 77) text(pce, 'C77', fabricMetadata(item));
        else {
          text(pce, `D${row}`, item.width); text(pce, `E${row}`, item.fabric_type);
          text(pce, `I${row}`, item.color); text(pce, `J${row}`, item.moq); numeric(pce, `K${row}`, item.quantity);
        }
        formula(pce, `${unitCol}${row}`, unitFormula(item, `${key}: ${item.description}`, key), quotedUnitUsd(item, key));
        const quantity = row === 77 ? `${PARAM}M${sourceRow - 1}` : `K${row}`;
        if (row === 77) numeric(parameters, `M${sourceRow - 1}`, item.quantity);
        formula(pce, `Q${row}`, `${quantity}*${unitCol}${row}`, item.amount_usd);
      } else {
        text(pce, key === 'electronic' && row === 63 ? 'C63' : `A${row}`, item.description);
        text(pce, `L${row}`, item.material || item.method);
        numeric(pce, `M${row}`, item.quantity);
        if (key === 'decoration') {
          if (item.quantity > 0) {
            formula(pce, `N${row}`, `${blocks.decoration.total_hkd}/0.98/7.8/M${row}`, item.amount_usd / item.quantity);
            pce.getCell(`M${row}`).dataValidation = { type: 'whole', operator: 'greaterThan', formulae: [0], allowBlank: false, showErrorMessage: true, errorTitle: '喷油总次数', error: '喷油总次数须大于0' };
          } else numeric(pce, `N${row}`, 0);
        } else if (item.source_items) {
          const terms = item.source_items.map(source => `${source.quantity}*(${unitFormula(source, `${key}: ${source.description}`, key)})`);
          formula(pce, `N${row}`, terms.length === 1 ? terms[0] : `SUM(${terms.join(',')})`, item.amount_usd);
        } else formula(pce, `N${row}`, unitFormula(item, `${key}: ${item.description}`, key), quotedUnitUsd(item, key));
        formula(pce, `Q${row}`, `M${row}*N${row}`, item.amount_usd);
        if (key === 'electronic' && item.pricing_group === 'special') {
          specialCells.push(`PCE!Q${row}`);
          // Keep the already marked portion linked to the editable PCE row.
          const items = item.source_items || [item];
          const summaries = items.filter(part => part.pcba_summary_applied);
          if (summaries.length === items.length) summaryCells.push(`PCE!Q${row}`);
          else if (summaries.length) {
            const terms = summaries.map(part => `${part.pcba_summary_hkd}/0.98/7.8`);
            summaryCells.push(`PCE!M${row}*(${terms.join('+')})`);
          }
        }
      }
    });
    formula(pce, `Q${block.total}`, `SUM(Q${block.start}:Q${block.end})`, blocks[key].total_usd);
    formula(pce, `Q${block.summary}`, `Q${block.total}`, blocks[key].total_usd);
  }
  for (const [cell, label] of Object.entries({ A47: 'Other (Please Specify)', A63: 'Other (Please Specify)', A77: 'Other (Please Specify)', A99: 'Other (Please Specify)', A65: 'Battery Spec', A66: 'Speaker Spec', A67: 'IC Spec',
    G65: 'Battery Type', G66: 'Speaker Type', E67: 'IC Body', I67: 'Seconds' })) text(pce, cell, label);
  text(pce, 'A39', 'Example: Plate:');
  text(pce, 'A40', 'Book:');
  text(pce, 'A94', 'Yan Tian FCL');

  // Retain every fixed operation label and its original merge/style.
  clearRange(pce, 103, 118, 17, 17);
  formula(pce, 'J36', 'SUM(J10:J35)', calculated.totals.machine_usd);
  formula(pce, 'Q104', 'J36', calculated.totals.machine_usd);
  const laborGroups = new Map();
  labor.forEach(item => {
    const row = laborTemplateRow(item.description), source = sourceRow++;
    const group = laborGroups.get(row) || { terms: [], usd: 0, descriptions: [] };
    text(parameters, `J${source}`, `labor: ${item.description}`);
    numeric(parameters, `K${source}`, item.unit_price_hkd);
    numeric(parameters, `M${source}`, item.quantity);
    group.terms.push(`${PARAM}K${source}*${PARAM}M${source}${laborDivisor}`);
    group.usd += item.amount_usd;
    group.descriptions.push(item.description);
    laborGroups.set(row, group);
  });
  for (const [row, group] of laborGroups) {
    formula(pce, `Q${row}`, group.terms.length === 1 ? group.terms[0] : `SUM(${group.terms.join(',')})`, group.usd);
    if (row === 118) text(pce, 'C118', group.descriptions.join(' / '));
  }
  agrees(labor.reduce((sum, row) => sum + row.amount_usd, 0) + calculated.totals.machine_usd,
    blocks.labor.total_usd, '人工小计');
  formula(pce, 'Q119', 'SUM(Q103:Q118)', blocks.labor.total_usd);
  formula(pce, 'Q128', 'Q119', blocks.labor.total_usd);
  formula(pce, 'Q129', 'SUM(Q121:Q128)', calculated.totals.raw_usd);

  text(parameters, 'A12', '原始成本 USD'); formula(parameters, 'B12', 'PCE!Q129', calculated.totals.raw_usd);
  const specialFormula = specialCells.length > 1 ? `SUM(${specialCells.join(',')})` : (specialCells[0] || '0');
  text(parameters, 'A13', '特殊电子成本 USD'); formula(parameters, 'B13', specialFormula, calculated.totals.special_usd);
  text(parameters, 'A14', '主体成本 USD'); formula(parameters, 'B14', 'B12-B13', calculated.totals.main_hkd / fx);
  text(parameters, 'A19', '最终报价 USD');
  if (pricing.mode === 'template') {
    text(pce, 'A131', 'Scrap and Profit Markup');
    text(pce, 'N131', 'Percentage');
    if (templateHourly) numeric(pce, 'O131', pricing.template_markup_pct);
    else formula(pce, 'O131', `${PARAM}B10`, pricing.template_markup_pct);
    formula(pce, 'Q131', '(Q129-Q123)*(1+O131)+Q123', calculated.totals.final_usd);
    formula(parameters, 'B19', 'PCE!Q131', calculated.totals.final_usd);
  } else {
    text(parameters, 'A15', '主体及附加费用 HKD'); formula(parameters, 'B15', 'B14*B2+B8', calculated.totals.main_hkd + pricing.surcharge_hkd);
    const summaryPcba = blocks.electronic.rows.filter(item => item.pcba_summary_applied);
    const summaryPcbaUsd = summaryPcba.reduce((sum, item) => sum + item.amount_usd, 0);
    text(parameters, 'A20', '已含源电子加价的PCBA USD');
    formula(parameters, 'B20', summaryCells.join('+') || '0', summaryPcbaUsd);
    const markedHkd = (calculated.totals.main_hkd + pricing.surcharge_hkd) * pricing.main_multiplier
      + (calculated.totals.special_usd - summaryPcbaUsd) * fx * pricing.electronic_multiplier + summaryPcbaUsd * fx;
    text(parameters, 'A16', '分别加价后 HKD'); formula(parameters, 'B16', 'B15*B5+(B13-B20)*B2*B6+B20*B2', markedHkd);
    text(parameters, 'A17', '折算报价 USD'); formula(parameters, 'B17', 'B16/B7/B2', markedHkd / pricing.divisor / fx);
    text(parameters, 'A18', '独立模具摊费 USD'); formula(parameters, 'B18', 'B9', pricing.mold_amortization_usd);
    text(pce, 'A131', 'Piece Price from Quotation Detail');
    pce.getCell('N131').value = null;
    pce.getCell('O131').value = null;
    formula(parameters, 'B19', 'B17+B18', calculated.totals.final_usd);
    formula(pce, 'Q131', `${PARAM}B19`, calculated.totals.final_usd);
  }
  parameters.getColumn(1).width = 30; parameters.getColumn(2).width = 24;
  for (const col of ['D', 'J']) parameters.getColumn(col).width = 34;
  for (const col of ['E', 'F', 'G', 'H', 'K', 'L', 'M']) parameters.getColumn(col).width = 19;
  parameters.getCell('B10').numFmt = '0.00%';
  parameters.views = [{ state: 'frozen', ySplit: 1 }];

  const pceMeta = { C5: 'product_description', C6: 'item_no', G5: 'product_type', G7: 'packaging_method',
    K5: 'vendor_name', K6: 'vendor_location', K7: 'certificates', O5: 'main_customers', O6: 'main_market' };
  for (const [cell, field] of Object.entries(pceMeta)) text(pce, cell, header[field]);
  text(pce, 'C6', customerItemNo);
  const electronics = Object.prototype.hasOwnProperty.call(header, 'has_electronics')
    ? (header.has_electronics == null ? null : (header.has_electronics ? 'Yes' : 'No'))
    : (blocks.electronic.rows.length ? 'Yes' : null);
  text(pce, 'G6', electronics);
  numeric(pce, 'O7', header.total_workers);
  const vqMeta = { B7: 'product_description', B11: 'item_no', B13: 'product_type', B17: 'main_materials',
    B20: 'packaging_method', B23: 'vendor_name', B25: 'vendor_location', B27: 'certificates',
    B32: 'main_customers', B34: 'main_market', B38: 'product_dimensions', B40: 'case_pack',
    B44: 'carton_dimensions', F48: 'shipping_port', E27: 'materials_lead_time', E29: 'production_lead_time',
    B54: 'prepared_by', B56: 'email' };
  for (const [cell, field] of Object.entries(vqMeta)) text(vqf, cell, header[field]);
  text(vqf, 'B11', customerItemNo);
  text(vqf, 'B15', electronics);
  if (blank(header.main_materials)) text(vqf, 'B17', [...new Set(blocks.plastic.rows.map(row => row.material).filter(Boolean))].join(' / '));
  numeric(vqf, 'B40', header.case_pack);
  if (blank(header.carton_dimensions) && Array.isArray(header.master_carton_dimensions_in)
      && header.master_carton_dimensions_in.length === 3
      && header.master_carton_dimensions_in.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
    text(vqf, 'B44', `${header.master_carton_dimensions_in.join(' × ')} in`);
  }
  numeric(vqf, 'E25', header.moq);
  numeric(vqf, 'E38', model.tooling?.quoted_tooling_usd);
  numeric(vqf, 'E48', header.lcl_price_usd ?? header.lcl_unit_price_usd);
  if (templateHourly) {
    // The supplied form links E50 to E48; both prices follow the PCE result.
    formula(vqf, 'E48', 'PCE!Q131', calculated.totals.final_usd);
    formula(vqf, 'E50', 'E48', calculated.totals.final_usd);
  } else formula(vqf, 'E50', 'PCE!Q131', calculated.totals.final_usd);
  vqf.getCell('B57').value = quotationDate(header.quote_date);
  if (templateHourly) {
    const date = vqf.getCell('B57').value;
    if (date) formula(vqf, 'E57', 'B57', date.getTime() / 86400000 + 25569);
    else vqf.getCell('E57').value = null;
  }
  // Only explicit contact fields are populated; no imported signatures or stamps.
  for (const cell of ['D52', 'F52']) vqf.getCell(cell).value = null;

  clearRange(tools, 5, 29, 1, 11);
  text(tools, 'E2', header.product_description);
  toolPlan.forEach((item, index) => {
    const values = [index + 1, item.mold_no, item.description, item.description_cn,
      item.cavity_count, item.sets_per_toy, item.mold_material,
      item.slides, item.gate, null, item.tooling_remarks || item.machine_type];
    values.forEach((value, col) => { text(tools, tools.getCell(index + 5, col + 1).address, value); });
  });
  applyJazBilingual(workbook, model, calculated, toolPlan);
  removeParameterSheet(workbook, parameters);
  workbook.calcProperties = { fullCalcOnLoad: true, forceFullCalc: true };
  Object.defineProperty(workbook, 'jazCalculation', { value: calculated });
  return workbook;
}

async function exportJazVersion(versionOrModel, options = {}) {
  let model = versionOrModel && typeof versionOrModel === 'object' ? versionOrModel : options.model;
  if (!model && typeof options.loadModel === 'function') model = await options.loadModel(versionOrModel);
  if (!model) throw inputError('导出JAZ需要版本模型或显式loadModel函数');
  const workbook = await buildJazWorkbook(model, options);
  return preserveTemplateNormalFont(Buffer.from(await workbook.xlsx.writeBuffer()), options.templatePath || TEMPLATE);
}

module.exports = { buildJazWorkbook, exportJazVersion };
