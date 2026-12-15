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
