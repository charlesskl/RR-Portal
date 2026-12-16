'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { createJazModel, calculateJazModel } = require('../server/services/jaz-model');
const { buildJazWorkbook, exportJazVersion } = require('../server/services/jaz-exporter');

function fixture() {
  const model = createJazModel({ item_no: 'JAZ-SYNTHETIC', product_description: 'Synthetic quotation',
    quote_date: '2026-12-10', case_pack: 12, vendor_name: 'Synthetic Vendor' });
  Object.assign(model.pricing, { fx_hkd_per_usd: 10, fx_rmb_per_hkd: .85, injection_factor: 1.08,
    main_multiplier: 1.2, electronic_multiplier: 1.1, divisor: .98, surcharge_hkd: .1, decoration_conversion: 'divide_098_78', material_price_basis: 'jaz_common_2024_c', material_conversion: 'divide_098_78', service_conversion: 'divide_098_78', labor_cost_basis: 'exclude_production_fixture',
    mold_amortization_usd: .02, template_markup_pct: .15 });
  model.blocks.plastic = [{ description: 'Shell', quantity: 2, weight_g: 10, loss_factor: 1.03,
    material_hkd_per_g: .1, machine_hkd: .5, target_qty: 3200, material: 'ABS', mold_no: 'SYNTHETIC-M1' }];
  model.blocks.decoration = [{ description: 'Print', quantity: 1, unit_price_hkd: 2 }];
  model.decoration_operations = { clamp: 2, print: 1, wipe: 0, edge: 0, spray: 0 };
  model.blocks.purchased = [{ description: 'Screw', quantity: 2, unit_price_hkd: 3 }];
  model.blocks.electronic = [
    { description: 'PCBA', quantity: 1, unit_price_hkd: 4, pricing_group: 'special' },
    { description: 'LED', quantity: 2, unit_price_hkd: 1, pricing_group: 'main' },
  ];
  model.blocks.fabric = [{ description: 'Cloth', quantity: 2, unit_price_hkd: .85, width: '44/45 in', color: 'Blue', moq: 5000 }];
  model.blocks.packaging = [{ description: 'Gift box', quantity: 1, unit_price_hkd: 1 }];
  model.blocks.transport = [{ description: 'Delivery', quantity: 1, unit_price_hkd: .5 }];
  model.blocks.labor = [{ description: 'Assembly', quantity: 1, unit_price_hkd: 2 }];
  return model;
}
function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9 * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
}

// Evaluate the writer's arithmetic independently of formula caches. Only the
// controlled arithmetic and SUM formulas emitted by this exporter are accepted.
function evaluator(workbook) {
  const visiting = new Set();
  function value(sheetName, address) {
    const id = `${sheetName}!${address}`;
    if (visiting.has(id)) throw new Error(`Circular formula: ${id}`);
    const cell = workbook.getWorksheet(sheetName).getCell(address);
    if (!cell.formula) return typeof cell.value === 'number' ? cell.value : 0;
    visiting.add(id);
    let expression = cell.formula.replace(/\$/g, '');
    while (expression.includes('SUM(')) {
      const start=expression.indexOf('SUM(');let end=start+4,depth=1;
      for(;depth&&end<expression.length;end++){if(expression[end]==='(')depth++;else if(expression[end]===')')depth--;}
      assert.equal(depth,0);
      const args=expression.slice(start+4,end-1).replace(/([A-Z]+)(\d+):([A-Z]+)(\d+)/g,(_,a,r,b,e)=>{
        assert.equal(a,b);return Array.from({length:Number(e)-Number(r)+1},(_,i)=>a+(Number(r)+i)).join('+');
      });
      expression=expression.slice(0,start)+'('+args.split(',').join('+')+')'+expression.slice(end);
    }
    expression = expression.replace(/(?:'([^']+)'|([A-Za-z_][A-Za-z_0-9 ]*))!([A-Z]+\d+)/g,
      (_, quoted, plain, reference) => `(${value(quoted || plain, reference)})`);
    expression = expression.replace(/\b[A-Z]+\d+\b/g, reference => `(${value(sheetName, reference)})`);
    assert.match(expression, /^[0-9eE+*/().\s-]+$/);
    const result = Function(`"use strict"; return (${expression});`)();
    visiting.delete(id);
    assert.ok(Number.isFinite(result), `${id} did not calculate`);
    return result;
  }
  return value;
}

