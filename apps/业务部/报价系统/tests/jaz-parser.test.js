'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { parseJazWorkbook, inspectJazWorkbook } = require('../server/services/jaz-parser');
const { calculateJazModel } = require('../server/services/jaz-model');

const { fixture } = require('./helpers/jaz-fixture');

async function buffer(options) { return Buffer.from(await fixture(options).xlsx.writeBuffer()); }

test('imports the visible main table and preserves actual material rate, allowance and distinct electronic groups', async () => {
  const parsed = await parseJazWorkbook(await buffer());
  assert.equal(parsed.sheetName, 'SYNTHETIC-CASE');
  assert.equal(parsed.model.header.item_no, 'SYNTHETIC-CASE');
  assert.equal(parsed.model.header.moq, undefined, 'component labels do not establish order MOQ');
  const part = parsed.model.blocks.plastic[0];
  assert.equal(part.material_hkd_per_g, 0.2);
  assert.equal(part.source.material_price_formula, 'J4');
  assert.equal(part.loss_factor, 1.2);
  const bag = parsed.model.blocks.packaging.find(r => r.description.includes('Polybag'));
  assert.equal(bag.quantity, 1);
  assert.equal(bag.unit_price_hkd, 0.4);
  assert.match(bag.source.note, /不代表实物/);
  assert.equal(parsed.model.blocks.electronic[0].pricing_group, 'main');
  assert.equal(parsed.model.blocks.electronic[1].pricing_group, 'special');
  assert.equal(parsed.model.blocks.electronic[1].unit_price_hkd, 2);
  assert.ok(Math.abs(calculateJazModel(parsed.model).totals.final_usd - 2.0644444444444443) < 1e-12);
  assert.ok(parsed.warnings.some(w => w.includes('D56')));
});

test('multiple visible candidate main sheets require explicit selection', async () => {
  const data = await buffer({ duplicate: true });
  await assert.rejects(() => parseJazWorkbook(data), /多个可见/);
  assert.equal((await parseJazWorkbook(data, { sheetName: 'SECOND-CASE' })).sheetName, 'SECOND-CASE');
  await assert.rejects(() => parseJazWorkbook(data, { sheetName: '车缝报价明细-V2' }), /不是受支持/);
});

test('supplemental description and date never silently replace the original item number', async () => {
  const workbook = fixture();
  workbook.getWorksheet('SYNTHETIC-CASE').getCell('J69').value = 'SOURCE-ITEM';
  const data = Buffer.from(await workbook.xlsx.writeBuffer());
  const parsed = await parseJazWorkbook(data, { item_desc: 'Synthetic toy', quote_date: '2025-01-02' });
  assert.equal(parsed.model.header.item_no, 'SOURCE-ITEM');
  assert.equal(parsed.model.header.product_description, 'Synthetic toy');
  assert.equal(parsed.model.header.quote_date, '2025-01-02');
  await assert.rejects(() => parseJazWorkbook(data, { item_no: 'WRONG-ITEM' }), /不可自动覆盖/);
});

test('refuses missing formula caches and reconciliation failures rather than silently changing costs', async () => {
  const missing = await buffer({ missingCache: true });
  const incorrect = await buffer({ incorrectTotal: true });
  await assert.rejects(() => parseJazWorkbook(missing), /F13.*缓存/);
  await assert.rejects(() => parseJazWorkbook(incorrect), /D76.*对平/);
});

test('rejects unsupported workbooks and non-buffer arguments', async () => {
  const workbook = new ExcelJS.Workbook(); workbook.addWorksheet('Other');
  const data = Buffer.from(await workbook.xlsx.writeBuffer());
  await assert.rejects(() => parseJazWorkbook(data), /未找到/);
  await assert.rejects(() => parseJazWorkbook('not-a-buffer'), /buffer/);
});


