import * as XLSX from 'xlsx-js-style'
import JSZip from 'jszip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { PO_ENTITY_META, type PoEntity } from './poNumber'
import { roundPurchaseContractAmount } from './purchaseAmount'
export { roundPurchaseContractAmount } from './purchaseAmount'

const companySheets: [PoEntity, string][] = [
  ['HD_INDUSTRY', '华登实业'], ['HD_GLOBAL', '华登全球'], ['HSY', '华胜益'],
]

/** 数量沿用单位精度，按原金额反算单价，避免数量舍入改变金额。 */
export function setPurchaseContractLineAmounts(ws: XLSX.WorkSheet, row: number, quantity: number, amount: number, quantityDigits: number, unit?: string) {
  const exportQuantity = Number(quantity.toFixed(quantityDigits))
  const exportAmount = roundPurchaseContractAmount(amount)
  const price = exportQuantity !== 0 ? exportAmount / exportQuantity : 0
  const isKilogram = ['KGM', 'KG', '千克', '公斤'].includes(String(unit || '').trim().toUpperCase())
  ws[`D${row}`] = { ...ws[`D${row}`], t: 'n', v: exportQuantity, z: isKilogram ? '0.00' : `0.${'#'.repeat(quantityDigits)}` }
  // 数量舍入为零时无法反算单价；留空单价并保留原金额，不产生除零或错误的零金额。
  ws[`F${row}`] = exportQuantity === 0 && exportAmount !== 0
    ? { ...ws[`F${row}`], t: 's', v: '', f: undefined }
    : { ...ws[`F${row}`], t: 'n', v: price, z: '0.0000' } // 仅显示四位，计算保留完整单价。
  ws[`G${row}`] = {
    ...ws[`G${row}`], t: 'n', v: exportAmount,
    f: exportQuantity === 0 && exportAmount !== 0 ? undefined : `ROUND(D${row}*F${row},2)`, z: '0.00',
  }
}

/** 公司抬头 22 号、购销合同标题 18 号，其余 12 号；全部加粗。合并前逐单应用。 */
export function formatPurchaseContractFonts(ws: XLSX.WorkSheet) {
  for (const [address, cell] of Object.entries(ws)) {
    if (address.startsWith('!')) continue
    const size = address === 'A1' ? 22 : address === 'A4' ? 18 : 12
    cell.s = { ...cell.s, font: { ...cell.s?.font, sz: size, bold: true } }
  }
}

// XLSX 中使用 WPS 内置「人民币大写」保存的格式码。
// 写入界面中的中文格式码会让 WPS 显示字面量“/通用格式”。
const UPPERCASE_AMOUNT_FORMAT = '[DBNum2][$RMB]General;[Red][DBNum2][$RMB]General'

/** 合计和大写按采购合同样表定位，大写随本合同合计重算。 */
export function formatPurchaseContractTotals(ws: XLSX.WorkSheet, sumRow: number) {
  const upperRow = sumRow + 1
  const totalAddress = XLSX.utils.encode_cell({ r: sumRow, c: 6 })
  const uppercase = ws[XLSX.utils.encode_cell({ r: upperRow, c: 6 })]
  let text = String(uppercase?.v || '')
  const total = ws[totalAddress]
  if (total?.t === 'n' && uppercase) {
    // WPS 只到角时会补“整”，负数另有符号，计算合并单元格的行高时一并预留。
    if (text.endsWith('角')) text += '整'
    if (total.v < 0 && !text.startsWith('负')) text = '负' + text
    uppercase.t = 'n'
    uppercase.v = total.v
    uppercase.f = totalAddress
    uppercase.z = UPPERCASE_AMOUNT_FORMAT
    uppercase.s = { ...uppercase.s, numFmt: UPPERCASE_AMOUNT_FORMAT }
    delete uppercase.w
  }
  ws['!merges'] ||= []
  ws['!merges'].push(
    { s: { r: sumRow, c: 4 }, e: { r: sumRow, c: 5 } },
    { s: { r: sumRow, c: 6 }, e: { r: sumRow, c: 7 } },
    { s: { r: upperRow, c: 6 }, e: { r: upperRow, c: 7 } },
  )
  for (const [row, column] of [[sumRow, 4], [sumRow, 6], [upperRow, 4], [upperRow, 5], [upperRow, 6]]) {
    const cell = ws[XLSX.utils.encode_cell({ r: row, c: column })]
    if (!cell) continue
    cell.s = { ...cell.s, alignment: {
      ...cell.s?.alignment, horizontal: row === upperRow && column === 6 ? 'left' : 'center',
      vertical: 'center', wrapText: true,
    } }
  }
  // Merged cells do not reliably auto-fit in Excel/WPS; reserve enough height for
  // long Chinese amounts without widening the item table or auxiliary columns.
  const textWidth = Array.from(text).reduce((width, char) => width + (char.charCodeAt(0) > 255 ? 2 : 1), 0)
  const width = (ws['!cols']?.[6]?.wch || 13) + (ws['!cols']?.[7]?.wch || 18) - 2
  ws['!rows'] ||= []
  ws['!rows'][sumRow] = { ...ws['!rows'][sumRow], hpt: Math.max(ws['!rows'][sumRow]?.hpt || 0, 24) }
  ws['!rows'][upperRow] = { ...ws['!rows'][upperRow], hpt: Math.max(24, Math.ceil(textWidth / width) * 18 + 6) }
}

