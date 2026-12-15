'use strict';

// HKD materials, transport and labour use the agreed conversion. Reference
// material prices and hourly machine rates are already USD; tooling is separate.
const HKD_MATERIAL_BLOCKS = Object.freeze(['purchased', 'electronic', 'fabric', 'packaging']);
const HKD_SERVICE_BLOCKS = Object.freeze(['transport', 'labor']);
const materialUsd = hkd => hkd / 0.98 / 7.8;
function usesMaterialConversion(pricing, block) {
  return pricing.material_conversion === 'divide_098_78' && HKD_MATERIAL_BLOCKS.includes(block);
}
function usesCostConversion(pricing, block) {
  return usesMaterialConversion(pricing, block)
    || (pricing.service_conversion === 'divide_098_78' && HKD_SERVICE_BLOCKS.includes(block));
}
function costUsd(hkd, pricing, block) {
  return usesCostConversion(pricing, block) || (block === 'decoration' && pricing.decoration_conversion === 'divide_098_78')
    ? materialUsd(hkd) : hkd / (pricing.fx_hkd_per_usd || 1);
}
module.exports = { HKD_MATERIAL_BLOCKS, materialUsd, usesMaterialConversion, usesCostConversion, costUsd };
