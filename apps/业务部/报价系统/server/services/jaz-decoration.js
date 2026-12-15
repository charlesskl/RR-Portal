'use strict';

const OPERATION_KEYS = ['clamp', 'print', 'wipe', 'edge', 'spray'];
function decorationUsd(totalHkd) { return totalHkd / 0.98 / 7.8; }
const LABELS = { '夹': 'clamp', '印': 'print', '抹油': 'wipe', '搽油': 'wipe', '边': 'edge', '散枪': 'spray' };
function cached(cell) {
  const value = cell.value;
  if (value && typeof value === 'object') return value.result ?? value.text;
  return value;
}
function decorationOperationCount(operations) {
  if (!operations || !OPERATION_KEYS.every(key => Number.isSafeInteger(operations[key]) && operations[key] >= 0)) return null;
  const total = OPERATION_KEYS.reduce((sum, key) => sum + operations[key], 0);
  return Number.isSafeInteger(total) ? total : null;
}
function readDecorationOperations(sheet, itemNo, decorationRows = []) {
  const matches = [];
  for (let row = 1; row <= Math.min(sheet.rowCount, 300); row++) {
    const columns = {};
    for (let col = 1; col <= Math.min(sheet.columnCount, 40); col++) {
      const cell = sheet.getCell(row, col);
      if (cell.isMerged && cell.master.address !== cell.address) continue;
      const key = LABELS[String(cached(cell) ?? '').replace(/\s/g, '')];
      if (key) columns[key] = col;
    }
    if (!OPERATION_KEYS.every(key => columns[key])) continue;
    for (let dataRow = row + 1; dataRow <= Math.min(row + 4, sheet.rowCount); dataRow++) {
      const first = Math.min(...Object.values(columns));
      const identityMatches = Array.from({ length: first - 1 }, (_, i) => sheet.getCell(dataRow, i + 1))
        .some(cell => String(cached(cell) ?? '').trim() === itemNo);
      // Some reused workbooks retain an old item label in the spray sideband.
      // Accept it only if every nonzero decoration cost directly references
      // this exact quote cell and their sum reconciles to its cached amount.
      let quoteColumn = null;
      for (let col = Math.max(...Object.values(columns)) + 1; col <= Math.min(sheet.columnCount, 40); col++) {
        if (/^报价[（(]HKD[）)]$/i.test(String(cached(sheet.getCell(row, col)) ?? '').replace(/\s/g, ''))) { quoteColumn = col; break; }
      }
      const quote = quoteColumn ? sheet.getCell(dataRow, quoteColumn) : null;
      const pricedRows = decorationRows.filter(part => part.quantity * part.unit_price_hkd !== 0);
      const costCells = pricedRows.map(part => part.source?.cells?.amount_hkd)
        .filter(Boolean).map(address => sheet.getCell(address)).filter(cell => typeof cached(cell) === 'number' && cached(cell) !== 0);
      const linkedByCosts = quote && typeof cached(quote) === 'number' && costCells.length > 0 && costCells.length === pricedRows.length
        && costCells.every(cell => new RegExp(`(?<![A-Z0-9_!])${quote.address}(?![A-Z0-9_])`, 'i').test(String(cell.formula || '').replace(/\$/g, '')))
        && Math.abs(costCells.reduce((sum, cell) => sum + cached(cell), 0) - cached(quote)) <= 1e-7 * Math.max(1, Math.abs(cached(quote)));
      if (!identityMatches && !linkedByCosts) continue;
      const operations = { source: { sheet: sheet.name, cells: {}, matched_by: identityMatches ? 'item_no' : 'cost_formulas' } };
      if (linkedByCosts) operations.source.quote_cell = quote.address;
      for (const key of OPERATION_KEYS) {
        const cell = sheet.getCell(dataRow, columns[key]), value = cached(cell);
        if (cell.formula && value == null) throw Object.assign(new Error(`JAZ: ${cell.address} 喷油次数缺少公式缓存`), { status: 400 });
        const count = value == null || value === '' ? 0 : (typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value);
        if (!Number.isSafeInteger(count) || count < 0) throw Object.assign(new Error(`JAZ: ${cell.address} 喷油次数必须为非负整数`), { status: 400 });
        operations[key] = count;
        operations.source.cells[key] = cell.address;
      }
      const totalLabel = sheet.getCell(dataRow + 1, first - 1);
      if (String(cached(totalLabel) ?? '').replace(/\s/g, '') === '总次数') {
        const total = sheet.getCell(dataRow + 1, first), value = cached(total);
        if (total.formula && value == null) throw Object.assign(new Error(`JAZ: ${total.address} 喷油总次数缺少公式缓存`), { status: 400 });
        if (value != null && value !== '' && Number(value) !== decorationOperationCount(operations)) throw Object.assign(new Error(`JAZ: ${total.address} 喷油总次数与各工序合计不一致`), { status: 400 });
        if (value != null && value !== '') operations.source.total_cell = total.address;
      }
      matches.push(operations);
    }
  }
  if (matches.length > 1) throw Object.assign(new Error('JAZ: 找到多个相同货号的喷油次数表，请确认来源'), { status: 400 });
  return matches[0] || null;
}
module.exports = { OPERATION_KEYS, decorationOperationCount, readDecorationOperations, decorationUsd };
