const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Excel = require('exceljs');
const XLSX = require('xlsx');
const {autoParse} = require('../parsers');
const {getExistingPOs,writeToExcel} = require('../excel-writer');
const {writeFullWorkbook} = require('../full-workbook');

const sample = `Purchase Order
PO # :\tDate :
JAZ900001\t12/01/2026
PO Rev.
Royal Regent
SHIP TO\tVENDOR
Jazwares, LLC
V1
TEST CUSTOMER
Fty Code. RR
TERMS INTERNAL REF FOB
ASST
0012345 YANTIAN
ATTB GLOBAL
PO
Ship
Date
TEST SHIRT
35-103-1-0 24 2.5000 60.00\t12\tJWC9999-L 6/15/27
TEST SHIRT
35-103-1-0 12 2.5000 30.00\t12\tJWC9999-L 6/16/27
REMARKS: 3L - ENGLISH
Vendor USD\tTotal 90.00`;
const parse = (input=sample) => autoParse(input,'sample.pdf');

test('JAZ 页首客PO和现PO独立读取，保留前导零、同款分行和各行出货期',()=>{
  const po = parse();
  assert.equal(po.customerPO,'JAZ900001');
  assert.equal(po.internalRef,'0012345');
  assert.equal(po.poDate,'2026-12-01');
  assert.equal(parse(sample.replace('TERMS INTERNAL REF FOB\nASST\n0012345 YANTIAN','INTERNAL REF: 0009')).internalRef,'0009');
  assert.equal(parse(sample.replace('60.00\t12','60.00\tJAZ555000\t12')).items[0].divertedFrom.sourcePO,'JAZ555000');
  assert.deepEqual(po.items.map(i=>[i.partNo,i.quantity,i.cartonPack,i.dueDate]),[
    ['JWC9999-L',24,12,'2027-06-15'],['JWC9999-L',12,12,'2027-06-16']]);
  const reverse = parse(sample.replace('PO # :\tDate :\nJAZ900001\t12/01/2026','Date : PO # :\n12/01/2026 FOB999999'));
  assert.equal(reverse.customerPO,'FOB999999');
  assert.equal(reverse.internalRef,'0012345');
  assert.equal(reverse.poNumber,'0012345');
  assert.equal(parse(sample.replaceAll('JWC9999-L','JWC9900-L/XL')).items[1].partNo,'JWC9900-L/XL');
});
test('JAZ 缺行、空明细、金额或日期不符，阻止错误导入',()=>{
  for(const input of [sample.split('TEST SHIRT')[0],sample.replace('6/15/27','2/30/27'),
    sample.replace('JWC9999-L','??'),sample.replace('90.00','95.00')]){
    assert.ok(parse(input).error);
    assert.equal(parse(input).items.length,0);
  }
});
test('JAZ 旧式分行明细与原PO转单保留',()=>{
  const input = sample.split('TEST SHIRT')[0] + 'TEST SHIRT\n24 2.5000 60.00\nJAZ900000\n12\nJWC9999-L';
  assert.equal(parse(input).items[0].divertedFrom.sourcePO,'JAZ900000');
});

async function template(t, modern = true) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'jwc-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const input = path.join(dir,'test.xlsx');
  const wb = new Excel.Workbook();
  const name = wb.addWorksheet('名称');
  name.addRow(['货号','名称','系列','生产车间','装箱数']);
  name.addRow(['JWC9999-L','测试衣','JWC','华登',12]);
  const numbers = modern ? ['原PO','客PO','现PO','货号'] : ['原PO','现PO','货号'];
  const order = wb.addWorksheet('JWC接单');
  order.addRow(['生产名称']);
  order.addRow(['接单期','出货期','PO更改版本','生产车间',...numbers,'数量','包装版本','JWC9999-L',
    '单价(USD)','总金额USD','总金额/HK$','系列']);
  const qty = modern ? 'I':'H';
  order.getCell(qty+'4').value = {formula:'SUM('+qty+'3:'+qty+'3)', result:0};
  order.getCell('A5').value = {formula:modern?'JWC客排!L3+JWC仓排!L3':'JWC客排!K3+JWC仓排!K3',result:0};
  if (modern) {
    order.getCell('K3').value = {formula:'IF(H3=K$2,I3,"")', result:''};
    order.getCell('M3').value = {formula:'SUM(K3:K3)*L3', result:0};
  } else order.getCell('H3').numFmt = '#,##0';
  for(const title of ['JWC客排','JWC仓排']) {
    const ws = wb.addWorksheet(title);
    ws.addRow(['接单期','第三客户名称','国家','客跟单','PO更改版本','生产车间',...numbers,'名称',
      '数量','装箱数','总箱数',...(modern?['计划出货期','计划验货期']:['客PO期','出货期']),
      '第三方验货期','验货地点','验货结果','船期SO','箱唛资料','外箱贴纸','客贴纸','客供物料',
      '包装版本','面具','日期码','备注','单价(USD)','金额USD','金额HKD']);
    const col = modern?'L':'K';
    ws.getCell(col+'2').numFmt = '#,##0';
    ws.getCell(col+'3').value = {formula:'SUM('+col+'1:'+col+'2)',result:0};
    ws.getCell('A4').value = '保留尾注';
  }
  await wb.xlsx.writeFile(input);
  return input;
}
async function save(input, orders) {
  const result = await writeToExcel(input,orders);
  const dest = input+'.xlsx';
  await writeFullWorkbook(input,dest,result.wb,result.type,result.orders);
  return {dest,raw:XLSX.readFile(dest)};
}

