'use strict';

const { bilingualText, englishText } = require('./jaz-translation');
const { electronicDisplayRows, fabricMetadata, laborTemplateRow } = require('./jaz-template-format');
const { isProductionFixture } = require('./jaz-labor');
const { formatJazPackaging } = require('./jaz-packaging-format');

function columnNumber(letters) { return [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0); }
function writeText(sheet, address, value) {
  const cell = sheet.getCell(address);
  if (cell.value === value || value == null) return;
  cell.value = String(value);
  cell.alignment = { ...cell.alignment, wrapText: true, vertical: 'middle' };
  let width = sheet.getColumn(cell.col).width || 8.43;
  let otherHeight = 0;
  for (const merge of sheet.model.merges || []) {
    const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(merge);
    if (!m || columnNumber(m[1]) !== cell.col || Number(m[2]) !== cell.row) continue;
    width = 0;
    for (let col = cell.col; col <= columnNumber(m[3]); col++) width += sheet.getColumn(col).width || 8.43;
    for (let row = cell.row + 1; row <= Number(m[4]); row++) otherHeight += sheet.getRow(row).height || 15;
    break;
  }
  const fontSize = cell.font?.size || 10;
  const capacity = Math.max(5, width * 10 / fontSize - 2);
  const lines = String(value).split('\n').reduce((sum, line) => {
    const length = [...line].reduce((n, c) => n + (/\p{Script=Han}/u.test(c) ? 2 : 1), 0);
    return sum + Math.max(1, Math.ceil(length / capacity));
  }, 0);
  const row = sheet.getRow(cell.row);
  row.height = Math.max(row.height || 15, Math.ceil(lines * fontSize * 1.3 + 5 - otherHeight));
}

function applyJazBilingual(workbook, model, calculated, toolPlan) {
  const cache = model.translations || {};
  const both = value => bilingualText(value, cache);
  const pce = workbook.getWorksheet('PCE'), vqf = workbook.getWorksheet('VQF(CN)'), tools = workbook.getWorksheet('tool plan');
  for (const [block, start] of [['plastic', 10], ['purchased', 51], ['electronic', 61], ['fabric', 71], ['packaging', 82]]) {
    const rows = block === 'electronic' ? electronicDisplayRows(calculated.blocks[block].rows) : calculated.blocks[block].rows;
    rows.forEach((item, index) => {
      const row = item.export_row || start + index;
      const description = item.source_items ? item.source_items.map(part => both(part.description)).join('\n') : both(item.description);
      if (block === 'fabric' && row === 77) {
        writeText(pce, 'C77', fabricMetadata({ ...item, description, fabric_type: both(item.fabric_type), color: both(item.color) }));
      } else writeText(pce, block === 'plastic' ? `B${row}` : block === 'electronic' && row === 63 ? 'C63' : `A${row}`, description);
      if (block === 'plastic') {
        writeText(pce, `K${row}`, both(item.material)); writeText(pce, `E${row}`, both(item.method || 'INJ'));
      } else if (block === 'fabric' && row !== 77) {
        writeText(pce, `E${row}`, both(item.fabric_type)); writeText(pce, `I${row}`, both(item.color));
      } else if (block !== 'fabric') writeText(pce, `L${row}`, both(item.material || item.method));
    });
  }
  formatJazPackaging(pce);
  const otherLabor = calculated.blocks.labor.rows.filter(row => !row.derived && !row.excluded_from_quote && !isProductionFixture(row.description) && laborTemplateRow(row.description) === 118);
  if (otherLabor.length) writeText(pce, 'C118', otherLabor.map(item => both(item.description)).join('\n'));
  for (const [field, pceCell, vqCell] of [['product_description', 'C5', 'B7'], ['product_type', 'G5', 'B13'], ['packaging_method', 'G7', 'B20'], ['main_materials', null, 'B17']]) {
    const value = model.header[field];
    if (!value) continue;
    if (pceCell) writeText(pce, pceCell, both(value));
    writeText(vqf, vqCell, both(value));
  }
  writeText(tools, 'E2', both(model.header.product_description));
  toolPlan.forEach((item, index) => {
    const chinese = item.description_cn || (/\p{Script=Han}/u.test(item.description || '') ? item.description : null);
    const english = englishText(item.description, cache) || item.description;
    writeText(tools, `C${index + 5}`, english);
    if (chinese) writeText(tools, `D${index + 5}`, chinese);
  });
}

module.exports = { applyJazBilingual };
