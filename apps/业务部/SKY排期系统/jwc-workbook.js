const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');
const {utils} = require('xlsx');
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const xml = new XMLSerializer();
const nodes = (el, name) => Array.from(el.getElementsByTagNameNS(NS, name));

// JWC 模板的 A1 引用。跳过公式中的字串及外部工作簿，移动合计行并扩大明细区间。
function shift(text, local, plans, extend = false) {
  return text.replace(/"(?:""|[^"])*"|(?:^|(?<=[^A-Za-z0-9_.]))(?:(?:'([^']+)'|([\w\u3400-\u9fff[\].]+))!)?(\$?[A-Z]{1,3}\$?)(\d+)(?::(\$?[A-Z]{1,3}\$?)(\d+))?(?![\w(])/g,
    (all, quoted, bare, col, first, end, last) => {
      if (!col) return all;
      const p = plans.get(quoted || bare || local);
      if (!p?.extra) return all;
      const move = n => +n < p.footer || +n === 1048576 ? n : +n + p.extra;
      const right = extend && +last === p.footer - 1 ? +last + p.extra : move(last);
      return all.slice(0, all.lastIndexOf('!') + 1) + col + move(first) + (end ? ':' + end + right : '');
    });
}

function moveReferences(source, name, plans) {
  const plan = plans.get(name);
  if (plan?.extra) {
    source = source.replace(/<(?:row|c)\b[^>]*?\br="([A-Z]*)(\d+)"/g, (attr, col, n) =>
      +n >= plan.footer ? attr.slice(0, -n.length - 1) + (+n + plan.extra) + '"' : attr);
    source = source.replace(/<(?:dimension|autoFilter|mergeCell|conditionalFormatting|dataValidation|ignoredError|f)\b[^>]*?\b(?:sqref|ref)="([^"]+)"/g,
      (attr, ref) => attr.replace(ref, shift(ref, name, plans, attr.startsWith('<f '))));
  }
  return source.replace(/(<f(?:\s[^<>]*?)?>)([^<]+)<\/f>/g, (s, prefix, formula) =>
    prefix + shift(formula, name, plans, /^\s*SUM\(/i.test(formula)) + '</f>');
}

function rowDoc(source) {
  return new DOMParser().parseFromString('<sheetData xmlns="' + NS + '">' + source + '</sheetData>', 'application/xml');
}

// 扩行仅复制行样式和公式。共享公式范围已随合计行扩展，不复制任何手填值。
function cloneRow(source, n, base) {
  const doc = rowDoc(source);
  const row = doc.documentElement.firstChild;
  row.setAttribute('r', String(n));
  for (const cell of nodes(row,'c')) {
    cell.setAttribute('r',cell.getAttribute('r').replace(/\d+$/,String(n)));
    for (const child of [...nodes(cell,'v'),...nodes(cell,'is')]) cell.removeChild(child);
    cell.removeAttribute('t');
    const f = nodes(cell,'f')[0];
    if (!f) continue;
    setCache(doc, cell, '');
    if (f.getAttribute('t') === 'shared') {
      f.removeAttribute('ref');
      f.textContent = '';
    } else {
      f.textContent = f.textContent.replace(/(\$?[A-Z]{1,3})(\d+)\b/g,
        (v,c,r) => +r === base ? c+n : v);
    }
  }
  return doc;
}

function setCache(doc, cell, value) {
  for (const child of nodes(cell,'v')) cell.removeChild(child);
  if (value === undefined) return;
  cell.setAttribute('t', typeof value === 'number' ? 'n' : 'str');
  const v = doc.createElementNS(NS,'v');
  v.textContent = String(value);
  cell.appendChild(v);
}

