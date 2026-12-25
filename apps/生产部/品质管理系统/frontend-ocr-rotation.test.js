'use strict';
// Actual app + AI dispatch functions and button handlers in a synthetic VM DOM.
// Image/Canvas/HTTP are deterministic local doubles, not browser/pixel acceptance.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const batch = source('ocr-batch.test.js');
const browserStart = batch.indexOf('function browser(');
const browserEnd = batch.indexOf("test('mixed continue");
assert.ok(browserStart > 0 && browserEnd > browserStart);
const harness = { vm, source: name => name === 'ai-ocr.js' ? '' : source(name) };
vm.runInNewContext(batch.slice(browserStart, browserEnd) + ';this.make=browser;', harness);
const tick = () => new Promise(resolve => setImmediate(resolve));
const data = text => 'data:image/png;base64,' + Buffer.from(text).toString('base64');
const valid = (sku = 'SYNTHETIC-01') => ({ ok: true, fields: { supplier: 'Test Supplier', date: '2026-11-03',
  items: [{ productNo: sku, productName: 'Synthetic part', qty: '12' }] }, rawText: 'Synthetic transcript' });
const empty = angle => ({ ok: true, needRotate: angle, fields: { items: [] }, rawText: 'Synthetic unreadable response' });
function fixture(options = {}) {
  const b = harness.make({backend: options.backend === true}), pendingImages = [], pendingReaders = [], canvasCalls = [], requests = [], handlers = {};
  b.json = expression => JSON.parse(b.run('JSON.stringify(' + expression + ')'));
  const config = { width: 100, height: 200, ...options };
  let serial = 0;
  for (const id of ['ocrClient','ocrInspDate','ocrPreview','ocrStatus','ocrRawText','ocrItemsPreview','btnStartOcr','btnRotateOcr','btnApplyOcrToForm','btnParseOcrText']) {
    const node = { src: '', value: '', style: {}, textContent: '', disabled: false,
      addEventListener(event, fn) { handlers[id + ':' + event] = fn; } };
    b.elements.set(id, node);
  }
  b.ctx.__QC_AUTH = { user: { username: options.backend ? 'fixture-admin' : 'synthetic-ui-admin', enabled: true, role: 'admin' }, company: config.company || 'synthetic-company', csrfToken: 'synthetic-csrf' };
  b.ctx.__QC_COMPANY = config.company || 'synthetic-company';
  b.ctx.location.href = 'http://127.0.0.1:18361/index.html';
  b.ctx.AbortController = AbortController;
  b.ctx.FileReader = class {
    readAsDataURL(file) {
      const finish = () => this.onload({ target: { result: file.dataUrl } });
      if (config.deferReaders) pendingReaders.push(finish); else finish();
    }
  };
  b.ctx.Image = class {
    constructor() { this.width = config.width; this.height = config.height; }
    set src(value) {
      this._src = value;
      const finish = () => config.failDecode ? this.onerror() : this.onload();
      if (config.deferImages) pendingImages.push(finish); else finish();
    }
    get src() { return this._src; }
  };
  b.ctx.URL = { createObjectURL: file => file.dataUrl, revokeObjectURL() {} };
  b.ctx.document.createElement = type => {
    assert.equal(type, 'canvas');
    const row = { width: 0, height: 0, angle: 0, white: false, source: '' };
    const canvas = { width: 0, height: 0 };
    canvasCalls.push(row);
    canvas.getContext = () => config.noContext ? null : {
      fillStyle: '', fillRect() { row.white = true; }, translate() {},
      rotate(radians) { row.angle = Math.round(radians * 180 / Math.PI); },
      drawImage(image) { row.source = image.src; row.width = canvas.width; row.height = canvas.height; },
      getImageData() { return { data: new Uint8ClampedArray(4) }; }, putImageData() {},
    };
    canvas.toDataURL = () => {
      if (config.encodeThrows) throw new Error('Synthetic encoding failure');
      return config.invalidOutput || 'data:image/jpeg;base64,' + Buffer.from('synthetic-output-' + (++serial)).toString('base64');
    };
    canvas.toBlob = callback => callback({ type: 'image/png', syntheticSource: row.source, width: row.width, height: row.height });
    return canvas;
  };
  const responses = [];
  b.ctx.__QC_REQUEST = async (route, request) => {
    if (route === '/api/session') return { ok: true, status: 200, json: async () => ({ user: {...b.ctx.__QC_AUTH.user}, companies: [b.ctx.__QC_COMPANY], csrfToken: b.ctx.__QC_AUTH.csrfToken }) };
    if (route === '/api/ai/status') return { ok: true, status: 200, json: async () => ({ ready: !config.local }) };
    requests.push({ route, ...request, body: JSON.parse(request.body) });
    if (config.post) return config.post(route, request);
    const response = responses.length ? responses.shift() : valid();
    return { ok: true, status: 200, json: async () => response };
  };
  const unpatchedStart = b.ctx.startOcr;
  vm.runInContext(source('ai-ocr.js'), b.ctx);
  const upload = (label = 'first') => {
    const file = { type: 'image/png', size: 100, dataUrl: data(label), label };
    b.ctx.handleOcrFile(file); return file;
  };
  const rotate = () => handlers['btnRotateOcr:click']({ preventDefault() {} });
  const value = id => b.elements.get(id).value;
  const preview = () => b.elements.get('ocrPreview').src;
  const status = () => b.elements.get('ocrStatus').textContent;
  const controls = () => ['btnStartOcr','btnRotateOcr','btnApplyOcrToForm'].map(id => b.elements.get(id).disabled);
  return { b, config, responses, pendingImages, pendingReaders, canvasCalls, requests, upload, rotate, value, preview, status, controls, unpatchedStart };
}

test('manual rotations are bounded, white-backed, use the immutable original and commit the actual local input', async () => {
  const x = fixture({ width: 16000, height: 12000 });
  const file = x.upload();
  for (const angle of [90,180,270,0]) {
    await x.rotate();
    const row = x.canvasCalls.at(-1);
    assert.equal(row.source, file.dataUrl); assert.equal(row.angle, angle);
    assert.ok(row.width > 0 && row.height > 0 && row.width <= 2000 && row.height <= 2000);
    assert.equal(row.white, true);
    assert.equal(x.b.run('_ocrImageFile'), x.preview());
    assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot().angle, angle);
  }
  assert.deepEqual(x.controls(), [false,false,false]);
});

test('AI retries use distinct absolute directions from the original, and no-items exhaustion preserves edits and queue', async () => {
  for (const [hint,angles] of [[90,[0,270,90]],[270,[0,90,270]],[180,[0,180]]]) {
    const x = fixture(); const file = x.upload();
    x.b.elements.get('ocrProductNo').value = 'CORRECTED';
    x.b.elements.get('ocrQty').value = '111';
    const prior = { common: { supplier: 'Test Supplier' }, items: [{ productNo: 'CORRECTED', qty: '111' }] };
    const queue = { items: [{ productNo: 'QUEUE' }], idx: 0 };
    x.b.ctx.__qcAiResult = prior; x.b.ctx.__qcQueue = queue;
    x.responses.push(empty(hint),empty(hint),empty(hint));
    await x.b.ctx.startOcr();
    assert.deepEqual(x.canvasCalls.map(row => row.angle), angles);
    assert.ok(x.canvasCalls.every(row => row.source === file.dataUrl));
    assert.equal(x.requests.length, angles.length);
    assert.equal(x.value('ocrProductNo'), 'CORRECTED'); assert.equal(x.value('ocrQty'), '111');
    assert.equal(x.b.ctx.__qcAiResult, prior); assert.equal(x.b.ctx.__qcQueue, queue); assert.equal(queue.idx, 0);
    assert.equal(x.preview(), file.dataUrl); assert.match(x.status(), /未识别到货品/);
    assert.ok(!x.b.messages.some(message => message.type === 'success'));
  }
});

test('successful auto-rotation commits the same image sent to AI and preserves manual-review rows without fake success', async () => {
  const x = fixture(); x.upload();
  x.responses.push(empty(90), { ok: true, needsManualReview: true, rawText: 'FULL SYNTHETIC RAW', fields: {
    supplier: 'Test Supplier', items: [{ productNo: '', productName: '待核对原行：Synthetic', qty: '', quantityNeedsReview: true }],
  } });
  x.b.ctx.openAddModal(); await x.b.ctx.startOcr();
  assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot().angle, 270);
  assert.equal(x.preview(), x.requests.at(-1).body.image);
  assert.equal(x.value('ocrRawText'), 'FULL SYNTHETIC RAW'); assert.match(x.status(), /人工核对/);
  x.b.ctx.applyOcrToForm();
  assert.equal(x.b.ctx.saveRecord(), false); assert.deepEqual(x.b.json('state.records'), []);
  assert.equal(x.value('ocrProductName'), '');
  assert.equal(x.value('f_productName'), '');
  x.b.elements.get('f_productName').value = '人工核对配件';
  x.b.elements.get('f_qty').value = '12';
  assert.equal(x.b.ctx.saveRecord(), true);
  assert.deepEqual(x.b.json('state.records.map(r=>[r.productName,r.qty,r.status])'), [['人工核对配件',12,'pending']]);
});

test('normal recognized rows still replace missing metadata and persist all queue items once', async () => {
  const x = fixture(); x.upload();
  for (const id of ['ocrDate','ocrOrderNo','ocrDeliveryNo']) x.b.elements.get(id).value = 'STALE';
  x.responses.push({ok:true,fields:{supplier:'Test Supplier',items:[
    {productNo:'0012',productName:'',qty:'20',orderNo:'PO-A'},
    {productNo:'0013',productName:'Synthetic B',qty:'30',orderNo:'PO-B'},
  ]}});
  x.b.ctx.openAddModal(); await x.b.ctx.startOcr();
  for (const id of ['ocrDate','ocrDeliveryNo']) assert.equal(x.value(id),'');
  assert.equal(x.value('ocrOrderNo'),'PO-A');
  x.b.ctx.applyOcrToForm();
  assert.equal(x.b.ctx.saveRecord(),true); assert.equal(x.b.ctx.saveRecord(),true);
  assert.deepEqual(x.b.json('state.records.map(r=>[r.productNo,r.productName,r.qty,r.orderNo,r.date])'),
    [['0012','',20,'PO-A','2026-10-21'],['0013','Synthetic B',30,'PO-B','2026-10-21']]);
  assert.equal(x.b.ctx.__qcQueue,null);
});

test('rotation failure never changes the image, fields or success status', async () => {
  for (const config of [{failDecode:true},{width:0},{height:NaN},{noContext:true},{invalidOutput:'data:,'},{encodeThrows:true}]) {
    const x = fixture(config); const original = x.upload();
    x.b.elements.get('ocrProductNo').value = 'KEEP';
    await x.rotate();
    assert.equal(x.preview(), original.dataUrl); assert.equal(x.value('ocrProductNo'),'KEEP');
    assert.match(x.status(), /旋转失败/); assert.ok(!/已旋转/.test(x.status()));
    assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot().angle,0); assert.deepEqual(x.controls(),[false,false,false]);
  }
});

test('rapid rotation clicks are serialized; upload and clear invalidate pending image completions', async () => {
  const x = fixture({deferImages:true}); x.upload();
  const old = x.rotate(); await x.rotate();
  assert.equal(x.pendingImages.length,1); assert.deepEqual(x.controls(),[true,true,true]);
  const fresh = x.upload('fresh');
  const newer = x.rotate(); assert.equal(x.pendingImages.length,2);
  x.pendingImages.shift()(); await old;
  assert.equal(x.preview(),fresh.dataUrl); assert.deepEqual(x.controls(),[true,true,true]);
  x.b.ctx.clearOcr(); x.pendingImages.shift()(); await newer;
  assert.equal(x.preview(),''); assert.deepEqual(x.controls(),[false,false,false]);
  assert.equal(x.canvasCalls.length,0);
});