test('新版接单 F/G 和客排 H/I 写入后独立匹配，扩行保留合计、跨表公式和历史',async t=>{
  const input = await template(t);
  const {dest,raw} = await save(input,[parse()]);
  const a = raw.Sheets.JWC接单, b = raw.Sheets.JWC客排;
  assert.deepEqual([a.F3.v,a.G3.v,a.H3.v,a.I3.v,a.I4.v],['JAZ900001','0012345','JWC9999-L',24,12]);
  assert.deepEqual([b.H2.v,b.I2.v,b.J2.v,b.K2.v,b.L2.v,b.M2.v,b.N2.v],['JAZ900001','0012345','JWC9999-L','测试衣',24,12,2]);
  assert.equal(b.G2,undefined);
  assert.equal(b.O2.v,b.P2.v);
  assert.equal(b.P3.v,b.P2.v+1);
  assert.equal(b.AC2.v,2.5);
  assert.equal(b.AD2.v,60);
  assert.equal(a.K4.f,'IF(H4=K$2,I4,"")');
  assert.equal(a.I5.f,'SUM(I3:I4)');
  assert.equal(a.A6.f,'JWC客排!L4+JWC仓排!L3');
  assert.equal(b.L4.f,'SUM(L1:L3)');
  assert.equal(b.A5.v,'保留尾注');
  assert.deepEqual([...getExistingPOs(raw,'jaz_costume')],['0012345']);
  assert.ok(!raw.Sheets.JWC仓排.I2);
  const revised = parse();
  revised.items.reverse();
  revised.items[1].quantity = 36;
  revised.items[1].amount = 90;
  const again = (await save(dest,[revised])).raw.Sheets;
  assert.equal(again.JWC接单.I3.v,36);
  assert.equal(again.JWC客排.L3.v,12);
  assert.equal(again.JWC客排.L4.v,48);
  assert.equal(again.JWC接单.I5.f,'SUM(I3:I4)');
  assert.equal(XLSX.readFile(input).Sheets.JWC客排.A4.v,'保留尾注');
});
test('JWC 旧表无客PO时按原表头写入仓排，货号和数量不偏移',async t=>{
  const input = await template(t,false);
  const {raw} = await save(input,[parse(sample.replace('0012345','JAZ900002'))]);
  const a = raw.Sheets.JWC接单,b = raw.Sheets.JWC仓排;
  assert.deepEqual([a.F3.v,a.G3.v,a.H3.v,b.H2.v,b.I2.v,b.K2.v],['JAZ900002','JWC9999-L',24,'JAZ900002','JWC9999-L',24]);
});
test('JWC 同号时两栏仍填写；不同文件重复、缺少现PO时不写错单',async t=>{
  const input = await template(t);
  const po = parse(sample.replace('0012345','JAZ900001'));
  const {raw} = await save(input,[po]);
  assert.equal(raw.Sheets.JWC仓排.H2.v,'JAZ900001');
  assert.equal(raw.Sheets.JWC仓排.I2.v,'JAZ900001');
  await assert.rejects(()=>save(input,[po,po]),/重复上传/);
  await assert.rejects(()=>save(input,[{...po,internalRef:''}]),/INTERNAL REF/);
});

