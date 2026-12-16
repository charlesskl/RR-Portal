'use strict';

// Keep the editor's currency selection and the importer/calculator in sync.
function isJazNominatedElectronic(row) {
  const name = String(row.description || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  return /(?<![非不])客[户戶]?指定供[应應货貨]商|\bcustomer[-\s]*nominated\s+supplier\b/i.test(name);
}

if (typeof module !== 'undefined') module.exports = isJazNominatedElectronic;