test('JAZ preserves customer sheets and prices material and injection labor once', async () => {
  const model = fixture(), original = JSON.stringify(model);
  const wb = await buildJazWorkbook(model), pce = wb.getWorksheet('PCE'), vqf = wb.getWorksheet('VQF(CN)');
  const expected = calculateJazModel(model);
  assert.equal(JSON.stringify(model), original);
  assert.deepEqual(wb.worksheets.map(s => s.name), ['VQF(CN)', 'PCE', 'tool plan']);
  assert.equal(wb.model.media.length, 2);
  assert.equal(pce.getCell('C9').value, 'Mold Identifier');
  for (let row = 10; row <= 35; row++) assert.equal(pce.getCell(`C${row}`).value, null);
  assert.equal(wb.getWorksheet('tool plan').getCell('B5').value, 'SYNTHETIC-M1');
  near(pce.getCell('Q10').result, 2 * 10 * 1.03 * 2.0439 / 1000);
  near(pce.getCell('J10').result, 1.08/.98/7.8);
  near(pce.getCell('Q104').result, 1.08/.98/7.8);
  near(pce.getCell('Q119').result, 3.08/.98/7.8);
  assert.equal(pce.getCell('Q104').formula, 'J36');
  assert.equal(pce.getCell('A100').value, 'Total Purchased Parts Cost');
  assert.equal(pce.getCell('N131').value, null);
  assert.equal(wb.getWorksheet('tool plan').getCell('G5').value, null, 'Resin is not a supplied mold-steel grade');
  assert.equal(pce.getCell('Q118').value, null, 'Tooling must never be hidden in labor');
  near(pce.getCell('Q129').result, expected.totals.raw_usd);
  near(pce.getCell('Q131').result, expected.totals.final_usd);
  near(evaluator(wb)('VQF(CN)', 'E50'), expected.totals.final_usd);
  assert.equal(vqf.getCell('D52').value, null); assert.equal(vqf.getCell('F52').value, null);
  assert.equal(vqf.getCell('E25').value, null); assert.equal(vqf.getCell('E48').value, null);
});

test('detail formulas follow FX, separate electronic markup, divisor, surcharge, tooling and zero quantity', async () => {
  const cases = [
    ['B2', 20, m => { m.pricing.fx_hkd_per_usd = 20; }],
    ['B5', 0, m => { m.pricing.main_multiplier = 0; }],
    ['B6', 1.4, m => { m.pricing.electronic_multiplier = 1.4; }],
    ['B7', 1.1, m => { m.pricing.divisor = 1.1; }],
    ['B8', 0, m => { m.pricing.surcharge_hkd = 0; }],
    ['B9', 0, m => { m.pricing.mold_amortization_usd = 0; }],
    ['G2', 20, m => { m.blocks.plastic[0].weight_g = 20; }],
  ];
  for (const [cell, next, change] of cases) {
    const model = fixture();
    change(model);
    const wb = await buildJazWorkbook(model);
    near(evaluator(wb)('VQF(CN)', 'E50'), calculateJazModel(model).totals.final_usd);
  }
  const model = fixture(), wb = await buildJazWorkbook(model);
  wb.getWorksheet('PCE').getCell('P10').value = 0;
  model.blocks.plastic[0].quantity = 0;
  near(evaluator(wb)('PCE', 'Q131'), calculateJazModel(model).totals.final_usd);
});

test('template mode exempts purchased costs, preserves zero markup and needs no detail-only fields', async () => {
  const model = fixture();
  model.pricing = { mode: 'template', fx_hkd_per_usd: 10, injection_factor: 1.08, template_markup_pct: 0, decoration_conversion: 'divide_098_78', material_price_basis: 'jaz_common_2024_c', material_conversion: 'divide_098_78', service_conversion: 'divide_098_78', labor_cost_basis: 'exclude_production_fixture' };
  const wb = await buildJazWorkbook(model), pce = wb.getWorksheet('PCE');
  assert.equal(pce.getCell('Q131').formula, '(Q129-Q123)*(1+O131)+Q123');
  near(evaluator(wb)('PCE', 'O131'), 0);
  near(evaluator(wb)('PCE', 'Q131'), calculateJazModel(model).totals.raw_usd);
  pce.getCell('O131').value = .15;
  model.pricing.template_markup_pct = .15;
  near(evaluator(wb)('PCE', 'Q131'), calculateJazModel(model).totals.final_usd);
});

