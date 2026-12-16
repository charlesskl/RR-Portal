'use strict';

const ExcelJS = require('exceljs');
const { parseSemanticJaz, CORE, findSemanticFields } = require('./jaz-semantic-parser');
const { FIELDS, findHeaders, findSummaries, sourceView, cellValue } = require('./jaz-layout');
const { createJazModel, validateJazModel, calculateJazModel, withJazTemplateFormulas } = require('./jaz-model');
const { captureNominatedPrice } = require('./jaz-nominated-electronic');
const { readDecorationOperations, decorationOperationCount } = require('./jaz-decoration');

function fail(message) {
  const error = new Error(`JAZ导入: ${message}`);
  error.code = 'JAZ_IMPORT_INVALID';
  error.status = 400;
  return error;
}

// Only read values / cached formula results. Never evaluate spreadsheet text.
function value(cell) {
  const v = cell.value;
  if (v && typeof v === 'object') {
    if ('formula' in v || 'sharedFormula' in v) return v.result;
    if (v.richText) return v.richText.map(run => run.text).join('');
    if ('error' in v) return undefined;
    return v.text;
  }
  return v;
}

function text(cell) { return String(value(cell) ?? '').trim(); }
function number(ws, address, { optional = false } = {}) {
  const n = value(ws.getCell(address));
  if (optional && (n == null || n === '')) return null;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw fail(`${ws.name}!${ws.sourceAddress ? ws.sourceAddress(address) : address} 缺少非负数值或公式缓存，请在Excel中重新计算后保存`);
  return n;
}
function sourceFormula(ws, address) { return String(ws.getCell(address).value?.formula || ''); }
function formula(ws, address) {
  const raw = sourceFormula(ws, address).replace(/\$/g, '');
  // Recognise known formulas in a canonical layout without executing them.
  return ws.toCanonical ? raw.replace(/\b([A-Z]{1,3}[0-9]+)\b/g, ref => ws.toCanonical(ref)) : raw;
}
function close(actual, expected, label) {
  if (Math.abs(actual - expected) > 1e-7 * Math.max(1, Math.abs(expected))) throw fail(`${label} 无法对平；当前仅支持单品标准注塑明细，未自动更改源成本`);
}

function findMainSheets(workbook) {
  return workbook.worksheets.filter(ws => ws.state !== 'hidden' && ws.state !== 'veryHidden' && findHeaders(ws).length > 0);
}