test('out-of-order upload readers cannot overwrite the accepted new image or cross login/company', () => {
  const x = fixture({deferReaders:true}); x.upload('old'); const fresh = x.upload('fresh');
  x.pendingReaders[1](); x.pendingReaders[0](); assert.equal(x.preview(),fresh.dataUrl);
  x.upload('other-user'); x.b.ctx.__QC_AUTH = {user:{username:'another-user'}}; x.pendingReaders[2]();
  assert.equal(x.preview(),''); assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot(),null);
  x.upload('other-company'); x.b.ctx.__QC_COMPANY = 'other-company'; x.pendingReaders[3]();
  assert.equal(x.preview(),''); assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot(),null);
});

test('closed modal, changed login and changed company reject delayed manual rotation', async () => {
  for (const change of [x=>x.b.ctx.closeModalDirect(), x=>{x.b.ctx.__QC_AUTH={user:{username:'other'}};}, x=>{x.b.ctx.__QC_COMPANY='other';}]) {
    const x = fixture({deferImages:true}); const original = x.upload();
    const op = x.rotate(); change(x); x.pendingImages.shift()(); await op;
    assert.equal(x.preview(),original.dataUrl); assert.equal(x.canvasCalls.length,0);
    assert.ok(!/已旋转/.test(x.status())); assert.deepEqual(x.controls(),[false,false,false]);
  }
});

test('obsolete status and POST completions never publish old fields or enable a newer operation', async () => {
  const x = fixture(); x.upload('old'); let finishOld;
  x.config.post = () => new Promise(resolve => {finishOld=resolve;});
  const old = x.b.ctx.startOcr(); await tick();
  assert.equal(x.requests.length,1);
  const oldSignal=x.requests[0].signal;
  const fresh = x.upload('fresh'); x.config.deferImages=true;
  assert.equal(oldSignal.aborted,true);
  const newer = x.rotate();
  finishOld({ok:true,status:200,json:async()=>valid('OLD-USER-SKU')}); await old;
  assert.equal(x.value('ocrProductNo'),''); assert.equal(x.preview(),fresh.dataUrl);
  assert.deepEqual(x.controls(),[true,true,true]);
  x.pendingImages.shift()(); await newer;
  assert.deepEqual(x.controls(),[false,false,false]);
});

test('POST failure and pure empty response preserve the same-image manual correction', async () => {
  for (const failure of ['http','empty','invalid-angle']) {
    const x = fixture(); x.upload(); x.b.elements.get('ocrProductNo').value='MANUAL';
    if (failure === 'http') x.config.post=async()=>({ok:false,status:503,json:async()=>({error:'Synthetic unavailable'})});
    else x.responses.push(empty(failure==='invalid-angle'?45:0));
    await x.b.ctx.startOcr();
    assert.equal(x.value('ocrProductNo'),'MANUAL'); assert.equal(x.requests.length,1);
    assert.match(x.status(), /识别失败/); assert.deepEqual(x.controls(),[false,false,false]);
  }
});

test('an unready server never invokes browser OCR and preserves the rotated image, edits and queue', async () => {
  const x=fixture({local:true}); x.upload(); await x.rotate();
  const rotated=x.preview(), queue={items:[{productNo:'KEEP'}],idx:0};
  x.b.ctx.__qcQueue=queue; x.b.elements.get('ocrRawText').value='KEEP RAW';
  x.b.elements.get('ocrProductNo').value='MANUAL'; let localCalls=0;
  x.b.ctx.Tesseract={recognize:async()=>{localCalls++;throw new Error('Browser engine must not run');}};
  x.b.ctx.__origStartOcr=()=>{localCalls++;};
  await x.b.ctx.startOcr();
  assert.equal(localCalls,0); assert.equal(x.requests.length,0);
  assert.equal(x.preview(),rotated); assert.equal(x.value('ocrRawText'),'KEEP RAW');
  assert.equal(x.value('ocrProductNo'),'MANUAL'); assert.equal(x.b.ctx.__qcQueue,queue);
  assert.match(x.status(),/识别服务暂不可用/); assert.deepEqual(x.controls(),[false,false,false]);
});


test('server recovery retries through the same endpoint and result application stays within its login', async () => {
  const x=fixture({local:true}); x.upload(); await x.b.ctx.startOcr();
  assert.equal(x.requests.length,0);
  x.config.local=false; x.responses.push(valid()); await x.b.ctx.startOcr();
  assert.equal(x.requests.length,1); assert.equal(x.requests[0].route,'/api/ai/ocr-extract');
  assert.equal(x.value('ocrProductNo'),'SYNTHETIC-01');
  x.b.ctx.__QC_AUTH={user:{username:'other'}};
  const before=x.value('f_productNo'); assert.equal(x.b.ctx.applyOcrToForm(),false); assert.equal(x.value('f_productNo'),before);
  assert.match(x.b.messages.at(-1).message,/登录已改变/);
});


test('delayed AI availability check is discarded before sending an obsolete image', async () => {
  const x=fixture(); x.upload('old'); let statusResponse;
  const original=x.b.ctx.__QC_REQUEST;
  x.b.ctx.__QC_REQUEST=route=>route==='/api/ai/status'
    ? new Promise(resolve=>{statusResponse=resolve;}) : original(route);
  const op=x.b.ctx.startOcr();
  const fresh=x.upload('fresh');
  statusResponse({ok:true,status:200,json:async()=>({ready:true})}); await op;
  assert.equal(x.requests.length,0); assert.equal(x.preview(),fresh.dataUrl);
  assert.equal(x.value('ocrProductNo'),''); assert.deepEqual(x.controls(),[false,false,false]);
});

test('late POST or JSON parsing across logout/company/close cannot mutate fields or queue', async () => {
  for (const change of [x=>{x.b.ctx.__QC_AUTH=null;},x=>{x.b.ctx.__QC_COMPANY='other';},x=>x.b.ctx.closeModalDirect()]) {
    const x=fixture(); x.upload(); let complete;
    x.config.post=async()=>({ok:true,status:200,json:()=>new Promise(resolve=>{complete=resolve;})});
    x.b.elements.get('ocrProductNo').value='MANUAL';
    const queue={items:[{productNo:'Q'}],idx:0}; x.b.ctx.__qcQueue=queue;
    const op=x.b.ctx.startOcr(); await tick(); change(x);
    const expectedQueue=x.b.ctx.__qcQueue;
    complete(valid('SHOULD-NOT-APPLY')); await op;
    assert.equal(x.value('ocrProductNo'),'MANUAL'); assert.equal(x.b.ctx.__qcQueue,expectedQueue);
    assert.equal(queue.idx,0); assert.deepEqual(x.controls(),[false,false,false]);
  }
});

test('apply during processing or after an empty new upload cannot clear the existing quantity review guard', async () => {
  const x=fixture({deferImages:true}); x.upload();
  x.b.elements.get('f_qty').value=''; x.b.ctx._markOcrQuantity('待核对');
  const op=x.rotate();
  assert.equal(x.b.ctx.applyOcrToForm(),false);
  assert.equal(x.b.elements.get('f_qty').dataset.ocrNeedsReview,'1');
  x.b.ctx.clearOcr(); x.pendingImages.shift()(); await op;
  assert.equal(x.b.ctx.applyOcrToForm(),false);
  assert.equal(x.b.elements.get('f_qty').dataset.ocrNeedsReview,'1');
});

test('an obsolete server response cannot clear the newer upload result', async () => {
  const x=fixture(); x.upload('old'); let finish;
  x.config.post=()=>new Promise(resolve=>{finish=resolve;});
  const old=x.b.ctx.startOcr(); await tick(); x.upload('new');
  x.config.post=null; x.responses.push(valid('NEW-SKU')); await x.b.ctx.startOcr();
  finish({ok:true,status:200,json:async()=>valid('OLD-SKU')}); await old;
  assert.equal(x.requests.length,2); assert.equal(x.value('ocrProductNo'),'NEW-SKU');
  assert.deepEqual(x.controls(),[false,false,false]);
});


test('unusable mixed/empty payloads do not silently drop rows or apply partial fields', async () => {
  for (const items of [[{}],[{productNo:'GOOD',qty:'12'},null]]) {
    const x=fixture(); x.upload(); x.b.elements.get('ocrProductNo').value='KEEP';
    x.responses.push({ok:true,fields:{items}}); await x.b.ctx.startOcr();
    assert.equal(x.value('ocrProductNo'),'KEEP'); assert.match(x.status(),/识别失败/);
    assert.equal(x.b.ctx.__qcAiResult,null);
  }
});


test('decode timeout releases controls and an eventual onload cannot commit a failed rotation', async () => {
  const x=fixture({deferImages:true}); const original=x.upload(); let timeout;
  x.b.ctx.setTimeout=(fn,delay)=>{if(delay===15000)timeout=fn;};
  const op=x.rotate(); assert.equal(typeof timeout,'function'); timeout(); await op;
  assert.match(x.status(),/解码超时/); assert.equal(x.preview(),original.dataUrl);
  assert.deepEqual(x.controls(),[false,false,false]);
  x.pendingImages.shift()(); await tick();
  assert.equal(x.preview(),original.dataUrl); assert.equal(x.canvasCalls.length,0);
});

test('applying a new image replaces all OCR-source fields and saves none of the previous document identity', async () => {
  const x=fixture(); x.b.ctx.openAddModal(); x.upload('A');
  x.responses.push({ok:true,fields:{supplier:'Test Supplier',date:'2026-11-01',orderNo:'PO-OLD',deliveryNo:'DN-OLD',
    items:[{productNo:'OLD',productName:'OLD NAME',qty:'12'}]}});
  await x.b.ctx.startOcr(); x.b.elements.get('ocrRemark').value='OLD REMARK'; x.b.ctx.applyOcrToForm();
  x.b.elements.get('f_inspDate').value='2026-10-31';
  x.b.elements.get('f_client').value='MANUAL-CLIENT'; x.b.run("getCustomerOptions=()=>['MANUAL-CLIENT'];");
  x.upload('B'); x.responses.push({ok:true,fields:{supplier:'Test Supplier',items:[{productNo:'NEW',productName:'',qty:'34'}]}});
  await x.b.ctx.startOcr(); x.b.ctx.applyOcrToForm();
  assert.equal(x.b.ctx.saveRecord(),true);
  assert.deepEqual(x.b.json('state.records.map(r=>[r.productNo,r.productName,r.orderNo,r.deliveryNo,r.qty,r.date,r.remark,r.client,r.inspDate])'),
    [['NEW','','','',34,x.b.run('todayStr()'),'','','2026-10-31']]);
});

async function appliedQueue(x) {
  x.upload('queue');
  x.responses.push({ok:true,fields:{supplier:'Test Supplier',date:'2026-11-03',items:[
    {productNo:'A-1',productName:'A one',qty:'12'}, {productNo:'A-2',productName:'A two',qty:'34'},
  ]}});
  await x.b.ctx.startOcr(); x.b.ctx.applyOcrToForm(); return x.b.ctx.__qcQueue;
}