test('MOQ, LCL zero, case pack and explicit dimensions stay independent from order quantity', async () => {
  const model = fixture();
  Object.assign(model.header, { order_quantity: 60000, moq: 5000, lcl_unit_price_usd: 0,
    master_carton_dimensions_in: [12, 15, 18], retail_box_dimensions_in: [1, 2, 3] });
  let wb = await buildJazWorkbook(model), vqf = wb.getWorksheet('VQF(CN)');
  assert.equal(vqf.getCell('E25').value, 5000); assert.equal(vqf.getCell('E48').value, 0);
  assert.equal(vqf.getCell('B40').value, 12); assert.equal(vqf.getCell('B38').value, null);
  assert.equal(vqf.getCell('B42').value, null); assert.equal(vqf.getCell('B44').value, '12 × 15 × 18 in');
  model.header.lcl_price_usd = .05;
  wb = await buildJazWorkbook(model);
  assert.equal(wb.getWorksheet('VQF(CN)').getCell('E48').value, .05);
  delete model.header.lcl_price_usd;
  delete model.header.moq; delete model.header.lcl_unit_price_usd;
  wb = await buildJazWorkbook(model); vqf = wb.getWorksheet('VQF(CN)');
  assert.equal(vqf.getCell('E25').value, null); assert.equal(vqf.getCell('E48').value, null);
});

test('seven fabric rows survive merges and workbook roundtrip with independent quantity and unit cost', async () => {
  const model = fixture();
  model.blocks.fabric = Array.from({ length: 7 }, (_, i) => ({ description: `Fabric ${i}`, quantity: i + 1,
    unit_price_hkd: 2, width: '44/45', fabric_type: 'Cotton', color: `C${i}`, moq: 100 + i }));
  const bytes = await exportJazVersion(model), wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const pce = wb.getWorksheet('PCE');
  const headerRule = pce.conditionalFormattings.find(item => item.ref === 'A9:Q9').rules[0];
  assert.equal(headerRule.type, 'expression');
  assert.equal(headerRule.operator, undefined);
  assert.deepEqual(headerRule.formulae, ['LEN(TRIM(A9))>0']);
  for (let i = 0; i < 7; i++) {
    const r = 71 + i;
    assert.equal(pce.getCell(`A${r}`).value, r === 77 ? 'Other (Please Specify)' : `Fabric ${i}`);
    if(r===77){
      assert.equal(pce.getCell('K77').master.address,'C77');
      assert.match(pce.getCell('C77').value,/^Fabric 6; Usage: 7; Width: 44\/45; Type: Cotton; Color: C6; MOQ: 106/);
      assert.equal(pce.getCell('O77').master.address,'O77');
    }else{
      assert.equal(pce.getCell(`K${r}`).master.address,`K${r}`);
      assert.equal(pce.getCell(`O${r}`).master.address,`N${r}`);
      assert.equal(pce.getCell(`D${r}`).value,'44/45');
      assert.equal(pce.getCell(`I${r}`).value,`C${i}`);
      assert.equal(pce.getCell(`Q${r}`).formula,`K${r}*N${r}`);
    }
    near(pce.getCell(`Q${r}`).result, (i + 1) * 2 / .98 / 7.8);
  }
  near(evaluator(wb)('VQF(CN)', 'E50'), calculateJazModel(model).totals.final_usd);
});

test('all 25 supplied plastic/tool rows are retained; capacity overflow is a clear 400', async () => {
  const model = fixture();
  model.blocks.plastic = Array.from({ length: 25 }, (_, i) => ({ ...model.blocks.plastic[0], description: `Part ${i}`, mold_no: `M${i}` }));
  const wb = await buildJazWorkbook(model);
  assert.equal(wb.getWorksheet('PCE').getCell('B34').value, 'Part 24');
  const roundtrip = new ExcelJS.Workbook();
  await roundtrip.xlsx.load(await wb.xlsx.writeBuffer());
  const pce = roundtrip.getWorksheet('PCE');
  assert.deepEqual(Array.from({ length: 25 }, (_, i) => pce.getCell(`A${i + 10}`).value),
    Array.from({ length: 25 }, (_, i) => `T${String(i + 1).padStart(2, '0')}`));
  assert.equal(pce.getCell('A35').value, null, 'Unused plastic row must stay blank');
  assert.equal(wb.getWorksheet('tool plan').getCell('B29').value, 'M24');
  model.blocks.purchased = Array.from({ length: 8 }, (_, i) => ({ description: `Purchase ${i}`, quantity: 1, unit_price_hkd: 1 }));
  await assert.rejects(buildJazWorkbook(model), e => e.status === 400 && /purchased.*7/.test(e.message));
});

