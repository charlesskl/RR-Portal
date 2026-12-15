/* API client — all calls go through this module */
const api = (() => {
  // 从当前 URL 派生 BASE，这样 app 在 nginx 子路径（/baojia/）和根路径都能跑。
  // location.pathname 是当前页面目录；去掉最后一段 file/slash 得到 '/baojia'。
  const BASE = location.pathname.replace(/\/[^/]*$/, '');

  async function request(method, path, body) {
    const opts = {
      method,
      headers: {},
    };
    if (body instanceof FormData) {
      opts.body = body;
    } else if (body) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(BASE + path, opts);
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    // Export endpoint returns a file blob
    if (path.startsWith('/api/export')) return res.blob();
    return res.json();
  }

  return {
    // Products
    getProducts: () => request('GET', '/api/products'),
    createProduct: (data) => request('POST', '/api/products', data),
    getProduct: (id) => request('GET', `/api/products/${id}`),
    updateProduct: (id, data) => request('PUT', `/api/products/${id}`, data),
    deleteProduct: (id) => request('DELETE', `/api/products/${id}`),

    // Versions
    getVersion: (id) => request('GET', `/api/versions/${id}`),
    updateVersion: (id, data) => request('PUT', `/api/versions/${id}`, data),
    deleteVersion: (id) => request('DELETE', `/api/versions/${id}`),
    duplicateVersion: (id) => request('POST', `/api/versions/${id}/duplicate`),

    // Params
    getParams: (versionId) => request('GET', `/api/versions/${versionId}/params`),
    updateParams: (versionId, data) => request('PUT', `/api/versions/${versionId}/params`, data),
    updateMaterialPrices: (versionId, data) => request('PUT', `/api/versions/${versionId}/material-prices`, data),
    updateMachinePrices: (versionId, data) => request('PUT', `/api/versions/${versionId}/machine-prices`, data),

    // Section CRUD
    getSectionItems: (versionId, section) =>
      request('GET', `/api/versions/${versionId}/sections/${section}`),
    addSectionItem: (versionId, section, data) =>
      request('POST', `/api/versions/${versionId}/sections/${section}`, data),
    updateSectionItem: (versionId, section, itemId, data) =>
      request('PUT', `/api/versions/${versionId}/sections/${section}/${itemId}`, data),
    deleteSectionItem: (versionId, section, itemId) =>
      request('DELETE', `/api/versions/${versionId}/sections/${section}/${itemId}`),

    // Import
    importFile: (formData) => request('POST', '/api/import', formData),
    previewJazFile: (formData) => request('POST', '/api/import/jaz-preview', formData),
    saveJaz: (id, model) => request('PUT', `/api/versions/${id}/jaz`, { jaz_json: model }),

    // Export
    exportExcel: async (versionId) => {
      const blob = await request('GET', `/api/export/${versionId}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `VendorQuotation_${versionId}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    },

    // Sewing merge
    getMergeGroups: (versionId) => request('GET', `/api/versions/${versionId}/merge-sewing`),
    mergeSewing: (versionId, product_names, group_name) =>
      request('POST', `/api/versions/${versionId}/merge-sewing`, { product_names, group_name }),
    unmergeSewing: (versionId, merge_group) =>
      request('DELETE', `/api/versions/${versionId}/merge-sewing`, { merge_group }),

    // Calculate
    calculate: (versionId) => request('GET', `/api/versions/${versionId}/calculate`),
  };
})();
