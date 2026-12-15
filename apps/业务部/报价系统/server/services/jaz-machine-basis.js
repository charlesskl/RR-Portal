'use strict';

const basis = require('../templates/JAZ-PCE-machine-basis-2024.json');

// Common USD hourly rates. Detail mode retains source machine costs; the
// agreed PCE-template mode uses these rates in its hourly machine formula.
function findJazMachineBasis(machineType) {
  const normalized = String(machineType ?? '').toUpperCase().replace(/（/g, '(').replace(/）/g, ')').replace(/\s+/g, '');
  const match = normalized.match(/^(\d+(?:\.\d+)?A)(?:\((\d+(?:\.\d+)?)T\))?$/);
  if (!match) return null;
  const row = basis.machine_rates.find(entry => entry.key === match[1]);
  if (!row) return null;
  const tonnage = row.label.match(/\((\d+(?:\.\d+)?)T\)/)?.[1];
  if (match[2] && match[2] !== tonnage) return null;
  return { ...row };
}

module.exports = { findJazMachineBasis };
