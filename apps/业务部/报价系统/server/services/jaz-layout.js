'use strict';

const FIELDS = [
  ['C9', '人民币兑港币'], ['K38', '注塑人工合计'], ['L38', '塑胶材料合计'],
  ['D40', '进口材料'], ['D41', '国内材料'], ['D42', '啤工'],
  ...[[43,'装配人工'],[44,'查货'],[45,'油漆'],[46,'喷油人工'],[47,'车缝采购'],[48,'胶袋'],[49,'LED'],[50,'五金'],[51,'螺丝'],[52,'纸托'],[53,'彩盒'],[54,'说明书'],[55,'贴纸'],[56,'纸绳（选填）'],[57,'平卡'],[58,'纸箱'],[59,'生产夹具'],[60,'辅料']].map(([r,n]) => [`D${r}`, n]),
  ['D61', '主成本合计'], ['D62', '附加费用'], ['D65', '运费'], ['D66', '吊柜费'],
  ['D68', '主体倍率'], ['D70', '独立电子加价金额'], ['D72', '找数除数'],
  ['D74', '摊模前美元价'], ['D75', '模费分摊'], ['D76', '最终报客价'], ['D77', '报客模费'],
  ['O79', '计算模费 HKD'], ['P79', '参考模费 USD'], ['P80', '客户模费补贴 USD'],
];
function error(message) { return Object.assign(new Error(`JAZ定位: ${message}`), { status: 400 }); }
function parts(address) {
  const m = String(address || '').toUpperCase().replace(/\$/g, '').trim().match(/^([A-Z]{1,3})([1-9]\d{0,5})$/);
  if (!m) throw error('请输入有效单元格，例如 E76');
  const col = [...m[1]].reduce((v,c) => v*26+c.charCodeAt(0)-64,0), row = Number(m[2]);
  if (col > 16384 || row > 100000) throw error('单元格超出支持范围');
  return { col, row };
}
function address(col, row) {
  if (col < 1 || row < 1) throw error('定位后出现无效行或列，请检查表头及汇总位置');
  let out = ''; while (col) { out = String.fromCharCode(65+(col-1)%26)+out; col=Math.floor((col-1)/26); }
  return out+row;
}
function cellValue(cell) {
  const v = cell.value;
  if (v && typeof v === 'object') {
    if ('formula' in v || 'sharedFormula' in v) return v.result;
    if (v.richText) return v.richText.map(r=>r.text).join('');
    return v.text;
  }
  return v;
}
function findHeaders(ws) {
  const found = [];
  for (let row=1;row<=Math.min(ws.rowCount,100);row++) for(let col=1;col<=Math.min(ws.columnCount,30);col++) {
    const read = delta => String(cellValue(ws.getCell(row,col+delta))??'').trim();
    if (read(0)==='模号' && read(1)==='名称' && read(2)==='料型' && /^料重/.test(read(3)) && /^料价\s*[（(]?G/i.test(read(5))) found.push(address(col,row));
  }
  return found;
}
function findSummaries(ws) {
  const found=[];
  for(let row=1;row<=Math.min(ws.rowCount,500);row++) for(let col=1;col<=Math.min(ws.columnCount,30);col++) {
    const cell=ws.getCell(row,col); if (cell.isMerged && cell.master.address!==cell.address) continue;
    const value=String(cellValue(cell)??'').replace(/\s/g,'').toUpperCase();
    if (/^TOTAL[（(]HK\$[）)]$/.test(value)) found.push(cell.address);
  }
  return found;
}
function sourceView(ws, input={}) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw error('位置设置无效');
  const headers=findHeaders(ws), summaries=findSummaries(ws);
  if (!input.headerCell && headers.length!==1) throw error('无法唯一识别零件表头，请选择“模号”标题所在单元格');
  if (!input.summaryCell && summaries.length!==1) throw error('无法唯一识别主成本汇总，请选择 TOTAL(HK$) 标题所在单元格');
  const header=parts(input.headerCell||headers[0]), summary=parts(input.summaryCell||summaries[0]);
  const h={col:header.col-1,row:header.row-12}, s={col:summary.col-3,row:summary.row-61};
  if (!headers.includes(address(header.col,header.row))) throw error('所选位置不是已识别的零件表头（模号/名称/料型/料重/料价）');
  const overrides={};
  if (input.addresses != null && (typeof input.addresses!=='object'||Array.isArray(input.addresses))) throw error('字段地址设置无效');
  for(const [key,value] of Object.entries(input.addresses||{})) {
    if (!FIELDS.some(([id])=>id===key)) throw error(`不支持的字段 ${key}`);
    const p=parts(value);overrides[key]=address(p.col,p.row);
  }
  const sourceAddress = ref => {
    if (overrides[ref]) return overrides[ref];
    const p=parts(ref);
    if (p.col <= 4 && ((p.row>=40 && p.row<=60) || [65,66].includes(p.row)) && overrides[`D${p.row}`]) {
      const amount=parts(overrides[`D${p.row}`]);
      return address(amount.col+p.col-4, amount.row);
    }
    const delta=p.row<=38?h:s;
    return address(p.col+delta.col,p.row+delta.row);
  };
  const toCanonical = ref => {
    const direct=Object.entries(overrides).filter(([,value])=>value===ref);
    if(direct.length>1) throw error(`多个字段使用了同一单元格 ${ref}`);
    if(direct.length) return direct[0][0];
    const p=parts(ref), candidates=[];
    for(const [delta,min,max] of [[h,1,38],[s,39,100000]]) {
      const row=p.row-delta.row,col=p.col-delta.col;
      if(row>=min&&row<=max&&col>=1)candidates.push(address(col,row));
    }
    if(candidates.length!==1) throw error(`公式引用 ${ref} 的区域不明确，请核实表头与汇总位置`);
    return candidates[0];
  };
  return { name:ws.name, sourceAddress, toCanonical, columnOffset:h.col,
    layout:{headerCell:address(header.col,header.row),summaryCell:address(summary.col,summary.row),addresses:overrides},
    getLabelCell:ref=>{const p=parts(sourceAddress(ref));return ws.getCell(p.row,Math.max(1,p.col-1));},
    getCell:ref=>ws.getCell(sourceAddress(ref)) };
}
module.exports={FIELDS,findHeaders,findSummaries,sourceView,cellValue};
