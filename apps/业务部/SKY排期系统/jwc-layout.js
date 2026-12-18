// JWC 的接单表有两行表头，客排/仓排只有一行。新版在原PO和现PO之间增加客PO。
const { utils } = require('xlsx');
const text = v => String(v ?? '').trim();
const names = ['JWC接单', 'JWC客排', 'JWC仓排'];
function layout(raw, name) {
  const sheet = raw.Sheets[name];
  if (!sheet) throw Error('原表缺少工作表 ' + name);
  const order = name === names[0];
  const header = order ? 2 : 1;
  const end = utils.decode_range(sheet['!ref']).e;
  const fields = Array.from({length:end.c + 1}, (_, c) =>
    text(sheet[utils.encode_col(c) + header]?.v).replace(/\s/g, ''));
  function col(...aliases) {
    const index = fields.findIndex(h => aliases.includes(h));
    if (index < 0) throw Error(name + ' 缺少表头 ' + aliases[0]);
    return index + 1;
  }
  const cols = {
    orderDate:col('接单期'), poVersion:col('PO更改版本'), workshop:col('生产车间'),
    originalPO:col('原PO'), customerPO:fields.indexOf('客PO') + 1, currentPO:col('现PO'),
    partNo:col('货号'), quantity:col('数量'), packaging:col('包装版本'),
    unitPrice:col('单价(USD)','单价USD'), totalCols:fields.length,
  };
  if (order) Object.assign(cols, {
    shipDate:col('出货期','计划出货期'), productStart:cols.packaging + 1, productEnd:cols.unitPrice - 1,
    amountUSD:col('总金额USD'), amountHKD:col('总金额/HK$','总金额HKD'), series:col('系列'),
  });
  else Object.assign(cols, {
    customer:col('第三客户名称'), country:col('国家'), handleBy:col('客跟单'),
    productName:col('名称'), qty:cols.quantity, cartonPack:col('装箱数'), totalCartons:col('总箱数'),
    custPODate:col('计划出货期','客PO期'), shipDate:col('计划验货期','出货期'),
    markInfo:col('箱唛资料'), outerLabel:col('外箱贴纸'), custLabel:col('客贴纸'),
    remark:col('备注'), amount:col('金额USD'), amountHKD:col('金额HKD'),
    customerCopy:fields.lastIndexOf('第三客户名称') + 1, countryCopy:fields.lastIndexOf('国家') + 1,
  });
  const at = (n, c) => sheet[utils.encode_col(c - 1) + n];
  const qtyLetter = utils.encode_col(cols.quantity - 1);
  const total = new RegExp('^SUM\\(' + qtyLetter + '\\d+:' + qtyLetter + '(\\d+)\\)$','i');
  let last = header, footer = 0;
  const records = new Map();
  for (let n = header + 1; n <= end.r + 1; ++n) {
    const formula = at(n, cols.quantity)?.f?.replace(/[$\s]/g, '');
    if (Number(total.exec(formula)?.[1]) === n - 1) { footer = n; break; }
    const value = c => c ? text(at(n, c)?.v) : '';
    const po = value(cols.currentPO), part = value(cols.partNo);
    if (po && part) {
      const id = po + '|' + part;
      if (!records.has(id)) records.set(id, []);
      records.get(id).push({n, current:po, part, formula, original:value(cols.originalPO), customer:value(cols.customerPO), qty:value(cols.quantity),
        date:value(cols.custPODate || cols.shipDate)});
      last = n;
    } else {
      // 已有手填内容的预留行也不能覆盖。
      for (let c = 1; c <= fields.length; c++) {
        const cell = at(n, c);
        if (cell && !cell.f && text(cell.v)) { last = n; break; }
      }
    }
  }
  const matrixFormula = order && footer && /^SUM\(/i.test(at(footer-1,cols.amountUSD)?.f || '');
  return {name, order, cols, records, last, footer, matrixFormula, updates:new Map(), extra:0,
    source:sheet, header, styleRow:last > header ? last : header + 1};
}

function createPlan(raw, orders) {
  const [order, cust, wh] = names.map(n => layout(raw, n));
  const plans = [order, cust, wh];
  const seen = new Set();
  for (const po of orders) {
    if (po.client !== 'JAZ' || po.error || !po.items?.length) throw Error(po.error || '请核对 JWC 排期与 JAZ 明细');
    if (!po.poNumber || (plans.some(p => p.cols.customerPO) && (!po.customerPO || !po.internalRef))) {
      throw Error('请核对 JAZ 页首 PO # 和 INTERNAL REF，不能混用客PO与现PO');
    }
    const id = JSON.stringify([po.customerPO,po.poNumber]);
    if (seen.has(id)) throw Error('本批重复上传了同一个 JAZ 订单，请只保留一个版本');
    seen.add(id);
  }

  return {order, cust, wh};
}

// 同单同款允许多行。先消去日期和数量完全一致的行，余下多对多时禁止猜测。
function placeRows(sheet, plan) {
  const {order, cols, records, updates, footer} = plan;
  const groups = new Map();
  sheet.eachRow(row => {
    if (row.number <= (order ? 2 : 1)) return;
    const get = c => c ? text(row.getCell(c).value) : '';
    const key = get(cols.currentPO) + '|' + get(cols.partNo);
    const customer = get(cols.customerPO);
    const original = get(cols.originalPO);
    const id = JSON.stringify([key,customer,original]);
    if (!groups.has(id)) groups.set(id, {key, customer, original, lines:[]});
    groups.get(id).lines.push({row, qty:get(cols.quantity), date:get(cols.custPODate || cols.shipDate)});
  });
  function assign(row, existing) {
    const n = existing?.n || ++plan.last;
    if (updates.has(n)) throw Error('同一原表明细对应多个订单，请核对客PO');
    updates.set(n, {row, existing:!!existing});
  }
  for (const {key, customer, original, lines} of groups.values()) {
    const prior = (records.get(key) || []).filter(r => r.original === original);
    let candidates = prior.filter(r => r.customer === customer);
    if (!candidates.length) candidates = prior.filter(r => !r.customer);
    const changed = [];
    for (const line of lines) {
      const i = candidates.findIndex(r => r.qty === line.qty && r.date === line.date);
      if (i >= 0) assign(line.row, candidates.splice(i,1)[0]);
      else changed.push(line);
    }
    if (changed.length && candidates.length && (candidates.length !== 1 || changed.length !== 1)) {
      throw Error(plan.name + ' 有多条同单同款记录，无法确定修改行，请核对 ' + key);
    }
    for (const line of changed) assign(line.row, candidates.shift());
  }
  plan.extra = footer ? Math.max(0, plan.last - footer + 1) : 0;
  if (plan.last > 1048576) throw Error('原表已达到行数上限');
  sheet.jwc = plan;
}
// 原单在接单表中只占一行，但 PDF 可能有多行同货号。曾转出的数量在
// 接单表核对一次即可；客排和走货中的同一笔记录不能再次扣减。
function transferIndex(order) {
  const out = new Map();
  for (const records of order.records.values()) {
    for (const r of records) {
      if (!r.original || r.original === r.current) continue;
      const key = r.original + '|' + r.part;
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(Number(r.qty));
    }
  }
  return out;
}
function reconcileTransfers(plan, po, index) {
  const groups = new Map();
  const current = text(po.internalRef || po.poNumber);
  const customer = text(po.customerPO || po.poNumber);
  for (const item of po.items || []) {
    if (item.divertedFrom?.sourcePO || item.originalPO) continue;
    const key = current + '|' + text(item.partNo);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const replacements = new Map(), summaries = [];
  for (const [key,items] of groups) {
    const first = items[0];
    const target = require('./public/jwc-rules').describe(po,first).warehouse ? plan.wh : plan.cust;
    const candidates = sheet => (sheet.records.get(key) || []).filter(r=>!r.original && (!r.customer || r.customer === customer));
    const source = candidates(plan.order);
    const assigned = index.get(key) || [];
    const hasDeduction = source.some(r=>/^\d+(?:\+\d+)*-\d+/.test(r.formula));
    if (!assigned.length && !hasDeduction) continue;
    const fail = () => { throw Error(key+' 已有转单，无法核对扣减数量，请核对接单和排期原记录'); };
    if (!source.length && !(plan.order.records.get(key) || []).length) fail();
    if (!source.length) continue;
    if (source.length !== 1 || (plan.order.records.get(key) || []).filter(r=>!r.original).length !== 1) fail();
    const old = source[0], scheduled = candidates(target);
    if (scheduled.length > 1 || scheduled.some(r=>r.qty!==old.qty)) fail();
    // 不合并不同交期、单价、备注、包装或送厂地点的行。
    const fields = ['dueDate','unitPrice','factory','country','remark','packaging','customerPackaging'];
    if (items.some(i => fields.some(k=>text(i[k])!==text(first[k])) ||
        (!/^COMP/i.test(i.partNo) && i.cartonPack !== first.cartonPack))) fail();
    const quantities = items.map(i=>Number(i.quantity));
    const positive = n => Number.isSafeInteger(n) && n > 0;
    const sum = ns => ns.reduce((a,b)=>a+b,0);
    if (![...quantities,...assigned].every(positive)) fail();
    let deductions = assigned;
    // 只解析数字加减算式，不求值来自模板或用户输入的任意公式。
    if (hasDeduction) {
      if (!/^\d+(?:\+\d+)*(?:-\d+)+$/.test(old.formula)) fail();
      const [before,...deducted] = old.formula.split('-');
      deductions = deducted.map(Number);
      if (!deductions.every(positive) || sum(before.split('+').map(Number))-sum(deductions)!==Number(old.qty) ||
          (assigned.length && sum(assigned)!==sum(deductions))) fail();
      if (scheduled.some(r=>r.formula && r.formula!==old.formula)) fail();
      // 已扣转单的净数若当作原数量再次导入，不能重复扣减。
      if (sum(quantities) === Number(old.qty)) fail();
    } else if (sum(quantities)-sum(assigned)!==Number(old.qty)) fail();
    const gross = sum(quantities), transferred = sum(deductions), quantity = gross-transferred;
    if (!positive(quantity) || !Number.isFinite(first.unitPrice)) fail();
    const expression = quantities.join('+') + '-' + deductions.join('-');
    if (expression.length > 8192) fail();
    for (const i of items) replacements.set(i,null);
    replacements.set(first,{...first,quantity,amount:Math.round(quantity*first.unitPrice*100)/100,
      // 在程序内重建，绝不接受上传会话传入的公式。
      balanceFormula:expression});
    summaries.push({sku:first.partNo,gross,transferred,quantity});
  }
  return {summaries, items:po.items.map(i=>replacements.has(i)?replacements.get(i):i).filter(Boolean)};
}
function previewTransfers(raw, orders) {
  const [order,cust,wh] = names.map(n=>layout(raw,n));
  const index = transferIndex(order);
  for (const po of orders) {
    if (po.client !== 'JAZ' || po.error) continue;
    try { po.balances = reconcileTransfers({order,cust,wh},po,index).summaries; }
    catch (err) { po.balanceWarning = err.message; }
  }
}
module.exports = {createPlan, placeRows, transferIndex, reconcileTransfers, previewTransfers};
