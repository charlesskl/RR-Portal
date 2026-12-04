'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { assemblyParameters, paintingParameters } = require('../backend/services/outputDepartmentParameters');
const Parameters = require('../frontend/department-cost-parameters');
const { outputCellUpdate } = require('../backend/services/outputCellCalculation');
const { calculateQuoteCosts } = require('../backend/services/quoteCostSummary');
const { buildOutputWorkbook } = require('../backend/services/nexusOutputTemplate');
const { serializeWorkbook } = require('../backend/services/workbookPreview');
const values = model => Object.fromEntries(model.fields.map(f => [f.id, f.value]));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('assembly parameters match legacy costs, actual step counts and average group shares', () => {
  const assembly = {
    assembly_base_rate: 240,
    assembly_labor: [{ name: '手工', qty: 2, unit_price: 0.3 }],
    assembly_step_groups: [
      { product: '排拉工序', steps: [{ name: '装嵌', count: 3 }, { name: '包装', count: 2 }], team: 2, qty: 1000, usage: 2, cost_mode: 'average' },
      { product: '其他产品', steps: [{ count: 1 }], team: 0.5, qty: 500, usage: 1, cost_mode: 'average' },
    ],
  };
  const legacy = assemblyParameters(assembly, {}, 'assembly_labor', 0);
  close(Parameters.validate(legacy, values(legacy)).value, 0.6);
  for (const index of [0, 1]) {
    const model = assemblyParameters(assembly, {}, 'assembly_step_groups', index);
    const group = assembly.assembly_step_groups[index];
    close(Parameters.validate(model, values(model)).value,
      240 * group.steps.reduce((s, step) => s + step.count, 0) * group.team / group.qty * group.usage / 3);
  }
  const model = assemblyParameters(assembly, {}, 'assembly_step_groups', 0);
  const input = values(model);
  input[model.fields.find(f => f.path.at(-1) === 'qty').id] = 2000;
  close(outputCellUpdate({ parameters: input }, { outputCalculation: model }).value, 0.8);
  assert.equal(outputCellUpdate({ value: 99 }, { outputCalculation: model }), null, 'cannot bypass parameters with a final amount');
  for (const bad of [-1, '', Infinity, {}, null]) {
    assert.equal(Parameters.validate(model, { ...input, p0: bad }), null);
  }
  assert.equal(Parameters.validate(model, { ...input, arbitrary: 9 }), null);
  const team = model.fields.find(f => f.path.at(-1) === 'team').id;
  assert.equal(Parameters.validate(model, { ...input, [team]: 0 }), null);
});

test('painting parameter models retain process totals, legacy prices, product averages and 70/30 allocation', () => {
  for (const painting of [
    { painting_items: [{ name: '主体', spray_qty: 2, spray_unit: 0.4, pad_qty: 3, pad_unit: 0.1 }] },
    { second_proc: [{ name: '旧工序', qty: 2, price: 0.6 }] },
    { painting_items: [
      { product_group_id: 'a', name: 'A', spray_qty: 2, spray_unit: 0.4 },
      { product_group_id: 'b', name: 'B', pad_qty: 1, pad_unit: 0.3 },
      { product_group_id: 'c', name: 'C', price: 0.2, qty: 2 },
    ], product_mix_ratios: { a: 2, b: 1 }, product_mix_modes: { c: 'direct' } },
    { painting_items: [{ name: '1号甲', spray_qty: 2, spray_unit: 0.4 }, { name: '2号乙', spray_qty: 1, spray_unit: 0.2 }] },
  ]) {
    const before = JSON.stringify(painting);
    const costs = calculateQuoteCosts({}, [{ dept: 'painting', payload_json: before }]);
    for (const component of ['painting_labor', 'paint_material']) {
      const model = paintingParameters(painting, component);
      close(Parameters.validate(model, values(model)).value, costs.components[component]);
    }
    assert.equal(JSON.stringify(painting), before, 'read must not mutate inferred group metadata');
  }
});

test('detail exposes editable source models at actual rows without changing historical source identities', async () => {
  const args = { quote: { qty: 5000 }, sections: [
    { dept: 'assembly', payload_json: JSON.stringify({ assembly_labor: [{ name: '排拉工序', qty: 2, unit_price: 0.5 }] }) },
    { dept: 'painting', payload_json: JSON.stringify({ painting_items: [{ name: '喷油', spray_qty: 2, spray_unit: 0.4 }] }) },
  ] };
  const wb = await buildOutputWorkbook(args);
  const detail = serializeWorkbook(wb, { editableCells: wb.outputEditState.editable }).find(s => s.name === '报价明细');
  for (const label of ['排拉工序', '喷油人工', '油漆']) {
    const row = detail.cells.find(c => c.column === 3 && c.value === label).row;
    const cell = detail.cells.find(c => c.column === 4 && c.row === row);
    assert.equal(cell.editable, true, label);
    assert.equal(cell.calculation.kind, 'source-parameters');
    close(Parameters.validate(cell.calculation, values(cell.calculation)).value, cell.rawValue);
    assert.equal(wb.getWorksheet('报价明细').getCell(cell.address).outputSourceIdentity[5]?.sourceParameters, undefined);
  }
});

test('table modal shows source fields, previews both cost types and sends parameter values instead of an amount', async () => {
  const fs = require('node:fs'), vm = require('node:vm');
  const nodes = new Map();
  let inputs = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', hidden: false, disabled: false,
      classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, focus() {}, select() {}, close() {},
      set innerHTML(html) {
        this.html = html;
        if (id !== 'source-calculation-steps') return;
        inputs = [...html.matchAll(/class="department-source-input" data-parameter="([^"]+)"[\s\S]*?value="([^"]*)"/g)]
          .map(match => ({ dataset: { parameter: match[1] }, value: match[2], addEventListener() {} }));
      },
    });
    return nodes.get(id);
  };
  let request;
  const context = vm.createContext({ URLSearchParams, location: { search: '?id=1', pathname: '/quote-output.html' },
    DepartmentCostParameters: Parameters, document: { getElementById: node, querySelectorAll: () => inputs },
    fetch: async (url, options) => {
      request = JSON.parse(options.body);
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  const source = fs.readFileSync(require.resolve('../frontend/quote-output.js'), 'utf8').split("element('clear-stale-output').onclick")[0];
  vm.runInContext(source + `;globalThis.openTest = cell => {
    state.data = {can_edit_output:true, revision:'revision', sheets:[{name:'报价明细'}]};
    state.selectedCell = cell; renderSourceCalculation(cell);
  }; loadOutput = async () => {}; showEditStatus = () => {};`, context);
  for (const component of ['painting_labor', 'paint_material']) {
    const model = paintingParameters({ painting_items: [{ name: '零件', spray_qty: 2, spray_unit: 0.5 }] }, component);
    context.openTest({ address: 'D50', calculation: model });
    assert.equal(inputs.length, 2);
    assert.match(node('source-calculation-steps').html, /散枪 数量/);
    assert.match(node('source-calculation-steps').html, /散枪 单价 HKD/);
    inputs[1].value = '0.8';
    vm.runInContext('updateDepartmentCalculationPreview()', context);
    close(Number(node('source-edit-value').value), 1.6 * (component === 'painting_labor' ? 0.7 : 0.3));
    await vm.runInContext('saveSourceEditor()', context);
    assert.deepEqual(request.parameters, { p0: 2, p1: 0.8 });
    assert.equal(request.base_revision, 'revision');
    assert.equal(request.value, undefined);
  }
});