test('an applied multi-item OCR queue cannot write or advance after logout, identity or company changes', async () => {
  for (const change of [x=>{x.b.ctx.__QC_AUTH=null;},x=>{x.b.ctx.__QC_AUTH={user:{username:'user-B'},company:'synthetic-company'};},
    x=>{x.b.ctx.__QC_COMPANY='other-company';}]) {
    const x=fixture(),q=await appliedQueue(x),before=x.b.store.get('xingxin_qms_test_records');
    change(x);
    assert.equal(x.b.ctx.saveRecord(),false); assert.equal(x.b.ctx.saveRecord({continueEntry:true}),false);
    assert.equal(q.idx,0); assert.equal(x.b.ctx.__qcQueue,q); assert.equal(x.value('f_productNo'),'A-1');
    assert.deepEqual(x.b.json('state.records'),[]); assert.equal(x.b.store.get('xingxin_qms_test_records'),before);
  }
});

test('an applied single OCR record cannot be saved under a later login or company', async () => {
  for (const change of [x=>{x.b.ctx.__QC_AUTH={user:{username:'user-B'}};},x=>{x.b.ctx.__QC_COMPANY='other-company';}]) {
    const x=fixture(); x.b.ctx.openAddModal(); x.upload(); await x.b.ctx.startOcr(); x.b.ctx.applyOcrToForm();
    change(x); assert.equal(x.b.ctx.saveRecord(),false); assert.deepEqual(x.b.json('state.records'),[]);
    assert.equal(x.value('f_productNo'),'SYNTHETIC-01');
  }
});

test('same-identity ordinary save advances an OCR queue despite close cleanup, then continuation finishes it exactly once', async () => {
  const x=fixture(),q=await appliedQueue(x),owner=q.context;
  assert.equal(x.b.ctx.saveRecord(),true); assert.equal(q.idx,1); assert.equal(x.b.ctx.__qcQueue,q);
  assert.equal(x.b.ctx.__qcOcrFormContext,owner); assert.equal(x.value('f_productNo'),'A-2');
  assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true); assert.equal(x.b.ctx.__qcQueue,null);
  assert.deepEqual(x.b.json('state.records.map(r=>[r.productNo,r.qty])'),[['A-1',12],['A-2',34]]);
  assert.ok(x.b.json('state.records.every(r=>!("context" in r)&&!("auth" in r))'));
});

test('identity change during a user confirmation is rechecked before actual record persistence', async () => {
  const x=fixture(),q=await appliedQueue(x);
  x.b.elements.get('f_sampleQty').value='999'; x.b.elements.get('f_sampleQty').dataset.manualEdit='1';
  x.b.ctx.confirm=()=>{x.b.ctx.__QC_AUTH={user:{username:'user-B'}};return true;};
  assert.equal(x.b.ctx.saveRecord(),false); assert.deepEqual(x.b.json('state.records'),[]);
  assert.equal(q.idx,0); assert.equal(x.b.ctx.__qcQueue,q); assert.equal(x.value('f_productNo'),'A-1');
});

test('closing a suspended OCR form and starting a deliberate manual record clears only the old OCR owner guard', async () => {
  const x=fixture(); await appliedQueue(x); x.b.ctx.__QC_AUTH={user:{username:'user-B'}};
  x.b.ctx.closeModalDirect(); x.b.ctx.openAddModal();
  x.b.elements.get('f_supplier').value='Test Supplier'; x.b.elements.get('f_productNo').value='MANUAL-NEW';
  x.b.elements.get('f_qty').value='12';
  assert.equal(x.b.ctx.saveRecord(),true);
  assert.deepEqual(x.b.json('state.records.map(r=>r.productNo)'),['MANUAL-NEW']);
});


test('a real same-session refresh preserves the applied queue after synchronization, while a new CSRF session is rejected', async () => {
  const x=fixture({backend:true,company:'dg-xingxin'}),q=await appliedQueue(x);
  assert.equal(x.b.ctx.saveRecord(),true); assert.equal(q.idx,1);
  await x.b.ctx.__QC_SYNC_NOW();
  const previous=x.b.ctx.__QC_AUTH;
  await x.b.ctx.__QC_REFRESH_SESSION();
  assert.notEqual(x.b.ctx.__QC_AUTH,previous); assert.equal(x.b.ctx.__QC_AUTH.csrfToken,previous.csrfToken);
  assert.equal(x.b.ctx.saveRecord(),true); assert.equal(q.idx,2); assert.equal(x.b.ctx.__qcQueue,null);
  await x.b.ctx.__QC_SYNC_NOW();
  assert.deepEqual(x.b.json('state.records.map(r=>r.productNo)'),['A-1','A-2']);
  assert.ok(x.b.requests.some(r=>r.body.records.some(row=>row.productNo==='A-2')));
  const second=fixture({backend:true,company:'dg-xingxin'}),oldQueue=await appliedQueue(second);
  second.b.ctx.__QC_AUTH={...second.b.ctx.__QC_AUTH,csrfToken:'new-login-csrf'};
  assert.equal(second.b.ctx.saveRecord(),false);assert.equal(oldQueue.idx,0);assert.deepEqual(second.b.json('state.records'),[]);
});

test('same-session refresh during rotation/recognition is accepted, but same username with a new CSRF token is obsolete', async () => {
  const x=fixture({backend:true,company:'dg-xingxin',deferImages:true}); x.upload();
  const rotating=x.rotate(); await x.b.ctx.__QC_REFRESH_SESSION();
  x.pendingImages.shift()(); await rotating; assert.match(x.status(),/已旋转/);
  x.config.deferImages=false; let complete;
  x.config.post=async()=>({ok:true,status:200,json:()=>new Promise(resolve=>{complete=resolve;})});
  const recognizing=x.b.ctx.startOcr(); await tick(); await x.b.ctx.__QC_REFRESH_SESSION();
  complete(valid('AFTER-REFRESH')); await recognizing; assert.equal(x.value('ocrProductNo'),'AFTER-REFRESH');
  x.upload('second');const obsolete=x.b.ctx.startOcr();await tick();
  x.b.ctx.__QC_AUTH={...x.b.ctx.__QC_AUTH,csrfToken:'different-login'};
  complete(valid('SHOULD-NOT-APPLY'));await obsolete;assert.equal(x.value('ocrProductNo'),'');
});


test('manual fallback keeps the exact original response image and angle after every hinted orientation fails', async () => {
  const x=fixture();x.upload();
  const pending={ok:true,needRotate:90,rawText:'COMPLETE FIRST ORIENTATION RAW',fields:{supplier:'Test Supplier',
    items:[{productNo:'',productName:'待核对原文：complete source row',qty:'',quantityNeedsReview:true}]}};
  x.responses.push(pending,empty(90),empty(90));
  await x.b.ctx.startOcr();
  assert.deepEqual(x.canvasCalls.map(r=>r.angle),[0,270,90]);assert.equal(x.requests.length,3);
  assert.equal(x.preview(),x.requests[0].body.image);assert.notEqual(x.preview(),x.requests.at(-1).body.image);
  assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot().angle,0);assert.equal(x.value('ocrRawText'),pending.rawText);
  assert.match(x.status(),/人工核对/);assert.equal(x.b.ctx.__qcAiResult.items[0].productName,pending.fields.items[0].productName);
  x.b.ctx.openAddModal();x.b.ctx.applyOcrToForm();assert.equal(x.b.ctx.saveRecord(),false);
  x.b.elements.get('f_productName').value='人工核对配件';
  x.b.elements.get('f_qty').value='12';assert.equal(x.b.ctx.saveRecord(),true);
  assert.equal(x.b.json('state.records[0].qty'),12);assert.deepEqual(x.controls(),[false,false,false]);
});

test('an explicit manual result without a rotation hint is retained without inventing another model call', async () => {
  const x=fixture();x.upload();const pending={ok:true,needsManualReview:true,rawText:'EXPLICIT MANUAL RAW',fields:{
    supplier:'Test Supplier',items:[{productName:'待核对原文：unpositioned supplier row',qty:'',quantityNeedsReview:true}]}};
  x.responses.push(empty(90),pending,valid('MUST-NOT-REPLACE-MANUAL'));
  await x.b.ctx.startOcr();assert.equal(x.requests.length,2);assert.equal(x.preview(),x.requests[1].body.image);
  assert.equal(x.b.ctx.__QC_OCR_IMAGE.snapshot().angle,270);assert.equal(x.value('ocrRawText'),pending.rawText);
  assert.equal(x.b.ctx.__qcAiResult.items.length,1);assert.match(x.status(),/人工核对/);
});

test('valid and manual rows remain together after a successful rotation instead of dropping the uncertain row', async () => {
  const x=fixture();x.upload();x.responses.push(empty(90),{ok:true,rawText:'BOTH FULL ROWS',fields:{supplier:'Test Supplier',items:[
    {productNo:'EXACT',productName:'exact row',qty:'12'},
    {productNo:'',productName:'待核对原行：uncertain row',qty:'',quantityNeedsReview:true},
  ]}});
  await x.b.ctx.startOcr();assert.equal(x.requests.length,2);assert.equal(x.b.ctx.__qcAiResult.items.length,2);
  assert.equal(x.b.ctx.__qcAiResult.items[1].quantityNeedsReview,true);assert.match(x.status(),/人工核对/);
});

test('an unavailable or malformed AI status never silently invokes the local OCR engine', async () => {
  for (const failure of ['network','auth','maintenance','invalid']) {
    const x=fixture();x.upload();await tick();let localCalls=0;
    x.b.elements.get('ocrProductNo').value='KEEP-CORRECTION';
    x.b.ctx.Tesseract={recognize:async()=>{localCalls++;return{data:{text:'数量：999'}};}};
    x.b.ctx.__QC_REQUEST=async()=>{
      if(failure==='network')throw new TypeError('Failed to fetch');
      if(failure==='invalid')return{ok:true,status:200,json:async()=>({})};
      return{ok:false,status:failure==='auth'?401:503};
    };
    await x.b.ctx.startOcr();
    assert.equal(localCalls,0);assert.equal(x.requests.length,0);
    assert.equal(x.value('ocrProductNo'),'KEEP-CORRECTION');
    assert.match(x.status(),/无法检查 AI/);
    assert.ok(!x.b.messages.some(message=>message.type==='success'));
  }
});
test('missing server integration cannot activate a browser engine through the app entry', async () => {
  const x=fixture(); x.upload(); let localCalls=0;
  x.b.ctx.Tesseract={recognize:async()=>{localCalls++;}};
  x.b.elements.get('ocrProductNo').value='MANUAL'; x.b.elements.get('ocrRawText').value='KEEP RAW';
  await x.unpatchedStart();
  assert.equal(localCalls,0); assert.equal(x.requests.length,0);
  assert.equal(x.value('ocrProductNo'),'MANUAL'); assert.equal(x.value('ocrRawText'),'KEEP RAW');
  assert.match(x.status(),/识别服务未加载/);
  assert.ok(!source('index.html').includes('vendor/tesseract/tesseract.min.js'));
});