test('blank draft and malformed input cannot be exported as an apparent zero quotation', async () => {
  await assert.rejects(buildJazWorkbook(createJazModel({ item_no: 'DRAFT' })), e => e.status === 400);
  const model = fixture(); model.blocks.plastic[0].quantity = -1;
  await assert.rejects(buildJazWorkbook(model), e => e.status === 400);
  const explicitZero = fixture();
  for (const block of Object.values(explicitZero.blocks)) for (const row of block) row.quantity = 0;
  explicitZero.pricing.surcharge_hkd = 0; explicitZero.pricing.mold_amortization_usd = 0;
  const wb = await buildJazWorkbook(explicitZero);
  assert.equal(wb.getWorksheet('PCE').getCell('Q131').result, 0);
});

test('version export uses only an explicit model loader and never opens a database implicitly', async () => {
  let loaded;
  const bytes = await exportJazVersion(123, { loadModel(id) { loaded = id; return fixture(); } });
  assert.equal(loaded, 123); assert.ok(Buffer.isBuffer(bytes));
  await assert.rejects(exportJazVersion(123), e => e.status === 400 && /loadModel/.test(e.message));
});

test('tooling preserves independent allocation arithmetic without a parameter worksheet', async () => {
  const model = fixture();
  model.tooling = { quoted_tooling_usd: 500, computed_tooling_hkd: 7800,
    reference_tooling_usd: 7800 / 7.75, tooling_fx_hkd_per_usd: 7.75,
    customer_subsidy_usd: 100, subsidy_fx_hkd_per_usd: 7.8,
    amortization_units: 200000, amortization_fx_hkd_per_usd: 7.8 };
  model.pricing.mold_amortization_usd = (7800 - 100 * 7.8) / 200000 / 7.8;
  const wb = await buildJazWorkbook(model);
  assert.equal(wb.getWorksheet('报价参数'), undefined);
  assert.match(wb.getWorksheet('PCE').getCell('Q131').formula, /7800/);
  assert.match(wb.getWorksheet('PCE').getCell('Q131').formula, /200000/);
  assert.equal(wb.getWorksheet('VQF(CN)').getCell('E38').value, 500);
  near(evaluator(wb)('VQF(CN)', 'E50'), calculateJazModel(model).totals.final_usd);
  const noAmort = calculateJazModel(model).totals.final_usd - model.pricing.mold_amortization_usd;
  const oldAmort = model.pricing.mold_amortization_usd;
  model.tooling.amortization_units = 100000;
  model.pricing.mold_amortization_usd = 2 * oldAmort;
  const revised = await buildJazWorkbook(model);
  near(evaluator(revised)('VQF(CN)', 'E50'), noAmort + 2 * oldAmort);
});


test('editable product headers appear on both customer sheets and electronics can remain unconfirmed', async () => {
  for (const [choice, expected] of [[true, 'Yes'], [false, 'No'], [null, null]]) {
    const m = fixture();
    Object.assign(m.header, { product_description: 'Customer-confirmed product', packaging_method: 'Customer-confirmed packaging', has_electronics: choice });
    const w = await buildJazWorkbook(m);
    const p = w.getWorksheet('PCE'), v = w.getWorksheet('VQF(CN)');
    assert.equal(p.getCell('C5').value, m.header.product_description);
    assert.equal(v.getCell('B7').value, m.header.product_description);
    assert.equal(p.getCell('C6').value, m.header.item_no);
    assert.equal(v.getCell('B11').value, m.header.item_no);
    assert.equal(p.getCell('G7').value, m.header.packaging_method);
    assert.equal(v.getCell('B20').value, m.header.packaging_method);
    assert.equal(p.getCell('G6').value, expected);
    assert.equal(v.getCell('B15').value, expected);
    near(p.getCell('Q131').result, calculateJazModel(m).totals.final_usd);
  }
  const invalid = fixture(); invalid.header.has_electronics = 'false';
  await assert.rejects(buildJazWorkbook(invalid), /has_electronics/);
});