test('a leading classification column shifts all fields and formula references without changing prices', async () => {
  const original = fixture().getWorksheet('SYNTHETIC-CASE');
  const w = new ExcelJS.Workbook(), shifted = w.addWorksheet(original.name);
  function next(ref) {
    const m = ref.match(/^([A-Z]+)([0-9]+)$/);
    let n = [...m[1]].reduce((v, c) => v * 26 + c.charCodeAt(0) - 64, 0) + 1, out = '';
    while (n) { out = String.fromCharCode(65 + (n - 1) % 26) + out; n = Math.floor((n - 1) / 26); }
    return out + m[2];
  }
  original.eachRow(row => row.eachCell(cell => {
    const value = JSON.parse(JSON.stringify(cell.value));
    if (value && typeof value === 'object' && value.formula) value.formula = value.formula.replace(/\b[A-Z]{1,3}[0-9]+\b/g, next);
    shifted.getCell(next(cell.address)).value = value;
  }));
  shifted.getCell('A48').value = 'Classification';
  const parsed = await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
  assert.equal(parsed.model.source.column_offset, 1);
  assert.equal(parsed.model.source.cells.final_usd, 'E76');
  assert.equal(parsed.model.blocks.plastic[0].source.cells.material_hkd_per_g, 'G13');
  assert.equal(parsed.model.blocks.plastic[0].source.material_price_formula, 'K4');
  assert.ok(parsed.warnings.some(w => w.includes('E56')));
  assert.ok(Math.abs(calculateJazModel(parsed.model).totals.final_usd - 2.0644444444444443) < 1e-12);
  shifted.getCell('G13').value = { formula: 'K4' };
  await assert.rejects(parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer())), /G13.*缓存/);
});


test('location preview follows independently moved detail and summary regions', async () => {
  const original=fixture().getWorksheet('SYNTHETIC-CASE');
  const w=new ExcelJS.Workbook(), ws=w.addWorksheet(original.name);
  function shift(ref){const m=ref.match(/^([A-Z]+)([0-9]+)$/);let col=[...m[1]].reduce((v,c)=>v*26+c.charCodeAt(0)-64,0),row=Number(m[2]);const delta=row<=38?[3,4]:[5,9];col+=delta[0];row+=delta[1];let out='';while(col){out=String.fromCharCode(65+(col-1)%26)+out;col=Math.floor((col-1)/26);}return out+row;}
  original.eachRow(row=>row.eachCell(cell=>{const value=JSON.parse(JSON.stringify(cell.value));if(value?.formula)value.formula=value.formula.replace(/\b[A-Z]{1,3}[0-9]+\b/g,shift);ws.getCell(shift(cell.address)).value=value;}));
  const bytes=Buffer.from(await w.xlsx.writeBuffer());const preview=await inspectJazWorkbook(bytes);
  assert.equal(preview.canImport,true,preview.error);assert.equal(preview.layout.headerCell,'D16');assert.equal(preview.layout.summaryCell,'H70');
  assert.equal(preview.fields.find(f=>f.key==='D76').address,'I85');
  const parsed = await parseJazWorkbook(bytes); const { withJazTemplateFormulas } = require('../server/services/jaz-model');
  assert.equal(preview.quote.price_usd, calculateJazModel(withJazTemplateFormulas(parsed.model)).totals.final_usd);
});

test('a manually confirmed price location is re-read and validated; unresolved locations do not import', async()=>{
  const w=fixture(), ws=w.getWorksheet('SYNTHETIC-CASE');ws.getCell('D90').value=ws.getCell('D76').value;ws.getCell('C90').value='报客价';ws.getCell('D76').value=null;ws.getCell('C76').value=null;
  const bytes=Buffer.from(await w.xlsx.writeBuffer());const before=await inspectJazWorkbook(bytes);assert.equal(before.canImport,false);
  const after=await inspectJazWorkbook(bytes,{layout:{addresses:{D76:'D90'}}});assert.equal(after.canImport,true,after.error);assert.equal(after.fields.find(f=>f.key==='D76').address,'D90');
  await assert.rejects(parseJazWorkbook(bytes,{layout:{addresses:{D76:'not-an-address'}}}),/有效单元格/);
});


