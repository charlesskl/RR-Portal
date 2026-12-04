'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { buildOutputWorkbook } = require('../backend/services/nexusOutputTemplate');
const { calculateQuoteCosts } = require('../backend/services/quoteCostSummary');
const { boundOverride } = require('../backend/services/outputWorkbookOverrides');
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);
function fixture(ratios = { a: 2, b: 1 }, modes = { c: 'direct' }) {
  const molding = { injection_loss_pct: 3, product_mix_ratios: ratios, product_mix_modes: modes,
    injection: [
      { product_group_id: 'a', product_group_name: '产品甲', name: '甲件', material: 'PVC', weight_g: 10, material_unit_price: 0.02, shot_price: 0.4 },
      { product_group_id: 'a', product_group_name: '产品甲', name: '甲二件', material: 'ABS', weight_g: 5, material_unit_price: 0.02, shot_price: 0.2 },
      { product_group_id: 'b', product_group_name: '产品乙', name: '乙件', material: 'PVC', weight_g: 30, material_unit_price: 0.02, shot_price: 0.8, target_qty: 2000 },
      { product_group_id: 'c', product_group_name: '独立产品', name: '独立件', material: 'ABS', weight_g: 20, material_unit_price: 0.02, shot_price: 0.3 },
      { name: '未分组', material: 'ABS', weight_g: 4, material_unit_price: 0.02, shot_price: 0.1 },
    ] };
  return { quote: { qty: 5000, product_name: '分组报价' }, sections: [{ dept: 'molding', payload_json: JSON.stringify(molding) },
    { dept: 'painting', payload_json: JSON.stringify({ painting_items: [{ spray_qty: 2, spray_unit: 0.5 }] }) }], molding };
}
test('grouped quotations use the current detail layout and preserve weighted material and labor costs', async () => {
  for (const [ratios, modes] of [[{ a: 2, b: 1 }, { c: 'direct' }], [{ a: 0, b: 0, c: 0, __ungrouped__: 0 }, {}], [{}, { a: 'direct', b: 'direct', c: 'direct', __ungrouped__: 'direct' }]]) {
    const args = fixture(ratios, modes), before = JSON.stringify(args);
    const costs = calculateQuoteCosts(args.quote, args.sections);
    const wb = await buildOutputWorkbook(args), ws = wb.getWorksheet('报价明细');
    assert.equal(ws.getCell('B1').value, '料型');
    assert.equal(ws.columnCount, 20);
    assert.ok(wb.outputEditState.editable.size > 0);
    assert.match(wb.outputNotice, /原产品分组/);
    assert.equal(ws.getCell('N11').value, '产品甲');
    if (modes.a === 'direct') assert.equal(ws.getCell('O12').value, '—');
    else assert.equal(ws.getCell('O12').formula, 'O11');
    assert.equal(ws.getCell('J13').value, 2000, 'historical target_qty alias remains visible');
    close(ws.getCell('K17').result, costs.components.injection_labor);
    close(ws.getCell('L17').result, costs.components.imp_mat + costs.components.dom_mat);
    const lower = {};
    ws.eachRow(r => { if (['进口料价', '国内料价'].includes(r.getCell(3).value)) lower[r.getCell(3).value] = r.getCell(4).result; });
    close(lower['进口料价'], costs.components.imp_mat);
    close(lower['国内料价'], costs.components.dom_mat);
    assert.equal(JSON.stringify(args), before, 'preview must not modify original group source');
    const reopened = new ExcelJS.Workbook(); await reopened.xlsx.load(await wb.xlsx.writeBuffer());
    close(reopened.getWorksheet('报价明细').getCell('K17').result, costs.components.injection_labor);
  }
});
test('editing a grouped material amount flows through its original weight instead of adding every product', async () => {
  const args = fixture();
  const base = await buildOutputWorkbook(args), original = base.getWorksheet('报价明细');
  const next = await buildOutputWorkbook({ ...args, overrides: [{ sheet_name: '报价明细', cell_address: 'E11',
    value_json: JSON.stringify(boundOverride(base, '报价明细', 'E11', 20, 'molding')) }] });
  const ws = next.getWorksheet('报价明细');
  // a:b:ungrouped = 2:1:1, while c remains independent.
  close(ws.getCell('L17').result - original.getCell('L17').result, 10 * 1.03 * 0.02 * 2 / 4);
  assert.equal(next.outputEditState.conflicts.length, 0);
});
test('a single labeled group keeps full costs rather than dividing by its ratio', async () => {
  const args = fixture({ a: 5 });
  args.molding.injection = args.molding.injection.slice(0, 2);
  args.sections[0].payload_json = JSON.stringify(args.molding);
  const wb = await buildOutputWorkbook(args), ws = wb.getWorksheet('报价明细');
  close(ws.getCell('K17').result, 0.6);
  assert.equal(ws.getCell('Q11').value, 1);
});