async function parseLegacyJazWorkbook(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) throw fail('请提供XLSX文件buffer');
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer); } catch { throw fail('无法读取XLSX文件'); }
  const candidates = findMainSheets(workbook);
  let ws;
  if (options.sheetName) {
    ws = workbook.worksheets.find(sheet => sheet.name === options.sheetName && !['hidden', 'veryHidden'].includes(sheet.state));
    if (!ws) throw fail('指定页不是受支持的可见注塑主表');
  } else {
    if (candidates.length !== 1) throw fail(candidates.length ? `找到多个可见注塑主表，请指定sheetName：${candidates.map(sheet => sheet.name).join('、')}` : '未找到受支持的可见注塑主表（模号/名称/料型/料重/料价列）');
    [ws] = candidates;
  }
  let layout = options.layout || {};
  if (typeof layout === 'string') { try { layout = JSON.parse(layout); } catch { throw fail('位置设置不是有效JSON'); } }
  const sourceWorksheet = ws;
  ws = sourceView(ws, layout);
  const sourceAddress = ws.sourceAddress;
  const offset = ws.columnOffset;
  if (!/TOTAL.*HK/i.test(text(ws.getLabelCell('D61'))) || !/附加税/.test(text(ws.getLabelCell('D62'))) || !/模费分摊/.test(text(ws.getLabelCell('D75'))) || !/报客价/.test(text(ws.getLabelCell('D76')))) {
    throw fail('汇总标签与确认位置不一致，请在位置确认页修正主成本、模费分摊及报客价所在单元格');
  }
  const warnings = [];
  const sourceItem = text(ws.getCell('J69')) || ws.name.trim();
  if (options.item_no && options.item_no !== sourceItem) throw fail(`传入货号与原表货号 ${sourceItem} 不一致，不可自动覆盖`);
  const model = createJazModel({ item_no: sourceItem, product_description: options.product_description || options.item_desc || '', ...(options.quote_date ? { quote_date: options.quote_date } : {}) });
  const p = model.pricing;
  const fxMatch = formula(ws, 'D74').replace(/\s/g, '').match(/^D73\/([0-9]+(?:\.[0-9]+)?)$/i);
  const injectionMatch = formula(ws, 'K38').replace(/\s/g, '').match(/^SUM\(K13:K37\)\*([0-9]+(?:\.[0-9]+)?)$/i);
  const electronicMatch = formula(ws, 'D70').replace(/\s/g, '').match(/\*([0-9]+(?:\.[0-9]+)?)$/);
  const summaryCell = ws.getCell('D70');
  const pcbaSummary = number(ws, 'D70', { optional: summaryCell.value == null || summaryCell.value === '' });
  if (pcbaSummary != null && electronicMatch && !(Number(electronicMatch[1]) > 0)) throw fail('独立电子加价倍率无效');
  if (!fxMatch || !injectionMatch) throw fail('不能明确识别汇率或机工汇总系数；拒绝猜测');
  p.fx_hkd_per_usd = Number(fxMatch[1]);
  p.fx_rmb_per_hkd = number(ws, 'C9');
  p.injection_factor = Number(injectionMatch[1]);
  p.main_multiplier = number(ws, 'D68');
  p.electronic_multiplier = electronicMatch ? Number(electronicMatch[1]) : 1;
  p.divisor = number(ws, 'D72');
  p.surcharge_hkd = number(ws, 'D62');
  p.mold_amortization_usd = number(ws, 'D75');
  if (!p.electronic_multiplier || !p.fx_hkd_per_usd || !p.divisor) throw fail('汇率、独立加价系数、找数除数必须大于0');
  // A tooling plan is optional in hand-prepared sheets, but if present every
  // conversion and the allocation divisor must be independently identifiable.
  if (value(ws.getCell('O79')) != null) {
    const toolingFx = formula(ws, 'P75').replace(/\s/g, '').match(/^O75\/([0-9]+(?:\.[0-9]+)?)$/i);
    const subsidyFx = formula(ws, 'O80').replace(/\s/g, '').match(/^P80\*([0-9]+(?:\.[0-9]+)?)$/i);
    const units = formula(ws, 'O81').replace(/\s/g, '').match(/^\(O79-O80\)\/([0-9]+(?:\.[0-9]+)?)$/i);
    const amortFx = formula(ws, 'P81').replace(/\s/g, '').match(/^O81\/([0-9]+(?:\.[0-9]+)?)$/i);
    if (!toolingFx || !subsidyFx || !units || !amortFx) throw fail('模费分摊区不能明确识别独立汇率及摊销量');
    model.tooling = {
      quoted_tooling_usd: number(ws, 'D77'), computed_tooling_hkd: number(ws, 'O79'),
      reference_tooling_usd: number(ws, 'P79'), tooling_fx_hkd_per_usd: Number(toolingFx[1]),
      customer_subsidy_usd: number(ws, 'P80'), subsidy_fx_hkd_per_usd: Number(subsidyFx[1]),
      amortization_units: Number(units[1]), amortization_fx_hkd_per_usd: Number(amortFx[1]),
      source: { sheet: ws.name, cells: { quoted_tooling_usd: 'D77', computed_tooling_hkd: 'O79', reference_tooling_usd: 'P79', customer_subsidy_usd: 'P80', amortization_units: 'O81', amortization_usd: 'P81' } },
    };
  }

  let sourceMaterial = 0;
  let rawMachine = 0;
  for (let r = 13; r <= 37; r++) {
    const description = text(ws.getCell(`B${r}`));
    if (!description) {
      if (number(ws, `L${r}`, { optional: true }) || number(ws, `K${r}`, { optional: true })) throw fail(`第${r}行有成本但缺少名称`);
      continue;
    }
    const weight = number(ws, `D${r}`);
    const gross = number(ws, `E${r}`);
    const unit = number(ws, `F${r}`);
    const machine = number(ws, `K${r}`);
    const material = number(ws, `L${r}`);
    if (weight === 0 && gross !== 0) throw fail(`第${r}行净重为0但损耗后重量非0`);
    const lossFactor = weight ? gross / weight : 1;
    close(gross * unit, material, `${ws.name}!L${r}`);
    const row = {
      description, quantity: 1, weight_g: weight, loss_factor: lossFactor,
      material_hkd_per_g: unit, machine_hkd: machine, mold_no: text(ws.getCell(`A${r}`)),
      material: text(ws.getCell(`C${r}`)), machine_type: text(ws.getCell(`G${r}`)),
      source: { sheet: ws.name, cells: { weight_g: `D${r}`, gross_weight_g: `E${r}`, material_hkd_per_g: `F${r}`, machine_hkd: `K${r}`, material_hkd: `L${r}` }, loss_weight_g:gross,source_loss_factor:lossFactor,material_weight_basis:'with_loss',material_price_formula: sourceFormula(ws, `F${r}`) },
    };
    for (const [key, col] of [['cavity_count', 'H'], ['sets_per_toy', 'I'], ['target_qty', 'J'], ['mold_cost_rmb', 'M'], ['cycle_time_sec', 'P']]) {
      const n = number(ws, `${col}${r}`, { optional: true });
      if (n != null) row[key] = n;
    }
    model.blocks.plastic.push(row);
    sourceMaterial += material;
    rawMachine += machine;
  }
  if (!model.blocks.plastic.length) throw fail('没有可导入的注塑零件');
  // Some originals write the cycle formula on only a few part rows. Extend
  // only the uniquely evidenced formula in this same cycle/production column.
  const cycleFactors = new Set();
  for (let r = 13; r <= 37; r++) {
    const f = formula(ws, `P${r}`).replace(/\s/g, '');
    const match = f.match(new RegExp(`^60\\*60\\*(\\d+(?:\\.\\d+)?)/J${r}\\*(\\d+(?:\\.\\d+)?)$`, 'i'));
    if (match) cycleFactors.add(3600 * Number(match[1]) * Number(match[2]));
  }
  if (cycleFactors.size === 1) {
    const [factor] = cycleFactors;
    for (const part of model.blocks.plastic) if (part.cycle_time_sec == null && part.target_qty > 0) {
      part.cycle_time_sec = factor / part.target_qty;
      part.source.cycle_formula_basis = '同页已明确的周期公式，按本行产量计算';
    }
  }
  close(sourceMaterial, number(ws, 'L38'), '塑胶材料汇总L38');
  close(rawMachine * p.injection_factor, number(ws, 'K38'), '机工汇总K38');
  close(number(ws, 'D40') + number(ws, 'D41'), sourceMaterial, '进口/国内材料分组');
  close(number(ws, 'D42'), number(ws, 'K38'), '啤工D42');

  function add(block, rowNo, { physicalQuantity = false, description, pricing_group = 'main' } = {}) {
    const amount = number(ws, `D${rowNo}`, { optional: true });
    if (amount == null) {
      warnings.push(`${ws.name}!${sourceAddress(`D${rowNo}`)} 无成本值，未添加费用行（${text(ws.getCell(`A${rowNo}`))}）`);
      return;
    }
    const sourceQty = physicalQuantity ? number(ws, `C${rowNo}`, { optional: true }) : null;
    const qty = sourceQty > 0 ? sourceQty : 1;
    const allowance = physicalQuantity && sourceQty === 0 && amount > 0;
    model.blocks[block].push({
      description: description || (allowance ? `${text(ws.getCell(`A${rowNo}`))} (per-product allowance)` : text(ws.getCell(`A${rowNo}`))) || text(ws.getCell(`C${rowNo}`)),
      quantity: qty, unit_price_hkd: amount / qty, pricing_group,
      source: { sheet: ws.name, cells: { amount_hkd: `D${rowNo}`, ...(physicalQuantity ? { quantity: `C${rowNo}` } : {}) }, ...(allowance ? { note: '源数量为0但成本非0；保留每产品定额，数量1是分摊单位，不代表实物个数' } : {}) },
    });
  }
  for (const row of [45, 46]) add('decoration', row);
  for (const row of [47, 50, 51]) add('purchased', row, { physicalQuantity: true });
  add('electronic', 49, { physicalQuantity: true });
  for (const electronic of model.blocks.electronic) {
    // The operator can relocate just the electronic line. Match its actual
    // quantity and adjacent USD formula, including shared Excel formulas.
    const amount = ws.getCell('D49');
    captureNominatedPrice(electronic, {
      amountFormula: amount.formula, quantityCell: ws.getCell('C49').address,
      rmbRateCell: ws.getCell('C9').address, rmbPerHkd: p.fx_rmb_per_hkd,
      usdFormula: sourceWorksheet.getCell(amount.row, amount.col + 1).formula,
    });
  }
  if (pcbaSummary != null) model.blocks.electronic.push({ description: 'PCBA (separate markup)', quantity: 1, unit_price_hkd: pcbaSummary / p.electronic_multiplier, pricing_group: 'special', source: { sheet: ws.name, marked_amount_hkd: pcbaSummary, cells: { marked_amount_hkd: 'D70' }, formula: sourceFormula(ws, 'D70'), note: 'D70已经包含独立加价，此处先还原原始成本；LED仍属于主体加价' } });
  for (const row of [48, 52, 53, 54, 55, 56, 57, 58, 60]) add('packaging', row, { physicalQuantity: row !== 60 });
  for (const row of [43, 44, 59]) add('labor', row);
  add('transport', 65);
  add('transport', 66);
  const casePack = number(ws, 'O65', { optional: true });
  if (casePack != null) model.header.case_pack = casePack;
  model.header.retail_box_dimensions_in = ['K63', 'M63', 'O63'].map(cell => number(ws, cell, { optional: true }));
  model.header.master_carton_dimensions_in = ['K64', 'M64', 'O64'].map(cell => number(ws, cell, { optional: true }));
  model.source = {
    format: 'jaz-injection-detail-v1', sheet: ws.name,
    totals: { main_cost_hkd: number(ws, 'D61'), source_final_usd: number(ws, 'D76') },
    cells: { main_cost_hkd: 'D61', surcharge_hkd: 'D62', main_multiplier: 'D68', special_marked_hkd: 'D70', divisor: 'D72', final_before_amortization_usd: 'D74', mold_amortization_usd: 'D75', final_usd: 'D76' },
    notes: [`材料单价以每行${sourceAddress('F13').replace(/[0-9]/g, '')}列实际缓存值为准，不根据材料名称重新查价。`, `运输保留${sourceAddress('D65')}/${sourceAddress('D66')}已计算的每产品费用，不假定为LCL或整柜独立报价。`, '彩盒等分项标签中的5K不是整单MOQ；未据此填写header.moq。', '原表历史隐藏页、账户信息与图片未导入。'],
  };
  model.source.column_offset = offset;
  model.source.layout = ws.layout;
  function mapSourceCells(value) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'cells' && child && typeof child === 'object') {
        for (const [field, address] of Object.entries(child)) child[field] = sourceAddress(address);
      } else if (key !== 'layout') mapSourceCells(child);
    }
  }
  mapSourceCells(model);
  const operations = readDecorationOperations(sourceWorksheet, model.header.item_no, model.blocks.decoration);
  if (operations) model.decoration_operations = operations;
  const checked = validateJazModel(model, { complete: true });
  const calculated = calculateJazModel(checked);
  const sourceMain = number(ws, 'D61');
  const importedMain = calculated.totals.main_hkd - number(ws, 'D65') - number(ws, 'D66');
  close(importedMain, sourceMain, '主成本D61');
  close(calculated.totals.final_usd, number(ws, 'D76'), '报客价D76');
  warnings.push('仅导入标准单品注塑明细；MOQ、产品描述、客户/供应商及报价条款需核实后补充。');
  return { model: checked, sheetName: ws.name, warnings };
}