const {writeJwcPaste} = require('../jwc-paste');
const {describe, factoryFrom} = require('../public/jwc-rules');
async function paste(input, orders) {
  const before = await fs.readFile(input);
  const {wb, orders:normalized} = await writeToExcel(input,orders,{pasteOnly:true});
  const dest = input + '.paste.xlsx';
  await writeJwcPaste(input, dest, wb, normalized);
  assert.deepEqual(await fs.readFile(input),before);
  return XLSX.readFile(dest,{cellStyles:true});
}
const fill = cell => cell?.s?.fgColor?.rgb;
test('JWC 按现PO分表，COMP 强制客排，转单粉色、新单黄色，副本不带旧记录或汇总',async t=>{
  const input = await template(t);
  const wb = new Excel.Workbook(); await wb.xlsx.readFile(input);
  const order = wb.getWorksheet('JWC接单');
  order.getCell('K2').value='COMP0123';
  order.getCell('P2').value = '原表附加列';
  // 无产品矩阵公式时仍允许按明细输出。
  order.getCell('M3').value=null;
  wb.getWorksheet('JWC客排').getCell('AB2').value='历史无关备注';
  await wb.xlsx.writeFile(input);
  const po = parse(sample.replace('0012345','JAZ-003'));
  po.items[0].partNo='COMP0123';
  po.items[0].divertedFrom={sourcePO:'JAZ800003',qty:24};
  po.items[0].remark='保留补充说明';
  po.notes='REMARKS: 1) Please ship to EMF for assembly.';
  const copy=await paste(input,[po]);
  assert.deepEqual(copy.SheetNames,['JWC接单','JWC客排','JWC仓排']);
  const {JWC接单:a,JWC客排:b,JWC仓排:c}=copy.Sheets;
  assert.equal(a.P2.v,'原表附加列');
  assert.equal(a.E3.v,'JAZ800003');
  assert.equal(a.J3.v,'半成品无包装要求');
  assert.equal(a.J4.v,'3L包装');
  assert.deepEqual([b.G2.v,b.H2.v,b.I2.v,b.J2.v,b.M2.v,b.N2.v],['JAZ800003','JAZ900001','JAZ-003','COMP0123',48,0.5]);
  assert.deepEqual([b.U2.v,b.V2.v,b.W2.v,b.Y2.v,b.AB2.v],['空白周装箱','无','无','半成品无包装要求','货送EMF；保留补充说明']);
  assert.deepEqual([c.J2.v,c.U2.v,c.V2.v,c.W2.v,c.Y2.v],['JWC9999-L','欠','欠','欠','3L包装']);
  assert.deepEqual([fill(a.G3),fill(b.L2),fill(a.G4),fill(c.J2)],['ECA7E6','ECA7E6','FFFF00','FFFF00']);
  assert.equal(b.A3,undefined);
  assert.equal(c.A3,undefined);
});
test('JWC 修改单保留手填资料和同行公式，只标变化格，同款分行重排不会互换',async t=>{
  const input = await template(t);
  const {dest} = await save(input,[parse()]);
  const book=new Excel.Workbook();await book.xlsx.readFile(dest);
  const ws=book.getWorksheet('JWC客排');
  ws.getCell('AB2').value='工厂已确认';
  ws.getCell('S2').value='pass';
  ws.getCell('P2').value={formula:'O2-7',result:ws.getCell('O2').value-7};
  ws.getCell('A2').fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFECA7E6'}};
  await book.xlsx.writeFile(dest);
  const po=parse();
  po.items[0].quantity=48;po.items[0].amount=120;
  po.items.reverse();
  const b = await paste(dest,[po]);
  assert.deepEqual(b.SheetNames,['JWC接单','JWC客排']);
  const sh=b.Sheets.JWC客排;
  assert.deepEqual([sh.L2.v,sh.L3.v,sh.N3.v,sh.AB3.v,sh.S3.v],[12,48,4,'工厂已确认','pass']);
  assert.equal(sh.P3.f,'O3-7');
  assert.equal(sh.N3.f,'L3/M3');
  assert.equal(sh.AD3.v,120);
  assert.equal(fill(sh.A3),undefined);
  assert.equal(fill(sh.L2),undefined);
  assert.deepEqual(['L3','N3','AD3','AE3'].map(k=>fill(sh[k])),Array(4).fill('FFFF00'));
  assert.equal(fill(sh.J3),undefined);
  assert.equal(fill(sh.AB3),undefined);
  assert.equal(fill(b.Sheets.JWC接单.I4),'FFFF00');
});
test('JWC 识别指定送厂说明，多个送厂地点不能任意选一个',()=>{
  assert.equal(factoryFrom('货送CGP，工厂地址：测试路','COMP0123'),'CGP');
  assert.equal(factoryFrom('Deliver to: Alpha Toys Factory; 3L','COMP0123'),'Alpha Toys Factory');
  assert.equal(factoryFrom('COMP0001: ship to ABC\nCOMP0002: ship to DEF','COMP0002'),'DEF');
  assert.equal(factoryFrom('货送CGP；货送EMF','COMP0123'),'');
  assert.equal(describe({internalRef:'JAZ000003',notes:'货送CGP'},{partNo:'comp123',factory:'EMF'}).factory,'EMF');
  assert.equal(describe({internalRef:'0012345',poNumber:'JAZ000004'},{partNo:'JWC123'}).warehouse,false);
});
test('旧戏服表头、非 JAZ 现PO、转单与新单同行号分开着色',async t=>{
  const input=await template(t,false);
  const po=parse();
  po.items[1].divertedFrom={sourcePO:'JAZ555000',qty:12};
  const {Sheets:b}=await paste(input,[po]);
  assert.deepEqual([b.JWC客排.G3.v,b.JWC客排.H3.v,b.JWC客排.I3.v],['JAZ555000','0012345','JWC9999-L']);
  assert.deepEqual([fill(b.JWC客排.A2),fill(b.JWC客排.A3)],['FFFF00','ECA7E6']);
  assert.equal(b.JWC仓排,undefined);
});

