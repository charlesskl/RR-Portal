/* 兴信 QMS - AI OCR 接入
   加载在 app.js 之后。稳定接管“开始识别”按钮：
   - 后端 AI 就绪时使用 /api/ai/ocr-extract
   - AI 未就绪或连接失败时保留内容，停止识别，不回退浏览器引擎
   - 线上脚本加载顺序变化时也会重复尝试挂载
*/
(function () {
  'use strict';

  var aiReady = false;
  var aiStatus = null;
  var statusPromise = null;
  var patchTimer = null;
  var activeOperation = null;
  var textRevision = 0;
  window.__qcOcrTextNeedsParsing = false;

  function imageApi() { return window.__QC_OCR_IMAGE; }
  function stillCurrent(op) {
    return activeOperation === op && imageApi() && imageApi().current(op.snapshot);
  }
  function controlsBusy(busy) {
    ['btnStartOcr', 'btnRotateOcr', 'btnApplyOcrToForm', 'btnParseOcrText'].forEach(function (id) {
      var button = document.getElementById(id);
      if (button) button.disabled = !!(busy || (id === 'btnApplyOcrToForm' &&
        window.__qcAiResult && Array.isArray(window.__qcAiResult.items) && window.__qcAiResult.items.length > 0 && !selectedOcrItems().length));
    });
  }
  function cancelOperation() {
    textRevision++;
    // Invalidate pending image and text operations together.
    if (imageApi() && typeof imageApi().invalidatePending === 'function') imageApi().invalidatePending();
    var previous = activeOperation;
    activeOperation = null;
    if (previous && previous.controller) previous.controller.abort();
    controlsBusy(false);
  }
  window.__QC_OCR_CANCEL = cancelOperation;

  function beginOperation() {
    if (activeOperation && stillCurrent(activeOperation)) return null;
    cancelOperation();
    var snapshot = imageApi() && imageApi().snapshot();
    if (!snapshot) { toast('请先上传图片', 'error'); return null; }
    if (!window.__QC_AUTH) { toast('请先登录当前公司的品质账号', 'error'); return null; }
    var op = { snapshot: snapshot,
      controller: typeof AbortController === 'function' ? new AbortController() : null };
    activeOperation = op;
    controlsBusy(true);
    return op;
  }
  function endOperation(op) {
    if (activeOperation === op) { activeOperation = null; controlsBusy(false); }
  }
  function obsolete() { var e = new Error('图片或登录已改变'); e.name = 'AbortError'; return e; }
  function requireCurrent(op) { if (!stillCurrent(op)) throw obsolete(); }

  function actorContext() {
    var auth = window.__QC_AUTH;
    return { authenticated: !!auth, username: auth && auth.user && auth.user.username,
      csrfToken: auth && auth.csrfToken, authCompany: auth && auth.company, company: window.__QC_COMPANY };
  }
  function sameActor(context) {
    var current = actorContext();
    return !context || ['authenticated','username','csrfToken','authCompany','company'].every(function (key) { return context[key] === current[key]; });
  }
  function canSaveOcr(context) {
    if (sameActor(context)) return true;
    toast('登录或公司已改变，旧 OCR 资料已暂停，请用原身份重新核对后录入', 'error');
    return false;
  }
  window.__QC_OCR_CAN_SAVE = canSaveOcr;


  var API_BASE = (function () {
    var p = location.pathname.replace(/[^/]*$/, '');
    return p.replace(/\/$/, '');
  })();

  function setV(id, v) {
    var el = document.getElementById(id);
    if (id === 'ocrClient' && typeof window.renderOcrCustomerOptions === 'function') {
      window.renderOcrCustomerOptions(v); return;
    }
    if (el && v != null) el.value = v;
  }

  function setT(id, v) {
    var el = document.getElementById(id);
    if (el) el.textContent = v;
  }

  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }

  /* 识别出的公司全称 → 名单简称（app.js 提供 matchManagedName） */
  function canonName(type, v) {
    if (!v) return v;
    return (typeof window.matchManagedName === 'function') ? window.matchManagedName(type, v) : v;
  }

  function checkAiStatus(force, op) {
    if (!window.__QC_AUTH || typeof window.__QC_REQUEST !== 'function') return Promise.resolve(false);
    if (statusPromise && !force) return statusPromise;
    var actor = actorContext();
    statusPromise = window.__QC_REQUEST('/api/ai/status', op && op.controller ? { signal: op.controller.signal } : undefined)
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (s) {
        if (!sameActor(actor) || (op && !stillCurrent(op))) return false;
        if (!s || typeof s.ready !== 'boolean') throw new Error('识别服务状态返回无效');
        aiStatus = s || {};
        aiReady = !!(s && s.ready);
        updateHint();
        return aiReady;
      })
      .catch(function (err) {
        if (!sameActor(actor) || (op && !stillCurrent(op))) return false;
        aiStatus = { ready: false, error: err && err.message };
        aiReady = false;
        updateHint();
        return false;
      });
    return statusPromise;
  }

  function updateHint() {
    var el = document.getElementById('ocrStatus');
    if (!el || activeOperation) return;
    var text = el.textContent || '';
    if (!text || text === '未上传图片' || text.indexOf('AI OCR') === 0 || text.indexOf('本地 OCR') === 0) {
      el.textContent = aiReady
        ? 'AI OCR 已就绪(' + ((aiStatus && aiStatus.ocrModel) || '百炼') + ')'
        : aiStatus && aiStatus.error ? 'AI OCR 连接失败，请稍后重试' : '识别服务暂不可用，请稍后重试';
    }
  }

  /* 每个候选都从不可变原图生成，画布最多 2000 × 2000，失败不冒充旋转成功。 */
  function renderImage(dataUrl, angle, op) {
    return new Promise(function (resolve, reject) {
      var timer;
      function fail(error) { clearTimeout(timer); reject(error); }
      try {
        if (!/^data:image\/(?:png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(dataUrl) || dataUrl.length > 14 * 1024 * 1024) {
          throw new Error('图片编码无效或过大，请重新上传');
        }
        var img = new Image();
        timer = setTimeout(function () { fail(new Error('图片解码超时，请重新上传')); }, 15000);
        img.onload = function () {
          try {
            requireCurrent(op);
            var w = img.naturalWidth === undefined ? img.width : img.naturalWidth;
            var h = img.naturalHeight === undefined ? img.height : img.naturalHeight;
            if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) throw new Error('图片尺寸无效');
            var scale = Math.min(1, 2000 / Math.max(w, h));
            var sw = Math.max(1, Math.round(w * scale)), sh = Math.max(1, Math.round(h * scale));
            var d = ((angle % 360) + 360) % 360;
            if ([0, 90, 180, 270].indexOf(d) === -1) throw new Error('图片旋转方向无效');
            var cv = document.createElement('canvas');
            cv.width = d === 90 || d === 270 ? sh : sw;
            cv.height = d === 90 || d === 270 ? sw : sh;
            var ctx = cv.getContext('2d');
            if (!ctx) throw new Error('浏览器无法处理图片');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.translate(cv.width / 2, cv.height / 2);
            ctx.rotate(d * Math.PI / 180);
            ctx.drawImage(img, -sw / 2, -sh / 2, sw, sh);
            var result = cv.toDataURL('image/jpeg', 0.92);
            if (!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/i.test(result) || result.length > 14 * 1024 * 1024) throw new Error('图片处理失败，请重新上传');
            clearTimeout(timer);
            resolve(result);
          } catch (error) { fail(error); }
        };
        img.onerror = function () { fail(new Error('图片解码失败，请重新上传')); };
        img.src = dataUrl;
      } catch (error) { fail(error); }
    });
  }

  function weightRemark(item) {
    if (!item || !/^(?:KG|千克|公斤)$/i.test(String(item.unit || '').trim()) || !item.quantityNeedsReview) return '';
    return '送货单重量：' + String(item.qty || '') + ' ' + item.unit + (item.sourceRemark ? '；原单备注：' + item.sourceRemark : '') + (item.weightQuantity ? '' : '；请确认并填写验货数量');
  }

  function selectedOcrItems(result) {
    var r = result || window.__qcAiResult;
    return r && Array.isArray(r.items) ? r.items.filter(function (_item, index) {
      return !r.excluded || r.excluded[index] !== true;
    }) : [];
  }
  window.__QC_OCR_SELECTED_ITEMS = selectedOcrItems;

  function updateOcrSelection(refreshFields) {
    var r = window.__qcAiResult;
    if (!r || !Array.isArray(r.items)) return;
    var selected = selectedOcrItems(r), first = selected[0];
    if (refreshFields && r.previewItem !== first) {
      var item = first || {};
      setV('ocrProductNo', item.productNo || '');
      setV('ocrProductName', /^待核对原(?:文|行)[：:]/.test(item.productName || '') ? '' : item.productName || '');
      setV('ocrOrderNo', item.orderNo || (r.common || {}).orderNo || '');
      setV('ocrQty', weightRemark(item) && !item.weightQuantity ? '' : String(item.qty == null ? '' : item.qty).replace(/[^\d.]/g, ''));
      setV('ocrRemark', weightRemark(item) || [['型号',item.model],['颜色',item.color],['原单送货/欠数',item.deliveryBalance],['箱数',item.cartons],['原单备注',item.remark]].filter(function (pair) { return pair[1]; }).map(function (pair) { return pair[0]+'：'+pair[1]; }).join('；'));
      r.previewItem = first;
      if (typeof window.refreshOcrCustomerPreview === 'function') window.refreshOcrCustomerPreview();
    }
    setT('ocrSelectionSummary', '已选 ' + selected.length + ' / ' + r.items.length + ' 条；取消勾选的行不会录入');
    var all = document.getElementById('ocrSelectAll');
    if (all) { all.checked = selected.length === r.items.length; all.indeterminate = selected.length > 0 && selected.length < r.items.length; }
    var preview = document.getElementById('ocrItemsPreview');
    if (preview && typeof preview.querySelectorAll === 'function') preview.querySelectorAll('.ocr-item-select').forEach(function (input) {
      input.checked = !r.excluded || r.excluded[Number(input.dataset.ocrIndex)] !== true;
      var row = input.closest('tr'); if (row) row.style.opacity = input.checked ? '' : '0.5';
    });
    var button = document.getElementById('btnApplyOcrToForm');
    if (button) {
      button.textContent = !selected.length ? '请先勾选货品' : selected.length > 1 ? '应用 ' + selected.length + ' 条（逐条录入）' : '应用到单条录入';
      button.disabled = !selected.length || !!activeOperation || window.__qcOcrTextNeedsParsing;
    }
  }

  window.setOcrItemIncluded = function (index, included) {
    var r = window.__qcAiResult;
    if (!r || !Number.isInteger(index) || index < 0 || index >= r.items.length) return false;
    if (!r.excluded) r.excluded = [];
    r.excluded[index] = !included;
    updateOcrSelection(true);
    return true;
  };
  window.setAllOcrItemsIncluded = function (included) {
    var r = window.__qcAiResult;
    if (!r || !Array.isArray(r.items)) return false;
    r.excluded = r.items.map(function () { return !included; });
    updateOcrSelection(true);
    return true;
  };

  function applyFields(fields) {
    fields = fields || {};
    window.__qcOcrTextNeedsParsing = false;
    window.__qcOcrTextActor = null;
    if (fields.supplier) {
      var matched = canonName('supplier', fields.supplier);
      if (matched !== fields.supplier) {
        toast('供应商全称已自动匹配为名单中的「' + matched + '」', 'info');
        fields.supplier = matched;
      }
    }
    var items = Array.isArray(fields.items) ? fields.items : [];
    var first = items[0] || {};
    var recognized = {};
    if (fields.customer) recognized.client = canonName('customer', fields.customer);
    // 后端兼容旧页面的默认“来料”不能覆盖用户的录入偏好。
    if (!fields.typeIsDefault && fields.type) recognized.type = fields.type;
    var choices = typeof window.getOcrEntryChoices === 'function' ? window.getOcrEntryChoices(recognized) : recognized;
    var customer = choices.client || '';
    var entryType = choices.type || '来料';

    /* 每次识别整组替换；缺失字段不能继承上一张图片的日期、货号或PO。 */
    setV('ocrDate', fields.date || '');
    setV('ocrSupplier', fields.supplier || '');
    setV('ocrClient', customer);
    setV('ocrDeliveryNo', fields.deliveryNo || '');
    setV('ocrOrderNo', first.orderNo || fields.orderNo || '');
    setV('ocrType', entryType);
    setV('ocrProductNo', first.productNo || '');
    setV('ocrProductName', /^待核对原(?:文|行)[：:]/.test(first.productName || '') ? '' : first.productName || '');
    setV('ocrRemark', weightRemark(first) || [['型号',first.model],['颜色',first.color],['原单送货/欠数',first.deliveryBalance],['箱数',first.cartons],['原单备注',first.remark]].filter(function (pair) { return pair[1]; }).map(function (pair) { return pair[0]+'：'+pair[1]; }).join('；'));
    setV('ocrQty', weightRemark(first) && !first.weightQuantity ? '' : String(first.qty == null ? '' : first.qty).replace(/[^\d.]/g, ''));

    var lines = [];
    if (fields.supplier) lines.push('供应商：' + fields.supplier);
    if (fields.date) lines.push('日期：' + fields.date);
    if (fields.deliveryNo) lines.push('送货单号：' + fields.deliveryNo);
    if (fields.orderNo) lines.push('订单号：' + fields.orderNo);
    if (items.length) {
      lines.push('货品明细：');
      items.forEach(function (it, i) {
        lines.push('  ' + (i + 1) + '. ' + [it.productNo, it.productName, (it.qty || '') + (it.unit || '')].filter(Boolean).join(' / '));
      });
    }
    setV('ocrRawText', lines.join('\n'));

    window.__qcAiResult = {
      common: {
        date: fields.date || '',
        supplier: fields.supplier || '',
        customer: customer,
        deliveryNo: fields.deliveryNo || '',
        orderNo: fields.orderNo || '',
        type: entryType,
      },
      items: items,
      excluded: [],
      previewItem: items[0],
    };
    if (typeof window.refreshOcrCustomerPreview === 'function') window.refreshOcrCustomerPreview();
    var preview = document.getElementById('ocrItemsPreview');
    if (preview) {
      var escape = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
      preview.hidden = !items.length;
      preview.innerHTML = '<div class="ocr-selection-toolbar"><span id="ocrSelectionSummary" aria-live="polite"></span><button type="button" class="btn-secondary" onclick="setAllOcrItemsIncluded(true)">全选</button><button type="button" class="btn-secondary" onclick="setAllOcrItemsIncluded(false)">全部取消</button></div><div class="ocr-items-scroll"><table class="batch-preview-table"><thead><tr><th class="ocr-select-cell"><label class="ocr-select-label"><input type="checkbox" id="ocrSelectAll" checked aria-label="全选或取消全部识别行" onchange="setAllOcrItemsIncluded(this.checked)"><span>选择</span></label></th>' + ['订单号（PO）','货号','型号','配件名称','颜色','数量','单位','本单送货数/本单欠数','箱数','备注'].map(function (v) { return '<th>'+v+'</th>'; }).join('') + '</tr></thead><tbody>' + items.map(function (it, index) {
        var orderLabel = (it.orderNo || fields.orderNo || '') + (it.orderNoNeedsReview ? '（需核对完整编号）' : it.orderNoEvidence ? '（图片复核）' : '');
        return '<tr><td class="ocr-select-cell"><label class="ocr-select-label"><input type="checkbox" class="ocr-item-select" data-ocr-index="'+index+'" checked aria-label="录入第 '+(index+1)+' 条识别结果" onchange="setOcrItemIncluded('+index+',this.checked)"><span>录入</span></label></td>'+[orderLabel,it.productNo,it.model,/^待核对原(?:文|行)[：:]/.test(it.productName || '') ? '待核对原文' : it.productName,it.color,it.qty,it.unit,it.deliveryBalance,it.cartons,it.remark].map(function (v) { return '<td>'+escape(v || '—')+'</td>'; }).join('')+'</tr>';
      }).join('')+'</tbody></table></div>';
      preview.scrollTop = 0; preview.scrollLeft = 0;
    }

    updateOcrSelection(false);
    return items.length;
  }

  function usableItems(fields) {
    return fields && Array.isArray(fields.items) && fields.items.length > 0 && fields.items.every(function (item) {
      return item && typeof item === 'object' &&
        (item.quantityNeedsReview === true || String(item.productNo || '').trim() ||
         String(item.productName || '').trim() || String(item.qty == null ? '' : item.qty).trim());
    });
  }

  function hasQuantity(fields) {
    return usableItems(fields) && fields.items.some(function (item) {
      return String(item.qty == null ? '' : item.qty).trim();
    });
  }

  function aiStartOcr(op) {
    var baseAngle = op.snapshot.angle;
    var attempted = [baseAngle], candidates = null, pendingFallback = null;
    function attempt(angle) {
      requireCurrent(op);
      return renderImage(op.snapshot.original, angle, op).then(function (small) {
        requireCurrent(op);
        return window.__QC_REQUEST('/api/ai/ocr-extract', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: small }),
          signal: op.controller ? op.controller.signal : undefined,
        }).then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (body) {
            requireCurrent(op);
            if (!response.ok || !body || !body.ok) throw new Error((body && body.error) || ('HTTP ' + response.status));
            var rotatedPending = usableItems(body.fields) && !hasQuantity(body.fields) &&
              [90, 180, 270].indexOf(body.needRotate) !== -1;
            if (!usableItems(body.fields) || rotatedPending) {
              /* 有内容但解析不出明细（待核对原文）：留底，转正尝试全部失败后回退到它，不丢原文 */
              if (!pendingFallback && usableItems(body.fields)) {
                pendingFallback = { fields: body.fields, rawText: body.rawText, displayText:body.displayText, image: small, angle: angle };
              }
              if ([90, 180, 270].indexOf(body.needRotate) !== -1 && !candidates) {
                var correction = body.needRotate === 180 ? 180 : (body.needRotate === 270 ? 90 : 270);
                candidates = [(baseAngle + correction) % 360];
                if (correction !== 180) candidates.push((baseAngle + 360 - correction) % 360);
              }
              var next = candidates && candidates.find(function (candidate) { return attempted.indexOf(candidate) === -1; });
              if (next !== undefined && next !== null) {
                attempted.push(next);
                setT('ocrStatus', '检测到图片旋转，自动转正重试（第 ' + (attempted.length - 1) + ' 次）...');
                return attempt(next);
              }
              if (pendingFallback) {
                body = { ok: true, fields: pendingFallback.fields, rawText: pendingFallback.rawText, displayText:pendingFallback.displayText, needsManualReview: true };
                small = pendingFallback.image;
                angle = pendingFallback.angle;
              } else {
                throw new Error('未识别到货品明细，请核对图片方向或手动录入；原有更正已保留');
              }
            }
            var committed = imageApi().commit(op.snapshot, small, angle);
            if (!committed) throw obsolete();
            op.snapshot = committed;
            var n = applyFields(body.fields);
            window.__qcOcrResultContext = committed;
            if (body.rawText) setV('ocrRawText', typeof body.displayText === 'string' ? body.displayText : body.rawText);
            var manual = body.needsManualReview || body.fields.items.some(function (item) { return item && (item.quantityNeedsReview || item.orderNoNeedsReview); });
            setT('ocrStatus', manual ? '识别结果需要人工核对，请逐行确认 PO、数量和单位后保存' :
              'AI 识别完成' + (n > 1 ? ('（共 ' + n + ' 行货品，已填第 1 行）') : ''));
            toast(manual ? '原文已保留，请人工核对货品与数量' :
              (n > 1 ? ('识别完成，共 ' + n + ' 行，已填第 1 行') : 'AI 识别完成，请核对字段'), manual ? 'info' : 'success');
          });
        });
      });
    }
    setT('ocrStatus', 'AI 识别中，请稍候...');
    return attempt(baseAngle);
  }

  function operationFailure(op, error, prefix) {
    if (!stillCurrent(op) || error && error.name === 'AbortError') return;
    var msg = error && error.message ? error.message : '未知错误';
    if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg)) {
      msg = '无法连接识别服务，请检查网络后重试；图片与已填内容已保留';
    }
    setT('ocrStatus', prefix + '：' + msg);
    toast(prefix + '：' + msg, 'error');
  }

  function manualRotate() {
    var op = beginOperation();
    if (!op) return Promise.resolve();
    var angle = (op.snapshot.angle + 90) % 360;
    setT('ocrStatus', '正在旋转图片...');
    return renderImage(op.snapshot.original, angle, op).then(function (dataUrl) {
      requireCurrent(op);
      var committed = imageApi().commit(op.snapshot, dataUrl, angle);
      if (!committed) throw obsolete();
      op.snapshot = committed;
      setT('ocrStatus', '图片已旋转 90°，点击"开始识别"重新识别');
    }).catch(function (error) { operationFailure(op, error, '图片旋转失败'); })
      .finally(function () { endOperation(op); });
  }

  // 核对区是文本框，录入区是日期控件。先校验，避免浏览器清空日期后保存为其他日期。
  function checkReviewedDates() {
    return ['ocrDate', 'ocrInspDate'].every(function (id) {
      var input = document.getElementById(id);
      if (!input || !input.value.trim()) return true;
      var raw = input.value.trim();
      var iso = /^\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*[日号]?$/.test(raw)
        ? normalizeOcrDate(raw) : '';
      var date = new Date(iso + 'T00:00:00Z');
      if (!iso || !Number(iso.slice(0,4)) || isNaN(date.getTime()) || date.toISOString().slice(0,10) !== iso) {
        toast('请核对' + (id === 'ocrDate' ? '来货日期' : '检验日期') + '，例如 2026-12-09', 'error');
        if (input.focus) input.focus();
        return false;
      }
      input.value = iso;
      return true;
    });
  }

  // 应用时快照人工核对值；货号、PO 和数量仍由各明细行提供。
  function reviewedCommon(result) {
    var common = Object.assign({}, result && result.common);
    var customer = window.reviewedOcrCustomer();
    // 同单续扫只向第一行带入客户，不能改写整批的识别值或后续普通保存的规则。
    if (customer.continuedFrom) {
      common.firstCustomer = Object.assign({client:customer.customer}, customer.continuedFrom);
    } else {
      Object.assign(common, customer);
    }
    [['date','ocrDate'],['inspDate','ocrInspDate'],['supplier','ocrSupplier'],['deliveryNo','ocrDeliveryNo'],['type','ocrType']].forEach(function (pair) {
      var input = document.getElementById(pair[1]);
      if (input) common[pair[0]] = input.value;
    });
    // 打开首条明细会重建表单，先保留本次选择的加工类型，包括主动清空。
    common.processType = getVal('f_processType');
    common.type = common.type || '来料'; // 与单条 applyOcrToForm 的空类型处理一致
    return common;
  }

  function loadQueueItem(q, previous) {
    if (!q || q.idx >= q.items.length) return;
    if (!canSaveOcr(q.context)) return false;
    var it = q.items[q.idx];
    var c = q.common || {};
    // 同单漏识别或重复识别相同货号时，沿用上条核对值。不同货号仍按本行匹配客户。
    var productNo = String(it.productNo ?? '').trim();
    if (q.idx === 0) {
      productNo = q.firstProductNo ?? productNo;
    } else if (c.previousProductNo && (!productNo || productNo === String(q.items[q.idx - 1].productNo ?? '').trim())) {
      productNo = c.previousProductNo;
    }
    if (typeof window.openAddModal === 'function') window.openAddModal();
    window.__qcOcrFormContext = q.context;
    /* 公共日期为空时回退今天（openAddModal 的默认值），不要把今天清成空 */
    var date = String(c.date || '').trim();
    if (date) setV('f_date', date);
    if (c.inspDate) setV('f_inspDate', c.inspDate);
    setV('f_supplier', c.supplier || '');
    setV('f_deliveryNo', c.deliveryNo || '');
    setV('f_orderNo', it.orderNo || c.orderNo || '');   /* 多 PO 单：用本条自己的 PO 号 */
    window.__qcOcrOrderReview = it.orderNoNeedsReview ? {source:String(it.orderNo || '')} : null;
    if (c.type) setV('f_type', c.type);
    setV('f_productNo', productNo);
    setV('f_productName', /^待核对原(?:文|行)[：:]/.test(it.productName || '') ? '' : it.productName || '');
    setV('f_remark', weightRemark(it) || [['型号',it.model],['颜色',it.color],['原单送货/欠数',it.deliveryBalance],['箱数',it.cartons],['原单备注',it.remark]].filter(function (pair) { return pair[1]; }).map(function (pair) { return pair[0]+'：'+pair[1]; }).join('；'));
    setV('f_qty', weightRemark(it) && !it.weightQuantity ? '' : String(it.qty == null ? '' : it.qty).replace(/[^\d.]/g, ''));
    if (typeof window._markOcrQuantity === 'function') window._markOcrQuantity(it.quantityNeedsReview && !it.weightQuantity ? '待核对' : it.qty, it.unit, it.weightQuantity === true);
    if (typeof window.onQtyChange === 'function') window.onQtyChange();
    if (typeof window.onProductNoChange === 'function') window.onProductNoChange();
    if (typeof window.applyOcrCustomer === 'function') window.applyOcrCustomer(productNo, c);
    else {
      setV('f_client', c.customer || '');
      setV('ocrClient', c.customer || '');
    }
    if (previous) window.continueDeliveryCustomer(previous);
    setV('f_processType', c.processType);
    setV('ocrType', c.type || '');
    setT('modalTitle', '新增验货记录（第 ' + (q.idx + 1) + '/' + q.items.length + ' 条）');
  }

  function startQueue(common, items) {
    // 只使用当前勾选首行的核对值，操作员清空的错误货号也必须保留为空。
    var firstProductNo = window.__qcAiResult?.previewItem === items[0] ? getVal('ocrProductNo') : undefined;
    window.__qcQueue = { common: common, items: items, firstProductNo: firstProductNo, idx: 0, context: actorContext() };
    toast('共 ' + items.length + ' 条货品，逐条录入', 'info');
    loadQueueItem(window.__qcQueue, common.firstCustomer);
  }

  window.invalidateOcrText = function () {
    cancelOperation(); window.__qcOcrTextNeedsParsing = true;
    var preview = document.getElementById('ocrItemsPreview'); if (preview) preview.hidden = true;
    setT('ocrStatus', '原文已修改，请点击“按原文重新提取”后再应用');
  };
  window.reparseOcrText = function () {
    var input = document.getElementById('ocrRawText'), raw = input && input.value;
    if (!raw || !raw.trim()) { toast('请先填写识别原文', 'error'); return Promise.resolve(false); }
    if (!window.__QC_AUTH || typeof window.__QC_REQUEST !== 'function') { toast('请先登录当前公司', 'error'); return Promise.resolve(false); }
    cancelOperation(); var revision = textRevision, actor = actorContext();
    controlsBusy(true); window.__qcOcrTextNeedsParsing = true;
    setT('ocrStatus', '正在按表头重新提取原文…');
    return window.__QC_REQUEST('/api/ai/ocr-parse', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:raw})})
      .then(function (res) { return res.json().then(function (body) { if (!res.ok || !body.ok) throw new Error(body.error || '原文解析失败'); return body; }); })
      .then(function (body) {
        if (revision !== textRevision || !sameActor(actor) || input.value !== raw) return false;
        if (!usableItems(body.fields)) throw new Error('原文没有可核对的货品明细，请检查表头和行内容');
        applyFields(body.fields); setV('ocrRawText', typeof body.displayText === 'string' ? body.displayText : raw); window.__qcOcrTextActor = actor;
        window.__qcOcrResultContext = imageApi() && imageApi().snapshot();
        setT('ocrStatus', body.needsManualReview ? '部分明细需核对，请查看下方对应表' : '原文提取完成，请核对下方列对应后应用');
        return true;
      }).catch(function (err) { if (revision === textRevision && sameActor(actor)) { setT('ocrStatus', '原文提取失败：'+err.message); toast(err.message,'error'); } return false; })
      .finally(function () { if (revision === textRevision) controlsBusy(false); });
  };

  /* A stalled status, model response or response body must release the UI.
     Invalidate via the existing operation context so late replies cannot apply. */
  function boundedOperation(op, work) {
    return new Promise(function (resolve, reject) {
      var settled = false, timer;
      var signal = op.controller && op.controller.signal;
      function finish(callback, value) {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', aborted);
        callback(value);
      }
      function aborted() { finish(reject, obsolete()); }
      if (signal) signal.addEventListener('abort', aborted, { once: true });
      timer = setTimeout(function () {
        finish(reject, new Error('识别等待超时，请重试；图片与已填内容已保留'));
        if (op.controller) op.controller.abort();
      }, 90000);
      try {
        requireCurrent(op);
        Promise.resolve(work()).then(function (value) { finish(resolve, value); }, function (error) { finish(reject, error); });
      } catch (error) { finish(reject, error); }
    });
  }

  function aiDispatch() {
    var op = beginOperation();
    if (!op) return Promise.resolve();
    setT('ocrStatus', '正在检查识别服务...');
    return boundedOperation(op, function () { return checkAiStatus(true, op).then(function (ready) {
      requireCurrent(op);
      if (ready) return aiStartOcr(op);
      if (!aiStatus || aiStatus.error) throw new Error('无法检查 AI 识别服务状态，请稍后重试；已填内容已保留');
      throw new Error('识别服务暂不可用，请稍后重试；图片与已填内容已保留');
    }); }).catch(function (error) { operationFailure(op, error, 'AI 识别失败'); })
      .finally(function () { endOperation(op); });
  }

  function patch() {
    window.startOcr = aiDispatch;

    var btn = document.getElementById('btnStartOcr');
    if (btn && !btn.__qcAiClickPatched) {
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        aiDispatch();
      }, true);
      btn.__qcAiClickPatched = true;
    }

    /* 手动旋转按钮：横拍/倒置的单据转正后再识别 */
    var rotBtn = document.getElementById('btnRotateOcr');
    if (rotBtn && !rotBtn.__qcRotPatched) {
      rotBtn.addEventListener('click', function (e) {
        e.preventDefault();
        return manualRotate();
      });
      rotBtn.__qcRotPatched = true;
    }

    if (typeof window.applyOcrToForm === 'function' && !window.applyOcrToForm.__qcWrapped) {
      var origApply = window.applyOcrToForm;
      window.applyOcrToForm = function () {
        if (window.__qcOcrTextNeedsParsing) { toast('请先按原文重新提取，再应用到表单', 'error'); return false; }
        if (window.__qcOcrTextActor && !canSaveOcr(window.__qcOcrTextActor)) return false;
        if (activeOperation && stillCurrent(activeOperation)) { toast('请等待图片处理完成后再应用', 'info'); return false; }
        var context = window.__qcOcrResultContext;
        var current = imageApi() && imageApi().snapshot();
        if (context && (!current || context.original !== current.original || !sameActor(context.actor))) {
          toast('图片或登录已改变，请重新识别后应用', 'error'); return false;
        }
        var r = window.__qcAiResult;
        var items = selectedOcrItems(r);
        if (r && r.items && r.items.length && !items.length) { toast('请至少勾选一条需要录入的货品', 'info'); return false; }
        // 客户和类型可能来自录入偏好，不能仅凭默认值清空正在填写的单条记录。
        if (!r && ['ocrDate','ocrSupplier','ocrProductNo','ocrProductName','ocrDeliveryNo','ocrOrderNo','ocrQty','ocrRemark'].every(function (id) {
          var input = document.getElementById(id);
          return !input || !String(input.value || '').trim();
        })) { toast('尚无可应用的识别结果，请先识别或填写核对字段', 'info'); return false; }
        if (!checkReviewedDates()) return false;
        // 识别或勾选时保留正在填写的记录，确认替换时才结束旧队列，避免跨单沿用编号。
        var pending = window.__qcQueue;
        if (pending) {
          if (!canSaveOcr(pending.context)) return false;
          var remaining = pending.items.length - pending.idx;
          if (!window.confirm('当前批次还有 ' + remaining + ' 条未保存。要放弃这些未保存的明细并应用当前识别结果吗？')) return false;
          if (pending !== window.__qcQueue || !canSaveOcr(pending.context)) return false;
          window.__qcQueue = null;
          if (items.length <= 1) setT('modalTitle', '新增验货记录');
        }
        if (r) r.appliedAll = items.length === r.items.length;
        if (items.length > 1) return startQueue(reviewedCommon(r), items);
        var ret = origApply.apply(this, arguments);
        window.__qcOcrOrderReview = items[0] && items[0].orderNoNeedsReview ? {source:String(items[0].orderNo || '')} : null;
        window.__qcOcrFormContext = actorContext();
        /* number 输入可能把多点原文清空，仍以原识别值标记待人工核对。 */
        if (items.length === 1 && typeof window._markOcrQuantity === 'function') {
          var quantity = items[0].quantityNeedsReview && !items[0].weightQuantity ? '待核对' : items[0].qty;
          var previewQty = document.getElementById('ocrQty');
          if (items[0].quantityNeedsReview) {
            var previewNo = document.getElementById('ocrProductNo');
            var previewOrder = document.getElementById('ocrOrderNo');
            setV('f_productNo', previewNo ? previewNo.value : '');
            setV('f_orderNo', previewOrder ? previewOrder.value : '');
            if (typeof window._syncOrderNoNA === 'function') window._syncOrderNoNA();
          }
          if (!items[0].weightQuantity && quantity && typeof window._isIntegerCountText === 'function' && !window._isIntegerCountText(String(quantity)) && !(previewQty && previewQty.value.trim())) setV('f_qty', '');
          window._markOcrQuantity(quantity, items[0].unit, items[0].weightQuantity === true);
        }
        return ret;
      };
      window.applyOcrToForm.__qcWrapped = true;
    }

    if (typeof window.saveRecord === 'function' && !window.saveRecord.__qcQueueWrapped) {
      var origSave = window.saveRecord;
      window.saveRecord = function () {
        var q = window.__qcQueue;
        var context = window.__qcOcrFormContext || q && q.context;
        if (!canSaveOcr(context)) return false;
        var review = window.__qcOcrOrderReview, input = document.getElementById('f_orderNo');
        var currentOrder = input && String(input.value || '').trim();
        if (review && (!currentOrder || currentOrder === review.source)) {
          toast('PO 可能缺少换行内容，请核对并补全后保存；无 PO 时请明确选择 NA', 'error');
          if (input && input.focus) input.focus();
          return false;
        }
        // 两个保存按钮都可能重置表单，先读取本条选择，保存成功后再沿用。
        // 普通保存继续按行匹配。仅“保存并继续录入”允许同单下一行带入本条客户。
        var choices = q && {
          processType: getVal('f_processType'), type: getVal('f_type'),
          previousProductNo: getVal('f_productNo'), deliveryNo: getVal('f_deliveryNo')
        };
        var ret = origSave.apply(this, arguments);
        /* 普通保存可能已关闭弹窗并清理全局状态，仍核对保存前捕获的身份。 */
        if (!sameActor(context)) {
          if (q) window.__qcQueue = q;
          window.__qcOcrFormContext = context;
          canSaveOcr(context);
          return false;
        }
        /* 两种保存按钮共用明确的保存结果；校验取消或本地写入失败时保留当前项。 */
        if (ret !== true) return ret;
        // 全单保存完毕才清空本单。保留尚未应用的新预览、编辑中的原文及未勾选的明细。
        var preview = window.__qcAiResult;
        if (context && (!q || q.idx + 1 === q.items.length) && preview && !window.__qcOcrTextNeedsParsing) {
          if (preview.appliedAll) {
            preview.completed = true;
            if (arguments[0]?.continueEntry) window.clearOcr();
          } else if (preview.appliedAll == null) {
            window.refreshOcrCustomerPreview();
          }
        }
        if (!q) return ret;
        q.idx++;
        if (q.idx < q.items.length) {
          // 仅从成功保存后保留的表单读取，避免带入校验前的旧客户。
          var previous = arguments[0] && arguments[0].continueEntry === true ? {
            supplier: getVal('f_supplier'), deliveryNo: getVal('f_deliveryNo'), client: getVal('f_client')
          } : null;
          // 连续录入以保存成功的供应商为准，不能在下一行恢复 OCR 的误识别值。
          if (previous) choices.supplier = previous.supplier;
          Object.assign(q.common, choices);
          window.__qcQueue = q;
          loadQueueItem(q, previous);
        } else {
          window.__qcQueue = null;
          toast(q.items.length + ' 条货品已在本地录入，等待服务器同步', 'info');
        }
        return ret;
      };
      window.saveRecord.__qcQueueWrapped = true;
    }

    if (typeof window.closeModalDirect === 'function' && !window.closeModalDirect.__qcQueueWrapped) {
      var origClose = window.closeModalDirect;
      window.closeModalDirect = function () {
        var ret = origClose.apply(this, arguments);
        window.__qcQueue = null;
        window.__qcOcrFormContext = null;
        window.__qcOcrOrderReview = null;
        return ret;
      };
      window.closeModalDirect.__qcQueueWrapped = true;
    }
  }

  function schedulePatch() {
    patch();
    if (patchTimer) clearTimeout(patchTimer);
    patchTimer = setTimeout(patch, 300);
    setTimeout(patch, 1000);
    setTimeout(patch, 2500);
  }

  checkAiStatus(false);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', schedulePatch);
  else schedulePatch();
})();