async function parseJazWorkbook(buffer, options = {}) {
  try { return await parseLegacyJazWorkbook(buffer, options); }
  catch (legacyError) {
    try { return await parseSemanticJaz(buffer, options); }
    catch (semanticError) { if (semanticError.code === 'JAZ_SEMANTIC_UNSUPPORTED') throw legacyError; throw semanticError; }
  }
}

async function inspectJazWorkbook(buffer, options = {}) {
  const workbook = new ExcelJS.Workbook();
  try { await workbook.xlsx.load(buffer); } catch { throw fail('无法读取XLSX文件'); }
  const sheets = workbook.worksheets.filter(s=>!['hidden','veryHidden'].includes(s.state));
  const candidates = sheets.filter(s=>findHeaders(s).length);
  const selected = options.sheetName ? sheets.find(s=>s.name===options.sheetName) : (candidates.length===1 ? candidates[0] : null);
  if (!selected) return { sheets:sheets.map(s=>s.name),sheetName:null,fields:[],canImport:false,error:'请选择要导入的工作表',layout:{} };
  let input=options.layout||{};
  if(typeof input==='string'){try{input=JSON.parse(input);}catch{throw fail('位置设置不是有效JSON');}}
  const headers=findHeaders(selected), summaries=findSummaries(selected);
  const fields=[];
  const anchors=[['headerCell','零件表头（模号标题）',input.headerCell||(headers.length===1?headers[0]:''),headers],['summaryCell','主成本汇总（TOTAL HK$标题）',input.summaryCell||(summaries.length===1?summaries[0]:''),summaries]];
  for(const [key,label,address,candidates] of anchors)fields.push({key,label,address,value:/^[A-Z]{1,3}[1-9][0-9]{0,4}$/.test(address)?cellValue(selected.getCell(address)):null,candidates,anchor:true});
  let view, error;
  try { view=sourceView(selected,input); } catch(e) { error=e.message; }
  if(view)for(const [key,label] of FIELDS){const address=view.sourceAddress(key),cell=selected.getCell(address);const context=[];for(let col=Math.max(1,cell.col-3);col<cell.col;col++){const v=cellValue(selected.getCell(cell.row,col));if(typeof v==='string'&&v.trim())context.push(v.trim());}fields.push({key,label,address,value:cellValue(cell)??null,formula:cell.formula||null,context:context.join(' / ').slice(0,160)});}
  let result;
  if(view)try{result=await parseJazWorkbook(buffer,{...options,sheetName:selected.name,layout:view.layout});}catch(e){error=e.message;}
  let confirmedLayout=view?.layout||input;
  if(!result) {
    const direct=findSemanticFields(selected);
    if(direct.some(f=>f.key==='D76') && direct.some(f=>f.key==='D77')) {
      fields.length=0;
      for(const field of direct)fields.push({...field,label:FIELDS.find(([id])=>id===field.key)?.[1]||field.key});
      confirmedLayout={mode:'semantic',addresses:Object.fromEntries(direct.map(f=>[f.key,f.address]))};
    }
  }
  if(result?.model.source.format==='jaz-semantic-v1') {
    fields.length=0;
    const addresses={};
    for(const [key,sourceKey] of Object.entries(CORE)) {
      const address=result.model.source.cells[sourceKey];if(!address)continue;
      const cell=selected.getCell(address);const label=FIELDS.find(([id])=>id===key)?.[1]||sourceKey;
      fields.push({key,label,address,value:cellValue(cell)??null,formula:cell.formula||null,context:String(cellValue(selected.getCell(cell.row,Math.max(1,cell.col-1)))??'')});
      addresses[key]=address;
    }
    for(const block of Object.values(result.model.blocks)) for(const item of block) {
      const address=item.source?.cells?.amount_hkd;if(!address)continue;const cell=selected.getCell(address);
      fields.push({key:'cost:'+address,label:item.description,address,value:cellValue(cell)??null,formula:cell.formula||null,readOnly:true});
    }
    confirmedLayout={mode:'semantic',addresses};error=null;
  }
  let quote = null;
  if (result) {
    try { quote = {item_no:result.model.header.item_no,price_usd:calculateJazModel(withJazTemplateFormulas(result.model)).totals.final_usd,source_price_usd:result.model.source.totals.source_final_usd,parts:result.model.blocks.plastic.length,decoration_total_operations:decorationOperationCount(result.model.decoration_operations),has_decoration_cost:result.model.blocks.decoration.some(row=>row.quantity*row.unit_price_hkd>0)}; }
    catch (e) { error = e.message; }
  }
  return {sheets:sheets.map(s=>s.name),sheetName:selected.name,fields,layout:confirmedLayout,canImport:!!quote,error:error||null,quote};
}

module.exports = { parseJazWorkbook, inspectJazWorkbook };