async function semanticFixture(count=2, loss=false) {
  const w=new ExcelJS.Workbook(), s=w.addWorksheet('SYNTHETIC-SEMANTIC');
  for(const [a,v] of Object.entries({A12:'模号',B12:'名称',C12:'料型',D12:'料重(G)',F12:'料价(G)',B9:'汇率（人民币兑港币）：',C9:.84}))s.getCell(a).value=v;
  for(let i=0;i<count;i++){const r=13+i;for(const [col,v] of Object.entries({A:'M'+i,B:'Part '+i,C:'ABS',D:2,E:2.2,F:.5,G:'10A',H:1,I:1,J:1000,K:1.2,P:30}))s.getCell(col+r).value=v;s.getCell('L'+r).value={formula:(loss?'E':'D')+r+'*F'+r,result:loss?1.1:1};}
  const total=14+count, material=count*(loss?1.1:1), machine=count*1.2;
  s.getCell('K'+total).value={formula:`SUM(K13:K${12+count})`,result:machine};s.getCell('L'+total).value={formula:`SUM(L13:L${12+count})`,result:material};
  for(const [r,name,cost,cat,qty] of [[40,'料价进口料',material,'',null],[41,'啤工',machine,'',null],[42,'装工人工',3,'',null],[43,'Screw',2,'外购',2],[44,'Box',1,'包材',1]]){s.getCell('B'+r).value=name;s.getCell('D'+r).value=cost;s.getCell('A'+r).value=cat;if(qty!=null)s.getCell('C'+r).value=qty;}
  const main=material+machine+6, marked=(main+.2+.5+.3)*1.1, final=marked/.98/7.8+.1;
  for(const [a,v] of Object.entries({C60:'TOTAL(HK$)',D60:main,C61:'附加税0.4%',D61:.2,C62:'运费48%',D62:.5,C63:'吊柜费52%',D63:.3,C65:'X',D65:1.1,C68:'÷',D68:.98,C69:'TOTAL（HK）',C70:'TOTAL（USD）',C71:'模费分摊',C72:'报客价',C73:'报客模费',D73:11000,J80:'RR模费',K80:7800,J84:'模具总计',K84:7800,L84:7800/7.75,J85:'预计客补贴模费 8成',L85:900,J86:'模费按产品分摊',D71:.1}))s.getCell(a).value=v;
  for(const [a,f,v] of [['D66','D64*D65',marked],['D67','D66',marked],['D69','D67/D68',marked/.98],['D70','D69/7.8',marked/.98/7.8],['D72','D70+D71',final],['L80','K80/7.75',7800/7.75],['K85','L85*7.8',7020],['K86','(K84-K85)/1000',.78],['L86','K86/7.8',.1]])s.getCell(a).value={formula:f,result:v};
  return {w,s,final};
}

test('labels distinguish final product price from quoted tooling with variable part counts and no electronics',async()=>{
  for(const count of [2,14]){const {w,final}=await semanticFixture(count);const bytes=Buffer.from(await w.xlsx.writeBuffer());const preview=await inspectJazWorkbook(bytes);assert.equal(preview.canImport,true,preview.error);assert.equal(preview.fields.find(f=>f.key==='D76').address,'D72');assert.equal(preview.fields.find(f=>f.key==='D77').value,11000);
    const parsed=await parseJazWorkbook(bytes,{layout:preview.layout});assert.equal(parsed.model.blocks.plastic.length,count);assert.equal(parsed.model.blocks.electronic.length,0);assert.equal(parsed.model.pricing.injection_factor,1);assert.ok(Math.abs(parsed.model.blocks.plastic[0].loss_factor-1.1)<1e-12);assert.ok(Math.abs(parsed.model.source.verified_source_final_usd-final)<1e-10);const expected=final+count*.1*1.1/.98/7.8;assert.ok(Math.abs(calculateJazModel(parsed.model).totals.final_usd-expected)<1e-10);assert.equal(preview.quote.source_price_usd,parsed.model.source.totals.source_final_usd);}
});