function writeRows(source, plan, dates, writeCell) {
  const {order,cols:c,updates,extra,footer} = plan;
  const revised = new Set([c.customerPO,c.poVersion,c.quantity,c.custPODate,c.shipDate,
    c.totalCartons,c.unitPrice,c.amount,c.amountUSD,c.amountHKD]);
  const pending = new Map(updates);
  const delta = new Map();
  function fill(doc, number) {
    const {row,existing} = pending.get(number);
    pending.delete(number);
    const target = doc.documentElement.firstChild;
    const cells = new Map(nodes(target,'c').map(cell => [utils.decode_col(cell.getAttribute('r').replace(/\d+$/,''))+1,cell]));
    if (!order && !existing) {
      for (const [from,to] of [[c.customer,c.customerCopy],[c.country,c.countryCopy]]) {
        const cell = cells.get(to);
        if (from !== to && cell && nodes(cell,'f').length) setCache(doc,cell,row.getCell(from).value || 0);
      }
    }
    row.eachCell((cell, col) => {
      const product = order && col >= c.productStart && col <= c.productEnd;
      if (existing && !product && !revised.has(col)) return;
      const original = cells.get(col);
      const value = cell.value;
      if (typeof value === 'number' && (product || [c.quantity,c.amount,c.amountUSD,c.amountHKD].includes(col))) {
        const before = Number(original && nodes(original,'v')[0]?.textContent || 0);
        delta.set(col, (delta.get(col) || 0) + value - before);
      }
      if (original && nodes(original,'f').length) {
        if (product || [c.amount,c.amountUSD,c.amountHKD,c.totalCartons,c.series].includes(col)) setCache(doc, original, value);
        return;
      }
      writeCell(doc,target,cell,dates);
    });
    return xml.serializeToString(target);
  }
  function totals(original) {
    const doc = rowDoc(original);
    for (const cell of nodes(doc,'c')) {
      const col = utils.decode_col(cell.getAttribute('r').replace(/\d+$/,''))+1;
      // 接单页单价列底部是产品矩阵数量合计。
      const formula = nodes(cell,'f')[0]?.textContent || '';
      const change = order && col === c.unitPrice && /^SUM\(/i.test(formula) ? delta.get(c.quantity) : delta.get(col);
      if (!change || !nodes(cell,'f').length) continue;
      const old = nodes(cell,'v')[0]?.textContent;
      if (old && Number.isFinite(+old)) setCache(doc,cell,Math.round((+old+change)*1e6)/1e6);
    }
    return xml.serializeToString(doc.documentElement.firstChild);
  }
  // 只对待写行建 DOM，避免在 1 GB 容器内展开接单页数十万个公式。
  let prototype;
  source = source.replace(/<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g, (original,address) => {
    const n = Number(address);
    if (extra && n === footer-1) prototype = original;
    if (footer && n === footer + extra) {
      let inserted = '';
      for (let pos = footer; pos < n; pos++) {
        inserted += fill(prototype ? cloneRow(prototype,pos,footer-1) : rowDoc('<row r="'+pos+'"/>'),pos);
      }
      return inserted + totals(original);
    }
    if (!pending.has(n)) return original;
    return fill(rowDoc(original),n);
  });
  if (pending.size && !footer) {
    const rows = [...pending.keys()].sort((a,b)=>a-b).map(n=>fill(rowDoc('<row r="'+n+'"/>'),n));
    source = source.replace(/<dimension\b[^>]*\/>/,'').replace('</sheetData>',()=>rows.join('')+'</sheetData>');
  }
  if (pending.size) throw Error(plan.name + ' 明细区不完整，请核对预留行');
  return source;
}

async function writeJwc(zip, book, files, sheets, orders, dates, writeCell) {
  const plans = new Map(sheets.filter(s=>s.jwc).map(s => [s.jwc.name,s.jwc]));
  const count = orders.reduce((sum,po)=>sum+po.items.length,0);
  for (const order of [true,false]) {
    const written = [...plans.values()].filter(p=>p.order === order).reduce((n,p)=>n+p.updates.size,0);
    if (!count || written !== count) throw Error('接单与排期行数不一致，请核对 JWC 模板');
  }
  const expanded = [...plans.values()].some(p=>p.extra);
  for (const [name, file] of files) {
    const plan = plans.get(name);
    if (!plan?.updates.size && !expanded) continue;
    const original = await zip.file(file).async('string');
    let data = expanded ? moveReferences(original,name,plans) : original;
    if (plan?.updates.size) data = writeRows(data,plan,dates,writeCell);
    if (data !== original) zip.file(file,data);
  }
  if (expanded) for (const defined of nodes(book,'definedName')) {
    defined.textContent = shift(defined.textContent, '', plans);
  }
}
module.exports = {writeJwc};
