'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const ExcelJS=require('exceljs');
const {fixture}=require('./helpers/jaz-fixture');
const {parseJazWorkbook}=require('../server/services/jaz-parser');
const {createJazModel,calculateJazModel,withJazCustomerPricing,withJazTemplateFormulas}=require('../server/services/jaz-model');
const {exportJazVersion}=require('../server/services/jaz-exporter');
const {sourcePcba}=require('../server/services/jaz-pcba');
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10,`${a} != ${b}`);
async function parsed(){return parseJazWorkbook(Buffer.from(await fixture().xlsx.writeBuffer()));}

test('source electronic summary becomes one PCBA including IC at marked HKD /0.98/7.8',async()=>{
 const original=await parsed(),snapshot=structuredClone(original.model);
 near(calculateJazModel(original.model).totals.final_usd,2.0644444444444443);
 const m=withJazTemplateFormulas(original.model),row=m.blocks.electronic.find(sourcePcba);
 assert.deepEqual(original.model,snapshot);
 assert.equal(row.description,'PCBA（含IC）');assert.equal(row.quantity,1);near(row.pcba_summary_hkd,2.2);near(row.unit_price_hkd,2);
 const c=calculateJazModel(m),pcba=c.blocks.electronic.rows.find(sourcePcba);
 near(pcba.amount_usd,2.2/.98/7.8);near(pcba.unit_price_hkd,2.2);
 const wb=new ExcelJS.Workbook();await wb.xlsx.load(await exportJazVersion(m));const s=wb.getWorksheet('PCE');
 assert.match(s.getCell('A62').value,/PCBA（含IC）/);assert.equal(s.getCell('M62').value,1);
 assert.equal(s.getCell('N62').formula,'(2.2)/0.98/7.8');near(s.getCell('Q62').result,2.2/.98/7.8);
 near(s.getCell('Q68').result,c.blocks.electronic.total_usd);near(s.getCell('Q131').result,c.totals.final_usd);
});
test('old saved summaries are upgraded once and editing the explicit summary amount is respected',async()=>{
 const m=(await parsed()).model;delete m.blocks.electronic.find(sourcePcba).source.marked_amount_hkd;
 const first=withJazCustomerPricing(m),second=withJazCustomerPricing(first);
 assert.deepEqual(second,first);near(first.blocks.electronic.find(sourcePcba).pcba_summary_hkd,2.2);
 first.blocks.electronic.find(sourcePcba).pcba_summary_hkd=24.62;
 first.pricing.electronic_multiplier=9;first.pricing.mode='template';
 const c=calculateJazModel(withJazCustomerPricing(first));near(c.blocks.electronic.rows.find(sourcePcba).amount_usd,24.62/.98/7.8);
 assert.throws(()=>withJazCustomerPricing({...first,blocks:{...first.blocks,electronic:first.blocks.electronic.map(r=>sourcePcba(r)?{...r,quantity:2}:r)}}),/用量/);
});
test('detail-mode PCBA is not marked up a second time and its exported formula matches calculation',async()=>{
 const m=withJazCustomerPricing((await parsed()).model),c=calculateJazModel(m);
 const special=c.blocks.electronic.rows.find(sourcePcba).amount_usd;
 const expected=((c.totals.main_hkd+m.pricing.surcharge_hkd)*m.pricing.main_multiplier+special*m.pricing.fx_hkd_per_usd)/m.pricing.divisor/m.pricing.fx_hkd_per_usd+m.pricing.mold_amortization_usd;
 near(c.totals.final_usd,expected);
 const wb=new ExcelJS.Workbook();await wb.xlsx.load(await exportJazVersion(m));near(wb.getWorksheet('PCE').getCell('Q131').result,expected);
 assert.doesNotMatch(wb.getWorksheet('PCE').getCell('Q131').formula,/报价参数/);
});
test('an explicit zero summary is retained; absent source PCBA does not fabricate an electronic line',async()=>{
 const m=(await parsed()).model;const r=m.blocks.electronic.find(sourcePcba);r.source.marked_amount_hkd=0;r.unit_price_hkd=0;
 const c=calculateJazModel(withJazTemplateFormulas(m));assert.equal(c.blocks.electronic.rows.find(sourcePcba).amount_usd,0);
 const n=createJazModel({item_no:'NO-PCBA'});n.blocks.purchased=[{description:'Screw',quantity:1,unit_price_hkd:1}];
 assert.deepEqual(withJazCustomerPricing(n).blocks.electronic,[]);
 n.blocks.electronic=[{description:'Manual electronics',quantity:2,unit_price_hkd:3,pricing_group:'special'}];
 const manual=withJazCustomerPricing(n);assert.equal(manual.blocks.electronic[0].pcba_summary_hkd,undefined);
 near(calculateJazModel(manual).blocks.electronic.total_usd,6/.98/7.8);
});
test('a literal electronic summary needs no inferred markup; a missing summary is omitted',async()=>{
 const w=fixture(),ws=w.getWorksheet('SYNTHETIC-CASE');ws.getCell('D70').value=2.2;
 const literal=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));near(literal.model.blocks.electronic.find(sourcePcba).source.marked_amount_hkd,2.2);
 const no=structuredClone(literal.model);no.blocks.electronic=no.blocks.electronic.filter(r=>!sourcePcba(r));
 const final=calculateJazModel(no).totals.final_usd;ws.getCell('D70').value=null;
 ws.getCell('D74').value={formula:'D73/10',result:final-.1};ws.getCell('D76').value=final;
 const p=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));assert.equal(p.model.blocks.electronic.some(sourcePcba),false);
});