test('JAZ common machine basis fills specifications and common USD hourly rates without changing costs', async () => {
  const { findJazMachineBasis } = require('../server/services/jaz-machine-basis');
  assert.equal(findJazMachineBasis('10A').label, '10A (80T)');
  assert.equal(findJazMachineBasis(' 14a （ 150T ） ').rate_usd_per_hour, 10.37);
  assert.equal(findJazMachineBasis('10A (150T)'), null, 'Conflicting tonnage must not be guessed');
  assert.equal(findJazMachineBasis('10A-14A'), null);
  const model = fixture();
  const cases = [['10A', '10A (80T)', 8.05], ['14A', '14A (150T)', 10.37],
    ['20A', '20A (200T)', 12.0653540008379], ['24A', '24A (260T)', 13.6399545155306],
    ['32A', '32A (400T)', 15.4587], ['UNKNOWN', 'UNKNOWN', 0]];
  model.blocks.plastic = cases.map(([machine]) => ({ ...model.blocks.plastic[0], machine_type: machine, machine_hourly_usd: 0 }));
  const before = JSON.stringify(model);
  const expected = calculateJazModel(model);
  const wb = await buildJazWorkbook(model), pce = wb.getWorksheet('PCE');
  cases.forEach(([, label, rate], i) => {
    assert.equal(pce.getCell(`D${i + 10}`).value, label);
    near(pce.getCell(`I${i + 10}`).value, rate);
    near(pce.getCell(`J${i + 10}`).result, expected.blocks.plastic.rows[i].machine_usd);
    assert.doesNotMatch(pce.getCell(`J${i + 10}`).formula, /报价参数/);
  });
  assert.equal(pce.getCell('I10').note, undefined);
  const reloaded=new ExcelJS.Workbook();await reloaded.xlsx.load(await wb.xlsx.writeBuffer());
  assert.equal(reloaded.getWorksheet('PCE').getCell('I10').note, undefined);
  near(evaluator(wb)('PCE', 'Q131'), expected.totals.final_usd);
  assert.equal(JSON.stringify(model), before);
});


test('agreed original PCE formulas survive roundtrip and recalculate with hourly inputs', async () => {
  const { withJazTemplateFormulas } = require('../server/services/jaz-model');
  const m = fixture();
  Object.assign(m.blocks.plastic[0], { machine_type: '14A', sets_per_toy: 2, target_qty: 3000, cycle_time_sec: 999 });
  const model = withJazTemplateFormulas(m), expected = calculateJazModel(model);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await exportJazVersion(model));
  const pce = wb.getWorksheet('PCE'), vqf = wb.getWorksheet('VQF(CN)');
  assert.deepEqual(wb.worksheets.map(s => s.name), ['VQF(CN)', 'PCE', 'tool plan']);
  for (const sheet of wb.worksheets) sheet.eachRow(row => row.eachCell(cell => {
    assert.doesNotMatch(cell.formula || '', /报价参数|#REF!/);
  }));
  assert.equal(pce.getCell('H10').formula, '60*60*22/3000*1.05');
  near(pce.getCell('H10').result, 27.72);
  assert.equal(pce.getCell('J10').formula, 'I10*H10/3600/F10');
  assert.equal(pce.getCell('O10').formula, 'M10*L10/1000');
  assert.equal(pce.getCell('N10').formula, 'M10/2.2');
  assert.equal(pce.getCell('Q10').formula, 'O10*P10');
  assert.equal(pce.getCell('Q131').formula, '(Q129-Q123)*(1+O131)+Q123');
  assert.equal(pce.getCell('O131').value, .15);
  assert.equal(vqf.getCell('E50').formula, 'E48');
  assert.equal(vqf.getCell('E57').formula, 'B57');
  assert.equal(pce.getCell('I10').note, undefined);
  near(evaluator(wb)('PCE','Q131'), expected.totals.final_usd);
  pce.getCell('H10').value = { formula: '60*60*22/1500*1.05' };
  model.blocks.plastic[0].target_qty = 1500;
  near(evaluator(wb)('VQF(CN)','E50'), calculateJazModel(model).totals.final_usd);
  pce.getCell('L10').value = 20.6; model.blocks.plastic[0].weight_g = 20;
  near(evaluator(wb)('VQF(CN)','E50'), calculateJazModel(model).totals.final_usd);
});

