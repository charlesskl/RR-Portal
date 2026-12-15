'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createJazModel, validateJazModel, calculateJazModel } = require('../server/services/jaz-model');

function example() {
  const m = createJazModel({ item_no: 'SYNTHETIC-01' });
  Object.assign(m.pricing, { fx_hkd_per_usd: 10, fx_rmb_per_hkd: 0.8, injection_factor: 0.8, main_multiplier: 1.2, electronic_multiplier: 1.1, divisor: 0.9, surcharge_hkd: 1, mold_amortization_usd: 0.5, template_markup_pct: 0.2 });
  m.blocks.plastic.push({ description: 'Synthetic shell', quantity: 1, weight_g: 20, loss_factor: 1.1, material_hkd_per_g: 0.5, machine_hkd: 5 });
  for (const [block, description, quantity, price] of [['decoration', 'Paint', 2, 3], ['purchased', 'Clip', 1, 7], ['packaging', 'Box', 1, 8], ['transport', 'Freight allowance', 1, 2], ['labor', 'Assembly', 1, 3]]) m.blocks[block].push({ description, quantity, unit_price_hkd: price });
  m.blocks.electronic.push({ description: 'LED', quantity: 2, unit_price_hkd: 2, pricing_group: 'main' }, { description: 'PCBA', quantity: 1, unit_price_hkd: 9, pricing_group: 'special' });
  return m;
}

test('detail separates PCBA markup, adjusts machine exactly once, and adds amortization after division', () => {
  const m = example();
  const before = JSON.stringify(m);
  const c = calculateJazModel(m);
  assert.equal(c.blocks.plastic.total_hkd, 11);
  assert.equal(c.totals.machine_raw_hkd, 5);
  assert.equal(c.totals.machine_hkd, 4);
  assert.equal(c.blocks.labor.total_hkd, 7);
  assert.equal(c.blocks.labor.rows.filter(r => r.derived === 'injection').length, 1);
  assert.equal(c.totals.raw_hkd, 54);
  assert.equal(c.totals.main_hkd, 45);
  assert.equal(c.totals.special_hkd, 9);
  assert.ok(Math.abs(c.totals.final_usd - 7.733333333333333) < 1e-12);
  assert.equal(JSON.stringify(m), before, 'calculation must not mutate saved model');
});

test('template mode follows original PCE purchased-parts exclusion without detail taxes or amortization', () => {
  const m = example();
  m.pricing.mode = 'template';
  assert.ok(Math.abs(calculateJazModel(m).totals.final_usd - 6.34) < 1e-12);
});

test('empty and partial drafts save, empty draft totals are zero, complete export requires a fee', () => {
  const empty = createJazModel();
  assert.equal(calculateJazModel(empty).totals.final_usd, 0);
  assert.equal(calculateJazModel(empty).is_draft, true);
  assert.throws(() => validateJazModel(empty, { complete: true }), /item_no/);
  empty.header.item_no = 'DRAFT';
  assert.throws(() => validateJazModel(empty, { complete: true }), /至少需要/);
  empty.blocks.labor.push({ description: 'Pending', quantity: null, unit_price_hkd: null });
  assert.doesNotThrow(() => validateJazModel(empty));
  assert.throws(() => calculateJazModel(empty), /quantity/);
});

test('zero costs and zero markups remain valid explicit values', () => {
  const m = createJazModel({ item_no: 'ZERO' });
  Object.assign(m.pricing, { main_multiplier: 0, electronic_multiplier: 0 });
  m.blocks.labor.push({ description: 'No charge', quantity: 1, unit_price_hkd: 0 });
  assert.equal(calculateJazModel(m).totals.final_usd, 0);
});

