'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
const fn=source.slice(source.indexOf('function matchManagedName('),source.indexOf('window.matchManagedName ='));
function match(names,raw,type='supplier'){return vm.runInNewContext(fn+';matchManagedName(type,raw)',{managedNames:()=>names,type,raw});}
test('administrative location cannot displace the supplier business name',()=>{
 for(const names of [['邵阳','万益'],['万益','邵阳'],['湖南省','邵阳市','万益']])assert.equal(match(names,'湖南省邵阳市万益塑胶制品有限公司'),'万益');
 const raw='邵阳市万益塑胶制品有限公司';assert.equal(match(['邵阳'],raw),raw);
 assert.equal(match([raw],'邵阳'),'邵阳');assert.equal(match(['邵阳'],'邵阳'),'邵阳');
});
test('unique brand evidence works in either direction; ambiguous evidence preserves original text',()=>{
 const raw='邵阳市万益塑胶制品有限公司';assert.equal(match([raw],'万益'),raw);
 assert.equal(match([raw,'东莞市万益包装有限公司'],'万益'),'万益');
 assert.equal(match(['华登','华登B'],'东莞华登B有限公司'),'华登B');
 assert.equal(match(['鸿誉'],'东莞市鸿誉包装制品有限公司'),'鸿誉');
 assert.equal(match(['甲乙','乙丙'],'甲乙丙有限公司'),'甲乙丙有限公司');
});
test('exact, suffix and customer matching remain compatible',()=>{
 assert.equal(match(['ABC-Ltd'],' abc ltd '),'ABC-Ltd');assert.equal(match(['万益有限公司'],'万益公司'),'万益有限公司');
 assert.equal(match(['邵阳','万益'],'邵阳市万益塑胶制品有限公司','customer'),'邵阳');
});

test('equally plausible supplier suffix matches keep the unconfirmed original name',()=>{
 const suppliers=['万益有限公司','万益厂'];
 for(const names of [suppliers, suppliers.slice().reverse()]) {
  assert.equal(match(names,'万益'),'万益');
  assert.equal(match(names,'万益厂'),'万益厂');
 }
});