interface HsyContractLine {
  code: string
  matName: string
  nameEn?: string
  materialCode?: string
  spec: string
  unit: string
  totalShipQty: number
  totalPurchaseQty: number
  totalAmount: number
}

/** 华胜益购销合同。行号按样表从 1 开始，明细超过预留区时整体下移合计和签章区。 */
export function buildHsyContractSheet(
  poNo: string, supplier: string, orderDate: Date | null, deliveryDate: string,
  lines: HsyContractLine[], unitLabel: (unit: string) => string, quantityDigits: (unit: string) => number,
) {
  const meta = PO_ENTITY_META.HSY
  const first = 13
  const blank = first + lines.length
  const sum = Math.max(19, blank + 1)
  const upper = sum + 1
  const seal = sum + 14
  const end = seal + 4
  const widths = [17, 17, 14.75, 14.75, 14.75, 14.75, 14.75, 14.75, 32, 16]
  // 合同正文仍占 A:H，黄色辅助列只覆盖表头和实际物料行。
  const ws = XLSX.utils.aoa_to_sheet(Array.from({ length: end }, () => Array(8).fill('')))
  ws['!cols'] = widths.map(width => ({ width }))
  const heights = [13.5, 13.5, 25.5, 18.75, 18.75, 13.5, 13.5, 22.5, 18, 18, 15.75, 29]
  const rows = ws['!rows'] = Array.from({ length: end }, (_, i) => ({ hpt: heights[i] ?? 14.25 }))
  const merges = ws['!merges'] = [
    'A3:H3', 'A4:H4', 'A5:H5', 'A6:H7', 'B9:E9', 'B10:E10', 'A11:H11',
    `E${sum}:F${sum}`, `G${upper}:H${upper}`,
    `B${seal}:E${seal}`, `G${seal}:H${seal}`, `B${seal + 1}:C${seal + 1}`,
    `G${seal + 1}:H${seal + 1}`, `B${end}:E${end}`, `G${end}:H${end}`,
  ].map(range => XLSX.utils.decode_range(range))
  const put = (address: string, value: string | number, formula?: string, format?: string) => {
    ws[address] = { t: typeof value === 'number' ? 'n' : 's', v: value, f: formula, z: format }
  }
  const date = orderDate
    ? Date.UTC(orderDate.getFullYear(), orderDate.getMonth(), orderDate.getDate()) / 86400000 + 25569
    : '   年 月 日  '
  const dateFormat = 'yyyy"年"m"月"d"日";@'
  put('A3', meta.name)
  put('A4', meta.addr)
  put('A5', meta.tel)
  put('A6', '购销合同')
  put('A9', '甲方（需方）：')
  put('B9', meta.name)
  put('G9', '合同编号：')
  put('H9', poNo)
  put('A10', '乙方（供方）：')
  put('B10', supplier)
  put('G10', '日期：')
  put('H10', date, undefined, 'yyyy/m/d')
  const headers = ['货 号', '货 品 名 称', '规格型号', '数量', '单位', '单 价 (RMB)', '金额', '备 注', '英文名称', '物料编码']
  XLSX.utils.sheet_add_aoa(ws, [headers], { origin: 'A12' })

  let cents = 0
  lines.forEach((line, i) => {
    const r = first + i
    const unit = unitLabel(line.unit)
    put('A' + r, line.code)
    put('B' + r, line.matName)
    put('C' + r, line.spec)
    put('E' + r, unit.trim() === '公斤' ? '千克' : unit)
    put('H' + r, '数量：' + Number(line.totalPurchaseQty.toFixed(2)) + 'pcs')
    put('I' + r, line.nameEn ?? '')
    put('J' + r, String(line.materialCode ?? ''), undefined, '@')
    setPurchaseContractLineAmounts(ws, r, line.totalShipQty, line.totalAmount, quantityDigits(line.unit), line.unit)
    // 按样表省略多余的末尾零，保留系统原有的计算精度。
    if (unit === '千克' || unit === '公斤') ws['D' + r].z = '0.0#'
    if (ws['F' + r].t === 'n') ws['F' + r].z = '0.0###'
    cents += Math.round(ws['G' + r].v * 100)
  })
  put('A' + blank, '以下空白！')
  put('B' + blank, '按工程签板生产！')
  put('E' + sum, '合计')
  put('G' + sum, cents / 100, `SUM(G${first}:G${sum - 1})`, '"￥"#,##0.00_);[Red]\\("￥"#,##0.00\\)')
  put('E' + upper, '大写')
  put('F' + upper, '人民币')
  put('G' + upper, cents / 100, 'G' + sum, UPPERCASE_AMOUNT_FORMAT)

  const clauses = [
    `1.乙方保证在 ${deliveryDate || '   年   月   日'}前交货到甲方指定地点；`,
    '2.单价已含 13 %增值税，月结  90  天；',
    '3、货物、部件质量及包装物符合国内、目的国的现行最新标准；承担货物的市场终端产品责任。',
    '',
    '注意事项：',
    '甲乙双方经过友好协商，就甲方项目中订购以上清单货物要求外，双方还有如下合同条款遵守：',
    '一.付款及结算条件:甲方在收到PT ROYAL REGENT INDONESIA货款后与供方结算货款;供方在出货后15天内开出 13 %的增值税发票',
    '二.包装条款：纸箱打托或更妥当方式；',
    '三.此单价含税及送货运费；',
    '四.甲、乙双方签字、盖章后生效。此合同传真件、或扫描档与正本具有相同法律效力；',
    '五.解决合同纠纷的方式：如有异议，应经双方协商同意；如有异议，同意由东莞市第三人民法院管辖。',
    '',
  ]
  clauses.forEach((text, i) => {
    const r = upper + 1 + i
    put('A' + r, text)
    if (text) merges.push(XLSX.utils.decode_range(`A${r}:H${r}`))
  })
  put('A' + seal, '甲方盖章：')
  put('B' + seal, meta.name, 'B9')
  put('F' + seal, '乙方盖章：')
  put('G' + seal, supplier, 'B10')
  for (const [label, field] of [['A', 'B'], ['F', 'G']]) {
    put(field + (seal + 1), '（盖章）')
    put(label + (seal + 2), '经办人：')
    put(field + (seal + 3), '（签字）')
    put(label + end, '日期：')
  }
  put('B' + end, date, 'H10', dateFormat)
  put('G' + end, date, 'B' + end, dateFormat)

  // 合并区域不会自动增高，按内容预留长规格、条款和供方签章的换行空间。
  const textWidth = (s: string) => Array.from(s).reduce((w, c) => w + (c.charCodeAt(0) > 255 ? 2 : 1), 0)
  const thin = { style: 'thin' }, medium = { style: 'medium' }
  for (let r = 1; r <= end; r++) {
    const detail = r >= first && r < blank
    const clause = r > upper && r < seal
    const signature = r >= seal
    if (detail) rows[r - 1].hpt = 48
    if (r === blank) rows[r - 1].hpt = 28.5
    if (r === sum || r === upper) rows[r - 1].hpt = 18
    for (let i = 0; i < widths.length; i++) {
      const col = XLSX.utils.encode_col(i)
      const cell = ws[col + r]
      if (!cell) continue
      const sz = r === 3 ? 20 : r === 4 || r === 5 ? 14 : r === 6 ? 18
        : r === 9 || r === 10 ? 13 : detail && i === 0 ? 11 : 12
      let horizontal = 'center'
      if (r === 9 || r === 10) horizontal = i === 0 || i === 6 ? 'right' : 'left'
      if (clause || (r === upper && col === 'G')) horizontal = 'left'
      if (signature && (r === seal || r === end || r === seal + 2)) horizontal = i === 0 || i === 5 ? 'right' : 'left'
      const border = i < 8 && r >= 12 && r <= upper + 3 ? {
        left: i === 0 && r <= upper ? medium : thin, right: i === 7 && r <= upper ? medium : thin,
        top: r === 12 ? medium : thin, bottom: r === upper ? medium : thin,
      } : undefined
      cell.s = { font: { name: '等线', sz, bold: true }, alignment: { horizontal, vertical: 'center', wrapText: r >= 12 || r === 10 }, border }
      if (i >= 8) cell.s.fill = { patternType: 'solid', fgColor: { rgb: 'FFFF00' } }
      // 经办人签字线用下边框，空白单元格也能显示和打印。
      if (r === seal + 2 && (col === 'B' || col === 'G')) cell.s.border = { bottom: { ...thin, color: { rgb: '000000' } } }
      if (cell.z) cell.s.numFmt = cell.z
      if (cell.t !== 's' || !cell.v || r < 10) continue
      const width = clause ? 112 : (r === 10 || r === seal) && i === 1 ? 55 : r === seal && i === 6 ? 27 : widths[i]
      const count = cell.v.split('\n').reduce((n: number, part: string) => n + Math.max(1, Math.ceil(textWidth(part) / (width * 0.87))), 0)
      if (count > 1) rows[r - 1].hpt = Math.min(409, Math.max(rows[r - 1].hpt, count * 16))
    }
  }
  return ws
}