test('rejects unsafe numeric values, wrong structures, unsupported mixed inputs and saved derived rows', () => {
  for (const value of [NaN, Infinity, -Infinity, -1, '2']) {
    const m = example(); m.blocks.packaging[0].unit_price_hkd = value;
    assert.throws(() => validateJazModel(m), /有限数字/);
  }
  for (const value of [null, [], 'bad']) assert.throws(() => validateJazModel(value), /对象/);
  const wrong = example(); wrong.blocks.plastic = {};
  assert.throws(() => validateJazModel(wrong), /数组/);
  const mixed = example(); mixed.blocks.assortment = [];
  assert.throws(() => validateJazModel(mixed), /不支持/);
  const headerMixed = example(); headerMixed.header.mixed = true;
  assert.throws(() => validateJazModel(headerMixed), /混装/);
  const special = example(); special.blocks.labor[0].pricing_group = 'special';
  assert.throws(() => validateJazModel(special), /仅电子/);
  const derived = example(); derived.blocks.labor[0].derived = 'injection';
  assert.throws(() => validateJazModel(derived), /派生/);
});

test('rejects zero FX/divisor and finite-input arithmetic overflow', () => {
  for (const field of ['fx_hkd_per_usd', 'fx_rmb_per_hkd', 'divisor']) {
    const m = example(); m.pricing[field] = 0;
    assert.throws(() => validateJazModel(m), /正有限/);
  }
  const m = example(); m.blocks.packaging[0].quantity = Number.MAX_VALUE;
  assert.throws(() => calculateJazModel(m), /溢出/);
});

test('validates visible header types and independent FCL/LCL values', () => {
  for (const [key, value] of [['vendor', {}], ['vendor', true], ['lcl_same_as_fcl', 'true'], ['fcl_price_usd', -2], ['lcl_price_usd', '3']]) {
    const m = example(); m.header[key] = value;
    assert.throws(() => validateJazModel(m), /header\./);
  }
  const m = example(); Object.assign(m.header, { vendor: 'Synthetic vendor', lcl_same_as_fcl: false, fcl_price_usd: 2, lcl_price_usd: 3 });
  assert.doesNotThrow(() => validateJazModel(m, { complete: true }));
});

test('tooling keeps independent conversions and rejects inconsistent allocation', () => {
  const m = example();
  m.tooling = { quoted_tooling_usd: 120, computed_tooling_hkd: 1000, reference_tooling_usd: 125, tooling_fx_hkd_per_usd: 8, customer_subsidy_usd: 50, subsidy_fx_hkd_per_usd: 10, amortization_units: 100, amortization_fx_hkd_per_usd: 10 };
  assert.doesNotThrow(() => validateJazModel(m, { complete: true }));
  assert.equal(calculateJazModel(m).totals.mold_amortization_usd, 0.5);
  m.tooling.amortization_units = 200;
  assert.throws(() => validateJazModel(m, { complete: true }), /分摊公式/);
  m.tooling.amortization_units = 0;
  assert.throws(() => validateJazModel(m), /正有限/);
});


test('agreed PCE formulas use hourly cost and loss weight, ignore source-only factors, and exempt purchased parts', () => {
  const { withJazTemplateFormulas } = require('../server/services/jaz-model');
  const original = example();
  Object.assign(original.blocks.plastic[0], { machine_type: '10A', cycle_time_sec: 999, target_qty: 2772, sets_per_toy: 2 });
  const m = withJazTemplateFormulas(original), c = calculateJazModel(m);
  const hourly = 8.05 * 30 / 3600 / 2;
  assert.equal(m.pricing.template_markup_pct, .15);
  assert.ok(Math.abs(c.totals.machine_usd - hourly) < 1e-12);
  assert.ok(Math.abs(c.totals.final_usd - (((11+6+8+4+9+2+3)/.98/7.8 + hourly) * 1.15 + 7/.98/7.8)) < 1e-12);
  m.pricing.injection_factor = 100; m.pricing.divisor = .01;
  m.pricing.main_multiplier = 100; m.pricing.surcharge_hkd = 1000;
  m.pricing.mold_amortization_usd = 100;
  assert.equal(calculateJazModel(m).totals.final_usd, c.totals.final_usd);
  m.blocks.plastic[0].target_qty = 1386;
  assert.ok(Math.abs(calculateJazModel(m).totals.final_usd - c.totals.final_usd - hourly * 1.15) < 1e-12);
  assert.equal(original.pricing.mode, 'detail', 'policy must not mutate the source reconciliation model');
  for (const value of [null, 0]) {
    m.blocks.plastic[0].sets_per_toy = value;
    assert.throws(() => calculateJazModel(m), /sets_per_toy/);
  }
  m.blocks.plastic[0].sets_per_toy = 2;
  m.blocks.plastic[0].machine_type = 'Unknown';
  assert.throws(() => calculateJazModel(m), /machine_hourly_usd/);
  m.blocks.plastic[0].machine_hourly_usd = 0;
  assert.equal(calculateJazModel(m).totals.machine_usd, 0);
});


