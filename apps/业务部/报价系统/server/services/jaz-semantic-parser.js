'use strict';

const ExcelJS = require('exceljs');
const { findHeaders, cellValue } = require('./jaz-layout');
const { createJazModel, validateJazModel, calculateJazModel } = require('./jaz-model');
const { readDecorationOperations } = require('./jaz-decoration');
const { captureNominatedPrice } = require('./jaz-nominated-electronic');
const CORE = { D61:'main_cost_hkd',D62:'surcharge_hkd',D65:'freight_hkd',D66:'lifting_hkd',D68:'main_multiplier',D72:'divisor',D74:'final_before_amortization_usd',D75:'mold_amortization_usd',D76:'final_usd',D77:'quoted_tooling_usd' };
function fail(message, unsupported=false) {return Object.assign(new Error(`JAZ识别: ${message}`),{status:400,code:unsupported?'JAZ_SEMANTIC_UNSUPPORTED':'JAZ_IMPORT_INVALID'});}
const normal = value => String(value??'').replace(/[\s：:]/g,'').replace(/（/g,'(').replace(/）/g,')').toUpperCase();
function numeric(cell, optional=false) {const value=cellValue(cell);if(optional&&(value==null||value===''))return null;if(typeof value!=='number'||!Number.isFinite(value)||value<0)throw fail(`${cell.worksheet.name}!${cell.address} 缺少非负数值或公式缓存`);return value;}
function formula(cell) {return String(cell.formula||'').replace(/[\s$]/g,'').toUpperCase();}
function near(a,b,label) {if(Math.abs(a-b)>1e-7*Math.max(1,Math.abs(b)))throw fail(`${label}与源表不一致，未导入`);}