test('reparsing existing text uses only the server parser without any image/model request', async()=>{
  const x=fixture(); x.upload();
  const original='订单号 货号 型号 配件名称 颜色 数量 单位 本单送货数/\n本单欠数 箱数 备注\nPO-A 9298 MODEL–01 配件上壳 蓝 80 PCS 120 6';
  x.b.elements.get('ocrRawText').value=original;
  x.b.ctx.__QC_REQUEST=async(route,options)=>{
    assert.equal(route,'/api/ai/ocr-parse');assert.deepEqual(JSON.parse(options.body),{text:original});
    return{ok:true,json:async()=>({ok:true,fields:{deliveryNo:'3000123',items:[{orderNo:'PO-A',productNo:'9298',model:'MODEL-01',productName:'配件上壳',color:'蓝',qty:'80',unit:'PCS'}]}})};
  };
  assert.equal(await x.b.ctx.reparseOcrText(),true);
  assert.equal(x.requests.length,0);assert.equal(x.canvasCalls.length,0);
  assert.equal(x.value('ocrProductNo'),'9298');assert.equal(x.value('ocrProductName'),'配件上壳');
  assert.equal(x.value('ocrOrderNo'),'PO-A');assert.equal(x.value('ocrQty'),'80');
  assert.match(x.value('ocrRemark'),/MODEL-01.*蓝/);assert.equal(x.value('ocrRawText'),original);
  x.b.ctx.invalidateOcrText();assert.equal(x.b.ctx.applyOcrToForm(),false);
});
test('a text response from an older image or login cannot replace fields', async()=>{
  for(const invalidate of [x=>x.upload('another'),x=>{x.b.ctx.__QC_AUTH=null;}]) {
    const x=fixture();x.upload();let finish;
    x.b.elements.get('ocrRawText').value='合成原文';
    x.b.ctx.__QC_REQUEST=()=>new Promise(resolve=>{finish=resolve;});
    const pending=x.b.ctx.reparseOcrText();invalidate(x);
    finish({ok:true,json:async()=>({ok:true,fields:{items:[{productNo:'OLD',productName:'old',qty:'80'}]}})});
    assert.equal(await pending,false);assert.notEqual(x.value('ocrProductNo'),'OLD');
  }
});


test('editing the original text invalidates a pending server recognition without losing the correction', async () => {
  const x=fixture(); x.upload(); let finish;
  x.config.post=()=>new Promise(resolve=>{finish=resolve;});
  const pending=x.b.ctx.startOcr(); await tick();
  x.b.elements.get('ocrRawText').value='MANUAL NEW TEXT';
  x.b.elements.get('ocrProductNo').value='MANUAL-SKU'; x.b.ctx.invalidateOcrText();
  finish({ok:true,status:200,json:async()=>valid('STALE-SKU')}); await pending;
  assert.equal(x.value('ocrRawText'),'MANUAL NEW TEXT'); assert.equal(x.value('ocrProductNo'),'MANUAL-SKU');
  assert.equal(x.b.ctx.__qcOcrTextNeedsParsing,true); assert.match(x.status(),/原文已修改/);
  assert.equal(x.b.ctx.applyOcrToForm(),false);
});


test('maintenance cancellation invalidates server OCR and permits a fresh result after recovery', async () => {
  const x=fixture(); x.upload(); let finish;
  x.config.post=()=>new Promise(resolve=>{finish=resolve;});
  const pending=x.b.ctx.startOcr(); await tick();
  x.b.elements.get('ocrRawText').value='KEEP ORIGINAL'; x.b.elements.get('ocrProductNo').value='KEEP-SKU';
  const originalImage=x.preview();
  x.b.ctx.window.addEventListener=()=>{}; x.b.ctx.document.addEventListener=()=>{};
  x.b.ctx.setInterval=()=>1; x.b.ctx.fetch=async()=>({ok:true,json:async()=>({enabled:true})});
  vm.runInContext(source('maintenance.js'),x.b.ctx); await tick();
  assert.equal(x.b.ctx.__QC_MAINTENANCE.blocked,true);
  finish({ok:true,status:200,json:async()=>valid('STALE-SKU')}); await pending;
  assert.equal(x.value('ocrRawText'),'KEEP ORIGINAL'); assert.equal(x.value('ocrProductNo'),'KEEP-SKU');
  assert.equal(x.preview(),originalImage);
  x.b.ctx.__QC_MAINTENANCE.blocked=false; x.b.ctx.invalidateOcrText();
  x.config.post=null; x.responses.push(valid('FRESH-SKU')); await x.b.ctx.startOcr();
  assert.equal(x.value('ocrProductNo'),'FRESH-SKU'); assert.equal(x.b.ctx.__qcOcrTextNeedsParsing,false);
  assert.match(x.status(),/AI 识别完成/);
});


test('different browser engine availability renders identical server columns for identical raw text', async () => {
  const fields={deliveryNo:'DN-SYNTH',items:[
    {orderNo:'PO-SYNTH',productNo:'SKU-SYNTH',productName:'甲身体',qty:'40',unit:'PCS',color:'',deliveryBalance:'',cartons:'4',remark:'4*10'},
    {orderNo:'PO-SYNTH',productNo:'SKU-SYNTH',productName:'乙身体',qty:'16',unit:'PCS',color:'',deliveryBalance:'',cartons:'1',remark:''}
  ]};
  const rawText='|订单号|货号|配件名称|颜色|数量|单位|本单送货数/本单欠数|箱数|备注|\n|PO-SYNTH|SKU-SYNTH|甲身体||40|PCS||4|4*10|\n|||乙身体||16|PCS||1||';
  const previews=[];
  for(const enginePresent of [true,false]) {
    const x=fixture(); x.upload();
    x.b.ctx.Tesseract=enginePresent?{recognize:()=>{throw new Error('Browser OCR must not run');}}:undefined;
    x.responses.push({ok:true,fields:JSON.parse(JSON.stringify(fields)),rawText}); await x.b.ctx.startOcr();
    assert.equal(x.requests.length,1); assert.equal(x.requests[0].route,'/api/ai/ocr-extract');
    assert.equal(x.value('ocrRawText'),rawText);
    const firstPreview=x.b.elements.get('ocrItemsPreview').innerHTML;
    x.b.ctx.__QC_REQUEST=async(route,options)=>{
      assert.equal(route,'/api/ai/ocr-parse'); assert.deepEqual(JSON.parse(options.body),{text:rawText});
      return{ok:true,json:async()=>({ok:true,fields:JSON.parse(JSON.stringify(fields))})};
    };
    await x.b.ctx.reparseOcrText();
    assert.equal(x.b.elements.get('ocrItemsPreview').innerHTML,firstPreview);
    assert.match(firstPreview,/<td>40<\/td><td>PCS<\/td><td>—<\/td><td>4<\/td><td>4\*10<\/td>/);
    assert.match(firstPreview,/<td>16<\/td><td>PCS<\/td><td>—<\/td><td>1<\/td><td>—<\/td>/);
    previews.push(firstPreview);
  }
  assert.equal(previews[0],previews[1]);
});

for(const stalledAt of ['status','fetch','body']) {
  test('a stalled '+stalledAt+' times out, preserves edits and queue, and ignores late completion after a retry', async()=>{
    const x=fixture(); x.upload(); let timeout, finish;
    const image=x.preview(), queue={items:[{productNo:'QUEUED'}],idx:0};
    x.b.ctx.__qcQueue=queue; x.b.elements.get('ocrProductNo').value='MANUAL';
    x.b.elements.get('ocrRawText').value='KEEP RAW';
    x.b.ctx.setTimeout=(fn,delay)=>{if(delay===90000)timeout=fn;};
    if(stalledAt==='status') {
      const request=x.b.ctx.__QC_REQUEST;
      x.b.ctx.__QC_REQUEST=(route,options)=>route==='/api/ai/status'
        ?new Promise(resolve=>{finish=resolve;}):request(route,options);
    } else x.config.post=stalledAt==='fetch'
      ?()=>new Promise(resolve=>{finish=resolve;})
      :async()=>({ok:true,status:200,json:()=>new Promise(resolve=>{finish=resolve;})});
    const request=x.b.ctx.__QC_REQUEST;
    const pending=x.b.ctx.startOcr(); await tick(); assert.equal(typeof timeout,'function');
    timeout(); await pending;
    assert.match(x.status(),/等待超时/); assert.deepEqual(x.controls(),[false,false,false]);
    assert.equal(x.preview(),image); assert.equal(x.value('ocrProductNo'),'MANUAL');
    assert.equal(x.value('ocrRawText'),'KEEP RAW'); assert.equal(x.b.ctx.__qcQueue,queue);
    if(stalledAt==='status') {
      x.b.ctx.__QC_REQUEST=async(route,options)=>route==='/api/ai/status'
        ?{ok:true,status:200,json:async()=>({ready:true})}:request(route,options);
    }
    x.config.post=null; x.responses.push(valid('RETRIED-SKU')); await x.b.ctx.startOcr();
    assert.equal(x.value('ocrProductNo'),'RETRIED-SKU');
    finish(stalledAt==='status'?{ok:true,json:async()=>({ready:true})}:
      stalledAt==='fetch'?{ok:true,status:200,json:async()=>valid('STALE-SKU')}:valid('STALE-SKU'));
    await tick(); assert.equal(x.value('ocrProductNo'),'RETRIED-SKU');
    assert.deepEqual(x.controls(),[false,false,false]);
  });
}

test('bilingual document PO and delivery numbers stay separate when the server result enters the single-record form',async()=>{
  const server=source('server/server.js'),context=vm.createContext({});
  vm.runInContext(server.slice(server.indexOf('const OCR_READ_PROMPT ='),server.indexOf('/* ── 记录表列顺序'))+';this.parse=parseDeliveryNote;',context);
  const rawText='客户订单\n编号PO.NO: PO2026/S019\n送货单号\nNO: 20261112HD0123\n|货号|品名|数量|单位|\n|SKU001|合成甲零件|80|KG|\n|SKU002|合成乙零件|100|KG|';
  const fields=JSON.parse(JSON.stringify(context.parse(rawText)));
  const x=fixture();x.upload();x.responses.push({ok:true,fields,rawText});await x.b.ctx.startOcr();
  assert.equal(x.value('ocrDeliveryNo'),'20261112HD0123');assert.equal(x.value('ocrOrderNo'),'PO2026/S019');
  x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_deliveryNo'),'20261112HD0123');assert.equal(x.value('f_orderNo'),'PO2026/S019');
  assert.equal(x.value('f_qty'),'80');assert.equal(x.value('f_productNo'),'SKU001');
});

test('six wrapped contract numbers remain complete and row-specific through save-and-continue',async()=>{
  const server=source('server/server.js'),context=vm.createContext({});
  vm.runInContext(server.slice(server.indexOf('const OCR_READ_PROMPT ='),server.indexOf('/* ── 记录表列顺序'))+';this.parse=parseDeliveryNote;',context);
  const rawText='|NO|合同编号|客户订单号|品名规格|物料编号|单位|数量|备品数|重量kg|\n'+
    Array.from({length:6},(_,i)=>'|'+(i+1)+'|PO202600'+(i<3?'1<br>7-01':'2<br>1-01')+'||合成吊牌|SKU00'+i+'|PCS|'+(i?'10000':'20000')+'|100|20|').join('\n');
  const fields=JSON.parse(JSON.stringify(context.parse(rawText)));fields.supplier='Test Supplier';
  const x=fixture();x.upload();x.responses.push({ok:true,fields,rawText});await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
  const expected=['PO20260017-01','PO20260017-01','PO20260017-01','PO20260021-01','PO20260021-01','PO20260021-01'];
  for(let i=0;i<6;i++) {
    assert.equal(x.value('f_orderNo'),expected[i]);assert.equal(x.value('f_productNo'),'SKU00'+i);
    assert.equal(x.value('f_qty'),i?'10000':'20000');x.b.ctx.saveRecord({continueEntry:true});
  }
  assert.deepEqual(x.b.json('state.records.map(r=>r.orderNo)'),expected);
  assert.equal(x.b.ctx.__qcQueue,null);
});