test('decoration conversion uses its agreed 0.98 and 7.8 once and leaves HKD inputs and other conversions intact', () => {
  const {withJazDecorationConversion}=require('../server/services/jaz-model');
  for(const amount of [17,4.44,0]) {
    const m=createJazModel({item_no:'SPRAY-CURRENCY'});
    Object.assign(m.pricing,{mode:'template',fx_hkd_per_usd:10,template_markup_pct:.15});
    m.blocks.decoration=[{description:'Spray',quantity:1,unit_price_hkd:amount}];
    m.blocks.packaging=[{description:'Box',quantity:2,unit_price_hkd:5}];
    const converted=withJazDecorationConversion(m),c=calculateJazModel(converted),usd=amount/.98/7.8;
    assert.equal(c.blocks.decoration.total_hkd,amount);
    assert.ok(Math.abs(c.blocks.decoration.total_usd-usd)<1e-12);
    assert.equal(c.blocks.packaging.total_usd,1);
    assert.ok(Math.abs(c.totals.final_usd-(usd+1)*1.15)<1e-12);
    assert.equal(m.pricing.decoration_conversion,undefined);
  }
});


test('customer cost conversion covers HKD material and service groups while preserving source and reference USD', () => {
  const {withJazCustomerPricing,withJazTemplateFormulas}=require('../server/services/jaz-model');
  const m=example(); Object.assign(m.blocks.plastic[0],{target_qty:3000,machine_type:'10A',sets_per_toy:2});
  m.blocks.fabric=[{description:'Fabric',quantity:3,unit_price_hkd:2}];
  const source=JSON.stringify(m), converted=withJazCustomerPricing(m), c=calculateJazModel(converted);
  for(const key of ['decoration','purchased','electronic','fabric','packaging']) {
    const hkd=m.blocks[key].reduce((sum,row)=>sum+row.quantity*row.unit_price_hkd,0);
    assert.ok(Math.abs(c.blocks[key].total_usd-hkd/.98/7.8)<1e-12);
    assert.equal(c.blocks[key].total_hkd,hkd);
  }
  assert.ok(Math.abs(c.blocks.plastic.total_usd-11/.98/7.8)<1e-12);
  assert.ok(Math.abs(c.blocks.transport.total_usd-2/.98/7.8)<1e-12);
  assert.ok(Math.abs(c.totals.machine_usd-4/.98/7.8)<1e-12);
  assert.ok(Math.abs(c.totals.special_usd-9/.98/7.8)<1e-12);
  const mainUsd=(11+6+7+4+6+8+2+3+4)/.98/7.8;
  const expected=((mainUsd*10+1)*1.2+(9/.98/7.8)*10*1.1)/.9/10+.5;
  assert.ok(Math.abs(c.totals.final_usd-expected)<1e-12);
  assert.equal(JSON.stringify(m),source);
  assert.deepEqual(withJazCustomerPricing(converted),converted,'repeated save/load must not apply conversion twice');
  const template=withJazTemplateFormulas(m);template.blocks.plastic[0].material='PP';
  const t=calculateJazModel(template);
  assert.equal(t.blocks.plastic.rows[0].material_usd_per_kg,1.7);
  assert.ok(Math.abs(t.totals.machine_usd-8.05*27.72/3600/2)<1e-12);
  assert.throws(()=>validateJazModel({...m,pricing:{...m.pricing,material_conversion:'unknown'}}),/物料换算/);
});