/** 拼接独立合同，按各自起始行偏移金额、签章和日期公式。 */
export function combinePurchaseContracts(contracts: { entity: PoEntity; ws: XLSX.WorkSheet }[]) {
  const wb = XLSX.utils.book_new()
  for (const [entity, name] of companySheets) {
    const group = contracts.filter(contract => contract.entity === entity)
    if (!group.length) continue
    const sheet: XLSX.WorkSheet = { '!merges': [], '!rows': [] }
    let offset = 0
    let lastCol = 0
    for (const { ws } of group) {
      const range = XLSX.utils.decode_range(ws['!ref'] || 'A1')
      lastCol = Math.max(lastCol, range.e.c)
      sheet['!cols'] ||= ws['!cols']?.map(col => ({ ...col }))
      for (const address of Object.keys(ws)) {
        if (address.startsWith('!')) continue
        const pos = XLSX.utils.decode_cell(address)
        const cell = { ...ws[address] }
        if (cell.f && offset) {
          cell.f = cell.f.replace(/(\$?[A-Z]{1,3})(\$?)(\d+)/g,
            (_: string, col: string, absolute: string, row: string) => `${col}${absolute}${Number(row) + offset}`)
        }
        sheet[XLSX.utils.encode_cell({ r: pos.r + offset, c: pos.c })] = cell
      }
      for (const merge of ws['!merges'] || []) {
        sheet['!merges']!.push({ s: { ...merge.s, r: merge.s.r + offset }, e: { ...merge.e, r: merge.e.r + offset } })
      }
      ws['!rows']?.forEach((row, index) => { sheet['!rows']![index + offset] = { ...row } })
      offset += range.e.r + 3 // 两张合同之间空两行，不合并各自金额。
    }
    sheet['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: offset - 3, c: lastCol } })
    XLSX.utils.book_append_sheet(wb, sheet, name)
  }
  return wb
}

// 数值格式不会自动换行，xlsx-js-style 也不写入 shrinkToFit。只调整大写金额对应的样式。
async function fitUppercaseAmounts(zip: JSZip) {
  const path = 'xl/styles.xml'
  const doc = new DOMParser().parseFromString(await zip.file(path)!.async('string'), 'application/xml')
  const ids = new Set(Array.from(doc.getElementsByTagName('numFmt'))
    .filter(fmt => fmt.getAttribute('formatCode') === UPPERCASE_AMOUNT_FORMAT)
    .map(fmt => fmt.getAttribute('numFmtId')))
  if (!ids.size) return
  const styles = doc.getElementsByTagName('cellXfs')[0]
  for (const style of Array.from(styles.getElementsByTagName('xf'))) {
    if (!ids.has(style.getAttribute('numFmtId'))) continue
    const alignment = style.getElementsByTagName('alignment')[0]
    alignment.removeAttribute('wrapText')
    alignment.setAttribute('shrinkToFit', '1')
  }
  zip.file(path, new XMLSerializer().serializeToString(doc))
}

export async function buildPurchaseContractWorkbook(wb: XLSX.WorkBook): Promise<Blob> {
  const zip = await JSZip.loadAsync(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }))
  await fitUppercaseAmounts(zip)
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

export function downloadPurchaseContractWorkbook(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  try { link.click() } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