test('semantic import retains a verified loss-weight material formula and blocks incorrect cached final prices',async()=>{
  const {w,s,final}=await semanticFixture(2,true);let bytes=Buffer.from(await w.xlsx.writeBuffer());const parsed=await parseJazWorkbook(bytes);assert.ok(Math.abs(parsed.model.blocks.plastic[0].loss_factor-1.1)<1e-12);assert.ok(Math.abs(calculateJazModel(parsed.model).totals.final_usd-final)<1e-10);
  s.getCell('D72').value={formula:'D70+D71',result:11000};bytes=Buffer.from(await w.xlsx.writeBuffer());const failed=await inspectJazWorkbook(bytes);assert.equal(failed.canImport,false);assert.equal(failed.fields.find(f=>f.key==='D76').address,'D72');
});


test('missing cycles extend only an explicit same-sheet production formula', async () => {
  const w=fixture(), ws=w.getWorksheet('SYNTHETIC-CASE');
  ws.getCell('P13').value=null;
  ws.getCell('P34').value={formula:'60*60*22/J34*1.05',result:25.9875};
  const parsed=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
  assert.equal(parsed.model.blocks.plastic[0].cycle_time_sec,3600*22*1.05/100);
  ws.getCell('P34').value=null;
  const preview=await inspectJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
  assert.equal(preview.canImport,true,preview.error);
  ws.getCell('J13').value=0;
  const missingTarget=await inspectJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
  assert.equal(missingTarget.canImport,false);assert.match(missingTarget.error,/target_qty/);
});

test('spray-operation grid reads all five counts by labels and matching item, including blank zero and numeric text', async () => {
  for(const semantic of [false,true]) {
    const w=semantic?(await semanticFixture()).w:fixture(), ws=w.getWorksheet(semantic?'SYNTHETIC-SEMANTIC':'SYNTHETIC-CASE');
    const row=95, start=10;
    ['名称','夹','印','抹油','边','散枪','报价(HKD)'].forEach((label,i)=>{ws.getCell(row,start+i).value=label});
    [ws.name,11,null,12,16,'10',19.1].forEach((v,i)=>{ws.getCell(row+1,start+i).value=v});
    const parsed=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
    const ops=parsed.model.decoration_operations;
    assert.deepEqual([ops.clamp,ops.print,ops.wipe,ops.edge,ops.spray],[11,0,12,16,10]);
    const {decorationOperationCount}=require('../server/services/jaz-decoration');
    assert.equal(decorationOperationCount(ops),49);
    assert.equal(ops.source.cells.spray,'O96');
    ws.getCell(row+1,start).value='OTHER-ITEM';
    assert.equal((await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()))).model.decoration_operations,undefined);
    ws.getCell(row+1,start).value=ws.name; ws.getCell(row+1,start+5).value=-1;
    await assert.rejects(parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer())),/喷油次数必须/);
  }
});