async function parseSemanticJaz(buffer, options={}) {
  const w=new ExcelJS.Workbook();try{await w.xlsx.load(buffer);}catch{throw fail('无法读取XLSX文件',true);}
  const candidates=w.worksheets.filter(s=>!['hidden','veryHidden'].includes(s.state)&&findHeaders(s).length===1);
  const ws=options.sheetName?candidates.find(s=>s.name===options.sheetName):(candidates.length===1?candidates[0]:null);
  if(!ws)throw fail('无法唯一识别标准注塑表头',true);
  const head=ws.getCell(findHeaders(ws)[0]), h=head.row, c=head.col;
  const labels=[];
  for(let row=h+1;row<=Math.min(ws.rowCount,300);row++)for(let col=1;col<=Math.min(ws.columnCount,30);col++) {
    const cell=ws.getCell(row,col);if(cell.isMerged&&cell.master.address!==cell.address)continue;
    const value=cellValue(cell);if(typeof value==='string'&&value.trim())labels.push({cell,text:normal(value)});
  }
  function label(pattern, optional=false) {const found=labels.filter(l=>pattern.test(l.text));if(found.length!==1){if(optional&&found.length===0)return null;throw fail(`字段 ${pattern} 找到${found.length}个位置，无法自动确认`, found.length===0);}return found[0].cell;}
  function right(cell, optional=false) {if(!cell)return null;for(let d=1;d<=3;d++){const n=ws.getCell(cell.row,cell.col+d);if(n.isMerged&&n.master.address===cell.address)continue;const v=cellValue(n);if(typeof v==='number')return n;}if(optional)return null;throw fail(`${cell.address} 标签右侧没有有效数值`);}
  let input=options.layout||{};if(typeof input==='string'){try{input=JSON.parse(input);}catch{throw fail('位置设置无效');}}
  const overrides=input.addresses||{};
  if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))throw fail('位置设置无效');
  function located(key, pattern, optional=false) {
    if(overrides[key]) {if(!/^[A-Z]{1,3}[1-9]\d{0,4}$/.test(overrides[key]))throw fail('请输入有效单元格');const cell=ws.getCell(overrides[key]);const matches=[1,2,3].some(d=>cell.col>d&&pattern.test(normal(cellValue(ws.getCell(cell.row,cell.col-d)))));if(!matches)throw fail(`${cell.address} 左侧标签与目标字段不符`);return cell;}
    return right(label(pattern,optional),optional);
  }
  const main=located('D61',/^TOTAL\(HK\$\)$/), extra=located('D62',/^附加税/), final=located('D76',/^报客价$/), amort=located('D75',/^模费分摊$/), quoteTool=located('D77',/^报客模费$/);
  const usd=located('D74',/^TOTAL\(USD\)$/), divisor=located('D72',/^[÷/]$/), multiplier=located('D68',/^[X×]$/);
  const freight=located('D65',/^运费\d+(?:\.\d+)?%$/), lifting=located('D66',/^吊柜费\d+(?:\.\d+)?%$/);
  const fxMatch=formula(usd).match(/^([A-Z]+\d+)\/(\d+(?:\.\d+)?)$/);
  if(!fxMatch||!new RegExp(`^[A-Z]+[0-9]+/${divisor.address}$`).test(formula(ws.getCell(fxMatch[1]))))throw fail('美元价的汇率或找数除数公式无法确认',true);
  const model=createJazModel({item_no:ws.name.trim(),product_description:options.product_description||options.item_desc||''});
  if(options.item_no&&options.item_no!==model.header.item_no)throw fail('传入货号与来源工作表不一致');
  const p=model.pricing;p.fx_hkd_per_usd=Number(fxMatch[2]);p.main_multiplier=numeric(multiplier);p.divisor=numeric(divisor);p.surcharge_hkd=numeric(extra);p.mold_amortization_usd=numeric(amort);p.electronic_multiplier=1;
  // Exchange rate is above the part table; select its explicit text label.
  const fxLabels=[];for(let row=1;row<h;row++)for(let col=1;col<=c+4;col++){const x=ws.getCell(row,col);if(/人民币兑港币/.test(String(cellValue(x)||'')))fxLabels.push(x);}
  if(fxLabels.length!==1)throw fail('不能唯一确定人民币兑港币汇率');p.fx_rmb_per_hkd=numeric(right(fxLabels[0]));
  let totalRow=null;
  for(let row=h+1;row<main.row;row++) {const f=formula(ws.getCell(row,c+10));if(/^SUM\(/.test(f)&&numeric(ws.getCell(row,c+11),true)!=null){totalRow=row;break;}}
  if(!totalRow)throw fail('未找到零件材料和机工汇总',true);
  const rawParts=[];
  for(let row=h+1;row<totalRow;row++) {
    const name=String(cellValue(ws.getCell(row,c+1))??'').trim();if(!name){if(numeric(ws.getCell(row,c+10),true)||numeric(ws.getCell(row,c+11),true))throw fail(`第${row}行有费用但没有零件名称`);continue;}
    const weight=numeric(ws.getCell(row,c+3)), gross=numeric(ws.getCell(row,c+4)), rate=numeric(ws.getCell(row,c+5)), cost=numeric(ws.getCell(row,c+11));
    if(weight===0&&gross!==0)throw fail('净重为零但料损耗重量非零');
    const net=weight*rate, loaded=gross*rate;
    const useNet=Math.abs(cost-net)<=1e-7*Math.max(1,Math.abs(cost));
    if(!useNet)near(cost,loaded,`${ws.getCell(row,c+11).address} 材料费用`);
    const part={description:name,quantity:1,weight_g:weight,loss_factor:useNet?1:(weight?gross/weight:1),material_hkd_per_g:rate,machine_hkd:numeric(ws.getCell(row,c+10)),mold_no:String(cellValue(ws.getCell(row,c))??''),material:String(cellValue(ws.getCell(row,c+2))??''),machine_type:String(cellValue(ws.getCell(row,c+6))??''),
      source:{sheet:ws.name,cells:{weight_g:ws.getCell(row,c+3).address,gross_weight_g:ws.getCell(row,c+4).address,material_hkd_per_g:ws.getCell(row,c+5).address,machine_hkd:ws.getCell(row,c+10).address,material_hkd:ws.getCell(row,c+11).address},original_material_weight_basis:useNet?'net':'with_loss',loss_weight_g:gross,source_loss_factor:weight?gross/weight:1,material_weight_basis:useNet?'net':'with_loss',material_price_formula:ws.getCell(row,c+5).formula||''}};
    for(const [key,delta] of [['cavity_count',7],['sets_per_toy',8],['target_qty',9],['mold_cost_rmb',12],['cycle_time_sec',15]]){const v=numeric(ws.getCell(row,c+delta),true);if(v!=null)part[key]=v;}
    rawParts.push(part);
  }
  if(!rawParts.length)throw fail('未识别到注塑零件');model.blocks.plastic=rawParts;
  const machineSum=ws.getCell(totalRow,c+10), materialSum=ws.getCell(totalRow,c+11);
  const machinePattern=formula(machineSum).match(/^SUM\([A-Z]+\d+:[A-Z]+\d+\)(?:\*(\d+(?:\.\d+)?))?$/);
  if(!machinePattern)throw fail('机工汇总公式无法确认');p.injection_factor=machinePattern[1]?Number(machinePattern[1]):1;
  near(rawParts.reduce((s,r)=>s+r.machine_hkd,0)*p.injection_factor,numeric(machineSum),'机工合计');
  near(rawParts.reduce((s,r)=>s+r.quantity*r.weight_g*r.loss_factor*r.material_hkd_per_g,0),numeric(materialSum),'材料合计');
  const warnings=[];
  for(let row=totalRow+1;row<main.row;row++) {
    const name=String(cellValue(ws.getCell(row,c+1))??cellValue(ws.getCell(row,c))??'').trim(), costCell=ws.getCell(row,main.col), cost=numeric(costCell,true);
    if(!name||/料价进口料|料价国内采购|^啤工$/.test(name))continue;
    if(cost==null){if(name)warnings.push(`${costCell.address}（${name}）无费用值，未计入`);continue;}
    const category=normal(cellValue(ws.getCell(row,Math.max(1,c-1))));
    let group=/喷油|油漆/.test(name)?'decoration':category==='外购'?'purchased':category==='包材'?'packaging':category==='电子'?'electronic':/装工|装配|查货|生产夹具|包装工|人工/.test(name)?'labor':null;
    if(!group){if(cost!==0)throw fail(`${costCell.address}（${name}）没有明确费用类别，无法确认`);continue;}
    const sourceQty=group==='labor'||group==='decoration'?null:numeric(ws.getCell(row,main.col-1),true), quantity=sourceQty>0?sourceQty:1;
    model.blocks[group].push({description:sourceQty===0&&cost>0?`${name} (per-product allowance)`:name,quantity,unit_price_hkd:cost/quantity,pricing_group:'main',source:{sheet:ws.name,cells:{amount_hkd:costCell.address}}});
  }
  for(const cell of [freight,lifting])model.blocks.transport.push({description:String(cellValue(ws.getCell(cell.row,cell.col-1))),quantity:1,unit_price_hkd:numeric(cell),source:{sheet:ws.name,cells:{amount_hkd:cell.address}}});
  for (const electronic of model.blocks.electronic) {
    const amount = ws.getCell(electronic.source.cells.amount_hkd);
    const quantity = ws.getCell(amount.row, amount.col - 1);
    electronic.source.cells.quantity = quantity.address;
    captureNominatedPrice(electronic, { amountFormula: formula(amount), quantityCell: quantity.address,
      rmbRateCell: right(fxLabels[0]).address, rmbPerHkd: p.fx_rmb_per_hkd,
      usdFormula: formula(ws.getCell(amount.row, amount.col + 1)) });
  }
  const specialLabel=label(/^电子不含税/,true);
  if(specialLabel){const special=right(specialLabel), factor=formula(special).match(/\*(\d+(?:\.\d+)?)$/);if(factor&&Number(factor[1])<=0)throw fail('独立电子加价倍率无效');p.electronic_multiplier=factor?Number(factor[1]):1;model.blocks.electronic.push({description:'PCBA (separate markup)',quantity:1,unit_price_hkd:numeric(special)/p.electronic_multiplier,pricing_group:'special',source:{sheet:ws.name,marked_amount_hkd:numeric(special),cells:{marked_amount_hkd:special.address}}});}
  const toolTotal=label(/^模具总计$/,true), subsidy=label(/^预计客补贴模费/,true), allocation=label(/^模费按.*产品分摊$/,true), rr=label(/^RR模费$/,true);
  if(toolTotal&&subsidy&&allocation&&rr){
    const hk=right(toolTotal),us=ws.getCell(hk.row,hk.col+1),subHk=right(subsidy),subUs=ws.getCell(subHk.row,subHk.col+1),allocHk=right(allocation),allocUs=ws.getCell(allocHk.row,allocHk.col+1),rrHk=right(rr),rrUs=ws.getCell(rrHk.row,rrHk.col+1);
    const refFx=formula(rrUs).match(/^\w+\/(\d+(?:\.\d+)?)$/),subFx=formula(subHk).match(/^\w+\*(\d+(?:\.\d+)?)$/),units=formula(allocHk).match(/^\(\w+-\w+\)\/(\d+(?:\.\d+)?)$/),amortFx=formula(allocUs).match(/^\w+\/(\d+(?:\.\d+)?)$/);
    if(!refFx||!subFx||!units||!amortFx)throw fail('模费换算和分摊参数无法确认');
    model.tooling={quoted_tooling_usd:numeric(quoteTool),computed_tooling_hkd:numeric(hk),reference_tooling_usd:numeric(us),tooling_fx_hkd_per_usd:Number(refFx[1]),customer_subsidy_usd:numeric(subUs),subsidy_fx_hkd_per_usd:Number(subFx[1]),amortization_units:Number(units[1]),amortization_fx_hkd_per_usd:Number(amortFx[1]),source:{sheet:ws.name,cells:{computed_tooling_hkd:hk.address,reference_tooling_usd:us.address,customer_subsidy_usd:subUs.address}}};
  } else if(p.mold_amortization_usd)throw fail('模费分摊非零但来源参数不完整');
  for(const [pattern,key] of [[/^纸箱尺寸INCH/, 'master_carton_dimensions_in'],[/^彩盒尺寸INCH/,'retail_box_dimensions_in']]){const l=label(pattern,true);if(l){const vals=[1,3,5].map(d=>numeric(ws.getCell(l.row,l.col+d),true));if(vals.every(v=>v!=null))model.header[key]=vals;}}
  const qty=label(/^数量$/,true);if(qty)model.header.case_pack=numeric(right(qty));
  const cells={main_cost_hkd:main.address,surcharge_hkd:extra.address,freight_hkd:freight.address,lifting_hkd:lifting.address,main_multiplier:multiplier.address,divisor:divisor.address,final_before_amortization_usd:usd.address,mold_amortization_usd:amort.address,final_usd:final.address,quoted_tooling_usd:quoteTool.address};
  model.source={format:'jaz-semantic-v1',sheet:ws.name,cells,totals:{main_cost_hkd:numeric(main),source_final_usd:numeric(final)},notes:['费用位置按源表标签及类别识别。','塑胶材料按源表实际金额确认采用净重或损耗重；不自动改为另一口径。']};
  const operations = readDecorationOperations(ws, model.header.item_no, model.blocks.decoration);
  if (operations) model.decoration_operations = operations;
  const checked=validateJazModel(model,{complete:true}), calculated=calculateJazModel(checked);
  near(calculated.totals.main_hkd-numeric(freight)-numeric(lifting),numeric(main),'主成本合计');near(calculated.totals.final_usd,numeric(final),'最终报客价');
  // Verify the source's original totals first, then apply the user's requested
  // loss-weight pricing policy. Do not hide a broken source behind repricing.
  checked.source.verified_source_final_usd = calculated.totals.final_usd;
  checked.pricing.material_weight_basis = 'with_loss';
  for (const part of checked.blocks.plastic) {
    part.loss_factor = part.source.source_loss_factor;
    part.source.material_weight_basis = 'with_loss';
  }
  checked.source.notes[1] = '材料重量、材料成本和报客价按源表“料损耗（G）”重算。';
  const revised = calculateJazModel(checked);
  if (Math.abs(revised.totals.final_usd - calculated.totals.final_usd) > 1e-9) {
    warnings.push(`原表报客价 USD ${calculated.totals.final_usd.toFixed(6)}；按料损耗重算 USD ${revised.totals.final_usd.toFixed(6)}。`);
  }
  return {model:checked,sheetName:ws.name,warnings};
}
function findSemanticFields(ws) {
  const patterns={D61:/^TOTAL\(HK\$\)$/,D62:/^附加税/,D65:/^运费\d+(?:\.\d+)?%$/,D66:/^吊柜费\d+(?:\.\d+)?%$/,D68:/^[X×]$/,D72:/^[÷/]$/,D74:/^TOTAL\(USD\)$/,D75:/^模费分摊$/,D76:/^报客价$/,D77:/^报客模费$/};
  const result=[];
  for(const [key,pattern] of Object.entries(patterns)) {
    const matches=[];
    for(let row=1;row<=Math.min(ws.rowCount,300);row++)for(let col=1;col<=Math.min(ws.columnCount,30);col++) {
      const label=ws.getCell(row,col);if(label.isMerged&&label.master.address!==label.address)continue;
      if(!pattern.test(normal(cellValue(label))))continue;
      for(let d=1;d<=3;d++){const cell=ws.getCell(row,col+d);if(cell.isMerged&&cell.master.address===label.address)continue;if(typeof cellValue(cell)==='number'){matches.push({key,address:cell.address,value:cellValue(cell),formula:cell.formula||null,context:String(cellValue(label))});break;}}
    }
    if(matches.length===1)result.push(matches[0]);
  }
  return result;
}
module.exports={parseSemanticJaz,CORE,findSemanticFields};
