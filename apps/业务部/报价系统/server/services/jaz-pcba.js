'use strict';

function sourcePcba(row) {
  return row.pricing_group === 'special' && typeof row.source?.cells?.marked_amount_hkd === 'string';
}
// The parser keeps unmarked costs for source reconciliation. Customer pricing
// uses the actual electronic-summary amount, with an editable, explicit field.
function applyPcbaSummary(model) {
  for (const row of model.blocks.electronic) {
    if (!sourcePcba(row)) continue;
    // Only old rows lack this key. A cleared input must not bring back an old price.
    if (!Object.hasOwn(row, 'pcba_summary_hkd')) {
      const captured = row.source.marked_amount_hkd;
      row.pcba_summary_hkd = captured != null ? captured : row.unit_price_hkd * model.pricing.electronic_multiplier;
    }
    if (typeof row.pcba_summary_hkd !== 'number' || !Number.isFinite(row.pcba_summary_hkd) || row.pcba_summary_hkd < 0) {
      throw Object.assign(new Error('JAZ: 请填写有效的 PCBA 电子汇总金额，零金额请填 0'), { status: 400 });
    }
    if (row.quantity !== 1) throw Object.assign(new Error('JAZ: PCBA 汇总金额的用量必须为 1'), { status: 400 });
    row.description = 'PCBA（含IC）';
    model.pricing.pcba_cost_basis = 'marked_summary';
  }
  return model;
}

module.exports = { sourcePcba, applyPcbaSummary };