test('reused spray labels require proven cost links and a reconciled operation total', () => {
  const {readDecorationOperations,decorationOperationCount}=require('../server/services/jaz-decoration');
  const w=new ExcelJS.Workbook(),s=w.addWorksheet('ITEM-CURRENT');
  ['名称','夹','印','抹油','边','散枪','报价（HKD）'].forEach((label,i)=>{s.getCell(59,11+i).value=label});
  ['OLD-LABEL',5,6,46,4,'5'].forEach((v,i)=>{s.getCell(60,11+i).value=v});
  s.getCell('Q60').value={formula:'4.28+0.16',result:4.44};
  s.getCell('E36').value={formula:'Q60*0.7',result:3.108};s.getCell('E37').value={formula:'Q60*0.3',result:1.332};
  s.getCell('K61').value='总次数';s.getCell('L61').value={formula:'SUM(L60:P60)',result:66};
  const rows=[{quantity:1,unit_price_hkd:3.108,source:{cells:{amount_hkd:'E36'}}},{quantity:1,unit_price_hkd:1.332,source:{cells:{amount_hkd:'E37'}}}];
  assert.equal(readDecorationOperations(s,'ITEM-CURRENT'),null,'wrong labels alone must not establish identity');
  const ops=readDecorationOperations(s,'ITEM-CURRENT',rows);assert.equal(decorationOperationCount(ops),66);assert.equal(ops.source.matched_by,'cost_formulas');
  s.getCell('L61').value={formula:'SUM(L60:P60)',result:49};assert.throws(()=>readDecorationOperations(s,'ITEM-CURRENT',rows),/合计不一致/);
  s.getCell('L61').value={formula:'SUM(L60:P60)',result:66};s.getCell('E37').value={formula:'Q99*0.3',result:1.332};
  assert.equal(readDecorationOperations(s,'ITEM-CURRENT',rows),null,'an unrelated expense cannot borrow another item’s count');
  s.getCell('E37').value={formula:'Q60*0.3',result:1.332};
  assert.equal(readDecorationOperations(s,'ITEM-CURRENT',[...rows,{quantity:1,unit_price_hkd:1}]),null,'untraced costs must not be ignored');
});


test('semantic electronic summary is located by label and exported using its marked amount',async()=>{
  const {w,s}=await semanticFixture(2);const summary=24.62,marked=s.getCell('D66').result;
  s.getCell('C67').value='电子不含税（电子部10%,车间8%）';s.getCell('D67').value=summary;
  const usd=(marked+summary)/.98/7.8;
  s.getCell('D74').value={formula:'D66+D67',result:marked+summary};
  s.getCell('D69').value={formula:'D74/D68',result:(marked+summary)/.98};
  s.getCell('D70').value={formula:'D69/7.8',result:usd};s.getCell('D72').value={formula:'D70+D71',result:usd+.1};
  const parsed=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
  const row=parsed.model.blocks.electronic.find(r=>r.source?.cells?.marked_amount_hkd);
  assert.equal(row.source.cells.marked_amount_hkd,'D67');assert.equal(row.source.marked_amount_hkd,24.62);
  const {withJazTemplateFormulas}=require('../server/services/jaz-model');
  const calculated=calculateJazModel(withJazTemplateFormulas(parsed.model));
  assert.equal(calculated.blocks.electronic.rows[0].description,'PCBA（含IC）');
  assert.ok(Math.abs(calculated.blocks.electronic.rows[0].amount_usd-24.62/.98/7.8)<1e-12);
});


test('semantic nominated supplier uses its original unit price at a variable fee row',async()=>{
  const {w,s}=await semanticFixture(2);const amount=10.8/.84*2,main=s.getCell('D60').value-2+amount,marked=(main+.2+.5+.3)*1.1;
  s.getCell('A43').value='电子';s.getCell('B43').value='LED灯板(客指定供应商）';s.getCell('C43').value=2;
  s.getCell('D43').value={formula:'10.8/C9*C43',result:amount};s.getCell('D60').value=main;
  for(const [a,f,v] of [['D66','D64*D65',marked],['D67','D66',marked],['D69','D67/D68',marked/.98],['D70','D69/7.8',marked/.98/7.8],['D72','D70+D71',marked/.98/7.8+.1]])s.getCell(a).value={formula:f,result:v};
  const parsed=await parseJazWorkbook(Buffer.from(await w.xlsx.writeBuffer()));
  assert.equal(parsed.model.blocks.electronic[0].source.nominated_unit_rmb,10.8);
  const {withJazTemplateFormulas}=require('../server/services/jaz-model');
  assert.ok(Math.abs(calculateJazModel(withJazTemplateFormulas(parsed.model)).blocks.electronic.total_usd-10.8*2/7)<1e-12);
});
