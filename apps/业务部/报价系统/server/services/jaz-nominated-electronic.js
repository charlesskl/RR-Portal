'use strict';

const nominatedElectronic = require('../../client/js/jaz-electronic');
function fail(message) { return Object.assign(new Error(`JAZ: ${message}`), { status: 400 }); }
function escaped(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function captureNominatedPrice(row, { amountFormula, quantityCell, rmbRateCell, rmbPerHkd, usdFormula = '' }) {
  if (!nominatedElectronic(row)) return;
  const clean = value => String(value || '').replace(/[\s$]/g, '').replace(/^=/, '');
  const n = '(\\d+(?:\\.\\d+)?)', q = escaped(quantityCell), rate = escaped(rmbRateCell);
  const source = clean(amountFormula);
  const match = source.match(new RegExp(`^${n}/${rate}\\*${q}$`, 'i'))
    || source.match(new RegExp(`^${n}\\*${q}/${rate}$`, 'i'));
  if (!match) throw fail('客指定供应商的原始人民币单价无法确认，请核对电子行单价公式');
  const unit = Number(match[1]);
  if (!(rmbPerHkd > 0) || Math.abs(unit / rmbPerHkd * row.quantity - row.unit_price_hkd * row.quantity) > 1e-7 * Math.max(1, row.unit_price_hkd * row.quantity)) throw fail('客指定供应商原始单价与电子行金额不一致');
  // The confirmed customer rule is RMB / 7; an explicit per-row USD formula
  // takes precedence, so other items need not share this example's rate.
  let fx = 7;
  if (usdFormula) {
    const usd = clean(usdFormula).match(new RegExp(`^${n}\\*${q}/${n}$`, 'i'));
    if (!usd || Number(usd[1]) !== unit || !(Number(usd[2]) > 0)) throw fail('客指定供应商人民币兑美元公式无法确认');
    fx = Number(usd[2]);
  }
  row.source.nominated_unit_rmb = unit;
  row.source.nominated_fx_rmb_per_usd = fx;
  row.source.nominated_price_formula = amountFormula;
}
function applyNominatedElectronics(model) {
  for (const row of model.blocks.electronic) {
    if (!nominatedElectronic(row)) {
      if (Object.hasOwn(row, 'nominated_unit_rmb') || Object.hasOwn(row, 'nominated_fx_rmb_per_usd')) {
        throw fail('电子件名称已变更，请刷新后确认港币单价，不能沿用客指定供应商人民币价格');
      }
      continue;
    }
    if (!Object.hasOwn(row, 'nominated_unit_rmb')) row.nominated_unit_rmb = row.source?.nominated_unit_rmb ?? null;
    if (!Object.hasOwn(row, 'nominated_fx_rmb_per_usd')) row.nominated_fx_rmb_per_usd = row.source?.nominated_fx_rmb_per_usd ?? 7;
    model.pricing.nominated_electronic_basis = 'original_rmb';
  }
  return model;
}
module.exports = { nominatedElectronic, captureNominatedPrice, applyNominatedElectronics };
