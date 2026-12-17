/* JAZ quotation editor. The server owns calculation and export. */
const tab_jaz_quote = (() => {
  const editors = new Map();
  const clone = value => JSON.parse(JSON.stringify(value));
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const numberText = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
    ? Number(value).toLocaleString('en-US', { maximumFractionDigits: 6 }) : '—';
  const blocks = [
    ['plastic', '塑胶材料'], ['decoration', '喷油 / 印刷'], ['purchased', '采购件'], ['electronic', '电子'],
    ['fabric', '布料 / 车缝材料'], ['packaging', '包装'], ['transport', '运输'], ['labor', '人工 / 其他工序'],
  ];
  const pricingFields = [
    ['fx_hkd_per_usd', '1 USD = HKD'], ['fx_rmb_per_hkd', '1 HKD = RMB'],
    ['injection_factor', '注塑机工倍率'], ['main_multiplier', '主体报价倍率'], ['electronic_multiplier', '电子独立倍率'],
    ['divisor', '找数'], ['surcharge_hkd', '附加费用 HKD / 件'], ['mold_amortization_usd', '摊模 USD / 件'],
    ['template_markup_pct', '模板加价率（0.15 = 15%）'],
  ];
  const toolingFields = [
    ['quoted_tooling_usd', '报客模费 USD'], ['computed_tooling_hkd', '实际模费 HKD'], ['reference_tooling_usd', '参考模费 USD'],
    ['tooling_fx_hkd_per_usd', '模费汇率（1 USD = HKD）'], ['customer_subsidy_usd', '客户模费补贴 USD'],
    ['subsidy_fx_hkd_per_usd', '补贴汇率（1 USD = HKD）'], ['amortization_units', '模费摊销量'], ['amortization_fx_hkd_per_usd', '摊模汇率（1 USD = HKD）'],
  ];
  const headerFields = [
    ['quote_date', '报价日期', 'date'], ['moq', 'MOQ', 'number'],
    ['case_pack', '每箱件数', 'number'], ['product_type', '产品类型'], ['product_dimensions', '裸产品尺寸'],
    ['vendor_name', '供应商名称'], ['vendor_location', '供应商地址'], ['certificates', '认证'], ['main_customers', '主要客户'], ['main_market', '主要市场'],
    ['main_materials', '主要材料'], ['total_workers', '员工人数', 'number'], ['materials_lead_time', '物料交期'], ['production_lead_time', '生产交期'], ['shipping_port', '出货港口'], ['prepared_by', '报价人'], ['email', '邮箱'],
    ['lcl_price_usd', 'LCL 单价 USD（选填）', 'number'],
  ];
  const plasticFields = [
    ['description', '零件名称', 'text'], ['quantity', '用量', 'number'], ['weight_g', '重量 g', 'number'], ['loss_factor', '材料损耗倍率', 'number'],
    ['material_hkd_per_g', '原明细料价 HKD/g', 'number'], ['material_usd_per_kg', '报客料价 USD/kg', 'number'], ['machine_hkd', '原明细机工 HKD', 'number'], ['mold_no', '模号', 'text'], ['material', '材料', 'text'],
    ['machine_type', '机型', 'text'], ['cavity_count', '模穴数', 'number'], ['sets_per_toy', '模具套数', 'number'], ['target_qty', '目标数', 'number'], ['cycle_time_sec', '周期秒（自动计算）', 'number'], ['machine_hourly_usd', '备用小时费率 USD（未知机型时填写）', 'number'],
  ];
  const ordinaryFields = [['description', '费用项目', 'text'], ['quantity', '用量', 'number'], ['unit_price_hkd', '单价 HKD', 'number']];
  const decorationFields = [['clamp', '夹次数'], ['print', '印次数'], ['wipe', '抹油次数'], ['edge', '边次数'], ['spray', '散枪次数']];
  function decorationCountText(model) {
    const operations = model.decoration_operations || {};
    if (!decorationFields.every(([key]) => Number.isSafeInteger(operations[key]) && operations[key] >= 0)) return '喷油总次数：待补充';
    const count = decorationFields.reduce((sum, [key]) => sum + operations[key], 0);
    const rows = model.blocks.decoration || [];
    if (!rows.every(row => typeof row.quantity === 'number' && typeof row.unit_price_hkd === 'number')) return `喷油总次数：${count}；喷油费用待补齐`;
    const usd = rows.reduce((sum, row) => sum + row.quantity * row.unit_price_hkd, 0) / 0.98 / 7.8;
    return `喷油总次数：${count}；喷油总费用 USD ${numberText(usd)}；单次 USD ${count > 0 ? numberText(usd / count) : (usd === 0 ? '0' : '次数须大于0')}`;
  }

  function modelFrom(data) {
    if (data.jaz && typeof data.jaz === 'object' && !Array.isArray(data.jaz)) return clone(data.jaz);
    if (typeof data.params?.jaz_json === 'string' && data.params.jaz_json.trim()) {
      const parsed = JSON.parse(data.params.jaz_json);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('JAZ 报价资料格式无效');
      return parsed;
    }
    return { schema_version: 1, header: {}, pricing: { mode: 'detail' }, blocks: {} };
  }

  function input(field, value, attributes = '') {
    const [key, label, type = 'number'] = field;
    const step = attributes.includes('data-area="decoration_operations"') ? '1' : 'any';
    if (type === 'date' && /^\d{8}$/.test(String(value))) value = `${String(value).slice(0, 4)}-${String(value).slice(4, 6)}-${String(value).slice(6, 8)}`;
    return `<input class="form-input" type="${type}" ${type === 'number' ? `step="${step}" min="0"` : ''}
      aria-label="${escape(label)}" ${attributes} data-field="${key}" value="${escape(value)}">`;
  }

  function fieldGroup(field, values, area) {
    const typedField = [field[0], field[1], field[2] || (area === 'header' ? 'text' : 'number')];
    return `<div class="form-group" style="flex:1 1 200px;min-width:180px;max-width:380px">
      <label>${escape(field[1])}</label>${input(typedField, values[field[0]], `data-area="${area}"`)}
    </div>`;
  }

  function dimensionGroup(key, label, header) {
    const values = Array.isArray(header[key]) ? header[key] : [];
    return `<div class="form-group" style="flex:1 1 300px;max-width:480px"><label>${label}（英寸，长 × 宽 × 高）</label>
      <div style="display:flex;gap:6px">${['长', '宽', '高'].map((axis, index) => input([key, `${label}${axis}`, 'number'], values[index], `data-area="header" data-axis="${index}" style="min-width:0"`)).join('')}</div></div>`;
  }

  function isProductionFixture(description) {
    return /^(?:生[产產][夹夾]具|production[-_]*fixtures?)/i.test(String(description || '').normalize('NFKC').replace(/\s+/g, ''));
  }

  function rowHtml(key, row, index) {
    const pcba = key === 'electronic' && row.pcba_summary_hkd != null;
    const nominated = key === 'electronic' && Object.hasOwn(row, 'nominated_unit_rmb');
    const fields = key === 'plastic' ? plasticFields : nominated ? [ordinaryFields[0], ordinaryFields[1], ['nominated_unit_rmb', '原始单价 RMB', 'number']] : pcba ? [ordinaryFields[0], ordinaryFields[1], ['pcba_summary_hkd', 'PCBA电子汇总金额 HKD', 'number']] : ordinaryFields;
    const scope = `data-block="${key}" data-row="${index}"`;
    return `<tr>${fields.map(field => `<td style="min-width:${field[0] === 'description' ? 190 : 105}px">${nominated && field[0] === 'nominated_unit_rmb' ? '<span>RMB</span>' : pcba && field[0] === 'pcba_summary_hkd' ? '<span>HKD</span>' : ''}${input(field, row[field[0]], scope + (pcba && ['description','quantity'].includes(field[0]) ? ' readonly' : ''))}</td>`).join('')}
      ${key === 'electronic' && nominated ? `<td><label>人民币 / USD</label>${input(['nominated_fx_rmb_per_usd', '客指定供应商人民币兑美元', 'number'], row.nominated_fx_rmb_per_usd, scope)}</td>` : key === 'electronic' && pcba ? '<td>电子汇总金额 ÷ 0.98 ÷ 7.8</td>' : key === 'electronic' ? `<td style="min-width:160px"><select class="form-input" aria-label="电子价格口径" ${scope} data-field="pricing_group" data-kind="text">
        <option value="main" ${row.pricing_group !== 'special' ? 'selected' : ''}>主体报价倍率</option>
        <option value="special" ${row.pricing_group === 'special' ? 'selected' : ''}>电子独立倍率</option>
      </select></td>` : ''}
      <td><button type="button" class="btn btn-outline" data-remove="${key}" data-row="${index}" aria-label="删除${escape(row.description || '费用明细')}">删除</button></td></tr>`;
  }

  function blockHtml(ctx, key, title) {
    const fields = key === 'plastic' ? plasticFields : ordinaryFields, rows = ctx.model.blocks[key];
    // Retain source indexes for edits/deletes after filtering display-only rows.
    const visibleRows = rows.map((row, index) => ({ row, index }))
      .filter(({ row }) => key !== 'labor' || !isProductionFixture(row.description));
    const total = ctx.summary?.blocks?.[key];
    const hasRmb = key === 'electronic' && rows.some(row => Object.hasOwn(row, 'nominated_unit_rmb'));
    const totalText = ctx.dirty ? '待保存重算' : hasRmb ? `USD ${numberText(total?.total_usd)}` : `HKD ${numberText(total?.total_hkd)} / USD ${numberText(total?.total_usd)}`;
    return `<section style="margin-top:24px" aria-label="${title}">
      <div class="toolbar"><span class="toolbar-title">${title}</span><span class="toolbar-spacer"></span>
        <span class="toolbar-stats" data-jaz-total>${totalText}</span><button type="button" class="btn btn-outline" data-add="${key}">+ 新增明细</button></div>
      ${key === 'plastic' ? `<p style="font-size:12px;color:#64748b">${ctx.model.pricing.machine_cost_basis === 'template_hourly' ? 'JAZ样板机工＝小时费率×周期秒÷3600÷模数；已知机型采用共用基数费率，原明细机工不参与计算。' : '机工按注塑机工倍率归入人工，塑胶小计仅含材料。'}</p>` : ''}
      ${key === 'plastic' ? '<p style="font-size:12px;color:#64748b">报客料价按材料名称匹配JAZ共用基数C列常用价（USD/kg），保存后自动匹配并重算。未收录材料按原明细港币料价÷0.98÷7.8折算，可填写确认后的USD/kg料价；已是美元的料价直接使用。</p>' : ''}
      ${key === 'plastic' ? '<p style="font-size:12px;color:#64748b">周期（秒）＝60×60×22÷本行目标数×1.05；修改目标数后自动计算，保留完整精度。</p>' : ''}
      ${['purchased', 'fabric', 'packaging'].includes(key) ? '<p style="font-size:12px;color:#64748b">物料总费用美元＝用量×单价港币÷0.98÷7.8。</p>' : ''}
      ${key === 'electronic' ? '<p style="font-size:12px;color:#64748b">客指定供应商按人民币单价 × 用量 ÷ 对应汇率计算美元。普通电子件按港币单价 × 用量 ÷ 0.98 ÷ 7.8，PCBA 按电子汇总金额 ÷ 0.98 ÷ 7.8。切换币种后请重新确认单价。</p>' : ''}
      ${['transport', 'labor'].includes(key) ? '<p style="font-size:12px;color:#64748b">人工及运输费用美元＝用量×单价港币÷0.98÷7.8；注塑机工若采用美元小时费率，直接按机工公式计算。</p>' : ''}
      ${key === 'labor' ? '<p style="font-size:12px;color:#64748b">装工与拆查货统一计入 Assemble &amp; Packaging Labor。</p>' : ''}
      ${key === 'decoration' ? `<div style="display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:12px">${decorationFields.map(field => fieldGroup(field, ctx.model.decoration_operations || {}, 'decoration_operations')).join('')}</div>
        <p data-jaz-decoration-count>${decorationCountText(ctx.model)}</p><p style="font-size:12px;color:#64748b">各货号按自己的夹、印、抹油、边、散枪次数自动合计。喷油总费用美元＝本货号喷油总费用港币÷0.98÷7.8；单次美元费用＝喷油总费用美元÷总次数。未读取到次数时须补齐后导出。</p>` : ''}
      <div class="data-table-wrap"><table class="data-table"><thead><tr>${fields.map(field => `<th>${escape(key === 'electronic' && field[0] === 'unit_price_hkd' ? '原币单价 / 金额' : field[1])}</th>`).join('')}
        ${key === 'electronic' ? '<th>价格口径</th>' : ''}<th>操作</th></tr></thead><tbody>
        ${visibleRows.length ? visibleRows.map(({ row, index }) => rowHtml(key, row, index)).join('') : `<tr><td colspan="${fields.length + (key === 'electronic' ? 2 : 1)}">暂无明细</td></tr>`}
      </tbody></table></div></section>`;
  }

  function toolingResult(tooling) {
    const fields = ['computed_tooling_hkd', 'customer_subsidy_usd', 'subsidy_fx_hkd_per_usd', 'amortization_units', 'amortization_fx_hkd_per_usd'];
    if (!fields.every(key => typeof tooling[key] === 'number' && Number.isFinite(tooling[key]))) return { value: null, message: '请补齐模费、客户补贴、独立汇率及摊销量后计算摊模费。' };
    if (tooling.subsidy_fx_hkd_per_usd <= 0 || tooling.amortization_units <= 0 || tooling.amortization_fx_hkd_per_usd <= 0) return { value: null, message: '模费汇率及摊销量必须大于 0。' };
    const amount = (tooling.computed_tooling_hkd - tooling.customer_subsidy_usd * tooling.subsidy_fx_hkd_per_usd) / tooling.amortization_units / tooling.amortization_fx_hkd_per_usd;
    if (!Number.isFinite(amount)) return { value: null, message: '模费分摊金额无效，请检查输入。' };
    return { value: amount, message: amount < 0 ? '客户补贴折算金额超过实际模费，请核实后保存。' : `摊模 USD / 件：${numberText(amount)}` };
  }

  function toolingHtml(ctx) {
    if (!ctx.model.tooling) return '';
    return `<details style="margin-top:20px"><summary class="toolbar-title">模费与摊销</summary>
      <div style="display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:16px">${toolingFields.map(field => fieldGroup(field, ctx.model.tooling, 'tooling')).join('')}</div>
      <p data-jaz-tooling-result role="status">${escape(toolingResult(ctx.model.tooling).message)}</p></details>`;
  }

  function paint(ctx) {
    const totals = ctx.summary?.totals;
    const error = ctx.data.jazCalculationError || ctx.data.jazError || ctx.summary?.error;
    const missingHeader = [['product_description', '产品名称'], ['quote_date', '报价日期'], ['moq', 'MOQ']]
      .filter(([key]) => ctx.model.header[key] === null || ctx.model.header[key] === undefined || ctx.model.header[key] === '').map(([, label]) => label);
    const warnings = [...(Array.isArray(ctx.data.jazImportWarnings) ? ctx.data.jazImportWarnings : []), ...(Array.isArray(ctx.model.source?.warnings) ? ctx.model.source.warnings : [])];
    ctx.container.innerHTML = `<form data-jaz-form data-jaz-version="${ctx.versionId}">
      <div class="toolbar"><span class="toolbar-title">JAZ 报客表</span><span class="toolbar-spacer"></span>
        <span data-jaz-status role="status">${ctx.dirty ? '有未保存修改' : '已读取保存资料'}</span>
        <button type="submit" class="btn btn-primary" data-jaz-save>保存并重算</button></div>
      <div class="toolbar-stats" style="margin:12px 0" data-jaz-result>费用合计 USD ${numberText(totals?.raw_usd)}　|　成品报价 USD ${numberText(totals?.final_usd)}</div>
      ${error ? `<p role="alert">${escape(typeof error === 'string' ? error : error.message || '请补齐费用和报价参数后重算')}</p>` : ''}
      <section aria-label="报客表基本信息" style="margin:16px 0">
        <div class="toolbar-title">报客表基本信息</div>
        <div style="display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:12px">
          ${[['product_description', '产品描述'], ['customer_item_no', '报客货号'], ['packaging_method', '包装方式']].map(field => fieldGroup(field, ctx.model.header, 'header')).join('')}
          <div class="form-group" style="flex:1 1 200px;min-width:180px;max-width:380px"><label>产品是否带电</label>
            <select class="form-input" aria-label="产品是否带电" data-area="header" data-field="has_electronics" data-kind="boolean">
              <option value="" ${ctx.model.header.has_electronics == null ? 'selected' : ''}>待确认</option>
              <option value="true" ${ctx.model.header.has_electronics === true ? 'selected' : ''}>是 / Yes</option>
              <option value="false" ${ctx.model.header.has_electronics === false ? 'selected' : ''}>否 / No</option>
            </select></div>
        </div>
        <p style="font-size:12px;color:#64748b">报客货号可直接修改，保存后同步至PCE与VQF；留空使用产品货号。请按本产品资料填写描述、包装方式，并确认是否带电。</p>
      </section>
      <details open><summary class="toolbar-title">报价参数</summary>
        <div style="display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:16px">
          <div class="form-group" style="flex:1 1 200px;max-width:380px"><label>报价口径</label>
            <select class="form-input" data-area="pricing" data-field="mode" data-kind="text" aria-label="报价口径">
              <option value="detail" ${ctx.model.pricing.mode !== 'template' ? 'selected' : ''}>按报价明细计算</option>
              <option value="template" ${ctx.model.pricing.mode === 'template' ? 'selected' : ''}>按 JAZ 模板加价</option>
            </select></div>
          ${pricingFields.filter(field => ctx.model.pricing.machine_cost_basis !== 'template_hourly' || ['fx_hkd_per_usd','fx_rmb_per_hkd','template_markup_pct'].includes(field[0])).map(field => fieldGroup(field, ctx.model.pricing, 'pricing')).join('')}
        </div><p style="font-size:12px;color:#64748b">${ctx.model.pricing.machine_cost_basis === 'template_hourly' ? '按JAZ原样板：(费用合计－采购件)×(1＋15%)＋采购件；不另加原明细找数、附加税和模费摊销。' : '明细口径使用主体、电子独立倍率及找数；模板口径使用模板加价率。'}</p>
      </details>
      ${toolingHtml(ctx)}
      <details style="margin-top:20px"><summary class="toolbar-title">报客表信息</summary>
        <div style="display:flex;flex-wrap:wrap;gap:8px 20px;margin-top:16px">${headerFields.map(field => fieldGroup(field, ctx.model.header, 'header')).join('')}
          ${dimensionGroup('retail_box_dimensions_in', '零售彩盒尺寸', ctx.model.header)}${dimensionGroup('master_carton_dimensions_in', '外箱尺寸', ctx.model.header)}</div>
      </details>
      ${missingHeader.length ? `<p role="note">请核实并补充产品名称、报价日期、MOQ及报价条款。待补充：${missingHeader.join('、')}。</p>` : ''}
      ${warnings.length ? `<details style="margin-top:12px" open><summary>导入提示</summary><ul>${[...new Set(warnings)].map(message => `<li>${escape(message)}</li>`).join('')}</ul></details>` : ''}
      ${blocks.map(([key, title]) => blockHtml(ctx, key, title)).join('')}
    </form>`;

    const form = ctx.container.querySelector('[data-jaz-form]');
    if (ctx.data.status === 'final') {
      form.querySelectorAll('input,select,button').forEach(element => { element.disabled = true; });
      form.querySelector('[data-jaz-status]').textContent = '已定稿，如需修改请先复制版本或改为草稿';
      return;
    }
    if (ctx.model.pricing.cycle_time_basis === 'target_qty_22h_105') {
      form.querySelectorAll('[data-block="plastic"][data-field="cycle_time_sec"]').forEach(element => { element.readOnly = true; });
    }
    if (ctx.model.pricing.material_price_basis === 'jaz_common_2024_c') {
      form.querySelectorAll('[data-block="plastic"][data-field="material_hkd_per_g"]').forEach(element => { element.readOnly = true; });
      form.querySelectorAll('[data-block="plastic"][data-field="material_usd_per_kg"]').forEach(element => {
        const row = ctx.model.blocks.plastic[Number(element.dataset.row)];
        element.readOnly = row.material_price_source === 'common_basis';
        element.title = element.readOnly ? `${row.material_basis_key} 共用基数常用料价` : '未收录材料可填写确认后的USD/kg料价';
      });
    }
    if (ctx.model.pricing.machine_cost_basis === 'template_hourly') {
      form.querySelector('[data-field="mode"]').disabled = true;
      form.querySelectorAll('[data-block="plastic"][data-field="machine_hkd"]').forEach(el => { el.readOnly = true; });
    }
    if (ctx.model.tooling && ctx.model.pricing.machine_cost_basis !== 'template_hourly') {
      const amortization = form.querySelector('[data-area="pricing"][data-field="mold_amortization_usd"]');
      amortization.readOnly = true; amortization.title = '由模费与摊销明细计算';
    }
    form.addEventListener('submit', async event => {
      event.preventDefault();
      try { await save(ctx.versionId); }
      catch (error) { showToast('保存失败: ' + error.message, 'error'); }
    });
    form.addEventListener('input', event => update(ctx, event.target));
    form.addEventListener('change', event => {
      const field = event.target;
      update(ctx, field);
      if (!ctx.pending && field.dataset.block === 'electronic' && field.dataset.field === 'description') {
        updateElectronicFields(ctx, field);
      }
    });
    form.addEventListener('click', event => {
      const button = event.target.closest('button[data-add], button[data-remove]');
      if (!button || ctx.pending) return;
      const key = button.dataset.add || button.dataset.remove;
      if (button.dataset.add) {
        const fields = key === 'plastic' ? plasticFields : ordinaryFields;
        ctx.model.blocks[key].push({ ...Object.fromEntries(fields.map(field => [field[0], null])), ...(key === 'plastic' ? {} : { pricing_group: 'main' }) });
      } else ctx.model.blocks[key].splice(Number(button.dataset.row), 1);
      ctx.dirty = true; ctx.summary = null; paint(ctx);
    });
  }

  function updateElectronicFields(ctx, field) {
    const index = Number(field.dataset.row);
    const row = ctx.model.blocks.electronic[index];
    if (!row || row.pcba_summary_hkd != null) return;
    const nominated = isJazNominatedElectronic(row);
    if (nominated === Object.hasOwn(row, 'nominated_unit_rmb')) return;
    // Never reinterpret a price entered in the previous currency.
    row.unit_price_hkd = null;
    row.pricing_group = 'main';
    if (nominated) {
      row.nominated_unit_rmb = null;
      row.nominated_fx_rmb_per_usd = 7;
    } else {
      delete row.nominated_unit_rmb;
      delete row.nominated_fx_rmb_per_usd;
    }
    const tr = field.closest('tr');
    const body = document.createElement('tbody');
    body.innerHTML = rowHtml('electronic', row, index);
    const replacement = body.rows[0];
    tr.cells[3].replaceWith(replacement.cells[3]);
    tr.cells[2].replaceWith(replacement.cells[2]);
    const price = tr.cells[2].querySelector('input');
    price.required = true;
    price.placeholder = nominated ? '请填人民币单价' : '请填港币单价';
  }

  function update(ctx, field) {
    if (!field.dataset.field || ctx.pending) return;
    let value = field.value;
    if (field.dataset.kind === 'boolean') {
      value = value === '' ? null : value === 'true';
    } else if (field.type === 'number') {
      if (field.validity.badInput) return;
      value = value === '' ? null : Number(value);
      if (value !== null && !Number.isFinite(value)) return;
    } else if (value === '') value = null;
    if (field.dataset.area === 'decoration_operations') ctx.model.decoration_operations ||= {};
    const target = field.dataset.block
      ? ctx.model.blocks[field.dataset.block][Number(field.dataset.row)] : ctx.model[field.dataset.area];
    if (!target) return;
    if (field.dataset.axis !== undefined) {
      const key = field.dataset.field;
      target[key] = Array.isArray(target[key]) ? target[key].slice() : [null, null, null];
      target[key][Number(field.dataset.axis)] = value;
    } else target[field.dataset.field] = value;
    if (field.dataset.block === 'plastic' && field.dataset.field === 'material') {
      target.material_usd_per_kg = null; target.material_price_source = 'source'; target.material_basis_key = null;
      const price = ctx.container.querySelector(`[data-block="plastic"][data-row="${field.dataset.row}"][data-field="material_usd_per_kg"]`);
      price.value = ''; price.readOnly = false; price.placeholder = '保存后按材料匹配';
    }
    if (field.dataset.block === 'plastic' && field.dataset.field === 'material_usd_per_kg') target.material_price_source = 'manual';
    if (field.dataset.block === 'plastic' && field.dataset.field === 'target_qty') {
      target.cycle_time_sec = typeof value === 'number' && value > 0 ? 60 * 60 * 22 / value * 1.05 : null;
      const cycle = ctx.container.querySelector(`[data-block="plastic"][data-row="${field.dataset.row}"][data-field="cycle_time_sec"]`);
      cycle.value = target.cycle_time_sec ?? '';
    }
    if (field.dataset.area === 'decoration_operations' || field.dataset.block === 'decoration') ctx.container.querySelector('[data-jaz-decoration-count]').textContent = decorationCountText(ctx.model);
    if (field.dataset.area === 'tooling') {
      const calculated = toolingResult(ctx.model.tooling);
      ctx.model.pricing.mold_amortization_usd = calculated.value;
      const amortField = ctx.container.querySelector('[data-area="pricing"][data-field="mold_amortization_usd"]');
      if (amortField) amortField.value = calculated.value ?? '';
      ctx.container.querySelector('[data-jaz-tooling-result]').textContent = calculated.message;
    }
    ctx.dirty = true; ctx.summary = null;
    ctx.container.querySelector('[data-jaz-status]').textContent = '有未保存修改';
    ctx.container.querySelector('[data-jaz-result]').textContent = '保存并重算后显示当前报价';
    ctx.container.querySelectorAll('[data-jaz-total]').forEach(element => { element.textContent = '待保存重算'; });
  }

  async function save(versionId, refresh = true) {
    const ctx = editors.get(Number(versionId));
    if (!ctx) throw new Error('JAZ 报价资料未加载，请重新打开版本');
    if (ctx.pending) return ctx.pending;
    const form = ctx.container.querySelector(`[data-jaz-form][data-jaz-version="${Number(versionId)}"]`);
    if (!form?.reportValidity()) throw new Error('请检查输入的数字和日期');
    if (!ctx.dirty) {
      if (refresh) await app.refresh();
      return ctx.model;
    }
    form.querySelectorAll('input,select,button').forEach(element => { element.disabled = true; });
    form.querySelector('[data-jaz-status]').textContent = '保存中…';
    const value = clone(ctx.model);
    ctx.pending = (async () => {
      await api.saveJaz(versionId, value);
      ctx.dirty = false; ctx.data.jaz = clone(value); ctx.data.jazSummary = null;
      if (refresh && ctx.container.contains(form)) await app.refresh();
      else form.querySelector('[data-jaz-status]').textContent = '已保存';
      return value;
    })();
    try { return await ctx.pending; }
    catch (error) {
      form.querySelector('[data-jaz-status]').textContent = '保存失败，修改仍保留';
      throw error;
    } finally {
      ctx.pending = null;
      form.querySelectorAll('input,select,button').forEach(element => { element.disabled = false; });
      if (ctx.model.pricing.machine_cost_basis === 'template_hourly') form.querySelector('[data-field="mode"]').disabled = true;
    }
  }

  function render(container, versionId, data) {
    const id = Number(versionId), previous = editors.get(id);
    let ctx;
    try {
      ctx = previous?.dirty ? previous : { model: modelFrom(data), dirty: false, summary: data.jazSummary || null };
      ctx.model.header = ctx.model.header || {}; ctx.model.pricing = ctx.model.pricing || { mode: 'detail' }; ctx.model.blocks = ctx.model.blocks || {};
      if (ctx.model.header.customer_item_no === undefined) ctx.model.header.customer_item_no = ctx.model.header.item_no || '';
      for (const [key] of blocks) {
        if (ctx.model.blocks[key] == null) ctx.model.blocks[key] = [];
        if (!Array.isArray(ctx.model.blocks[key])) throw new Error('JAZ 费用分组格式无效');
      }
      if (!Object.prototype.hasOwnProperty.call(ctx.model.header, 'has_electronics')) {
        ctx.model.header.has_electronics = ctx.model.blocks.electronic.length ? true : null;
      }
      ctx.container = container; ctx.versionId = id; ctx.data = data;
      editors.set(id, ctx); paint(ctx);
    } catch (error) {
      editors.delete(id);
      container.innerHTML = `<p role="alert">${escape(error.message)}，请重新导入有效的 JAZ 报价明细。</p>`;
    }
  }

  function hasPendingEdits(itemNo, sheetName) {
    return [...editors.values()].some(ctx => (ctx.dirty || ctx.pending)
      && ctx.model.header.item_no === itemNo && ctx.data.source_sheet === sheetName);
  }

  return { render, save, hasPendingEdits };
})();