test('unresolved truncated contract PO cannot be silently saved or advance the queue; manual correction or explicit NA is preserved',async()=>{
  const fields={supplier:'Test Supplier',date:'2026-11-12',items:[0,1].map(i=>({productNo:'SKU00'+i,productName:'合成吊牌',qty:'1000',unit:'PCS',orderNo:'FDJA2026123',orderNoNeedsReview:true}))};
  const x=fixture();x.upload();x.responses.push({ok:true,fields,rawText:'合成原文',needsManualReview:true});await x.b.ctx.startOcr();
  assert.match(x.b.elements.get('ocrItemsPreview').innerHTML,/需核对完整编号/);x.b.ctx.applyOcrToForm();
  assert.equal(x.b.ctx.saveRecord({continueEntry:true}),false);assert.equal(x.b.ctx.__qcQueue.idx,0);
  assert.equal(x.b.json('state.records.length'),0);assert.match(x.b.messages.at(-1).message,/PO.*缺少换行/);
  x.b.elements.get('f_orderNo').value='FDJA20261237-01';assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
  assert.equal(x.b.ctx.__qcQueue.idx,1);assert.equal(x.b.ctx.saveRecord(),false);
  x.b.elements.get('f_orderNo').value='NA';assert.equal(x.b.ctx.saveRecord(),true);
  assert.deepEqual(x.b.json('state.records.map(r=>r.orderNo)'),['FDJA20261237-01','NA']);
  x.b.ctx.closeModalDirect();x.b.ctx.openAddModal();assert.equal(x.b.ctx.__qcOcrOrderReview,null);
});
test('a single unresolved contract PO also requires correction before saving',async()=>{
  const x=fixture();x.upload();x.responses.push({ok:true,needsManualReview:true,rawText:'合成原文',fields:{supplier:'Test Supplier',date:'2026-11-12',items:[{productNo:'SKU001',productName:'合成吊牌',qty:'1000',orderNo:'FDJA2026123',orderNoNeedsReview:true}]}});
  await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();assert.equal(x.b.ctx.saveRecord(),false);
  x.b.elements.get('f_orderNo').value='FDJA20261237-01';assert.equal(x.b.ctx.saveRecord(),true);
  assert.equal(x.b.json('state.records[0].orderNo'),'FDJA20261237-01');
});

test('OCR uses server display text without empty outlines and keeps the actual goods preview',async()=>{
 const x=fixture(),response=valid();response.rawText='original goods\n| | | |';response.displayText='original goods';
 x.upload();x.responses.push(response);await x.b.ctx.startOcr();
 assert.equal(x.value('ocrRawText'),'original goods');assert.equal(x.b.ctx.__qcAiResult.items.length,1);
 assert.match(x.b.elements.get('ocrItemsPreview').innerHTML,/SYNTHETIC-01/);
});
test('manual text reparse uses the same server-cleaned display copy without dropping uncertain goods',async()=>{
 const x=fixture(),response=valid();response.fields.items.push({productNo:'',productName:'待核对原行：3 ?',qty:'',quantityNeedsReview:true});response.needsManualReview=true;response.displayText='goods\n|3|?|';
 x.b.elements.get('ocrRawText').value='goods\n| | |\n|3|?|';x.responses.push(response);await x.b.ctx.reparseOcrText();
 assert.equal(x.value('ocrRawText'),response.displayText);assert.equal(x.b.ctx.__qcAiResult.items.length,2);assert.equal(x.b.ctx.__qcAiResult.items[1].quantityNeedsReview,true);
});

function selectableResponse() {
  return {ok:true,fields:{supplier:'Test Supplier',date:'2026-11-03',deliveryNo:'DN-SELECT',items:[
    {productNo:'P-FIRST',productName:'First goods',qty:'100',orderNo:'PO-FIRST'},
    {productNo:'P-NOTE',productName:'退外箱2个',qty:'2'},
    {productNo:'P-LAST',productName:'Last goods',qty:'300',orderNo:'PO-LAST'},
  ]},rawText:'Full synthetic source including the note'};
}

test('only checked OCR goods enter the actual save queue and original recognition rows remain available', async () => {
  const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
  const raw=x.value('ocrRawText');
  assert.match(x.b.elements.get('ocrItemsPreview').innerHTML,/setOcrItemIncluded\(1,this.checked\)/);
  x.b.ctx.setOcrItemIncluded(1,false);
  assert.equal(x.b.ctx.__qcAiResult.items.length,3);assert.equal(x.value('ocrRawText'),raw);
  assert.equal(x.b.elements.get('btnApplyOcrToForm').textContent,'应用 2 条（逐条录入）');
  x.b.ctx.applyOcrToForm();
  assert.deepEqual(Array.from(x.b.ctx.__qcQueue.items,row=>row.productNo),['P-FIRST','P-LAST']);
  assert.equal(x.b.ctx.saveRecord(),true);assert.equal(x.b.ctx.saveRecord(),true);
  assert.deepEqual(x.b.json('state.records.map(row=>[row.productNo,row.qty,row.orderNo])'),[
    ['P-FIRST',100,'PO-FIRST'],['P-LAST',300,'PO-LAST'],
  ]);
});

test('all unchecked rows disable apply and cannot create a form or queue, then can be reselected', async () => {
  const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
  const before=x.b.json('state');x.b.ctx.setAllOcrItemsIncluded(false);
  assert.equal(x.b.elements.get('btnApplyOcrToForm').disabled,true);
  assert.equal(x.b.ctx.applyOcrToForm(),false);
  assert.equal(x.b.ctx.__qcQueue,undefined);assert.deepEqual(x.b.json('state'),before);
  x.b.ctx.setAllOcrItemsIncluded(true);
  assert.equal(x.b.elements.get('btnApplyOcrToForm').disabled,false);
  assert.equal(x.b.ctx.__QC_OCR_SELECTED_ITEMS().length,3);
});

test('one checked item after excluding the first uses its own identity and quantity in the single form', async () => {
  const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
  x.b.ctx.setOcrItemIncluded(0,false);x.b.ctx.setOcrItemIncluded(1,false);
  assert.equal(x.value('ocrProductNo'),'P-LAST');assert.equal(x.value('ocrQty'),'300');
  x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_productNo'),'P-LAST');assert.equal(x.value('f_orderNo'),'PO-LAST');
  assert.equal(x.value('f_qty'),'300');assert.equal(x.b.ctx.__qcQueue,undefined);
  assert.equal(x.b.ctx.saveRecord(),true);
  assert.deepEqual(x.b.json('state.records.map(row=>[row.productNo,row.qty])'),[['P-LAST',300]]);
});

test('excluding later rows retains manual corrections to the still-selected first item', async () => {
  const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
  x.b.elements.get('ocrQty').value='125';x.b.elements.get('ocrOrderNo').value='PO-CORRECTED';
  x.b.ctx.setOcrItemIncluded(1,false);x.b.ctx.setOcrItemIncluded(2,false);
  assert.equal(x.value('ocrQty'),'125');x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_qty'),'125');assert.equal(x.value('f_orderNo'),'PO-CORRECTED');
});

test('one selected weight item keeps its decimal-quantity contract after a multi-item recognition', async () => {
  const x=fixture();x.upload();const response=selectableResponse();
  response.fields.items=[response.fields.items[0],{productNo:'WEIGHT',productName:'Weight goods',qty:'1.25',unit:'KG',weightQuantity:true,quantityNeedsReview:true}];
  x.responses.push(response);await x.b.ctx.startOcr();x.b.ctx.setOcrItemIncluded(0,false);x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_productNo'),'WEIGHT');assert.equal(x.value('f_qty'),'1.25');
  assert.equal(x.b.elements.get('f_qty').dataset.ocrDecimalQuantity,'1');
  assert.equal(x.b.ctx.saveRecord(),true);assert.equal(x.b.json('state.records[0].qty'),1.25);
});

test('new recognition resets row choices and an edited source cannot be applied by changing checkboxes', async () => {
  const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
  x.b.ctx.setOcrItemIncluded(1,false);assert.equal(x.b.ctx.__QC_OCR_SELECTED_ITEMS().length,2);
  x.upload('new');x.responses.push(selectableResponse());await x.b.ctx.startOcr();
  assert.equal(x.b.ctx.__QC_OCR_SELECTED_ITEMS().length,3);
  x.b.ctx.invalidateOcrText();x.b.ctx.setAllOcrItemsIncluded(true);
  assert.equal(x.b.elements.get('btnApplyOcrToForm').disabled,true);
  assert.equal(x.b.ctx.applyOcrToForm(),false);
});


test('supplier matching uses the business name rather than its administrative prefix',async()=>{
 const x=fixture();x.b.run("_savePartners([{type:'supplier',name:'邵阳'},{type:'supplier',name:'万益'}])");
 const response=valid();response.fields.supplier='邵阳市万益塑胶制品有限公司';
 x.upload();x.responses.push(response);await x.b.ctx.startOcr();assert.equal(x.value('ocrSupplier'),'万益');
});

function reviewFields(x, customer='sky') {
 for(const [id,value] of Object.entries({ocrDate:'2026-12-09',ocrInspDate:'2026-12-22',ocrSupplier:'邵阳市万益塑胶制品有限公司',ocrClient:customer,ocrType:'成品',ocrDeliveryNo:'0001311'})) x.b.elements.get(id).value=value;
 x.b.run("onProductNoChange=()=>setVal('f_client','HISTORICAL CLIENT');getSupplierOptions=()=>['邵阳市万益塑胶制品有限公司'];getCustomerOptions=()=>['sky']");
}
const reviewedValues=['邵阳市万益塑胶制品有限公司','sky','成品','2026-12-09','2026-12-22','0001311'];

test('reviewed common fields survive applying and saving every selected row with separate PO and quantities',async()=>{
 const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
 const original=x.b.json('__qcAiResult.common');x.b.ctx.setOcrItemIncluded(1,false);reviewFields(x);x.b.ctx.applyOcrToForm();
 for(const sku of ['P-FIRST','P-LAST']) {
  assert.deepEqual(['f_supplier','f_client','f_type','f_date','f_inspDate','f_deliveryNo'].map(id=>x.value(id)),reviewedValues);
  assert.equal(x.value('f_productNo'),sku);assert.equal(x.b.ctx.saveRecord(),true);
 }
 assert.deepEqual(x.b.json('state.records.map(r=>[r.supplier,r.client,r.type,r.date,r.inspDate,r.deliveryNo])'),[reviewedValues,reviewedValues]);
 assert.deepEqual(x.b.json('state.records.map(r=>[r.productNo,r.orderNo,r.qty])'),[['P-FIRST','PO-FIRST',100],['P-LAST','PO-LAST',300]]);
 assert.deepEqual(x.b.json('__qcAiResult.common'),original);
});

test('single apply reads a newly entered customer and preserves the reviewed supplier and type',async()=>{
 const x=fixture();x.upload();x.responses.push(valid());await x.b.ctx.startOcr();
 x.b.run("_savePartners([{type:'supplier',name:'邵阳'},{type:'supplier',name:'万益'}])");reviewFields(x);x.b.ctx.applyOcrToForm();
 assert.deepEqual(['f_supplier','f_client','f_type','f_date','f_inspDate','f_deliveryNo'].map(id=>x.value(id)),reviewedValues);
 assert.equal(x.b.ctx.saveRecord(),true);
});

test('deliberately cleared customer remains blank despite historical product suggestions for single and queued rows',async()=>{
 for(const multi of [false,true]) {
  const x=fixture();x.upload();const response=multi?selectableResponse():valid();response.fields.customer='Original Client';
  x.responses.push(response);await x.b.ctx.startOcr();reviewFields(x,'');x.b.ctx.applyOcrToForm();
  for(let i=0;i<(multi?3:1);i++){assert.equal(x.value('f_client'),'');assert.equal(x.b.ctx.saveRecord(),true);}
  assert.ok(x.b.json('state.records').every(r=>r.client===''));
 }
});