test('JWC 混合字母数字原PO、送厂说明和包装版本从 PDF 明细中分别读取',()=>{
  const po=parse(sample.replace('60.00\t12','60.00\t1TVV4LU\t12')
    .replace('JWC9999-L','COMP0100').replace('3L - ENGLISH','Packaging: 4L\n货送EMF，工厂地址：测试厂'));
  assert.equal(po.items[0].divertedFrom.sourcePO,'1TVV4LU');
  assert.equal(describe(po,po.items[0]).factory,'EMF');
  assert.equal(describe(po,po.items[1]).packaging,'4L包装');
  assert.equal(describe(po,po.items[1]).original,'');
});

test('JWC 按新规则重分历史误放的 COMP，缺货号矩阵仍导出明细，不复用旧批数据',async t=>{
  const input=await template(t);
  const wb=new Excel.Workbook(); await wb.xlsx.readFile(input);
  const ws=wb.getWorksheet('JWC仓排');
  ws.getCell('I2').value='JAZ000001';
  ws.getCell('J2').value='COMP7788';
  ws.getCell('AB2').value='无关说明';
  await wb.xlsx.writeFile(input);
  const po = parse(sample.replace('0012345','JAZ000001'));
  po.items=po.items.slice(0,1);
  po.items[0].partNo='COMP7788';
  const {Sheets:b}=await paste(input,[po]);
  assert.equal(b.JWC仓排,undefined);
  assert.equal(b.JWC客排.J2.v,'COMP7788');
  assert.equal(b.JWC客排.AB2.v,'送厂待确认');
  assert.equal(b.JWC接单.M3.v,60);
});

const multiPageComp = sample.split('TERMS')[0] + `TERMS SHIP DATE INTERNAL REF FOB
6/15/2027
ASST
JAZ900004 Yantian
ATTRIBUTES GLOBAL
PO
Mask
35-103-1-0 12 2.5000 30.00 0 COMP0123
Mask
35-103-1-0 24 2.5000 60.00 0 COMP0123
Mask
35-103-1-0 24 2.5000 60.00 0 COMP0123
MOQ: 50.00
Page 1 of 2
-- 1 of 2 --
Purchase Order
REMARKS:
2) 3L – ENGLISH/FRENCH/SPANISH
3) COMPONENT MUST BE SHIPPED TO ASSIGNED
FTY (ABC)
V2: ADDED MOQ FEE $35 USD
V3: REVISED QTY FOR MOQ FEE FROM USD $35 TO USD $50
The Purchase Order will be deemed accepted by Vendor if:
Vendor USD Total 200.00`;
test('JWC 跨页 COMP 送厂、表头出货期和独立 MOQ 金额，保留相同的商品行',async t=>{
  const po=parse(multiPageComp);
  assert.equal(po.error,undefined);
  assert.equal(po.moqFee,50);
  assert.equal(po.shipDate,'2027-06-15');
  assert.deepEqual(po.items.map(i=>i.quantity),[12,24,24]);
  assert.equal(describe(po,po.items[0]).factory,'ABC');
  assert.equal(describe(po,po.items[0]).original,'');
  const input=await template(t);
  const {Sheets:b}=await paste(input,[po]);
  assert.equal(b.JWC仓排,undefined);
  for(const n of [2,3,4]){
    const cell=c=>b.JWC客排[c+n].v;
    assert.deepEqual(['L','M','AB','Y'].map(cell),[po.items[n-2].quantity,48,'货送ABC','半成品无包装要求']);
    assert.equal(cell('O'),cell('P'));
  }
  assert.equal(b.JWC客排.J5,undefined);
  assert.equal(b.JWC接单.I6,undefined);
});
test('JWC 不用修订说明的旧 MOQ 费用补差，不猜缺失的日期或工厂',()=>{
  for (const p of [multiPageComp.replace('MOQ: 50.00','MOQ: 35.00'),
      multiPageComp.replace('6/15/2027',''),multiPageComp.replace('0 COMP0123','0 COMP0123 2/30/27'),
      multiPageComp.replace('MOQ: 50.00','')]) assert.ok(parse(p).error);
  assert.equal(factoryFrom('COMPONENT MUST BE SHIPPED TO ASSIGNED\nFTY','COMP0123'),'');
  assert.equal(factoryFrom('COMPONENT MUST BE SHIPPED TO ASSIGNED FACTORY (ZZZ)','COMP0123'),'ZZZ');
});

