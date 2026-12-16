'use strict';

// Packaging descriptions use the whole name area; quantities and prices remain
// in their existing columns. Never merge a populated non-description cell.
function checkPackagingArea(sheet) {
  for (let row = 82; row <= 90; row++) {
    for (let col = 2; col <= 11; col++) {
      const cell = sheet.getCell(row, col);
      if (cell.master.address !== 'A' + row && cell.value != null) {
        throw Object.assign(new Error('JAZ包装名称区包含额外数据，无法整理单元格'), { status: 400 });
      }
    }
  }
}
function formatJazPackaging(sheet) {
  checkPackagingArea(sheet);
  const names = [];
  for (const range of [...sheet.model.merges]) {
    if (/^A(8[2-9]|90):[A-K]\1$/.test(range)) names.push(range);
  }
  for (const range of names) sheet.unMergeCells(range);
  for (let row = 82; row <= 90; row++) {
    const cell = sheet.getCell(row, 1);
    const value = cell.value;
    sheet.mergeCells(`A${row}:K${row}`);
    if (value != null) cell.value = String(value).replace(/\s*[\r\n]+\s*/g, ' / ');
    cell.style = { ...cell.style, alignment: { ...cell.alignment, wrapText: false, shrinkToFit: false, vertical: 'middle', horizontal: 'left', indent: 1 } };
    sheet.getRow(row).height = 20;
  }
  const inner = { style: 'thin', color: { argb: 'FFB8C4D0' } };
  const frame = { style: 'thin', color: { argb: 'FF64748B' } };
  for (let row = 81; row <= 91; row++) for (let col = 1; col <= 17; col++) {
    const cell = sheet.getCell(row, col);
    const border = { top: row === 81 ? frame : inner, bottom: row === 91 ? frame : inner };
    if (col === 1) border.left = frame;
    if (col === 17) border.right = frame;
    if (row < 91) {
      if ([12, 13, 14, 17].includes(col)) border.left = inner;
      if ([11, 12, 13, 16].includes(col)) border.right = inner;
    }
    cell.style = { ...cell.style, border, alignment: { ...cell.alignment, vertical: 'middle' } };
  }
}

module.exports = { checkPackagingArea, formatJazPackaging };