function savePreferredEntry(x, client='Client A', processType='车缝', type='来料') {
 x.b.run("getCustomerOptions=()=>['Client A','Client B'];getProcessTypeOptions=()=>['车缝','注塑']");
 x.b.ctx.openAddModal();
 for(const [id,value] of Object.entries({f_supplier:'Test Supplier',f_client:client,f_processType:processType,f_type:type,f_qty:'12'}))x.b.elements.get(id).value=value;
 assert.equal(x.b.ctx.saveRecord(),true);
}
function openWithDefaults(x){x.b.ctx.openAddModal();x.b.run('_applyEntryDefaults()');return ['f_client','f_processType','f_type'].map(id=>x.value(id));}

test('new-entry defaults remember only the last successfully saved metadata, not cancellation or failed saves',()=>{
 const x=fixture();savePreferredEntry(x);
 assert.deepEqual(openWithDefaults(x),['','车缝','来料']);
 assert.equal(x.value('f_productNo'),'');assert.equal(x.value('f_deliveryNo'),'');assert.equal(x.value('f_qty'),'');
 x.b.elements.get('f_client').value='Client B';x.b.elements.get('f_type').value='成品';x.b.ctx.closeModalDirect();
 assert.deepEqual(openWithDefaults(x),['','车缝','来料']);
 x.b.elements.get('f_supplier').value='Test Supplier';x.b.elements.get('f_client').value='Client B';x.b.elements.get('f_qty').value='12';x.b.setQuota(true);
 assert.equal(x.b.ctx.saveRecord(),false);x.b.setQuota(false);assert.deepEqual(openWithDefaults(x),['','车缝','来料']);
 savePreferredEntry(x,'Client B','注塑','半成品');assert.deepEqual(openWithDefaults(x),['','注塑','半成品']);
});

test('remembered choices remain scoped to the verified account and company',()=>{
 const x=fixture();savePreferredEntry(x);
 x.b.ctx.__QC_AUTH.user.username='another-user';assert.deepEqual(openWithDefaults(x),['','','成品']);
 savePreferredEntry(x,'Client B','注塑','半成品');
 x.b.ctx.__QC_AUTH.user.username='synthetic-ui-admin';assert.deepEqual(openWithDefaults(x),['','车缝','来料']);
 x.b.ctx.__QC_COMPANY='other-company';x.b.ctx.__QC_AUTH.company='other-company';assert.deepEqual(openWithDefaults(x),['','','成品']);
 x.b.ctx.__QC_COMPANY='synthetic-company';assert.deepEqual(x.b.json('getEntryDefaults()'),{});
 x.b.ctx.__QC_AUTH.company='synthetic-company';assert.deepEqual(openWithDefaults(x),['','车缝','来料']);
});

test('editing historical records does not replace new-entry defaults, and explicit blank choices can be remembered',()=>{
 const x=fixture();savePreferredEntry(x);
 x.b.ctx.openAddModal();x.b.run("editingId=state.records[0].id");
 for(const [id,value] of Object.entries({f_supplier:'Test Supplier',f_client:'Client B',f_processType:'注塑',f_type:'半成品',f_qty:'12'}))x.b.elements.get(id).value=value;
 assert.equal(x.b.ctx.saveRecord(),true);assert.deepEqual(openWithDefaults(x),['','车缝','来料']);
 savePreferredEntry(x,'','','成品');assert.deepEqual(openWithDefaults(x),['','','成品']);
});

test('OCR without a customer stays blank while type preferences and current document selections still apply',async()=>{
 const x=fixture();savePreferredEntry(x);x.upload();x.responses.push(valid());await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'');assert.equal(x.value('ocrType'),'来料');
 x.upload('next');const response=valid();response.fields.customer='Client B';response.fields.type='半成品';x.responses.push(response);await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'Client B');assert.equal(x.value('ocrType'),'半成品');
 x.b.elements.get('ocrClient').value='';x.b.elements.get('ocrType').value='成品';x.b.ctx.applyOcrToForm();
 assert.equal(x.value('f_client'),'');assert.equal(x.value('f_type'),'成品');
});

test('corrupt or obsolete preference values cannot populate a new form',()=>{
 const x=fixture();savePreferredEntry(x);
 for(const raw of ['broken','null','[]',JSON.stringify({client:'Unknown',processType:'Unknown',type:'Unknown'})]){
  x.b.run('localStorage.setItem(_entryDefaultsKey(),'+JSON.stringify(raw)+')');assert.deepEqual(openWithDefaults(x),['','','成品']);
 }
});

test('remembered type alone cannot apply an empty preview or discard pending quantity review',()=>{
 const x=fixture();savePreferredEntry(x);openWithDefaults(x);
 x.b.elements.get('f_productNo').value='KEEP';
 x.b.ctx._markOcrQuantity('待核对');x.b.ctx.clearOcr();
 assert.equal(x.value('ocrType'),'来料');
 assert.equal(x.b.ctx.applyOcrToForm(),false);
 assert.equal(x.value('f_productNo'),'KEEP');
 assert.equal(x.b.elements.get('f_qty').dataset.ocrNeedsReview,'1');
});

test('real delivery parser fallback preserves the last inspection type, explicit type overrides it',async()=>{
 const x=fixture();savePreferredEntry(x,'Client A','车缝','半成品');
 const server=source('server/server.js');
 const parser=server.slice(server.indexOf('const OCR_READ_PROMPT ='),server.indexOf('/* ── 记录表列顺序'));
 const rawText='|订单号|货号|品名|数量|单位|\n|PO-SYNTH-1|SKU001|同名合成件|100|PCS|';
 const fields=vm.runInNewContext(parser+';parseDeliveryNote(rawText)',{rawText});
 assert.equal(fields.items.length,1);
 x.upload();x.responses.push({ok:true,fields,rawText});await x.b.ctx.startOcr();
 assert.equal(x.value('ocrType'),'半成品');x.b.ctx.applyOcrToForm();assert.equal(x.value('f_type'),'半成品');
 const explicit=valid();explicit.fields.type='来料';
 x.upload('explicit');x.responses.push(explicit);await x.b.ctx.startOcr();assert.equal(x.value('ocrType'),'来料');
});


test('reviewed dates are normalized before applying; invalid dates preserve current entry',async()=>{
 for(const multi of [false,true]) {
  const x=fixture();x.upload();x.responses.push(multi?selectableResponse():valid());await x.b.ctx.startOcr();
  x.b.elements.get('f_productNo').value='KEEP';
  x.b.elements.get('ocrDate').value='2026/12/9';x.b.elements.get('ocrInspDate').value='2026-02-30';
  assert.equal(x.b.ctx.applyOcrToForm(),false);assert.equal(x.value('f_productNo'),'KEEP');
  x.b.elements.get('ocrInspDate').value='2026年12月10日';x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_inspDate'),'2026-12-10');assert.equal(x.value('f_date'),'2026-12-09');
 }
});

test('sign-out clears batch previews, images and active queues before another account can reopen the form', async () => {
  for (const active of [false, true]) {
    const x=fixture({backend:true,company:'dg-xingxin'});
    for (const id of ['loginScreen','appWrapper']) x.b.elements.set(id,{style:{}});
    x.b.ctx.renderCompanySelector=()=>{};
    if (active) await appliedQueue(x);
    else {
      x.b.ctx.openAddModal(); x.upload(); await x.b.ctx.startOcr();
      x.b.ctx.closeModalDirect();
      assert.ok(x.value('ocrRawText'));
    }
    x.b.elements.get('ocrClient').value='Private A';
    x.b.ctx.__QC_CLEAR_AUTH();
    assert.equal(x.value('ocrRawText'),'');
    assert.equal(x.value('ocrClient'),'');
    assert.equal(x.preview(),'');
    assert.equal(x.b.ctx.__qcAiResult,null);
    assert.equal(x.b.ctx.__qcQueue,null);
    assert.equal(x.b.ctx.__qcOcrFormContext,null);
    assert.equal(x.b.elements.get('modalOverlay').classList.contains('show'),false);
  }
});

test('queue carries the saved customer for same-delivery continue only, without changing document defaults',async()=>{
 const x=fixture();x.upload();x.responses.push(selectableResponse());await x.b.ctx.startOcr();
 reviewFields(x,'Lifelines');x.b.ctx.applyOcrToForm();
 x.b.run("getCustomerOptions=()=>['Lifelines','JP'];getProcessTypeOptions=()=>['装配','车缝']");
 const edit=(client,process)=>{x.b.elements.get('f_client').value=client;x.b.elements.get('f_processType').value=process;};
 const current=()=>['f_client','f_processType','f_productNo','f_qty'].map(id=>x.value(id));
 edit('JP','invalid');
 assert.notEqual(x.b.ctx.saveRecord(),true);
 assert.equal(x.b.json('state.records.length'),0);
 assert.equal(x.b.ctx.__qcQueue.idx,0);
 assert.equal(x.b.ctx.__qcQueue.common.customer,'Lifelines');
 edit('JP','车缝');
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 assert.deepEqual(current(),['JP','车缝','P-NOTE','2']);
 assert.equal(x.value('ocrClient'),'JP');
 assert.equal(x.b.ctx.__qcQueue.common.customer,'Lifelines');
 edit('','');
 assert.equal(x.b.ctx.saveRecord(),true);
 assert.deepEqual(current(),['Lifelines','','P-LAST','300']);
 edit('Lifelines','装配');
 assert.equal(x.b.ctx.saveRecord(),true);
 assert.deepEqual(x.b.json('state.records.map(r=>[r.client,r.processType])'),[['JP','车缝'],['',''],['Lifelines','装配']]);
 assert.equal(x.b.ctx.__qcQueue,null);
});

test('manual choices mirror across tabs but only type changes transfer to the next item',async()=>{
 const x=fixture();
 x.b.run("checkNameWhitelist=()=>true; getCustomerOptions=()=>['Lifelines','CareFocus']");
 const change=(id,value)=>{x.b.elements.get(id).value=value;x.b.ctx.syncEntryChoice(id);};
 const both=(customer,type)=>assert.deepEqual(['f_client','f_type','ocrClient','ocrType'].map(id=>x.value(id)),[customer,type,customer,type]);
 change('f_client','Lifelines'); change('f_type','半成品');
 both('Lifelines','半成品');
 x.upload();
 const result=selectableResponse();
 result.fields.customer='CareFocus'; result.fields.type='来料';
 x.responses.push(result);await x.b.ctx.startOcr();
 both('Lifelines','半成品');
 change('ocrClient','CareFocus'); change('ocrType','成品');
 both('CareFocus','成品');
 x.b.ctx.setOcrItemIncluded(1,false);x.b.ctx.applyOcrToForm();
 both('CareFocus','成品');
 change('f_client','Lifelines'); change('f_type','来料');
 both('Lifelines','来料');
 assert.equal(x.b.ctx.saveRecord(),true);
 both('CareFocus','来料');
 assert.equal(x.value('f_productNo'),'P-LAST');
 change('ocrClient',''); change('ocrType','半成品');
 both('','半成品');
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 both('','半成品');
 assert.deepEqual(x.b.json('state.records.map(r=>[r.client,r.type,r.qty])'),[['Lifelines','来料',100],['','半成品',300]]);
});

test('unsaved tab choices cannot leak into other sessions, new entries or edited history',()=>{
 const x=fixture();savePreferredEntry(x);
 openWithDefaults(x);
 x.b.elements.get('f_client').value='Client B';x.b.ctx.syncEntryChoice('f_client');
 assert.equal(x.value('ocrClient'),'Client B');
 x.b.ctx.__QC_COMPANY='other-company';
 assert.deepEqual(x.b.json('getOcrEntryChoices()'),{});
 x.b.ctx.__QC_COMPANY='synthetic-company';
 x.b.ctx.closeModalDirect();
 openWithDefaults(x);
 assert.equal(x.value('ocrClient'),'');
 x.b.run("editingId=1;setVal('f_client','Client B');syncEntryChoice('f_client')");
 assert.equal(x.value('ocrClient'),'');
});

