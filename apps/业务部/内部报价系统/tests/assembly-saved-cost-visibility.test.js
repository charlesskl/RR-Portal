'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../frontend/workbench.js'), 'utf8');
class Element {
  constructor() { this.nodes = {}; this.children = []; this.style = {}; }
  set innerHTML(html) { this.html = html; for (const match of html.matchAll(/id="([^"]+)"/g)) this.nodes['#' + match[1]] = new Element(); }
  get innerHTML() { return this.html || ''; }
  querySelector(key) { return this.nodes[key] || null; }
  querySelectorAll() { return []; }
  appendChild(child) { this.children.push(child); }
}
function render(payload, canEdit = false) {
  const tables = []; let changes = 0;
  const context = vm.createContext({ document: { createElement: () => new Element() },
    num: value => Number(value) || 0, formatNum: value => typeof value === 'number' ? value.toFixed(4) : String(value || ''),
    escapeHtml: value => String(value ?? '').replaceAll('<', '&lt;'), defaultAssemblyBaseRateForFactory: () => 310,
    renderLegacyItems() {}, renderTable: (host, columns, rows, options) => tables.push({ rows, options }),
  });
  vm.runInContext(source.slice(source.indexOf('function assemblyGroupFactor('), source.indexOf('\nconst DEPARTMENT_EXPORT_NAMES')), context);
  const host = new Element(); context.renderAssembly(host, payload, canEdit, () => changes++, 0.85);
  return { host, tables, get changes() { return changes; } };
}
test('approved historical assembly fees are visible and included even with no process groups', () => {
  const payload = { assembly_base_rate: 310, assembly_std_time: 11,
    assembly_labor: [{ name: '已导入装配', qty: 1, unit_price: 2.6, notes: '导入来源' }],
    packaging_labor: [{ name: '已导入包装', qty: 2, unit_price: 0.2 }],
    assembly_step_groups: [], packaging_step_groups: [] };
  const before = JSON.stringify(payload), rendered = render(payload);
  const summary = rendered.host.querySelector('#wb-asm-summary').innerHTML;
  assert.match(summary, /已存组装人工/); assert.match(summary, /已导入装配/); assert.match(summary, /导入来源/);
  assert.match(summary, /3.0000 HKD/); assert.doesNotMatch(summary, /暂无数据/);
  assert.equal(rendered.tables.length, 2); assert.ok(rendered.tables.every(table => table.options.readonly));
  assert.equal(JSON.stringify(payload), before, 'viewing must not clear or rewrite saved fees');
});
test('editing or removing a saved fee refreshes the same total as quotation costs', () => {
  const payload = { assembly_labor: [{ name: '旧人工', qty: 1, unit_price: 2 }], packaging_labor: [] };
  const rendered = render(payload, true), table = rendered.tables[0];
  assert.equal(table.options.readonly, false);
  payload.assembly_labor[0].qty = 3; table.options.onChange();
  assert.match(rendered.host.querySelector('#wb-asm-summary').innerHTML, /6.0000 HKD/);
  payload.assembly_labor.splice(0, 1); table.options.onChange();
  assert.match(rendered.host.querySelector('#wb-asm-summary').innerHTML, /0.0000 HKD/);
  assert.equal(rendered.changes, 2);
});
