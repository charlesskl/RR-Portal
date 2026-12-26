const Excel = require('exceljs');
const XLSX = require('xlsx');
const {writePasteStyles} = require('./full-workbook');
const {factoryFrom} = require('./public/jwc-rules');
const {encode_col, encode_range} = XLSX.utils;
const yellow = 'FFFFFF00', pink = 'FFECA7E6';
const text = v => String(v ?? '').trim();
const same = (a,b) => typeof a === 'number' && typeof b === 'number'
  ? Math.abs(a - b) < 1e-8 : text(a) === text(b);

function remarks(previous, entered, detail) {
  const parts = [text(previous), text(entered)].filter(Boolean);
  if (detail.comp) {
    const factory = detail.factory;
    const previousFactory = factoryFrom(previous, '');
    if (factory && factory !== previousFactory) {
      if (previousFactory) parts[0] = parts[0].replace(previousFactory, factory);
      else if (!parts.some(p => factoryFrom(p,'') === factory)) parts.unshift('货送' + factory);
    }
    if (!factory && !parts.some(p => factoryFrom(p,''))) parts.push('送厂待确认');
  }
  return [...new Set(parts)].join('；');
}

// 只保留本行可以独立重算的公式，不能把原表中依赖历史行或其他工作表的引用带到副本。
function formulas(row, plan, n) {
  const c = plan.cols;
  const ref = col => encode_col(col - 1) + row.number;
  const val = col => row.getCell(col).value;
  const calculated = (col, formula, result) => {
    if (result != null && result !== '') row.getCell(col).value = {formula, result};
  };
  const amount = plan.order ? c.amountUSD : c.amount;
  if (typeof val(c.unitPrice) === 'number' && typeof val(c.quantity) === 'number') {
    calculated(amount, 'ROUND(' + ref(c.quantity) + '*' + ref(c.unitPrice) + ',2)', val(amount));
    calculated(c.amountHKD, 'ROUND(' + ref(amount) + '*7.75,2)', val(c.amountHKD));
  }
  if (plan.order) {
    for (let i=c.productStart; i<=c.productEnd; i++) {
      if (typeof val(i) === 'number') calculated(i, ref(c.quantity), val(c.quantity));
    }
    return;
  }
  if (val(c.cartonPack)) calculated(c.totalCartons, ref(c.quantity)+'/'+ref(c.cartonPack), val(c.totalCartons));
  // 若模板用计划出货期减若干天得出计划验货期，沿用该行约定。
  const formula = plan.source[encode_col(c.shipDate-1)+n]?.f?.replace(/[$\s]/g,'');
  const delta = new RegExp('^'+encode_col(c.custPODate-1)+n+'([+-]\\d+)?$','i').exec(formula || '');
  if (delta && typeof val(c.custPODate) === 'number') {
    calculated(c.shipDate, ref(c.custPODate)+(delta[1] || ''), val(c.custPODate)+Number(delta[1] || 0));
  }
  for (const [from,to] of [[c.customer,c.customerCopy],[c.country,c.countryCopy]]) {
    if (to && from !== to) calculated(to, ref(from), val(from));
  }
}

async function writeJwcPaste(template, output, generated, orders) {
  const count = orders.reduce((n,p) => n + p.items.length, 0);
  const headers = XLSX.readFile(template, {sheetRows:3, cellStyles:true});
  const copy = new Excel.Workbook();
  const layouts = new Map();
  let ordered = 0, scheduled = 0;
  for (const sheet of generated.worksheets) {
    const plan = sheet.jwc;
    if (!plan?.updates.size) continue;
    const {name,header,cols:c,source} = plan;
    const original = (n,col) => source[encode_col(col-1)+n]?.v;
    const ws = copy.addWorksheet(name, {views:[{state:'frozen',ySplit:header}]});
    const layout = {sourceName:name,sourceRows:new Map(),rowColors:new Map(),dates:new Set(),changed:new Set()};
    layouts.set(name,layout);
    const meta = headers.Sheets[name];
    const width = c.totalCols;
    for (let i=1; i<=width; i++) {
      const col = meta['!cols']?.[i-1];
      const dest = ws.getColumn(i);
      dest.width = col?.width || 12;
      dest.hidden = !!col?.hidden;
    }
    for (let n=1; n<=header; n++) {
      const row = ws.getRow(n);
      layout.sourceRows.set(n,n);
      row.height = meta['!rows']?.[n-1]?.hpt || 30;
      for (let i=1;i<=width;i++) {
        row.getCell(i).value = original(n,i) ?? null;
        row.getCell(i).alignment = {wrapText:true};
      }
    }
    for (const range of meta['!merges'] || []) {
      if (range.e.r < header) ws.mergeCellsWithoutStyle(encode_range(range));
    }
    const dates = new Set([c.orderDate,c.custPODate,c.shipDate]);
    // placeRows 以原表行定位，输出时改回上传顺序；空白预留行只作样式来源。
    const lines = [...plan.updates].sort(([,a],[,b]) => a.row.number - b.row.number);
    for (const [n,{row:delta, existing}] of lines) {
      if (plan.order) ordered++; else scheduled++;
      const row = ws.getRow(ws.rowCount + 1);
      const prior = existing ? n : null;
      const styleRow = prior || (plan.footer && plan.footer-1 > plan.styleRow ? plan.footer-1 : plan.styleRow);
      layout.sourceRows.set(row.number,styleRow);
      row.height = plan.order ? 27 : 39;
      const transfer = text(delta.getCell(c.originalPO).value);
      layout.rowColors.set(row.number, existing ? null : transfer ? pink : yellow);
      for (let i=1; i<=width; i++) {
        const cell = row.getCell(i);
        // 空白格也写样式引用，以便复制整行时保留边框、底色。
        cell.alignment = {wrapText:true};
        const old = prior ? original(prior,i) : null;
        const incoming = delta.getCell(i).value;
        const matrix = plan.order && i >= c.productStart && i <= c.productEnd;
        let value = incoming ?? (matrix || i === c.originalPO ? null : old);
        if (i === c.remark) value = remarks(old, incoming, delta.jwcDetail);
        if (i === c.customer && old && text(old).replace(/\s+/g,' ') === text(value).replace(/\s+/g,' ')) value = old;
        if (value !== '' && value != null) cell.value = value;
        if (dates.has(i) && typeof value === 'number') layout.dates.add(cell.address);
      }
      formulas(row,plan,styleRow);
      if (delta.balanceFormula) {
        const qty = row.getCell(c.quantity);
        qty.value = {formula:delta.balanceFormula,result:qty.value};
      }
      if (prior) row.eachCell({includeEmpty:true},(cell,i)=>{
        const value = cell.type === Excel.ValueType.Formula ? cell.result : cell.value;
        const old = original(prior,i);
        if (i === c.amountHKD && typeof old === 'number' && Math.round(old*100)/100 === value) return;
        if (!same(old,value)) layout.changed.add(cell.address);
      });
    }
  }
  if (!count || ordered !== count || scheduled !== count) throw Error('JWC 接单与排期记录不一致，请核对明细');
  await writePasteStyles(template,output,copy,layouts);
}
module.exports = {writeJwcPaste};