function withRealQueueDefaults(x) {
  const open = x.b.ctx.openAddModal;
  x.b.ctx.openAddModal = () => { open(); x.b.ctx._applyEntryDefaults(); };
}

test('the first selected line keeps the current process instead of restoring an old preference', async () => {
  const x = fixture();
  savePreferredEntry(x);
  withRealQueueDefaults(x);
  for (const process of ['注塑', '']) {
    x.b.ctx.openAddModal();
    assert.equal(x.value('f_processType'), '车缝');
    x.b.elements.get('f_processType').value = process;
    x.upload();
    x.responses.push(selectableResponse());
    await x.b.ctx.startOcr();
    x.b.ctx.applyOcrToForm();
    assert.equal(x.value('f_processType'), process);
    assert.equal(x.b.json('getEntryDefaults().processType'), '车缝');
    x.b.ctx.closeModalDirect();
  }
});

test('a reviewed blank customer stays blank when changing type on the first and following lines', async () => {
  const x = fixture();
  savePreferredEntry(x);
  withRealQueueDefaults(x);
  x.b.ctx.openAddModal();
  x.b.run('checkNameWhitelist=()=>true;getClientByProductNo=()=>"Client B";getMaterialNamesByProductNo=()=>[]');
  const body = source('app.js').match(/function onProductNoChange\(\) \{[\s\S]*?\n\}/)[0];
  x.b.run(body);
  x.upload();
  x.responses.push(selectableResponse());
  await x.b.ctx.startOcr();
  x.b.elements.get('ocrClient').value = '';
  x.b.ctx.syncEntryChoice('ocrClient');
  x.b.ctx.applyOcrToForm();
  for (const type of ['成品', '半成品']) {
    x.b.elements.get('f_type').value = type;
    x.b.ctx.syncEntryChoice('f_type');
    x.b.ctx.onTypeChange();
    assert.equal(x.value('f_client'), '');
    assert.equal(x.value('ocrClient'), '');
    assert.equal(x.b.ctx.saveRecord(), true);
  }
});

test('a cleared type uses the same incoming-material fallback for one or many reviewed lines', async () => {
  const x = fixture();
  savePreferredEntry(x, 'Client A', '车缝', '半成品');
  withRealQueueDefaults(x);
  x.b.ctx.openAddModal();
  x.upload();
  x.responses.push(selectableResponse());
  await x.b.ctx.startOcr();
  x.b.elements.get('ocrType').value = '';
  x.b.ctx.syncEntryChoice('ocrType');
  assert.equal(x.value('f_type'), '来料');
  x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_type'), '来料');
  assert.equal(x.value('ocrType'), '来料');
});

test('a valid legacy customer preference is ignored and the next save drops it',()=>{
 const x=fixture();savePreferredEntry(x);
 x.b.run(`localStorage.setItem(_entryDefaultsKey(),JSON.stringify({client:'Client A',processType:'注塑',type:'半成品'}))`);
 assert.deepEqual(openWithDefaults(x),['','注塑','半成品']);
 assert.equal(x.value('ocrClient'),'');
 savePreferredEntry(x,'Client B');
 assert.deepEqual(x.b.json('JSON.parse(localStorage.getItem(_entryDefaultsKey()))'),{processType:'车缝',type:'来料'});
 assert.deepEqual(x.b.json('state.records.map(r=>r.client)'),['Client A','Client B']);
});

test('save and continue without a delivery number resets the customer on both tabs and on the next image',async()=>{
 const x=fixture();savePreferredEntry(x);openWithDefaults(x);
 x.b.run("setVal('f_supplier','Test Supplier');setVal('f_qty','20');setVal('f_client','Client B');syncEntryChoice('f_client')");
 assert.equal(x.value('ocrClient'),'Client B');
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 assert.deepEqual(['f_client','ocrClient','f_processType','f_type'].map(id=>x.value(id)),['','','车缝','来料']);
 x.upload();x.responses.push(valid());await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'');
 x.b.run("setVal('f_client','Client A');syncEntryChoice('f_client')");
 x.upload('second');const next=valid();next.fields.customer='Client B';x.responses.push(next);await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'Client B');
 x.b.run("setVal('f_client','Client B');syncEntryChoice('f_client')");
 x.b.ctx.clearOcr();x.upload('third');x.responses.push(valid());await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'');
});

function customerHistoryFixture(){
 const x=fixture();
 x.b.run(`state.records=[
  {productNo:'P-FIRST',client:'Older',date:'2026-10-01',status:'approved'},
  {productNo:'P-FIRST',client:'First',date:'2026-10-03',status:'approved'},
  {productNo:'P-FIRST',client:'/',date:'2026-10-04',status:'approved'},
  {productNo:'P-FIRST',client:'Pending',date:'2026-11-08',status:'pending'},
  {productNo:'P-LAST',client:'Last',date:'2026-10-05',status:'approved'},
  {productNo:'P-LAST',client:'Rejected',date:'2026-11-09',status:'rejected'}
 ];getCustomerOptions=()=>['First','Last','Manual','Document'];checkNameWhitelist=()=>true;`);
 const originalOpen=x.b.ctx.openAddModal;
 x.b.ctx.openAddModal=()=>{originalOpen();x.b.ctx._applyEntryDefaults();};
 x.b.run(source('app.js').match(/function onProductNoChange\(\) \{[\s\S]*?\n\}/)[0]);
 x.upload();
 return x;
}
function skuResponse() {
 const r=valid();
 r.fields.items=['P-FIRST','P-LAST','P-MISSING','P-FIRST'].map((productNo,i)=>({productNo,productName:'Test',qty:String(20+i),orderNo:'PO-'+i}));
 return r;
}
test('automatic preview is not a shared customer: match each SKU against approved history only',async()=>{
 const x=customerHistoryFixture();
 x.responses.push(skuResponse());await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'First');
 assert.equal(x.b.ctx.__qcAiResult.common.customer,'');
 x.b.ctx.applyOcrToForm();
 for(const [i,expected] of ['First','Last','','First'].entries()){
  assert.deepEqual([x.value('f_client'),x.value('ocrClient')],[expected,expected]);
  if(i===0){
   x.b.run("setVal('f_client','Manual');syncEntryChoice('f_client');onTypeChange()");
   assert.equal(x.value('f_client'),'Manual');
  }
  assert.equal(x.b.ctx.saveRecord({continueEntry:i%2===0}),true);
 }
 assert.deepEqual(x.b.json('state.records.slice(-4).map(r=>r.client)'),['Manual','Last','','First']);
});
test('batch selection and deliberate blank outrank SKU history, including after changing the SKU',async()=>{
 for(const value of ['Manual','']){
  const x=customerHistoryFixture();
  x.responses.push(skuResponse());await x.b.ctx.startOcr();
  x.b.elements.get('ocrClient').value=value;x.b.ctx.syncEntryChoice('ocrClient');
  x.b.ctx.applyOcrToForm();
  x.b.run("setVal('f_productNo','P-LAST');onProductNoChange()");
  assert.equal(x.value('f_client'),value);
  assert.equal(x.b.ctx.saveRecord(),true);
  assert.equal(x.value('f_client'),value);
  assert.equal(x.value('ocrClient'),value);
 }
});
test('one OCR item follows corrected SKU until manually selected; unmatched uses this document only',async()=>{
 const x=customerHistoryFixture(),r=valid('P-FIRST');r.fields.customer='Document';
 x.responses.push(r);await x.b.ctx.startOcr();
 assert.equal(x.value('ocrClient'),'First');
 x.b.run("setVal('ocrProductNo','P-LAST');refreshOcrCustomerPreview()");
 assert.equal(x.value('ocrClient'),'Last');
 x.b.ctx.applyOcrToForm();assert.equal(x.value('f_client'),'Last');
 x.b.run("setVal('f_productNo','UNKNOWN');onProductNoChange()");
 assert.equal(x.value('f_client'),'Document');
 x.b.run("setVal('f_productNo','P-FIRST');onProductNoChange()");
 assert.equal(x.value('f_client'),'First');
 x.b.run("setVal('f_client','Manual');syncEntryChoice('f_client');setVal('f_productNo','P-LAST');onProductNoChange()");
 assert.equal(x.value('f_client'),'Manual');
 assert.equal(x.value('ocrClient'),'Manual');
});

test('deselecting rows recomputes the preview and the last remaining item without overwriting a hand-picked customer',async()=>{
 const x=customerHistoryFixture();
 x.responses.push(skuResponse());await x.b.ctx.startOcr();
 x.b.ctx.setOcrItemIncluded(0,false);
 assert.equal(x.value('ocrClient'),'Last');
 x.b.ctx.setOcrItemIncluded(1,false);
 assert.equal(x.value('ocrClient'),'');
 x.b.ctx.setOcrItemIncluded(2,false);
 assert.equal(x.value('ocrClient'),'First');
 x.b.run("setVal('ocrClient','Manual');syncEntryChoice('ocrClient')");
 x.b.ctx.setOcrItemIncluded(1,true);
 x.b.ctx.setOcrItemIncluded(3,false);
 assert.equal(x.value('ocrClient'),'Manual');
 x.b.ctx.applyOcrToForm();
 assert.equal(x.value('f_client'),'Manual');
 assert.equal(x.value('f_productNo'),'P-LAST');
});

test('same delivery carries saved corrections to missing or repeated SKUs but preserves different SKUs and row data',async()=>{
 const x=customerHistoryFixture(),r=skuResponse();
 r.fields.deliveryNo='DN-OCR';
 r.fields.items.forEach((row,i)=>{row.productNo=['WRONG','WRONG',' ','P-FIRST'][i];});
 x.responses.push(r);await x.b.ctx.startOcr();
 x.b.run("setVal('ocrProductNo','P-FIRST');refreshOcrCustomerPreview()");
 x.b.ctx.applyOcrToForm();
 assert.equal(x.value('f_productNo'),'P-FIRST');
 x.b.run("setVal('f_productNo','P-LAST');onProductNoChange();setVal('f_deliveryNo','000123')");
 for(let i=0;i<4;i++){
  const expected=i===3?['P-FIRST','Last']:['P-LAST','Last']; // 同单继续时保留客户，即使下一行另有货号。
  assert.deepEqual(['f_productNo','f_client','f_deliveryNo','f_orderNo','f_qty'].map(id=>x.value(id)),
    [...expected,i<2?'000123':'000124','PO-'+i,String(20+i)]);
  if(i===1)x.b.run("setVal('f_deliveryNo','000124')");
  assert.equal(x.b.ctx.saveRecord({continueEntry:i%2===0}),true);
 }
 assert.deepEqual(x.b.json('state.records.slice(-4).map(r=>[r.productNo,r.deliveryNo])'),
   [['P-LAST','000123'],['P-LAST','000124'],['P-LAST','000124'],['P-FIRST','000124']]);
 assert.equal(x.b.ctx.__qcQueue,null);
});

test('a new delivery starts blank and later rows reuse numbers entered after OCR',async()=>{
 const x=customerHistoryFixture();
 for(const number of ['000100','000200']){
  const r=skuResponse();r.fields.deliveryNo='';
  r.fields.items.forEach(row=>{row.productNo='';});
  x.responses.push(r);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
  assert.deepEqual([x.value('f_productNo'),x.value('f_deliveryNo')],['','']);
  x.b.run("setVal('f_productNo','P-FIRST');onProductNoChange()");
  x.b.elements.get('f_deliveryNo').value=number;
  for(let i=0;i<4;i++){
   assert.deepEqual([x.value('f_productNo'),x.value('f_deliveryNo'),x.value('f_client')],['P-FIRST',number,'First']);
   assert.equal(x.b.ctx.saveRecord({continueEntry:i%2!==0}),true);
  }
  if(number==='000100'){x.b.ctx.openAddModal();x.upload('next');}
 }
});