test('nominated supplier import reads the original RMB price and exports RMB / 7, not converted HKD',async()=>{
 const base=(await parsed()).model,w=fixture(),ws=w.getWorksheet('SYNTHETIC-CASE');
 const original=base.blocks.electronic.find(r=>r.pricing_group==='main');
 original.description='LED灯板(客指定供应商）';original.quantity=2;original.unit_price_hkd=10.8/.8;
 ws.getCell('A49').value=original.description;ws.getCell('C49').value=2;
 ws.getCell('D49').value={formula:'10.8/C9*C49',result:27};ws.getCell('D61').value=9.4+27;
 const final=calculateJazModel(base).totals.final_usd;ws.getCell('D74').value={formula:'D73/10',result:final-.1};ws.getCell('D76').value=final;
 const imported=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
 const model=withJazTemplateFormulas(imported.model),row=model.blocks.electronic.find(r=>r.pricing_group==='main');
 assert.equal(row.nominated_unit_rmb,10.8);assert.equal(row.nominated_fx_rmb_per_usd,7);
 const calculated=calculateJazModel(model);near(calculated.blocks.electronic.rows[0].amount_usd,10.8*2/7);
 const wb=new ExcelJS.Workbook();await wb.xlsx.load(await exportJazVersion(model));const p=wb.getWorksheet('PCE');
 assert.equal(p.getCell('N61').formula,'(10.8)/7');near(p.getCell('N61').result,10.8/7);near(p.getCell('Q61').result,10.8*2/7);
 near(p.getCell('Q62').result,2.2/.98/7.8);
});
test('each nominated supplier row keeps its own price, quantity and explicit conversion rate',()=>{
 const {captureNominatedPrice}=require('../server/services/jaz-nominated-electronic');
 const m=createJazModel({item_no:'CUSTOM-RATE'});m.blocks.electronic=[{description:'LED灯板(客指定供应商）',quantity:3,unit_price_hkd:2.5/.8,source:{cells:{amount_hkd:'D49'}}}];
 const row=m.blocks.electronic[0];captureNominatedPrice(row,{amountFormula:'2.5/C9*C49',quantityCell:'C49',rmbRateCell:'C9',rmbPerHkd:.8,usdFormula:'2.5*C49/6.5'});
 const priced=withJazTemplateFormulas(m);near(calculateJazModel(priced).blocks.electronic.total_usd,2.5*3/6.5);
 assert.equal(priced.blocks.electronic[0].nominated_fx_rmb_per_usd,6.5);
 assert.throws(()=>captureNominatedPrice(row,{amountFormula:'2.5*unknown',quantityCell:'C49',rmbRateCell:'C9',rmbPerHkd:.8}),/原始人民币单价/);
 assert.throws(()=>captureNominatedPrice(row,{amountFormula:'2.5/C9*C49',quantityCell:'C49',rmbRateCell:'C9',rmbPerHkd:.8,usdFormula:'9*C49/7'}),/人民币兑美元公式/);
});
test('unconfirmed nominated prices stay editable and cannot export a guessed price; explicit zero is valid',()=>{
 const m=createJazModel({item_no:'PENDING-PRICE'});m.blocks.electronic=[{description:'LED灯板(客指定供应商）',quantity:2,unit_price_hkd:10}];
 const draft=withJazTemplateFormulas(m);assert.equal(draft.blocks.electronic[0].nominated_unit_rmb,null);
 assert.throws(()=>calculateJazModel(draft),/原始人民币单价/);
 draft.blocks.electronic[0].nominated_unit_rmb=0;
 assert.equal(calculateJazModel(withJazCustomerPricing(draft)).blocks.electronic.total_usd,0);
 draft.blocks.electronic[0].nominated_fx_rmb_per_usd=0;assert.throws(()=>calculateJazModel(draft),/人民币兑美元|正/);
});

