'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { isAssemblyPackagingLabor } = require('./jaz-labor');
// JSZip is an installed dependency of the existing ExcelJS writer.
const JSZip = require(require.resolve('jszip', { paths: [path.dirname(require.resolve('exceljs'))] }));

function laborTemplateRow(description) {
  const text = String(description || '').toLowerCase();
  if (/ic.*bond|邦定/.test(text)) return 110;
  if (/electronic.*assembly|电子.*装/.test(text)) return 109;
  if (/electronics|电子/.test(text)) return 108;
  if (isAssemblyPackagingLabor(description)) return 117;
  if (/sewing|车缝/.test(text)) return 113;
  if (/die.?cut|裁/.test(text)) return 112;
  if (/stuffing|充棉/.test(text)) return 114;
  if (/hand.?finish|手工/.test(text)) return 115;
  if (/^(water|水)$/.test(text.trim())) return 116;
  if (/pack|包装/.test(text)) return 117;
  if (/setup|additional operator|调机/.test(text)) return 105;
  if (/decoration|paint|喷油|印刷/.test(text)) return 106;
  return 118;
}

// The supplied template's last fabric row is a free-form, merged "other" row.
// Keep its original merges; show its quantity/attributes in that merged area.
function fabricMetadata(item) {
  return [item.description, `Usage: ${item.quantity}`, item.width && `Width: ${item.width}`, item.fabric_type && `Type: ${item.fabric_type}`,
    item.color && `Color: ${item.color}`, item.moq != null && `MOQ: ${item.moq}`].filter(Boolean).join('; ');
}

function electronicDisplayRows(rows) {
  const display = rows.slice(0, 2).map((item, index) => ({ ...item, export_row: 61 + index }));
  const other = rows.slice(2);
  for (const group of ['main', 'special']) {
    const items = other.filter(row => row.pricing_group === group);
    if (!items.length) continue;
    display.push({ description: items.map(item => item.description).join(' / '), export_row: group === 'main' ? 63 : 64,
      quantity: 1, pricing_group: group, unit_price_hkd: items.reduce((sum, item) => sum + item.amount_hkd, 0),
      amount_usd: items.reduce((sum, item) => sum + item.amount_usd, 0), source_items: items });
  }
  return display;
}

async function preserveTemplateNormalFont(buffer, templatePath) {
  const templateZip = await JSZip.loadAsync(await fs.readFile(templatePath));
  const original = await templateZip.file('xl/styles.xml').async('string');
  const font = original.match(/<fonts\b[^>]*>\s*(<font\b[^>]*>[\s\S]*?<\/font>)/)?.[1];
  if (!font) throw new Error('JAZ模板缺少默认字体定义');
  const zip = await JSZip.loadAsync(buffer);
  const styles = await zip.file('xl/styles.xml').async('string');
  if (!/<fonts\b[^>]*>\s*<font\b/.test(styles)) throw new Error('JAZ导出缺少默认字体定义');
  zip.file('xl/styles.xml', styles.replace(/(<fonts\b[^>]*>\s*)<font\b[^>]*>[\s\S]*?<\/font>/, (_, start) => start + font));
  const workbookXml = await zip.file('xl/workbook.xml').async('string');
  zip.file('xl/workbook.xml', workbookXml.replace(/<calcPr\b([^>]*?)\/>/, (_, attributes) => {
    const retained = attributes.replace(/\s(?:calcMode|iterate|iterateCount|iterateDelta)="[^"]*"/g, '');
    return `<calcPr${retained} calcMode="autoNoTable" iterate="1" iterateCount="100" iterateDelta="0.001"/>`;
  }));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

module.exports = { laborTemplateRow, fabricMetadata, electronicDisplayRows, preserveTemplateNormalFont };