test('changing from a delivery queue to one item never saves a new number into the previous delivery',async()=>{
  for (const continueEntry of [false,true]) {
    const x=customerHistoryFixture(), original=skuResponse();
    original.fields.deliveryNo='OLD-100';
    x.responses.push(original);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
    assert.equal(x.b.ctx.saveRecord(),true);
    const previous=x.b.ctx.__qcQueue;
    x.upload('next-delivery');
    const next=valid('P-MISSING');next.fields.deliveryNo='NEW-200';next.fields.customer='Document';
    x.responses.push(next);await x.b.ctx.startOcr();
    x.b.ctx.confirm=()=>false;
    assert.equal(x.b.ctx.applyOcrToForm(),false);
    assert.equal(x.b.ctx.__qcQueue,previous);
    assert.equal(previous.idx,1);
    assert.deepEqual(['f_deliveryNo','f_productNo','f_client'].map(x.value),['OLD-100','P-LAST','Last']);
    x.b.ctx.confirm=()=>true;
    x.b.ctx.applyOcrToForm();
    assert.deepEqual(['f_deliveryNo','f_productNo','f_client'].map(x.value),['NEW-200','P-MISSING','Document']);
    assert.equal(x.b.elements.get('modalTitle').textContent,'新增验货记录');
    assert.equal(x.b.ctx.saveRecord({continueEntry}),true);
    assert.equal(x.b.ctx.__qcQueue,null);
    assert.equal(previous.idx,1);
    assert.equal(previous.common.deliveryNo,'OLD-100');
    assert.deepEqual(x.b.json('state.records.slice(-2).map(r=>[r.deliveryNo,r.productNo])'),
      [['OLD-100','P-FIRST'],['NEW-200','P-MISSING']]);
  }
});

test('a deliberately erased first SKU stays blank on apply and does not restore a wrong customer',async()=>{
  const x=customerHistoryFixture(),r=skuResponse();r.fields.customer='Document';
  x.responses.push(r);await x.b.ctx.startOcr();
  x.b.run("setVal('ocrProductNo','');refreshOcrCustomerPreview()");
  assert.equal(x.value('ocrClient'),'Document');
  x.b.ctx.applyOcrToForm();
  assert.deepEqual(['f_productNo','f_client'].map(x.value),['','Document']);
});

test('a manual-only preview matches the corrected SKU until the operator chooses a customer',()=>{
  const x=customerHistoryFixture();
  x.b.run("setVal('ocrProductNo','P-FIRST');refreshOcrCustomerPreview()");
  assert.equal(x.value('ocrClient'),'First');
  x.b.ctx.applyOcrToForm();
  x.b.run("setVal('f_productNo','P-LAST');onProductNoChange()");
  assert.equal(x.value('f_client'),'Last');
  x.b.run("setVal('f_client','Manual');syncEntryChoice('f_client');setVal('f_productNo','P-FIRST');onProductNoChange()");
  assert.equal(x.value('f_client'),'Manual');
});

test('clearing a parsed text delivery without an image releases the previous customer',()=>{
  const x=customerHistoryFixture();
  x.b.ctx.clearOcr();
  x.b.run("window.__qcAiResult={common:{customer:'Document'},items:[]};setVal('ocrClient','Manual');syncEntryChoice('ocrClient')");
  assert.equal(x.value('ocrClient'),'Manual');
  x.b.ctx.clearOcr();
  assert.equal(x.value('ocrClient'),'');
  x.b.run("setVal('ocrProductNo','P-LAST');refreshOcrCustomerPreview()");
  assert.equal(x.value('ocrClient'),'Last');
});

test('a completed delivery cannot be reapplied from stale fields after either save action',async()=>{
  for(const continueEntry of [false,true]) for(const multiple of [false,true]){
    const x=customerHistoryFixture(),r=multiple?skuResponse():valid('P-FIRST');
    r.fields.deliveryNo='DONE-100';
    x.responses.push(r);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
    for(let i=0;i<r.fields.items.length;i++){
      assert.equal(x.value('ocrDeliveryNo'),'DONE-100');
      assert.equal(x.b.ctx.saveRecord({continueEntry}),true);
    }
    if(!continueEntry)x.b.ctx.openAddModal();
    assert.equal(x.b.ctx.__qcAiResult,null);
    assert.deepEqual(['ocrDeliveryNo','ocrProductNo','ocrOrderNo','ocrRawText'].map(x.value),['','','','']);
    assert.equal(x.b.ctx.applyOcrToForm(),false);
  }
});

test('finishing the applied queue keeps a different document being reviewed',async()=>{
  const x=customerHistoryFixture(),r=skuResponse();r.fields.deliveryNo='OLD-300';
  x.responses.push(r);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
  x.upload('another');const next=valid('P-LAST');next.fields.deliveryNo='NEXT-400';
  x.responses.push(next);await x.b.ctx.startOcr();
  for(const row of r.fields.items) assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
  assert.equal(x.value('ocrDeliveryNo'),'NEXT-400');
  assert.equal(x.value('ocrProductNo'),'P-LAST');
  assert.equal(x.value('ocrClient'),'Last');
});

test('same delivery keeps the saved customer across four entries, then rematches only on a new delivery',()=>{
 const x=customerHistoryFixture();
 x.b.run("setVal('f_supplier','Test Supplier');setVal('f_date','2026-12-24');setVal('f_productNo','157130');setVal('f_deliveryNo','20263627');setVal('f_client','Manual');syncEntryChoice('f_client')");
 for(let i=0;i<4;i++){
  x.b.run("setVal('f_qty','100');onProductNoChange()");
  assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
  assert.deepEqual([x.value('f_client'),x.value('ocrClient')],['Manual','Manual']);
 }
 assert.deepEqual(x.b.json("state.records.slice(-4).map(r=>[r.deliveryNo,r.client])"),Array(4).fill(['20263627','Manual']));
 x.b.run("setVal('f_productNo','P-LAST');onProductNoChange()");
 assert.equal(x.value('f_client'),'Manual');
 x.b.run("setVal('f_deliveryNo','20263628');onDeliveryIdentityChange()");
 assert.deepEqual([x.value('f_client'),x.value('ocrClient')],['Last','Last']);
 x.b.run("setVal('f_productNo','UNKNOWN');onProductNoChange()");
 assert.equal(x.value('f_client'),'');
});

test('continue on a batch keeps corrections, respects later manual choices and does not change regular save',async()=>{
 const x=customerHistoryFixture(),r=skuResponse();
 r.fields.deliveryNo='000123';
 x.responses.push(r);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
 x.b.run("setVal('f_client','Manual');syncEntryChoice('f_client')");
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 assert.deepEqual([x.value('f_productNo'),x.value('f_client'),x.value('ocrClient')],['P-LAST','Manual','Manual']);
 x.b.run("setVal('f_client','First');syncEntryChoice('f_client');setVal('f_deliveryNo','000124');onDeliveryIdentityChange()");
 assert.equal(x.value('f_client'),'First');
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 assert.deepEqual([x.value('f_deliveryNo'),x.value('f_client')],['000124','First']);
 x.b.run("setVal('f_client','Last');syncEntryChoice('f_client')");
 assert.equal(x.b.ctx.saveRecord(),true);
 assert.equal(x.value('f_client'),'First');
});

test('changing supplier clears only inherited customers and a manual blank remains blank',()=>{
 for(const manual of [false,true]){
  const x=customerHistoryFixture();
  x.b.run("setVal('f_supplier','Test Supplier');setVal('f_date','2026-12-24');setVal('f_qty','10');setVal('f_deliveryNo','000123');setVal('f_client','Manual')");
  assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
  assert.equal(x.value('f_client'),'Manual');
  if(manual)x.b.run("setVal('f_client','');syncEntryChoice('f_client');setVal('f_productNo','P-FIRST')");
  x.b.run("setVal('f_supplier','New supplier');onDeliveryIdentityChange();onProductNoChange()");
  assert.deepEqual([x.value('f_client'),x.value('ocrClient')],['','']);
 }
});

test('same delivery queue keeps the corrected supplier with the saved customer on continue',async()=>{
 const x=customerHistoryFixture(),r=skuResponse();
 r.fields.deliveryNo='DN-1212';
 x.responses.push(r);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
 x.b.run("getSupplierOptions=()=>['Test Supplier','Corrected'];setVal('f_supplier','Corrected');onDeliveryIdentityChange();setVal('f_client','Manual');syncEntryChoice('f_client')");
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 assert.deepEqual([x.value('f_supplier'),x.value('f_deliveryNo'),x.value('f_productNo'),x.value('f_client')],['Corrected','DN-1212','P-LAST','Manual']);
 assert.equal(x.b.ctx.saveRecord(),true);
 assert.deepEqual(x.b.json("state.records.slice(-2).map(r=>[r.supplier,r.client])"),[['Corrected','Manual'],['Corrected','Manual']]);
});

test('single entry continue must not treat a previously carried client as a manual OCR choice on a different form',()=>{
 const x=customerHistoryFixture();
 x.b.run("setVal('f_supplier','Test Supplier');setVal('f_date','2026-12-24');setVal('f_qty','10');setVal('f_deliveryNo','000123');setVal('f_client','Manual');syncEntryChoice('f_client')");
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 x.b.run("setVal('ocrSupplier','Test Supplier');setVal('ocrDeliveryNo','000124');setVal('ocrQty','5')");
 x.b.ctx.applyOcrToForm();
 assert.deepEqual([x.value('f_deliveryNo'),x.value('f_client')],['000124','']);
});

test('review tab keeps the same delivery customer only for the matching supplier and honors an explicit blank',()=>{
 for(const blank of [false,true]){
  const x=customerHistoryFixture();
  x.b.run("setVal('f_supplier','Test Supplier');setVal('f_date','2026-12-24');setVal('f_qty','10');setVal('f_deliveryNo','000123');setVal('f_client','Manual');syncEntryChoice('f_client')");
  assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
  x.b.run("setVal('ocrSupplier','Test Supplier');setVal('ocrDeliveryNo','000123');setVal('ocrProductNo','P-LAST');refreshOcrCustomerPreview()");
  assert.equal(x.value('ocrClient'),'Manual');
  if(blank)x.b.run("setVal('ocrClient','');syncEntryChoice('ocrClient')");
  x.b.run("setVal('ocrSupplier','Different');refreshOcrCustomerPreview()");
  assert.equal(x.value('ocrClient'),blank?'':'Last');
  x.b.ctx.applyOcrToForm();
  assert.equal(x.value('f_client'),blank?'':'Last');
 }
});

test('applying another scan for the same delivery does not make its inherited first customer a batch default',async()=>{
 const x=customerHistoryFixture(),r=skuResponse();
 x.b.run("setVal('f_supplier','Test Supplier');setVal('f_date','2026-12-24');setVal('f_qty','10');setVal('f_deliveryNo','000123');setVal('f_client','Manual');syncEntryChoice('f_client')");
 assert.equal(x.b.ctx.saveRecord({continueEntry:true}),true);
 r.fields.deliveryNo='000123';
 x.responses.push(r);await x.b.ctx.startOcr();x.b.ctx.applyOcrToForm();
 assert.equal(x.value('f_client'),'Manual');
 assert.equal(x.b.ctx.saveRecord(),true);
 assert.deepEqual([x.value('f_productNo'),x.value('f_client')],['P-LAST','Last']);
});
