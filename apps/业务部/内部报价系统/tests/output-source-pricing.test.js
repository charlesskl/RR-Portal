'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { buildOutputWorkbook } = require('../backend/services/nexusOutputTemplate');
const { calculateQuoteCosts } = require('../backend/services/quoteCostSummary');
const { boundOverride } = require('../backend/services/outputWorkbookOverrides');
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
function fixture() {
  const payloads = {
    sales: { header: { fx_rmb_hkd: 0.85, fx_hkd_usd: 7.75 }, shipping: { markup_x: 1.2,
      sew_markup_x: 1.11, elec_markup_x: 1.15, surtax_markup_x: 1.25, divisor: 0.98,
      scenarios: [{ name: '出厂价', is_factory: true }, { name: '盐田40柜' }] } },
    engineering: { hardware: [{ name: '螺丝', qty: 2, unit_price_rmb: 0.1 }],
      carton_calc: { cl: 18, cw: 12, ch: 10, qty: 12, paper_rate: 2.75 },
      mold_costs: { items: [{ price_rmb: 28000 }], fx_rmb_usd: 7.8, amortization_qty: 60000,
        customer_subsidy_usd: 5000, prototype_fee_usd: 100, prototype_amortization_qty: 50000,
        testing_fee_usd: 10, testing_amortization_qty: 2000 } },
    assembly: { assembly_labor: [{ name: '旧装配', qty: 1, unit_price: 2.6 }], packaging_labor: [{ name: '旧包装', qty: 1, unit_price: 0.4 }] },
    painting: { painting_items: [{ name: '喷油', spray_qty: 2, spray_unit: 0.4 }] },
    sewing: { sewing_groups: [{ category: '车衣', items: [{ usage: 2, mat_price: 3, markup: 1 }] }] },
    electronic: { electronics: [{ name: '电子件', qty: 1, unit_price_rmb: 1 }] },
  };
  return { quote: { qty: 5000 }, sections: Object.entries(payloads).map(([dept, p]) => ({ dept, payload_json: JSON.stringify(p) })) };
}
function priceCells(wb) {
  const ws = wb.getWorksheet('报价明细'); let quoteRow, surtax;
  ws.eachRow(row => {
    if (String(row.getCell(2).value).startsWith('报价（MOQ')) quoteRow = row.number;
    if (row.getCell(3).value === '附加税 0.4%') surtax = row.getCell(4);
  });
  return { ws, usd: ws.getCell(quoteRow + 1, 5), surtax };
}
test('output uses saved separate markups, exchange rate, all shares and the customer freight scenario', async () => {
  const args = fixture(), expected = calculateQuoteCosts(args.quote, args.sections);
  const wb = await buildOutputWorkbook(args), actual = priceCells(wb);
  close(actual.usd.result, expected.detailPricing.quotedUsd);
  close(actual.surtax.result, expected.detailPricing.surtaxHkd);
  assert.ok(actual.surtax.formula, 'tax is calculated from the same live source chain');
  const labels = []; actual.ws.eachRow(r => labels.push(r.getCell(10).text));
  for (const label of ['车缝码点', '电子码点', '附加税码点', '模具摊费 USD/件', '手板摊费 USD/件', '测试摊费 USD/件']) assert.ok(labels.includes(label));
});
test('editing a source cost recalculates source pricing and tax without a circular cached-tax dependency', async () => {
  const args = fixture(), base = await buildOutputWorkbook(args), original = priceCells(base);
  let address; original.ws.eachRow(r => { if (r.getCell(3).value === '旧装配') address = r.getCell(4).address; });
  const changed = await buildOutputWorkbook({ ...args, overrides: [{ sheet_name: '报价明细', cell_address: address,
    value_json: JSON.stringify(boundOverride(base, '报价明细', address, 4, 'assembly')) }] });
  const section = args.sections.find(s => s.dept === 'assembly'), payload = JSON.parse(section.payload_json);
  payload.assembly_labor[0].unit_price = 4; section.payload_json = JSON.stringify(payload);
  const expected = calculateQuoteCosts(args.quote, args.sections), actual = priceCells(changed);
  close(actual.usd.result, expected.detailPricing.quotedUsd);
  close(actual.surtax.result, expected.detailPricing.surtaxHkd);
  assert.ok(actual.usd.result > original.usd.result);
});
test('an empty assembly source does not resurrect saved assembly fees from a summary snapshot', async () => {
  const args = fixture(); args.sections.find(s => s.dept === 'assembly').payload_json = '{}';
  const sales = args.sections.find(s => s.dept === 'sales'), p = JSON.parse(sales.payload_json);
  p.pricing_summary = { t3: { assembly_labor: 99 } }; sales.payload_json = JSON.stringify(p);
  const wb = await buildOutputWorkbook(args), ws = wb.getWorksheet('报价明细');
  const rows = []; ws.eachRow(r => { if (r.getCell(2).text === '装配工') rows.push(r.number); });
  assert.deepEqual(rows, []);
});

test('all eight transport scenarios preserve independent markups and the HKD exchange rate', async () => {
  const args = fixture();
  const section = args.sections.find(s => s.dept === 'sales'), sales = JSON.parse(section.payload_json);
  sales.shipping.scenarios = ['盐田40柜', '盐田20柜', '盐田10吨', '盐田5吨', '香港40柜', '香港20柜', '香港10吨', '香港5吨'].map(name => ({ name }));
  section.payload_json = JSON.stringify(sales);
  const expected = calculateQuoteCosts(args.quote, args.sections).detailPricing;
  const wb = await buildOutputWorkbook(args), { ws, usd } = priceCells(wb);
  const rates = [];
  ws.eachRow(row => row.eachCell(cell => {
    if (!cell.outputPricingParameter) return;
    rates.push(cell.value);
    if (cell.outputPricingParameter.path[1] === 'fx_hkd_usd') {
      assert.equal(require('../backend/services/outputCellCalculation').outputCellUpdate({ value: 0 }, cell), null);
    }
  }));
  assert.deepEqual(rates, [1.11, 1.15, 1.25, 7.75]);
  close(usd.result, expected.quotedUsd);
});

test('Indonesia retains its entered freight and missing carton volume uses the detail pricing basis', async () => {
  for (const scenario of [{name: '印尼40柜', base_rmb: 2.5}, {name: '盐田40柜'}]) {
    const args = fixture();
    const section = args.sections.find(s => s.dept === 'sales'), sales = JSON.parse(section.payload_json);
    sales.shipping.scenarios = [scenario]; section.payload_json = JSON.stringify(sales);
    const eng = args.sections.find(s => s.dept === 'engineering'), engineering = JSON.parse(eng.payload_json);
    delete engineering.carton_calc; eng.payload_json = JSON.stringify(engineering);
    const expected = calculateQuoteCosts(args.quote, args.sections).detailPricing;
    const wb = await buildOutputWorkbook(args), { usd } = priceCells(wb);
    close(usd.result, expected.quotedUsd);
  }
});
