'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createJazModel, withJazTemplateFormulas } = require('../server/services/jaz-model');
const { translateJazModel, requestTranslations, keyOf } = require('../server/services/jaz-translation');
const { buildJazWorkbook, exportJazVersion } = require('../server/services/jaz-exporter');
const ExcelJS = require('exceljs');
function example() {
  const m = createJazModel({ item_no:'BILINGUAL-TEST', product_description:'测试产品', packaging_method:'测试包装', vendor_name:'测试厂名' });
  m.blocks.plastic=[{ description:'测试零件/部件', mold_no:'M01', material:'ABS', machine_type:'10A', target_qty:3200,
    quantity:1, weight_g:10, loss_factor:1.03, material_hkd_per_g:.1, machine_hkd:2, sets_per_toy:1, cavity_count:2 }];
  m.blocks.purchased=[{ description:'测试五金',quantity:2,unit_price_hkd:3 }];
  return withJazTemplateFormulas(m);
}
const translations={'测试产品':'Test product','测试包装':'Test packaging','测试零件/部件':'Test part/component','测试五金':'Test hardware'};
function numericSnapshot(w) {
  const values=[];
  for(const s of w.worksheets)s.eachRow(row=>row.eachCell(cell=>{
    if(cell.formula || typeof cell.value==='number') values.push([s.name,cell.address,cell.formula||null,cell.formula?cell.result:cell.value]);
  }));
  return values;
}
test('bilingual export changes text only and separates English and Chinese tool names',async()=>{
  const m=example(), original=structuredClone(m);
  const before=await buildJazWorkbook(m);
  const translated=await translateJazModel(m,{translateBatch:async texts=>texts.map(s=>translations[s])});
  assert.deepEqual(m,original);
  const plain=structuredClone(translated.model);delete plain.translations;assert.deepEqual(plain,original);
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(await exportJazVersion(translated.model));
  assert.deepEqual(numericSnapshot(wb),numericSnapshot(before));
  for(const s of before.worksheets)assert.deepEqual([...wb.getWorksheet(s.name).model.merges].sort(),[...s.model.merges].sort());
  assert.equal(wb.getWorksheet('PCE').getCell('B10').value,'测试零件/部件\nTest part/component');
  assert.equal(wb.getWorksheet('PCE').getCell('A51').value,'测试五金\nTest hardware');
  assert.equal(wb.getWorksheet('PCE').getCell('C5').value,'测试产品\nTest product');
  assert.equal(wb.getWorksheet('PCE').getCell('G7').value,'测试包装\nTest packaging');
  assert.equal(wb.getWorksheet('VQF(CN)').getCell('B7').value,'测试产品\nTest product');
  assert.equal(wb.getWorksheet('tool plan').getCell('C5').value,'Test part/component');
  assert.equal(wb.getWorksheet('tool plan').getCell('D5').value,'测试零件/部件');
  assert.equal(wb.getWorksheet('PCE').getCell('K5').value,'测试厂名','Factory identity is not translated as a part name');
  assert.equal(wb.getWorksheet('PCE').getCell('A39').value,'Example: Plate:');
  assert.equal(wb.getWorksheet('PCE').getCell('A40').value,'Book:');
  assert.equal(wb.getWorksheet('PCE').getCell('A94').value,'Yan Tian FCL');
  assert.equal(wb.getWorksheet('PCE').getCell('B10').alignment.wrapText,true);
  assert.ok(wb.getWorksheet('PCE').getRow(51).height>=30);
});
test('cached text avoids repeated requests; editing a Chinese source invalidates only that entry',async()=>{
  const first=await translateJazModel(example(),{translateBatch:async texts=>texts.map(s=>translations[s])});
  assert.equal(first.translated,4);
  const cached=await translateJazModel(first.model,{translateBatch:async()=>{throw Error('Unexpected request');}});
  assert.equal(cached.translated,0);
  cached.model.blocks.plastic[0].description='新零件';
  const calls=[];const changed=await translateJazModel(cached.model,{translateBatch:async texts=>{calls.push(texts);return ['New part'];}});
  assert.deepEqual(calls,[['新零件']]);assert.equal(changed.model.translations['新零件'],'New part');
  assert.equal(changed.model.translations['测试零件/部件'],undefined);
});
test('common manufacturing terms and existing English names need no remote service',async()=>{
  const m=example();m.header.product_description='English name';m.header.packaging_method='Window box';
  m.blocks.plastic[0].description='短耳前/后';m.blocks.purchased[0].description='螺丝';
  const r=await translateJazModel(m,{translateBatch:async()=>{throw Error('Unexpected request');}});
  assert.equal(r.model.translations[keyOf('短耳前/后')],'Short ear front/back');
  const wb=await buildJazWorkbook(r.model);assert.equal(wb.getWorksheet('PCE').getCell('C5').value,'English name');
});
test('Bailian receives only selected text and preserves slash components and numeric specifications',async t=>{
  const old=process.env.BAILIAN_API_KEY;process.env.BAILIAN_API_KEY='synthetic-test-key';
  t.after(()=>old===undefined?delete process.env.BAILIAN_API_KEY:process.env.BAILIAN_API_KEY=old);
  const response=await requestTranslations(['零件/配件','螺丝2.6*8MM'],{request:async(url,options)=>{
    assert.ok(url.endsWith('/chat/completions'));
    const body=JSON.parse(options.body);assert.deepEqual(JSON.parse(body.messages[1].content),['零件/配件','螺丝2.6*8MM']);
    assert.ok(!options.body.includes('unit_price_hkd'));assert.ok(options.signal);
    return {ok:true,json:async()=>({choices:[{message:{content:'["Part/accessory","Screw 2.6*8MM"]'}}]})};
  }});
  assert.deepEqual(response,['Part/accessory','Screw 2.6*8MM']);
  for(const content of ['["Combined part"]','["Screw 2.6*9MM"]','["中文"]','not json']) {
    await assert.rejects(requestTranslations([content.includes('Combined')?'零件/配件':'螺丝2.6*8MM'],{request:async()=>({ok:true,json:async()=>({choices:[{message:{content}}]})})}),e=>e.code==='JAZ_TRANSLATION');
  }
});
test('missing key, service failure and incomplete translation fail clearly without changing the model',async t=>{
  const old=process.env.BAILIAN_API_KEY;delete process.env.BAILIAN_API_KEY;
  t.after(()=>old===undefined?delete process.env.BAILIAN_API_KEY:process.env.BAILIAN_API_KEY=old);
  const m=example(),snapshot=structuredClone(m);
  await assert.rejects(translateJazModel(m),e=>e.status===503 && /BAILIAN_API_KEY/.test(e.message));
  assert.deepEqual(m,snapshot);
  process.env.BAILIAN_API_KEY='synthetic-test-key';
  await assert.rejects(requestTranslations(['未知名称'],{request:async()=>{throw Error('secret must not leak');}}),e=>e.status===502&&!e.message.includes('secret'));
  await assert.rejects(translateJazModel(m,{translateBatch:async()=>['partial']}),e=>e.code==='JAZ_TRANSLATION');
});