test('spray usage sums operations and allocates existing total once under the original captions', async () => {
  const m=fixture();m.blocks.decoration=[{description:'Paint',quantity:1,unit_price_hkd:5.1},{description:'Spray labour',quantity:1,unit_price_hkd:11.9}];
  m.decoration_operations={clamp:11,print:0,wipe:12,edge:16,spray:10};
  const expected=calculateJazModel(m), original=JSON.stringify(m), w=new ExcelJS.Workbook();await w.xlsx.load(await exportJazVersion(m));const p=w.getWorksheet('PCE');
  assert.equal(p.getCell('A39').value,'Example: Plate:');assert.equal(p.getCell('A40').value,'Book:');
  assert.equal(p.getCell('M39').value,49);assert.equal(p.getCell('M40').value,null);assert.equal(p.getCell('Q40').value,null);
  near(evaluator(w)('PCE','N39'),17/.98/7.8/49);near(evaluator(w)('PCE','Q48'),17/.98/7.8);
  assert.equal(p.getCell('N39').formula,'17/0.98/7.8/M39');
  near(evaluator(w)('PCE','Q131'),expected.totals.final_usd);assert.equal(JSON.stringify(m),original);
  p.getCell('M39').value=98;
  near(evaluator(w)('PCE','Q48'),17/.98/7.8);
  near(evaluator(w)('PCE','N39'),17/.98/7.8/98);
  m.decoration_operations.print=null;await assert.rejects(buildJazWorkbook(m),/补齐/);
  m.decoration_operations={clamp:0,print:0,wipe:0,edge:0,spray:0};await assert.rejects(buildJazWorkbook(m),/总次数须大于0/);
  m.decoration_operations.clamp=-1;await assert.rejects(buildJazWorkbook(m),/非负整数/);
});

test('material USD/kg follows common C-column prices, loss weights and live material formulas', async () => {
  const {withJazCustomerPricing}=require('../server/services/jaz-model');
  const {findJazMaterialBasis}=require('../server/services/jaz-material-basis');
  const cases=[['PP',1.7],['ABS',2.0439],['C–ABS',2.8387],['C-PP',1.9871],['PVC',1.9303],['PS',3.1263],['TPR',4.5703],['POM',3.8369],['K料（无腊）',3.8044],['K料（有腊）',2.9264],['POE',4.8258],['HDPE',2.271]];
  const m=fixture();m.blocks.plastic=cases.map(([material],i)=>({...m.blocks.plastic[0],material,description:'Part '+i,material_hkd_per_g:99}));
  const original=JSON.stringify(m), expected=calculateJazModel(withJazCustomerPricing(m));
  const w=new ExcelJS.Workbook();await w.xlsx.load(await exportJazVersion(m));const p=w.getWorksheet('PCE');
  for(let i=0;i<cases.length;i++){const r=i+10, rate=cases[i][1];assert.equal(p.getCell('M'+r).value,rate);near(evaluator(w)('PCE','Q'+r),2*10*1.03*rate/1000);assert.equal(p.getCell('N'+r).formula,`M${r}/2.2`);}
  near(evaluator(w)('PCE','Q131'),expected.totals.final_usd);assert.equal(JSON.stringify(m),original);
  assert.equal(findJazMaterialBasis(' POM 100P ').price_usd_per_kg,3.8369);
  for(const material of ['K料','ABS/PVC','ABS-FR'])assert.equal(findJazMaterialBasis(material),null);
  p.getCell('M10').value=2;near(evaluator(w)('PCE','Q10'),2*10*1.03*2/1000);
});


