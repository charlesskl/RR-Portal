/* Main application — state, routing, sidebar, tab switching */

const app = (() => {
  // ─── State ───────────────────────────────────────────────────────────────
  let currentProductId = null;
  let currentVersionId = null;
  let currentLevel = 'vq';     // 'vq' | 'bd'
  let currentTab = 'vq-body-cost';
  let versionData = null;
  let products = [];
  let jazPreviewSequence = 0;
  let spinActiveSub = null;  // shared character sub-product for SPIN tabs
  const isJazClient = value => /^(JAZ|JAZWARE|JAZWARES)$/i.test(String(value || '').trim());
  const jazImportWarnings = new Map();

  // Tab module registry
  const tabModules = {
    'jaz-quote': typeof tab_jaz_quote !== 'undefined' ? tab_jaz_quote : null,
    'vq-body-cost': typeof tab_vq_body_cost !== 'undefined' ? tab_vq_body_cost : null,
    'vq-packaging': typeof tab_vq_packaging !== 'undefined' ? tab_vq_packaging : null,
    'vq-purchase':  typeof tab_vq_purchase !== 'undefined' ? tab_vq_purchase : null,
    'vq-carton':    typeof tab_vq_carton !== 'undefined' ? tab_vq_carton : null,
    'vq-transport': typeof tab_vq_transport !== 'undefined' ? tab_vq_transport : null,
    'vq-summary':   typeof tab_vq_summary !== 'undefined' ? tab_vq_summary : null,
    'bd-material':  typeof tab_bd_material !== 'undefined' ? tab_bd_material : null,
    'bd-molding':   typeof tab_bd_molding !== 'undefined' ? tab_bd_molding : null,
    'bd-purchase':  typeof tab_bd_purchase !== 'undefined' ? tab_bd_purchase : null,
    'bd-decoration':typeof tab_bd_decoration !== 'undefined' ? tab_bd_decoration : null,
    'bd-others':    typeof tab_bd_others !== 'undefined' ? tab_bd_others : null,
    'bd-sewing':   typeof tab_bd_sewing !== 'undefined' ? tab_bd_sewing : null,
    'bd-rotocast': typeof tab_bd_rotocast !== 'undefined' ? tab_bd_rotocast : null,
    'spin-fabric':   typeof tab_spin_fabric !== 'undefined' ? tab_spin_fabric : null,
    'spin-packaging':typeof tab_spin_packaging !== 'undefined' ? tab_spin_packaging : null,
    'spin-labor':    typeof tab_spin_labor !== 'undefined' ? tab_spin_labor : null,
    'spin-molding':    typeof tab_spin_molding !== 'undefined' ? tab_spin_molding : null,
    'spin-transport':  typeof tab_spin_transport !== 'undefined' ? tab_spin_transport : null,
    'spin-markup':     typeof tab_spin_markup !== 'undefined' ? tab_spin_markup : null,
    'spin-summary':  typeof tab_spin_summary !== 'undefined' ? tab_spin_summary : null,
  };

  // ─── Init ─────────────────────────────────────────────────────────────────
  // Current selected client (null = show client selection screen)
  let currentClient = null;

  async function init() {
    setupEventListeners();
    await loadProducts();
    if (!currentClient) showClientSelectScreen();
  }

  // ─── Refresh (reload current version in place) ────────────────────────────
  async function refresh() {
    if (currentProductId && currentVersionId) {
      const savedTab = currentTab;
      const savedLevel = currentLevel;
      await selectVersion(currentProductId, currentVersionId);
      if (savedTab && (savedTab !== currentTab || savedLevel !== currentLevel)) {
        currentTab = savedTab;
        currentLevel = savedLevel;
        if (savedLevel === 'bd' || savedLevel === 'vq') {
          document.querySelectorAll('.tab-top').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.level === savedLevel);
          });
          document.getElementById('tabsVq').style.display = savedLevel === 'vq' ? '' : 'none';
          document.getElementById('tabsBd').style.display = savedLevel === 'bd' ? '' : 'none';
          if (versionData) headerInfoModule.render(currentVersionId, versionData, savedLevel);
        }
        const navId = savedLevel === 'jaz' ? 'tabsJaz' : savedLevel === 'spin' ? 'tabsSpin' : (savedLevel === 'bd' ? 'tabsBd' : 'tabsVq');
        document.querySelectorAll('#' + navId + ' .tab-sub').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.tab === savedTab);
        });
        const spinRow1 = document.getElementById('tabsSpinRow1');
        if (spinRow1) {
          spinRow1.querySelectorAll('.tab-sub').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tab === savedTab);
          });
        }
        renderCurrentTab();
      }
    }
  }

  // ─── Products ─────────────────────────────────────────────────────────────
  async function loadProducts() {
    try {
      products = await api.getProducts();
      renderSidebar(products);
    } catch (e) {
      showToast('加载产品失败: ' + e.message, 'error');
    }
  }

  // ─── Client Selection Screen (main content) ───────────────────────────────
  function showClientSelectScreen() {
    // Collect unique clients + counts
    const groups = {};
    for (const p of products) {
      const key = p.client || '未分组';
      groups[key] = (groups[key] || 0) + 1;
    }
    const clients = [
      { name: 'Spin Master', icon: '🎯' },
      { name: 'TOMY',        icon: '🧸' },
      { name: 'JAZ',         icon: '📋' },
    ];

    document.getElementById('tabNavWrapper').style.display = 'none';
    document.getElementById('summaryBar').style.display = 'none';
    document.getElementById('paramsPanel').style.display = 'none';
    document.getElementById('headerInfoPanel').style.display = 'none';
    document.getElementById('infoBar').innerHTML = '';

    document.getElementById('tabContent').innerHTML = `
      <div class="client-select-screen">
        <div class="client-select-title">报价管理系统</div>
        <div class="client-select-subtitle">选择客户开始报价</div>
        <div class="client-select-cards">
          ${clients.map(c => `
            <div class="client-select-card" data-client="${escapeHtml(c.name)}">
              <div class="client-select-icon">${c.icon}</div>
              <div class="client-select-name">${escapeHtml(c.name)}</div>
              <div class="client-select-count">${c.name === 'JAZ' ? products.filter(p => isJazClient(p.client)).length : groups[c.name] || 0} 个货号</div>
              <div class="client-select-enter">进入 ›</div>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    document.querySelectorAll('.client-select-card').forEach(card => {
      card.addEventListener('click', () => enterClient(card.dataset.client));
    });

    // Sidebar: show all products dimmed / or empty hint
    renderSidebar(products);
  }

  // ─── Enter Client Workspace ───────────────────────────────────────────────
  function enterClient(clientName) {
    currentClient = clientName;
    currentProductId = null;
    currentVersionId = null;
    versionData = null;

    renderSidebar(products);

    // Show client home in main area
    document.getElementById('tabNavWrapper').style.display = 'none';
    document.getElementById('summaryBar').style.display = 'none';
    document.getElementById('paramsPanel').style.display = 'none';
    document.getElementById('headerInfoPanel').style.display = 'none';
    document.getElementById('infoBar').innerHTML = `
      <div class="info-bar-client-home">
        <span class="info-bar-client">${escapeHtml(clientName)}</span>
        <span class="info-bar-home-hint">← 从左侧选择货号，或点击导入新文件</span>
      </div>
    `;
    document.getElementById('tabContent').innerHTML = `
      <div class="client-home-screen">
        <div class="client-home-icon">${isJazClient(clientName) ? '📋' : clientName === 'Spin Master' ? '🎯' : '🧸'}</div>
        <div class="client-home-name">${escapeHtml(clientName)}</div>
        <div class="client-home-desc">从左侧选择货号查看报价，或导入新的报价明细</div>
        <button class="btn btn-primary client-home-import" id="clientHomeImport">+ 导入报价明细</button>
      </div>
    `;

    document.getElementById('clientHomeImport').addEventListener('click', () => openImportModal());
  }

  function renderSidebar(prods) {
    const list = document.getElementById('productList');
    const search = document.getElementById('searchInput').value.toLowerCase();

    if (!currentClient) {
      renderClientList(prods, list, search);
    } else {
      renderProductList(prods, list, search);
    }
  }

  function renderClientList(prods, list, search) {
    // Main area shows client cards — sidebar just shows a quiet hint
    list.innerHTML = '<div class="sidebar-no-client">请从右侧选择客户</div>';
  }

  function renderProductList(prods, list, search) {
    const clientProds = prods.filter(p => isJazClient(currentClient) ? isJazClient(p.client) : (p.client || '未分组') === currentClient);
    const filtered = search
      ? clientProds.filter(p =>
          (p.item_no || '').toLowerCase().includes(search) ||
          (p.item_desc || '').toLowerCase().includes(search))
      : clientProds;

    list.innerHTML = `
      <div class="client-back-bar">
        <button class="client-back-btn" id="clientBackBtn">‹ 返回客户列表</button>
        <span class="client-back-name">${escapeHtml(currentClient)}</span>
      </div>
      ${filtered.length === 0
        ? '<div class="sidebar-empty">该客户暂无产品</div>'
        : filtered.map(p => `
          <div class="product-item" data-product-id="${p.id}">
            <div class="product-header ${p.id === currentProductId ? 'selected' : ''}">
              <span class="product-arrow ${p.id === currentProductId ? 'expanded' : ''}">▶</span>
              <div class="product-name">
                <div class="product-no">${escapeHtml(p.item_no)}</div>
                ${p.item_desc ? `<div class="product-desc">${escapeHtml(p.item_desc)}</div>` : ''}
              </div>
              <span class="prod-del-btn" title="删除产品" data-product-id="${p.id}">✕</span>
            </div>
            <div class="product-versions ${p.id === currentProductId ? 'open' : ''}" id="versions-${p.id}">
              <div class="sidebar-empty" style="padding:6px 8px;font-size:11px">加载中…</div>
            </div>
          </div>
        `).join('')}
    `;

    document.getElementById('clientBackBtn').addEventListener('click', () => {
      currentClient = null;
      currentProductId = null;
      currentVersionId = null;
      versionData = null;
      showClientSelectScreen();
    });

    list.querySelectorAll('.product-header').forEach(hdr => {
      hdr.addEventListener('click', (e) => {
        if (e.target.classList.contains('prod-del-btn')) return;
        const productId = parseInt(hdr.closest('.product-item').dataset.productId);
        toggleProduct(productId);
      });
    });

    list.querySelectorAll('.prod-del-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const productId = parseInt(btn.dataset.productId);
        deleteProduct(productId);
      });
    });

    if (currentProductId) {
      loadVersionsForProduct(currentProductId);
    }
  }

  async function toggleProduct(productId) {
    if (currentProductId === productId) {
      currentProductId = null;
      renderSidebar(products);
      return;
    }
    currentProductId = productId;
    renderSidebar(products);
    await loadVersionsForProduct(productId);
  }

  async function deleteProduct(productId) {
    if (!confirm('确定删除该产品及其所有版本？')) return;
    try {
      await api.deleteProduct(productId);
      if (currentProductId === productId) {
        currentProductId = null;
        currentVersionId = null;
        versionData = null;
        headerInfoModule.hide();
      }
      await loadProducts();
      if (currentClient) enterClient(currentClient);
      showToast('产品已删除', 'success');
    } catch (e) { showToast('删除失败: ' + e.message, 'error'); }
  }

  async function loadVersionsForProduct(productId) {
    const container = document.getElementById(`versions-${productId}`);
    if (!container) return;
    try {
      const product = await api.getProduct(productId);
      const versions = product.versions || [];
      if (versions.length === 0) {
        container.innerHTML = '<div class="sidebar-empty" style="padding:6px 8px;font-size:11px">无版本</div>';
        return;
      }
      container.innerHTML = versions.map(v => `
        <div class="version-item ${v.id === currentVersionId ? 'active' : ''}"
             data-version-id="${v.id}" data-product-id="${productId}">
          <span class="version-name">${escapeHtml(v.version_name || v.source_sheet || `V${v.id}`)}</span>
          <span class="version-actions">
            ${v.format_type === 'jaz' ? '<span class="version-format jaz">JAZ</span>' : v.format_type === 'spin' ? '<span class="version-format spin">SPIN</span>' : '<span class="version-format tomy">TOMY</span>'}
            <span class="version-status ${v.status}">${v.status === 'final' ? '定稿' : '草稿'}</span>
            <span class="ver-btn ver-dup" title="复制版本" data-version-id="${v.id}">⎘</span>
            <span class="ver-btn ver-del" title="删除版本" data-version-id="${v.id}">✕</span>
          </span>
        </div>
      `).join('');

      container.querySelectorAll('.version-item').forEach(item => {
        item.addEventListener('click', (e) => {
          if (e.target.classList.contains('ver-btn')) return;
          const vId = parseInt(item.dataset.versionId);
          const pId = parseInt(item.dataset.productId);
          selectVersion(pId, vId);
        });
      });

      container.querySelectorAll('.ver-dup').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const vId = parseInt(btn.dataset.versionId);
          try {
            const newVer = await api.duplicateVersion(vId);
            await loadVersionsForProduct(productId);
            selectVersion(productId, newVer.id);
            showToast('版本已复制', 'success');
          } catch (err) { showToast('复制失败: ' + err.message, 'error'); }
        });
      });

      container.querySelectorAll('.ver-del').forEach(btn => {
        btn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const vId = parseInt(btn.dataset.versionId);
          if (!confirm('确定删除该版本？')) return;
          try {
            await api.deleteVersion(vId);
            if (currentVersionId === vId) {
              currentVersionId = null;
              versionData = null;
              document.getElementById('infoBar').innerHTML = '<div class="info-bar-empty">← 从左侧选择产品版本开始</div>';
              document.getElementById('tabNavWrapper').style.display = 'none';
              document.getElementById('summaryBar').style.display = 'none';
              document.getElementById('paramsPanel').style.display = 'none';
              headerInfoModule.hide();
              document.getElementById('tabContent').innerHTML = '<div class="tab-content-empty">请从左侧选择产品版本</div>';
            }
            await loadVersionsForProduct(productId);
            showToast('版本已删除', 'success');
          } catch (err) { showToast('删除失败: ' + err.message, 'error'); }
        });
      });
    } catch (e) {
      container.innerHTML = `<div class="sidebar-empty" style="padding:6px;font-size:11px;color:#e74c3c">加载失败</div>`;
    }
  }

  // ─── Select Version ───────────────────────────────────────────────────────
  async function selectVersion(productId, versionId) {
    if (productId != null) currentProductId = productId;
    currentVersionId = versionId;
    renderSidebar(products);
    await loadVersionsForProduct(productId);

    try {
      versionData = await api.getVersion(versionId);
      renderInfoBar(versionData);
      const isJaz = versionData.format_type === 'jaz';
      if (isJaz) versionData.jazImportWarnings = jazImportWarnings.get(Number(versionId)) || [];
      if (isJaz) {
        paramsModule.hide();
        headerInfoModule.hide();
      } else {
        paramsModule.render(versionId, versionData.params || {});
        headerInfoModule.render(versionId, versionData, currentLevel);
      }
      document.getElementById('tabNavWrapper').style.display = '';

      // Switch tab nav based on format_type
      const isSpin = versionData.format_type === 'spin';
      document.querySelectorAll('.tab-top').forEach(btn => {
        btn.style.display = isSpin || isJaz ? 'none' : '';
      });
      document.getElementById('tabsVq').style.display = 'none';
      document.getElementById('tabsBd').style.display = 'none';
      const spinNav = document.getElementById('tabsSpin');
      const spinRow1 = document.getElementById('tabsSpinRow1');
      const jazNav = document.getElementById('tabsJaz');
      if (jazNav) jazNav.style.display = isJaz ? '' : 'none';
      if (isJaz) {
        if (spinNav) spinNav.style.display = 'none';
        if (spinRow1) spinRow1.style.display = 'none';
        currentTab = 'jaz-quote';
        currentLevel = 'jaz';
      } else if (isSpin) {
        if (spinNav) spinNav.style.display = '';
        if (spinRow1) spinRow1.style.display = 'flex';
        currentTab = 'spin-molding';
        currentLevel = 'spin';
        spinNav && spinNav.querySelectorAll('.tab-sub').forEach((btn, i) => {
          btn.classList.toggle('active', i === 0);
        });
        spinRow1 && spinRow1.querySelectorAll('.tab-sub').forEach(btn => btn.classList.remove('active'));
        // Build shared character switcher
        renderSpinCharSwitcher(versionData);
      } else {
        if (spinNav) spinNav.style.display = 'none';
        if (spinRow1) spinRow1.style.display = 'none';
        currentLevel = 'vq';
        currentTab = 'vq-body-cost';
        document.getElementById('tabsVq').style.display = '';
        document.querySelectorAll('.tab-top').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.level === 'vq');
        });
        document.querySelectorAll('#tabsVq .tab-sub').forEach((btn, i) => {
          btn.classList.toggle('active', i === 0);
        });
      }

      document.getElementById('summaryBar').style.display = isSpin || isJaz ? 'none' : '';
      renderCurrentTab();
      if (!isSpin && !isJaz) updateSummaryBar();
    } catch (e) {
      showToast('加载版本失败: ' + e.message, 'error');
    }
  }

  // ─── Info Bar ─────────────────────────────────────────────────────────────
  function renderInfoBar(data) {
    const bar = document.getElementById('infoBar');
    const p = data.product || {};
    const v = data;
    const isFinal = v.status === 'final';
    const isJaz = v.format_type === 'jaz';
    bar.innerHTML = `
      ${p.client ? `<span class="info-bar-client">${escapeHtml(p.client)}</span>` : ''}
      <span class="info-bar-product">${escapeHtml(p.item_no || '')} ${p.item_desc ? escapeHtml(p.item_desc) : ''}</span>
      <span class="info-bar-version">${escapeHtml(v.version_name || v.source_sheet || `V${v.id}`)}</span>
      ${p.vendor ? `<span class="info-bar-vendor">${escapeHtml(p.vendor)}</span>` : ''}
      <div class="info-bar-actions">
        <button class="btn ${isFinal ? 'btn-success' : 'btn-outline'}" id="btnToggleFinal" title="${isFinal ? '点击改为草稿' : '点击标记为定稿'}">
          ${isFinal ? '✓ 定稿' : '草稿'}
        </button>
        <button class="btn btn-primary" id="btnTranslateAll" ${isJaz && isFinal ? 'disabled title="已定稿，可直接导出双语表"' : ''}>${isJaz ? '中英翻译' : '自动翻译英文'}</button>
        <button class="btn btn-export" id="btnExport">${isJaz ? '导出JAZ报客表' : '导出 Excel'}</button>
      </div>
    `;
    document.getElementById('btnTranslateAll')?.addEventListener('click', async () => {
      const versionId = currentVersionId;
      const button = document.getElementById('btnTranslateAll');
      button.disabled = true;
      try {
        if (isJaz && typeof tab_jaz_quote !== 'undefined') await tab_jaz_quote.save(versionId, false);
        showToast('正在翻译，请稍候...', 'info');
        const r = await fetch(`/api/versions/${versionId}/translate-all`, { method: 'POST' });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        showToast(`已翻译 ${d.translated} 条名称`, 'success');
        if (currentVersionId === versionId) {
          const refreshed = await api.getVersion(versionId);
          if (currentVersionId !== versionId) return;
          versionData = refreshed;
          renderCurrentTab();
        }
      } catch (e) { showToast('翻译失败: ' + e.message, 'error'); }
      finally { button.disabled = false; }
    });
    document.getElementById('btnExport').addEventListener('click', async () => {
      const versionId = currentVersionId;
      const button = document.getElementById('btnExport');
      button.disabled = true;
      try {
        if (isJaz && typeof tab_jaz_quote !== 'undefined') await tab_jaz_quote.save(versionId, false);
        await api.exportExcel(versionId);
        if (isJaz && currentVersionId === versionId) await refresh();
      } catch (e) { showToast('导出失败: ' + e.message, 'error'); }
      finally { button.disabled = false; }
    });
    document.getElementById('btnToggleFinal').addEventListener('click', async () => {
      const newStatus = isFinal ? 'draft' : 'final';
      const versionId = currentVersionId;
      try {
        if (isJaz && !isFinal) await tab_jaz_quote.save(versionId, false);
        await api.updateVersion(versionId, { status: newStatus });
        if (versionId !== currentVersionId) return;
        versionData.status = newStatus;
        if (isJaz) await refresh();
        else renderInfoBar(versionData);
        await loadVersionsForProduct(currentProductId);
        showToast(newStatus === 'final' ? '已标记为定稿' : '已改为草稿', 'success');
      } catch (e) { showToast('状态更新失败: ' + e.message, 'error'); }
    });
  }

  // ─── Summary Bar ──────────────────────────────────────────────────────────
  function updateSummaryBar() {
    if (!versionData || versionData.format_type === 'jaz') return;
    const params = versionData.params || {};
    const parts = versionData.mold_parts || [];
    const hw = versionData.hardware_items || [];
    const pkg = versionData.packaging_items || [];
    const pd = versionData.painting_detail || {};
    const dim = versionData.product_dimension || {};

    const markupBody = parseFloat(params.markup_body) || 0;
    const markupPkg  = parseFloat(params.markup_packaging) || 0;
    const markupPoint = parseFloat(params.markup_point) || 1;
    const paymentDiv = parseFloat(params.payment_divisor) || 0.98;
    const surcharge  = parseFloat(params.surcharge_pct) || 0.004;
    const boxPrice   = parseFloat(params.box_price_hkd) || 0;
    const hkdUsd     = parseFloat(params.hkd_usd) || 0.1291;

    const rawAmt  = parts.reduce((s, p) => s + (parseFloat(p.material_cost_hkd) || 0), 0) * (1 + markupBody);
    const moldAmt = parts.reduce((s, p) => s + (parseFloat(p.molding_labor) || 0), 0) * (1 + markupBody);
    const purAmt  = hw.reduce((s, h) => s + (parseFloat(h.new_price) || 0), 0) * (1 + markupBody);
    const decSub  = (parseFloat(pd.labor_cost_hkd) || 0) + (parseFloat(pd.paint_cost_hkd) || 0);
    const bodyCost = rawAmt + moldAmt + purAmt + decSub * (1 + markupBody);

    const pkgItems = pkg.reduce((s, i) => s + (parseFloat(i.new_price) || 0), 0);
    const packagingTotal = (pkgItems + boxPrice) * (1 + markupPkg);

    const cartonPrice = parseFloat(dim.carton_price) || 0;
    const pcsPerCarton = parseInt(dim.pcs_per_carton) || 1;
    const cartonPerPc = pcsPerCarton > 0 ? cartonPrice / pcsPerCarton : 0;

    const subTotal = bodyCost + packagingTotal + cartonPerPc;
    const totalHkd = subTotal * (1 + surcharge) * markupPoint / paymentDiv;
    const totalUsd = totalHkd * hkdUsd;

    document.getElementById('sumBodyCost').textContent = formatCurrency(bodyCost);
    document.getElementById('sumTotalHkd').textContent = formatCurrency(totalHkd);
    document.getElementById('sumTotalUsd').textContent = formatCurrency(totalUsd, 'US$');
    document.getElementById('sumPackaging').textContent = formatCurrency(packagingTotal);
  }

  // ─── Tab Switching ────────────────────────────────────────────────────────
  function switchLevel(level) {
    // SPIN versions do not use top-level tab switching
    if (versionData && ['spin', 'jaz'].includes(versionData.format_type)) return;
    currentLevel = level;
    // Set first tab of that level
    currentTab = level === 'vq' ? 'vq-body-cost' : 'bd-material';
    if (versionData) headerInfoModule.render(currentVersionId, versionData, level);

    document.querySelectorAll('.tab-top').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.level === level);
    });
    document.getElementById('tabsVq').style.display = level === 'vq' ? '' : 'none';
    document.getElementById('tabsBd').style.display = level === 'bd' ? '' : 'none';

    // Activate first sub-tab button
    const activeSubs = document.querySelectorAll(
      `#tabs${level === 'vq' ? 'Vq' : 'Bd'} .tab-sub`
    );
    activeSubs.forEach((btn, i) => btn.classList.toggle('active', i === 0));

    renderCurrentTab();
  }

  function switchTab(tabName) {
    currentTab = tabName;
    let navId;
    if (tabName === 'jaz-quote') {
      navId = 'tabsJaz';
    } else if (tabName.startsWith('spin')) {
      navId = 'tabsSpin';
      // Sync row1 Cost Summary button
      document.querySelectorAll('#tabsSpinRow1 .tab-sub').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.tab === tabName);
      });
      // When Cost Summary active, clear row2 active states
      if (tabName === 'spin-summary') {
        document.querySelectorAll('#tabsSpin .tab-sub').forEach(btn => btn.classList.remove('active'));
      }
    } else {
      navId = tabName.startsWith('vq') ? 'tabsVq' : 'tabsBd';
    }
    document.querySelectorAll(`#${navId} .tab-sub`).forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    renderCurrentTab();
  }

  function renderSpinCharSwitcher(data) {
    const switcher = document.getElementById('spinCharSwitcher');
    if (!switcher) return;
    const all = (data && data.sewing_details) || [];
    const { keys: subProducts, keyFn: sewingKeyFn } = getSewingGroups(all);
    // Store keyFn on versionData so tabs can reuse it
    if (data) data._sewingKeyFn = sewingKeyFn;
    if (subProducts.length === 0) {
      switcher.style.display = 'none';
      return;
    }
    switcher.style.display = 'flex';
    if (subProducts.length === 1) {
      // 单款式：只显示名称标签，不可点击
      switcher.innerHTML = `
        <span class="spin-char-label">款式</span>
        <span class="spin-char-btn active" style="cursor:default">${escapeHtml(subProducts[0])}</span>
      `;
      return;
    }
    if (!spinActiveSub || !subProducts.includes(spinActiveSub)) spinActiveSub = subProducts[0];

    switcher.innerHTML = `
      <span class="spin-char-label">款式</span>
      ${subProducts.map(sp => `
        <button class="spin-char-btn ${sp === spinActiveSub ? 'active' : ''}" data-sub="${escapeHtml(sp)}">
          ${escapeHtml(sp)}
        </button>
      `).join('')}
    `;
    switcher.querySelectorAll('.spin-char-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        spinActiveSub = btn.dataset.sub;
        renderSpinCharSwitcher(versionData);
        renderCurrentTab();
      });
    });
  }

  function renderCurrentTab() {
    const container = document.getElementById('tabContent');
    if (!versionData) {
      container.innerHTML = '<div class="tab-content-empty">请从左侧选择产品版本</div>';
      return;
    }
    const mod = tabModules[currentTab];
    if (currentTab === 'jaz-quote' && mod?.render) {
      mod.render(container, currentVersionId, versionData);
      return;
    }
    if (mod && mod.render) {
      // Inject shared spin active sub into versionData for SPIN tabs
      versionData._activeSub = spinActiveSub;
      container.innerHTML = mod.render(versionData);
      if (mod.init) mod.init(container, versionData, currentVersionId);
    } else {
      container.innerHTML = `<div class="section-placeholder">
        <p style="color:#aaa">${currentTab} — 正在开发中</p>
      </div>`;
    }
  }

  // ─── Import ───────────────────────────────────────────────────────────────
  function openImportModal() {
    const modal = document.getElementById('importModal');
    modal.style.display = 'flex';
    jazPreviewSequence++;
    document.getElementById('jazImportMapping')?.remove();

    // Client card selection (always bind so "更换客户" works)
    modal.querySelectorAll('.import-client-card').forEach(card => {
      card.onclick = () => {
        const client = card.dataset.client;
        document.getElementById('importClientSelect').value = client;
        modal.querySelectorAll('.import-client-card').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
        setTimeout(() => showImportStep(2, client), 180);
      };
    });

    // If already in a client context, skip to step 2 directly
    if (currentClient) {
      document.getElementById('importClientSelect').value = currentClient;
      showImportStep(2, currentClient);
    } else {
      showImportStep(1, null);
    }

    document.getElementById('importChangeClient').onclick = () => showImportStep(1, null);
  }

  function showImportStep(step, client) {
    jazPreviewSequence++;
    document.getElementById('jazImportMapping')?.remove();
    const step1 = document.getElementById('importStep1');
    const step2 = document.getElementById('importStep2');
    const dot1  = document.getElementById('importStep1Dot');
    const dot2  = document.getElementById('importStep2Dot');
    const title = document.getElementById('importWizardTitle');
    const dropZone = document.getElementById('importDropZone');
    const progress = document.getElementById('importProgress');
    const fileInput = document.getElementById('fileInput');

    if (step === 1) {
      title.textContent = '选择客户';
      step1.style.display = '';
      step2.style.display = 'none';
      dot1.classList.add('active');
      dot2.classList.remove('active');
      // Reset cards
      document.querySelectorAll('.import-client-card').forEach(c => c.classList.remove('selected'));
      document.getElementById('importFormatSelect').value = '';
    } else {
      title.textContent = '上传文件';
      step1.style.display = 'none';
      step2.style.display = '';
      dot1.classList.remove('active');
      dot2.classList.add('active');
      document.getElementById('importSelectedClientLabel').textContent = client;
      dropZone.style.display = '';
      progress.style.display = 'none';

      // Format: Spin Master → 'spin' (hidden); TOMY → user picks plush/injection
      const formatRow = document.getElementById('importFormatRow');
      const formatSel = document.getElementById('importFormatSelect');
      const jazOption = formatSel.querySelector('option[value="jaz"]');
      if (jazOption) jazOption.hidden = !isJazClient(client);
      formatSel.disabled = isJazClient(client);
      if (isJazClient(client)) {
        formatSel.value = 'jaz';
        if (formatRow) formatRow.style.display = '';
      } else if (client === 'Spin Master') {
        formatSel.value = 'spin';
        if (formatRow) formatRow.style.display = 'none';
      } else {
        formatSel.value = 'plush';
        if (formatRow) formatRow.style.display = '';
      }

      // File pick
      dropZone.onclick = () => fileInput.click();
      dropZone.ondragover = (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); };
      dropZone.ondragleave = () => dropZone.classList.remove('drag-over');
      dropZone.ondrop = (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        const file = e.dataTransfer.files[0];
        if (file) doImport(file);
      };
    }
  }

  async function doImport(file, location = null) {
    const dropZone = document.getElementById('importDropZone');
    const progress = document.getElementById('importProgress');
    const status = document.getElementById('importStatus');

    dropZone.style.display = 'none';
    progress.style.display = '';
    status.textContent = '正在上传并解析…';
    progress.querySelector('.spinner').style.display = '';
    document.getElementById('jazImportMapping')?.remove();

    try {
      const fd = new FormData();
      fd.append('file', file);
      const forceClient = document.getElementById('importClientSelect')?.value;
      if (forceClient) fd.append('client', forceClient);
      // Spin Master → always 'spin'; TOMY → use format select (injection/plush)
      const forceFormat = isJazClient(forceClient) ? 'jaz' : forceClient === 'Spin Master'
        ? 'spin'
        : (document.getElementById('importFormatSelect')?.value || '');
      if (forceFormat) fd.append('force_format', forceFormat);
      if (forceFormat === 'jaz' && !location) {
        await previewJazLocations(file);
        return;
      }
      if (location) {
        if (forceFormat !== 'jaz') throw new Error('客户已切换，请重新选择文件');
        if (tab_jaz_quote.hasPendingEdits(location.quote.item_no, location.sheetName)) {
          throw new Error('该工作表还有未保存的修改，请先保存并核对后再导入');
        }
        fd.append('layout', JSON.stringify(location.layout));
        fd.append('sheetName', location.sheetName);
        fd.append('sourceHash', location.sourceHash);
      }
      const result = await api.importFile(fd);
      if (forceFormat === 'jaz' && Array.isArray(result.warnings)) jazImportWarnings.set(Number(result.versionId), result.warnings);
      status.textContent = `导入成功！产品 #${result.productId} 版本 #${result.versionId}`;
      // Set client BEFORE loadProducts so sidebar renders with correct filter
      const importedClient = document.getElementById('importClientSelect')?.value;
      if (importedClient) currentClient = importedClient;
      await loadProducts();
      setTimeout(() => {
        document.getElementById('importModal').style.display = 'none';
        selectVersion(result.productId, result.versionId);
      }, 800);
    } catch (e) {
      progress.querySelector('.spinner').style.display = 'none';
      dropZone.style.display = '';
      status.textContent = '导入失败: ' + e.message;
      showToast('导入失败: ' + e.message, 'error');
    }
  }

  async function previewJazLocations(file, layout = {}, sheetName = '') {
    const sequence = ++jazPreviewSequence;
    const progress = document.getElementById('importProgress');
    const status = document.getElementById('importStatus');
    const fd = new FormData(); fd.append('file', file);
    if (sheetName) fd.append('sheetName', sheetName);
    fd.append('layout', JSON.stringify(layout));
    status.textContent = '正在识别字段位置并核对金额…';
    progress.style.display = ''; progress.querySelector('.spinner').style.display = '';
    const result = await api.previewJazFile(fd);
    if (sequence !== jazPreviewSequence || document.getElementById('importModal').style.display === 'none') return;
    progress.style.display = 'none';
    document.getElementById('jazImportMapping')?.remove();
    const panel = document.createElement('div'); panel.id = 'jazImportMapping';
    document.getElementById('importStep2').appendChild(panel);
    panel.innerHTML = `
      <p><strong>确认字段位置</strong> · ${escapeHtml(file.name)}</p>
      <p style="font-size:12px">请核对工作表、单元格及读取值。修改位置后，先点“重新校验”，通过后再确认导入。</p>
      <label>来源工作表 <select class="form-input" data-map-sheet aria-label="来源工作表">
        <option value="">请选择工作表</option>${result.sheets.map(name=>`<option ${name===result.sheetName?'selected':''} value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('')}</select></label>
      <div style="max-height:38vh;overflow:auto;margin-top:12px"><table class="data-table"><thead><tr><th>字段</th><th>单元格</th><th>读取值</th></tr></thead><tbody>
        ${result.fields.map(field=>`<tr><td>${escapeHtml(field.label)}${field.candidates?.length>1?'<br>多个候选，需选择位置':''}</td>
          <td>${field.readOnly?escapeHtml(field.address):`<input class="form-input" style="width:85px" maxlength="12" aria-label="${escapeHtml(field.label)}位置" data-map-key="${field.key}" data-anchor="${field.anchor?'1':'0'}" value="${escapeHtml(field.address||'')}">`}</td>
          <td title="${escapeHtml(field.formula||'')}">${escapeHtml(field.value===null||field.value===undefined?'空白':field.value)}${field.formula?'<br><small>含公式</small>':''}${field.context?`<br><small>${escapeHtml(field.context)}</small>`:''}</td></tr>`).join('')}
      </tbody></table></div>
      <p role="status" data-map-status>${result.canImport?`金额核对通过：${escapeHtml(result.quote.item_no)}，${result.quote.parts} 个零件，${Math.abs(result.quote.price_usd-result.quote.source_price_usd)>1e-9?`原表 USD ${result.quote.source_price_usd.toFixed(2)} → JAZ 样板公式 USD ${result.quote.price_usd.toFixed(2)}`:`USD ${result.quote.price_usd.toFixed(2)}`}。${result.quote.has_decoration_cost?(result.quote.decoration_total_operations==null?'喷油次数待补充，导出前填写。':`喷油总次数：${result.quote.decoration_total_operations}。`):''}请确认位置。`:escapeHtml(result.error||'请先确定来源位置')}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-outline" data-map-auto>自动确认位置</button><button class="btn btn-outline" data-map-recheck>重新校验</button>
        <button class="btn btn-primary" data-map-confirm ${result.canImport?'':'disabled'}>确认位置并导入</button>
        <button class="btn btn-outline" data-map-reselect>重新选文件</button></div>`;
    const confirm = panel.querySelector('[data-map-confirm]');
    const changed = () => { confirm.disabled = true; panel.querySelector('[data-map-status]').textContent = '位置已修改，请重新校验读取值。'; };
    panel.addEventListener('input', changed); panel.querySelector('[data-map-sheet]').addEventListener('change', changed);
    panel.querySelector('[data-map-recheck]').onclick = async () => {
      const updated = { addresses: {} };
      panel.querySelectorAll('[data-map-key]').forEach(input => {
        if (input.dataset.anchor==='1') updated[input.dataset.mapKey] = input.value.trim().toUpperCase();
        else if(input.value.trim()) updated.addresses[input.dataset.mapKey] = input.value.trim().toUpperCase();
      });
      panel.querySelectorAll('button').forEach(button=>{button.disabled=true;});
      try { await previewJazLocations(file, updated, panel.querySelector('[data-map-sheet]').value); }
      catch(e) { progress.querySelector('.spinner').style.display='none'; status.textContent='校验失败: '+e.message; panel.querySelector('[data-map-recheck]').disabled=false; }
    };
    panel.querySelector('[data-map-auto]').onclick = async () => {
      panel.querySelectorAll('button').forEach(button=>{button.disabled=true;});
      try { await previewJazLocations(file, {}, panel.querySelector('[data-map-sheet]').value); }
      catch(e) { progress.querySelector('.spinner').style.display='none'; status.textContent='识别失败: '+e.message; panel.querySelector('[data-map-auto]').disabled=false; }
    };
    confirm.onclick = () => { confirm.disabled = true; doImport(file, result); };
    panel.querySelector('[data-map-reselect]').onclick = () => { panel.remove(); progress.style.display='none'; document.getElementById('importDropZone').style.display=''; };
  }

  // ─── Event Listeners ──────────────────────────────────────────────────────
  function setupEventListeners() {
    // New product button
    document.getElementById('btnNew').addEventListener('click', openNewProductModal);

    // Import button
    document.getElementById('btnImport').addEventListener('click', openImportModal);

    // File input change
    document.getElementById('fileInput').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) doImport(file);
      e.target.value = '';
    });

    // Import modal cancel
    document.getElementById('importCancel').addEventListener('click', () => {
      jazPreviewSequence++;
      document.getElementById('jazImportMapping')?.remove();
      document.getElementById('importModal').style.display = 'none';
    });

    // New product modal
    document.getElementById('npCancel').addEventListener('click', () => {
      document.getElementById('newProductModal').style.display = 'none';
    });
    document.getElementById('newProductModal').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) e.currentTarget.style.display = 'none';
    });
    document.getElementById('npConfirm').addEventListener('click', async () => {
      const itemNo = document.getElementById('npItemNo').value.trim();
      if (!itemNo) return showToast('产品编号不能为空', 'error');
      try {
        const p = await api.createProduct({
          item_no: itemNo,
          item_desc: document.getElementById('npItemDesc').value.trim() || null,
          vendor: document.getElementById('npVendor').value.trim() || null,
          client: document.getElementById('npClient').value || null,
          ...(isJazClient(document.getElementById('npClient').value) ? { format_type: 'jaz' } : {}),
        });
        document.getElementById('newProductModal').style.display = 'none';
        const selectedClient = document.getElementById('npClient').value;
        if (isJazClient(selectedClient)) currentClient = 'JAZ';
        await loadProducts();
        if (p.versionId) await selectVersion(p.id, p.versionId);
        else toggleProduct(p.id);
        showToast('产品创建成功', 'success');
      } catch (e) { showToast('创建失败: ' + e.message, 'error'); }
    });

    // Search
    document.getElementById('searchInput').addEventListener('input', () => {
      renderSidebar(products);
    });

    // Header info toggle
    document.getElementById('headerInfoToggle').addEventListener('click', () => {
      const body = document.getElementById('headerInfoBody');
      const arrow = document.querySelector('#headerInfoToggle .header-info-arrow');
      const isOpen = body.style.display !== 'none';
      body.style.display = isOpen ? 'none' : '';
      arrow.classList.toggle('open', !isOpen);
    });

    // Top-level tab buttons
    document.querySelectorAll('.tab-top').forEach(btn => {
      btn.addEventListener('click', () => switchLevel(btn.dataset.level));
    });

    // Sub-tab buttons
    document.querySelectorAll('.tab-sub').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
  }

  // ─── New Product Modal ────────────────────────────────────────────────────
  function openNewProductModal() {
    const modal = document.getElementById('newProductModal');
    modal.style.display = 'flex';
    modal.querySelector('#npItemNo').value = '';
    modal.querySelector('#npItemDesc').value = '';
    modal.querySelector('#npVendor').value = '';
    // Auto-select current client
    const clientSel = modal.querySelector('#npClient');
    if (clientSel && currentClient) clientSel.value = currentClient;
    modal.querySelector('#npItemNo').focus();
  }

  return { init, loadProducts, selectVersion, refresh, switchLevel, switchTab };
})();

document.addEventListener('DOMContentLoaded', () => app.init());
