'use strict';

const { materialUsd } = require('./jaz-currency');
const basis = require('../templates/JAZ-PCE-material-basis-2024.json');
function normalized(value) {
  return String(value ?? '').normalize('NFKC').toUpperCase().replace(/[–—−]/g, '-').replace(/\s/g, '').replace(/腊/g, '蜡');
}
function findJazMaterialBasis(material) {
  const key = normalized(material);
  const rate = basis.material_rates.find(row => normalized(row.key) === key || row.aliases.some(alias => normalized(alias) === key));
  return rate ? { ...rate } : null;
}
function materialRate(row, fx, convertHkd = false) {
  const common = findJazMaterialBasis(row.material);
  if (common) return { usd_per_kg: common.price_usd_per_kg, source: 'common_basis', key: common.key };
  if (!['source', 'common_basis'].includes(row.material_price_source) && typeof row.material_usd_per_kg === 'number') {
    return { usd_per_kg: row.material_usd_per_kg, source: 'manual', key: null };
  }
  return { usd_per_kg: typeof row.material_hkd_per_g === 'number' ? (convertHkd ? materialUsd(row.material_hkd_per_g * 1000) : row.material_hkd_per_g * 1000 / fx) : null, source: 'source', key: null };
}
function applyJazMaterialBasis(model) {
  model.pricing.material_price_basis = 'jaz_common_2024_c';
  const fx = model.pricing.fx_hkd_per_usd || 1;
  for (const row of model.blocks.plastic) {
    const rate = materialRate(row, fx, model.pricing.material_conversion === 'divide_098_78');
    row.material_usd_per_kg = rate.usd_per_kg;
    row.material_price_source = rate.source;
    row.material_basis_key = rate.key;
  }
  return model;
}
module.exports = { findJazMaterialBasis, materialRate, applyJazMaterialBasis };
