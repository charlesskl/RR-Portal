const ExcelJS = require('exceljs');
function fixture({ duplicate = false, missingCache = false, incorrectTotal = false } = {}) {
  const workbook = new ExcelJS.Workbook();
  const old = workbook.addWorksheet('车缝报价明细-V2', { state: 'hidden' });
  old.getCell('A1').value = 'Historical sheet is not an import instruction';
  function add(name) {
    const ws = workbook.addWorksheet(name);
    for (const [cell, value] of Object.entries({ A12: '模号', B12: '名称', C12: '料型', D12: '料重(G)', F12: '料价(G)', C61: 'TOTAL(HK$)', C62: '附加税', C75: '模费分摊', C76: '报客价', A13: 'S01', B13: 'Synthetic part', C13: 'Label intentionally differs', D13: 10, E13: 12, G13: '10A', P13: 26, H13: 2, I13: 1, J13: 100, K13: 5, L13: 2.4, C9: 0.8, D40: 2.4, D41: 0, D42: 4, D61: 9.4, D62: 0.5, D65: 1, D66: 2, D68: 1.2, D72: 0.9, D75: 0.1, D76: incorrectTotal ? 99 : 2.0644444444444443, L38: 2.4 })) ws.getCell(cell).value = value;
    ws.getCell('F13').value = { formula: 'J4', ...(missingCache ? {} : { result: 0.2 }) };
    ws.getCell('K38').value = { formula: 'SUM(K13:K37)*0.8', result: 4 };
    ws.getCell('D70').value = { formula: '(3-1)*1.1', result: 2.2 };
    ws.getCell('D74').value = { formula: 'D73/10', result: 1.9644444444444444 };
    for (let row = 43; row <= 60; row++) {
      ws.getCell(`A${row}`).value = `Synthetic fee ${row}`;
      ws.getCell(`C${row}`).value = 1;
      ws.getCell(`D${row}`).value = row === 43 ? 3 : 0;
    }
    ws.getCell('A48').value = 'Polybag'; ws.getCell('C48').value = 0;
    // A positive allowance with no physical bags must retain cost, not count 0.
    ws.getCell('D48').value = 0.4;
    ws.getCell('D43').value = 2.6;
    ws.getCell('A49').value = 'LED';
    ws.getCell('A56').value = 'Unpriced cord'; ws.getCell('D56').value = null;
    ws.getCell('C65').value = 'Freight'; ws.getCell('C66').value = 'Lifting';
    return ws;
  }
  add('SYNTHETIC-CASE');
  if (duplicate) add('SECOND-CASE');
  return workbook;
}

module.exports = { fixture };