test('transport and labour convert raw HKD once at the fixed rate, with hourly USD machine costs exempt', () => {
  const {withJazCustomerPricing,withJazTemplateFormulas}=require('../server/services/jaz-model');
  for(const fx of [7.8,10]) {
    const m=example(); m.pricing.fx_hkd_per_usd=fx;
    Object.assign(m.blocks.plastic[0],{material:'PP',target_qty:3000,machine_type:'10A',sets_per_toy:2});
    m.blocks.transport=[{description:'Transport',quantity:2,unit_price_hkd:3.822},{description:'Zero',quantity:0,unit_price_hkd:10}];
    m.blocks.labor=[{description:'Assembly',quantity:3,unit_price_hkd:7.644}];
    const before=JSON.stringify(m),c=calculateJazModel(withJazCustomerPricing(m));
    assert.ok(Math.abs(c.blocks.transport.total_usd-1)<1e-12);
    assert.ok(Math.abs(c.blocks.labor.rows[0].amount_usd-3)<1e-12);
    assert.ok(Math.abs(c.totals.machine_usd-5*.8/.98/7.8)<1e-12);
    assert.ok(Math.abs(c.blocks.labor.total_usd-3-c.totals.machine_usd)<1e-12);
    const hourly=calculateJazModel(withJazTemplateFormulas(m)),machine=8.05*27.72/3600/2;
    assert.ok(Math.abs(hourly.totals.machine_usd-machine)<1e-12);
    assert.ok(Math.abs(hourly.blocks.labor.total_usd-3-machine)<1e-12);
    assert.equal(JSON.stringify(m),before);
  }
  assert.throws(()=>validateJazModel({...example(),pricing:{...example().pricing,service_conversion:'bad'}}),/人工及运输/);
});


test('customer quotations exclude production fixtures without deleting raw inputs or changing source reconciliation',()=>{
  const {withJazCustomerPricing,withJazTemplateFormulas}=require('../server/services/jaz-model');
  for(const mode of ['detail','template']) {
    const raw=example();Object.assign(raw.blocks.plastic[0],{target_qty:3000,machine_type:'10A',sets_per_toy:1});
    raw.blocks.labor=[{description:'装工人工（半成品）',quantity:2,unit_price_hkd:10},{description:'拆查货',quantity:3,unit_price_hkd:1},{description:'生产夹具（费用）',quantity:2,unit_price_hkd:7},{description:'Other process',quantity:1,unit_price_hkd:4}];
    const before=JSON.stringify(raw),source=calculateJazModel(raw);
    assert.equal(source.blocks.labor.rows[2].amount_hkd,14);
    const m=mode==='template'?withJazTemplateFormulas(raw):withJazCustomerPricing(raw),previous=structuredClone(m);delete previous.pricing.labor_cost_basis;
    const c=calculateJazModel(m),old=calculateJazModel(previous),fixture=c.blocks.labor.rows[2],usd=14/.98/7.8;
    assert.equal(fixture.excluded_from_quote,true);assert.equal(fixture.source_amount_hkd,14);assert.equal(fixture.amount_hkd,0);assert.equal(fixture.amount_usd,0);
    assert.ok(Math.abs(fixture.source_amount_usd-usd)<1e-12);
    assert.ok(Math.abs(old.totals.final_usd-c.totals.final_usd-usd*(mode==='template'?1.15:m.pricing.main_multiplier/m.pricing.divisor))<1e-12);
    for(const key of ['plastic','decoration','purchased','electronic','fabric','packaging','transport'])assert.deepEqual(c.blocks[key],old.blocks[key]);
    const changed=structuredClone(m);changed.blocks.labor[2].unit_price_hkd=700;
    assert.equal(calculateJazModel(changed).totals.final_usd,c.totals.final_usd);
    changed.blocks.labor.splice(2,1);assert.equal(calculateJazModel(changed).totals.final_usd,c.totals.final_usd);
    assert.equal(JSON.stringify(raw),before);
  }
});