test('cleared summary never falls back to a captured amount and a zero price is retained', async () => {
  const m = withJazTemplateFormulas((await parsed()).model);
  const r = m.blocks.electronic.find(sourcePcba);
  r.pcba_summary_hkd = null;
  assert.throws(() => withJazCustomerPricing(m), /请填写有效的 PCBA/);
  r.pcba_summary_hkd = 0;
  near(calculateJazModel(withJazCustomerPricing(m)).blocks.electronic.rows.find(sourcePcba).amount_usd, 0);
});

test('detail formula keeps the PCBA exclusion linked when the exported row changes', async () => {
  const m = withJazCustomerPricing((await parsed()).model);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await exportJazVersion(m));
  const f = wb.getWorksheet('PCE').getCell('Q131').formula;
  assert.doesNotMatch(f, /2\.2\/0\.98/);
  assert.equal(f.match(/PCE!Q62/g).length, 4);
});

test('manually relocated nominated line uses its own quantity and USD formula', async () => {
  const w = fixture(), s = w.getWorksheet('SYNTHETIC-CASE');
  s.getCell('A95').value = 'LED灯板（客指定供应商）';
  s.getCell('C95').value = 2;
  s.getCell('D95').value = { formula: '10.8/$C$9*C95', result: 27 };
  s.getCell('E95').value = { formula: '10.8*C95/6.5', result: 21.6/6.5 };
  s.getCell('D61').value = 36.4;
  const total = ((36.4 + 0.5 + 1 + 2) * 1.2 + 2.2) / 0.9 / 10;
  s.getCell('D74').value = { formula:'D73/10', result:total };
  s.getCell('D76').value = total + 0.1;
  const imported = await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()), {layout:{addresses:{D49:'D95'}}});
  const row = calculateJazModel(withJazTemplateFormulas(imported.model)).blocks.electronic.rows[0];
  assert.equal(row.nominated_fx_rmb_per_usd, 6.5);
  near(row.amount_usd, 21.6/6.5);
});

test('a renamed ordinary part cannot silently ignore a still-present RMB entry', () => {
  const m = createJazModel({item_no:'RENAME'});
  const r = {description:'LED灯板（客户指定供应商）',quantity:2,unit_price_hkd:13.5,nominated_unit_rmb:10.8};
  m.blocks.electronic = [r];
  near(calculateJazModel(withJazCustomerPricing(m)).blocks.electronic.total_usd,21.6/7);
  r.description = '普通灯板';
  assert.throws(() => withJazCustomerPricing(m), /港币单价/);
  delete r.nominated_unit_rmb;
  near(calculateJazModel(withJazCustomerPricing(m)).blocks.electronic.total_usd,27/.98/7.8);
});

test('export rejects extra name-area content before clearing the template', async t => {
  const fs = require('node:fs/promises'), path = require('node:path');
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'jaz-pce-check-'));
  t.after(() => fs.rm(dir, {recursive:true,force:true}));
  const w = new ExcelJS.Workbook(), templatePath = path.join(dir, 'check.xlsx');
  await w.xlsx.readFile(path.join(__dirname, '../server/templates/JAZ-PCE-template.xlsx'));
  w.getWorksheet('PCE').getCell('B82').value = 'must retain';
  await w.xlsx.writeFile(templatePath);
  await assert.rejects(exportJazVersion((await parsed()).model, {templatePath}), /额外数据/);
});
