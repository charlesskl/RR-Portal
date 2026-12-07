import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
// The base contains the separate functionality PR. Override when rebasing.
const base=process.env.PORTAL_UI_BASE || '28f2519e';
const files=['ZURU接单表入单系统/templates/index.html','ZURU总排期入单/templates/master.html','ZURU发票号自动录入系统/templates/index.html','ZURU发票号自动录入系统/templates/login.html'];
for(const file of files){
 const name='apps/业务部/'+file;
 const before=execFileSync('git',['show',`${base}:${name}`],{encoding:'utf8'});
 const after=readFileSync(name,'utf8');
 const scripts=s=>[...s.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/g)].map(m=>m[0]);
 const hooks=s=>[...s.matchAll(/\b(?:id|name|on\w+|action|method|accept|type)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map(m=>m[0]);
 assert.deepEqual(scripts(after),scripts(before),`${file}: business JS changed`);
 assert.deepEqual(hooks(after),hooks(before),`${file}: form/event contract changed`);
 assert(after.includes("{% include '_portal_theme.html' %}"));
}
const react='apps/业务部/兴信大陆发票系统/src/pages/Home.tsx';
const old=execFileSync('git',['show',`${base}:${react}`],{encoding:'utf8'});
const current=readFileSync(react,'utf8').replace('rr-sidebar ','').replace('rr-workbench flex','flex');
assert.equal(current,old,'React change beyond CSS hooks');
execFileSync(process.execPath,['scripts/sync-business-portal-theme.mjs','--check'],{stdio:'inherit'});
console.log('PASS: unchanged inline JS, form/event hooks, React logic; all 4 themes in sync');
