'use strict';

function normalized(description) {
  return String(description || '').normalize('NFKC').trim().toLowerCase();
}

function isProductionFixture(description) {
  return /^(?:生[产產][夹夾]具|production[-_]*fixtures?)/.test(normalized(description).replace(/\s+/g, ''));
}

function isAssemblyPackagingLabor(description) {
  return /装工|裝工|装配|裝配|拆查[货貨]|inspection|\bassembly\b|\bpack(?:aging|out)?\b/.test(normalized(description));
}

module.exports = { isProductionFixture, isAssemblyPackagingLabor };