test('tool plan uses the exact mapped rows and translates fixture-like part names outside labor',async()=>{
  const model=example();
  const first=model.blocks.plastic[0];
  first.mold_no=0; first.description='生产夹具上盖';
  model.blocks.plastic.push({...first,mold_no:'M2',description:'前壳'});
  const translated=await translateJazModel(model,{translateBatch:async texts=>texts.map(s=>s==='生产夹具上盖'?'Fixture cover':translations[s])});
  const tools=(await buildJazWorkbook(translated.model)).getWorksheet('tool plan');
  assert.deepEqual(['C5','D5','C6','D6'].map(a=>tools.getCell(a).value),['Fixture cover','生产夹具上盖','Front shell','前壳']);
});
test('verify per-part specifications on cached translations and avoid sending non-exported text',async()=>{
  const model=example();
  model.blocks.plastic[0].description='螺丝3MM/螺母6MM';
  model.blocks.purchased[0].material='ABS';
  model.blocks.purchased[0].method='内部工艺';
  model.translations={'螺丝3MM/螺母6MM':'Screw 3MM 6MM/Nut'};
  const sent=[];
  const t=await translateJazModel(model,{translateBatch:async texts=>{
    sent.push(...texts);return texts.map(s=>translations[s]||'Screw 3MM/Nut 6MM');
  }});
  assert.equal(t.model.translations['螺丝3MM/螺母6MM'],'Screw 3MM/Nut 6MM');
  assert.equal(sent.includes('内部工艺'),false);
});

test('reject translations that move specifications between components even if the number sequence matches',async()=>{
  const model=example();
  model.blocks.plastic[0].description='上件3MM/下件6MM';
  const translateBatch=async texts=>texts.map(s=>translations[s]||'Top 3MM 6MM/Bottom');
  await assert.rejects(translateJazModel(model,{translateBatch}),e=>e.code==='JAZ_TRANSLATION' && /规格/.test(e.message));
});

test('packaging names stay on one line in a full-width grid without changing fees',async()=>{
  const m=example();m.blocks.packaging=Array.from({length:9},(_,i)=>({description:'包装'+i,quantity:i+1,unit_price_hkd:i+.2}));
  m.translations=Object.fromEntries(m.blocks.packaging.map((r,i)=>[r.description,'Packaging '+i]));
  const wb=new ExcelJS.Workbook();await wb.xlsx.load(await exportJazVersion(m));const p=wb.getWorksheet('PCE');
  const saved=numericSnapshot(wb),price=p.getCell('Q131').result;
  for(let row=82;row<=90;row++){
    assert.equal(p.getCell('A'+row).value,`包装${row-82} / Packaging ${row-82}`);
    assert.equal(p.getCell('K'+row).master.address,'A'+row);
    assert.notEqual(p.getCell('A'+row).alignment.wrapText,true);
    assert.doesNotMatch(p.getCell('A'+row).value, /[\r\n]/);
    assert.equal(p.getRow(row).height,20);
    assert.equal(p.getCell('L'+row).border.left.color.argb,'FFB8C4D0');
    assert.equal(p.getCell('Q'+row).border.right.color.argb,'FF64748B');
    assert.equal(p.getCell('M'+row).value,row-81);
    assert.equal(p.getCell('Q'+row).formula,`M${row}*N${row}`);
  }
  const {formatJazPackaging}=require('../server/services/jaz-packaging-format');formatJazPackaging(p);
  assert.deepEqual(numericSnapshot(wb),saved);assert.equal(p.getCell('Q131').result,price);
  const foreign=wb.addWorksheet('Unexpected content');foreign.getCell('B82').value='must retain';
  assert.throws(()=>formatJazPackaging(foreign),/额外数据/);
  assert.equal(foreign.getCell('B82').value,'must retain');
});
