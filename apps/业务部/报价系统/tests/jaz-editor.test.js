'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function editor(labor) {
  const listeners = new Map(), saved = [];
  const form = { querySelector: () => ({}), querySelectorAll: () => [], reportValidity: () => true,
    addEventListener: (type, handler) => listeners.set(type, handler) };
  const container = { innerHTML: '', querySelector: () => form, querySelectorAll: () => [], contains: () => true };
  const scope = { api: { saveJaz: async (_, value) => saved.push(JSON.parse(JSON.stringify(value))) },
    app: { refresh: async () => {} }, showToast: message => { throw new Error(message); } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../client/js/tabs/jaz-quote.js'), 'utf8') + '\nthis.editor = tab_jaz_quote;', scope);
  scope.editor.render(container, 1, { status: 'draft', jaz: { header: { item_no: 'UI-LABOR' }, pricing: { mode: 'detail' }, blocks: { labor } } });
  return { scope, container, listeners, saved };
}
const row = (description, price = 1) => ({ description, quantity: 1, unit_price_hkd: price });
function laborHtml(container) { return container.innerHTML.split('<section style="margin-top:24px" aria-label="人工 / 其他工序">')[1]; }

test('labor editor hides fixtures while edits, delete and save retain original row identities', async () => {
  const labor = [row('装工人工（半成品）', 8), row('生产夹具', 9), row('拆查货', 2), row('裝工人工（包裝）', 3)];
  const e = editor(labor);
  assert.doesNotMatch(laborHtml(e.container), /生产夹具|不计入报客价/);
  assert.match(laborHtml(e.container), /data-block="labor" data-row="2" data-field="quantity"/);
  e.listeners.get('input')({ target: { dataset: { block: 'labor', row: '2', field: 'quantity' }, value: '5', type: 'number', validity: { badInput: false } } });
  e.listeners.get('click')({ target: { closest: () => ({ dataset: { remove: 'labor', row: '0' } }) } });
  assert.doesNotMatch(laborHtml(e.container), /生产夹具|装工人工（半成品）/);
  assert.match(laborHtml(e.container), /data-block="labor" data-row="1" data-field="quantity" value="5"/);
  await e.scope.editor.save(1, false);
  assert.deepEqual(e.saved[0].blocks.labor, [labor[1], { ...labor[2], quantity: 5 }, labor[3]]);
});

test('fixture-only labor shows an empty list and hides Chinese and English variants without hiding real processes', () => {
  const e = editor([row('生產夾具（費用）'), row('production fixture'), row('Production-Fixtures allowance')]);
  const html = laborHtml(e.container);
  assert.match(html, /暂无明细/);
  assert.doesNotMatch(html, /data-remove="labor"|生產夾具|production fixture|Production-Fixtures/);
  const actual = editor([row('Assembly'), row('拆查货'), row('Other process')]);
  assert.match(laborHtml(actual.container), /Assembly/);
  assert.match(laborHtml(actual.container), /拆查货/);
  assert.match(laborHtml(actual.container), /Other process/);
});