test('HKD material formulas convert once by /0.98/7.8, including zero quantities, while USD reference prices stay USD', async () => {
  const model=fixture(), wb=new ExcelJS.Workbook();
  await wb.xlsx.load(await exportJazVersion(model));
  const p=wb.getWorksheet('PCE'), value=evaluator(wb);
  for(const [key,row,qtyCol,unitCol] of [['purchased',51,'M','N'],['electronic',61,'M','N'],['fabric',71,'K','N'],['packaging',82,'M','N'],['transport',94,'M','N']]) {
    const item=model.blocks[key][0], usd=item.quantity*item.unit_price_hkd/.98/7.8;
    assert.match(p.getCell(unitCol+row).formula,/\/0\.98\/7\.8$/);
    near(p.getCell('Q'+row).result,usd); near(value('PCE','Q'+row),usd);
    p.getCell(qtyCol+row).value=0; near(value('PCE','Q'+row),0);
    p.getCell(qtyCol+row).value=item.quantity*2; near(value('PCE','Q'+row),usd*2);
    p.getCell(qtyCol+row).value=item.quantity;
  }
  near(value('PCE','Q10'),2*10*1.03*2.0439/1000);
  near(value('PCE','Q100'),.5/.98/7.8);
  near(value('PCE','Q117'),2/.98/7.8);
  near(value('PCE','Q131'),calculateJazModel(model).totals.final_usd);
  for(const sheet of wb.worksheets) sheet.eachRow(row=>row.eachCell(cell=>assert.doesNotMatch(cell.formula||'',/报价参数|#REF!/)));
});


test('service export formulas recalculate quantity edits and do not reconvert hourly machine USD',async()=>{
  const {withJazTemplateFormulas}=require('../server/services/jaz-model');
  for(const hourly of [false,true]) {
    let m=fixture();m.blocks.labor=[{description:'Assembly',quantity:3,unit_price_hkd:7.644}];
    Object.assign(m.blocks.plastic[0],{machine_type:'10A',sets_per_toy:2,target_qty:3000});
    if(hourly)m=withJazTemplateFormulas(m);
    const w=new ExcelJS.Workbook();await w.xlsx.load(await exportJazVersion(m));
    const p=w.getWorksheet('PCE'),v=evaluator(w);
    assert.match(p.getCell('Q117').formula,/\/0\.98\/7\.8$/);
    near(p.getCell('Q117').result,3);near(v('PCE','Q117'),3);
    const machine=hourly?8.05*27.72/3600/2:2*.5*1.08/.98/7.8;
    near(v('PCE','J36'),machine);near(v('PCE','Q119'),3+machine);
    near(v('PCE','Q131'),calculateJazModel(m).totals.final_usd);
    if(hourly)assert.equal(p.getCell('J10').formula,'I10*H10/3600/F10');
    else assert.match(p.getCell('J10').formula,/\/0\.98\/7\.8$/);
    p.getCell('Q117').value={formula:'7.644*6/0.98/7.8'};m.blocks.labor[0].quantity=6;
    near(v('PCE','Q117'),6);near(v('PCE','Q131'),calculateJazModel(m).totals.final_usd);
    p.getCell('Q117').value={formula:'7.644*0/0.98/7.8'};m.blocks.labor[0].quantity=0;
    near(v('PCE','Q117'),0);near(v('PCE','Q131'),calculateJazModel(m).totals.final_usd);
  }
});


test('original template merges, cell styles, fixed operation labels and date display survive export',async()=>{
  const path=require('node:path'),baseline=new ExcelJS.Workbook();
  await baseline.xlsx.readFile(path.join(__dirname,'../server/templates/JAZ-PCE-template.xlsx'));
  const m=fixture();m.blocks.labor=[{description:'装工人工（包装）',quantity:1,unit_price_hkd:10},{description:'拆查货',quantity:1,unit_price_hkd:2},{description:'生产夹具',quantity:1,unit_price_hkd:3}];
  const w=new ExcelJS.Workbook();await w.xlsx.load(await exportJazVersion(m));
  for(const name of ['VQF(CN)','PCE','tool plan']){
    const b=baseline.getWorksheet(name),s=w.getWorksheet(name);
    const expected = [...b.model.merges].filter(range => name !== 'PCE' || !/^A(8[2-9]|90):[A-K]\1$/.test(range));
    if (name === 'PCE') for (let row=82;row<=90;row++) expected.push(`A${row}:K${row}`);
    assert.deepEqual([...s.model.merges].sort(), expected.sort());
    assert.deepEqual(s.pageSetup,b.pageSetup);
  }
  const p=w.getWorksheet('PCE'),b=baseline.getWorksheet('PCE');
  for(let row=71;row<=77;row++)for(let col=1;col<=17;col++)assert.deepEqual(p.getCell(row,col).style,b.getCell(row,col).style);
  for(let row=103;row<=118;row++)for(let col=1;col<=16;col++)if(b.getCell(row,col).value!=null)assert.deepEqual(p.getCell(row,col).value,b.getCell(row,col).value);
  near(evaluator(w)('PCE','Q117'),12/.98/7.8);assert.equal(p.getCell('Q118').value,null);
  assert.equal(p.getCell('C118').value,null);
  for(let r=103;r<=118;r++)for(let c=1;c<=17;c++)assert.doesNotMatch(String(p.getCell(r,c).value||''),/生产夹具/);
  assert.equal(w.getWorksheet('VQF(CN)').getCell('B57').numFmt,'mmm d, yyyy');
  assert.equal(p.getCell('I10').numFmt,b.getCell('I10').numFmt);
  near(evaluator(w)('PCE','Q131'),calculateJazModel(m).totals.final_usd);
  const JSZip=require('jszip'),zip=await JSZip.loadAsync(await exportJazVersion(m)),xml=await zip.file('xl/styles.xml').async('string');
  const first=xml.match(/<fonts[^>]*>\s*(<font[\s\S]*?<\/font>)/)[1];
  assert.match(first,/<name val="Arial"/);assert.match(first,/<sz val="10"/);
});

test('electronic cost overflow preserves all seven fees without overwriting the original specification boxes',async()=>{
  const m=fixture();m.blocks.electronic=Array.from({length:7},(_,i)=>({description:'Electronic '+i,quantity:i+1,unit_price_hkd:2,pricing_group:i%2?'special':'main'}));
  const w=new ExcelJS.Workbook();await w.xlsx.load(await exportJazVersion(m));const p=w.getWorksheet('PCE');
  for(const [cell,label]of Object.entries({A63:'Other (Please Specify)',A65:'Battery Spec',A66:'Speaker Spec',A67:'IC Spec',G65:'Battery Type',G66:'Speaker Type',E67:'IC Body',I67:'Seconds'}))assert.equal(p.getCell(cell).value,label);
  for(const cell of ['Q65','Q66','Q67'])assert.equal(p.getCell(cell).value,null);
  assert.equal(p.getCell('G65').fill.fgColor.argb,'FF0066CC');
  assert.equal(p.getCell('A65').fill.fgColor.argb,'FF000000');
  near(evaluator(w)('PCE','Q68'),56/.98/7.8);
  near(evaluator(w)('PCE','Q131'),calculateJazModel(m).totals.final_usd);
  const before=evaluator(w)('PCE','Q131');p.getCell('M61').value=2;m.blocks.electronic[0].quantity=2;
  assert.notEqual(evaluator(w)('PCE','Q131'),before);near(evaluator(w)('PCE','Q131'),calculateJazModel(m).totals.final_usd);
});


test('transport displays each quotation own freight and handling total once in the template FCL row',async()=>{
  for(const fees of [[{description:'Freight',quantity:2,unit_price_hkd:3},{description:'Handling',quantity:1,unit_price_hkd:4}],[{description:'Freight',quantity:1,unit_price_hkd:19.089627}],[{description:'Zero',quantity:0,unit_price_hkd:10}]]){
    const m=fixture();m.blocks.transport=fees;const before=JSON.stringify(m),w=new ExcelJS.Workbook();
    await w.xlsx.load(await exportJazVersion(m));const p=w.getWorksheet('PCE'),v=evaluator(w);
    const hkd=fees.reduce((s,r)=>s+r.quantity*r.unit_price_hkd,0),usd=hkd/.98/7.8;
    assert.equal(p.getCell('A94').value,'Yan Tian FCL');assert.equal(p.getCell('M94').value,1);
    near(p.getCell('N94').result,usd);near(v('PCE','Q94'),usd);near(v('PCE','Q100'),usd);
    assert.equal(p.getCell('A99').value,'Other (Please Specify)');
    for(let r=95;r<=99;r++)assert.equal(p.getCell('Q'+r).value,null);
    near(v('PCE','Q131'),calculateJazModel(m).totals.final_usd);
    assert.equal(JSON.stringify(m),before);
    p.getCell('M94').value=2;m.blocks.transport.forEach(row=>row.quantity*=2);
    near(v('PCE','Q100'),usd*2);near(v('PCE','Q131'),calculateJazModel(m).totals.final_usd);
  }
});