async function transferTemplate(t) {
  const input=await template(t);
  const book=new Excel.Workbook();
  await book.xlsx.readFile(input);
  const order=book.getWorksheet('JWC接单');
  const balance={formula:'12+24+24-8-4',result:48};
  order.getCell('G3').value='JAZ900004';
  order.getCell('H3').value='COMP0123';
  order.getCell('I3').value=balance;
  for (const [n,qty] of [[4,8],[5,4]]) {
    order.getCell('E'+n).value='JAZ900004';
    order.getCell('G'+n).value='OTHER'+n;
    order.getCell('H'+n).value='COMP0123';
    order.getCell('I'+n).value=qty;
  }
  const cust=book.getWorksheet('JWC客排');
  cust.getCell('I2').value='JAZ900004';
  cust.getCell('J2').value='COMP0123';
  cust.getCell('L2').value=balance;
  cust.getCell('B2').value='TEST \nCUSTOMER';
  cust.getCell('T2').value='MOQ:$50';
  await book.xlsx.writeFile(input);
  return input;
}
test('JWC 转出只扣一次，保留公式和已录入费用，重复导出不会改变源订单',async t=>{
  const input=await transferTemplate(t);
  const po=parse(multiPageComp);
  const {previewTransfers}=require('../jwc-layout');
  previewTransfers(XLSX.readFile(input),[po]);
  assert.deepEqual(po.balances,[{sku:'COMP0123',gross:60,transferred:12,quantity:48}]);
  for (let i=0;i<2;i++){
    const {Sheets:b}=await paste(input,[po]);
    const sh=b.JWC客排;
    assert.equal(sh.L2.v,48);
    assert.equal(sh.L2.f,'12+24+24-8-4');
    assert.equal(sh.AB2.v,'货送ABC');
    assert.equal(sh.T2.v,'MOQ:$50');
    assert.equal(sh.N2.v,1);
    assert.equal(sh.AD2.v,120);
    assert.equal(fill(sh.L2),undefined);
    assert.equal(fill(sh.B2),undefined);
    assert.equal(fill(sh.AB2),'FFFF00');
    assert.equal(b.JWC接单.I3.f,sh.L2.f);
    assert.equal(b.JWC接单.I4,undefined);
    assert.equal(sh.L3,undefined);
    assert.deepEqual(po.items.map(i=>i.quantity),[12,24,24]);
  }
});
test('JWC 不重复扣减净数，不合并不同交期，不信任前端传来的公式，转出冲突时拦截',async t=>{
  const input=await transferTemplate(t);
  for (const change of [p=>p.items.shift(),p=>p.items[0].dueDate='2027-06-16']) {
    const po=parse(multiPageComp);
    change(po);
    await assert.rejects(paste(input,[po]),/已有转单/);
  }
  const single=parse();
  single.items[0].balanceFormula='1+1';
  assert.equal((await paste(input,[single])).Sheets.JWC客排.L2.f,undefined);
  const book=new Excel.Workbook();await book.xlsx.readFile(input);
  book.getWorksheet('JWC接单').getCell('I4').value=16;
  await book.xlsx.writeFile(input);
  const po=parse(multiPageComp);
  require('../jwc-layout').previewTransfers(XLSX.readFile(input),[po]);
  assert.match(po.balanceWarning,/已有转单/);
  await assert.rejects(paste(input,[po]),/已有转单/);
});
