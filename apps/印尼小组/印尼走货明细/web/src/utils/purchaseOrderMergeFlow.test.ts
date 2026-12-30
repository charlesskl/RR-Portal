import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import dayjs from 'dayjs'
import * as XLSX from 'xlsx-js-style'
import { describe, expect, it, vi } from 'vitest'
import { normalizeToolCurrency } from './toolPrice'
import { numToChinese, PO_ENTITY_META } from './poNumber'
import { buildHsyContractSheet, formatPurchaseContractFonts, formatPurchaseContractTotals, roundPurchaseContractAmount, setPurchaseContractLineAmounts } from './purchaseContractWorkbook'
import { purchaseLineDeliveryDate, purchaseLineSourceKey } from './purchaseOrderMerge'

// Execute the real page handlers/exporter so UI changes cannot bypass the tested path.
const source = readFileSync(new URL('../pages/PurchasePage.tsx', import.meta.url), 'utf8')
const tree = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const names = ['foreignPrice', 'openOrderMerge', 'mergeOrders', 'changeWholeDeliveryDate', 'buildContractSheet', 'shipQuantity', 'shipQuantityDigits', 'contractUnitLabel']
const functions: string[] = []
function collect(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) functions.push(node.getText(tree))
  ts.forEachChild(node, collect)
}
collect(tree)
const executable = ts.transpileModule(functions.join('\n').replace("const XLSX = await import('xlsx-js-style')", ''), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText

function context(overrides: Record<string, unknown> = {}) {
  const sandbox = createContext({
    dayjs, normalizeToolCurrency, XLSX, PO_ENTITY_META, numToChinese, purchaseLineDeliveryDate, purchaseLineSourceKey,
    buildHsyContractSheet, formatPurchaseContractFonts, formatPurchaseContractTotals, roundPurchaseContractAmount, setPurchaseContractLineAmounts,
    api: { post: vi.fn(async () => ({ data: { id: 2, po_no: '20269002', item_count: 2 } })), get: vi.fn(async () => ({ data: [] })) },
    selectedOrders: [1, 2].map(id => ({ id, po_no: `2026900${id}`, status: 'draft', supplier: 'Supplier', order_date: `2026-10-${18 + id}` })),
    mergeTarget: 2, mergingOrders: false, load: vi.fn(), loadPurchaseMaterials: async () => new Map(), resolveProductCode: (x: string) => x,
    message: { warning: vi.fn(), success: vi.fn() }, setMergeTarget: vi.fn(), setMergeOrdersOpen: vi.fn(), setPoSelKeys: vi.fn(), setMergingOrders: vi.fn(),
    ...overrides,
  })
  runInContext(executable, sandbox)
  return sandbox
}

describe('purchase merge page flow', () => {
  it.each([['KGM', '千克'], ['KG', '千克'], ['公斤', '千克'], ['千克', '千克'], ['PCE', '个']])(
    '华胜益导出单位 %s 显示为 %s', async (ship_unit, expected) => {
      const order = { po_no: '2026900219', items: [{ purchase_qty: 10, price: 2, currency: '¥', ship_unit, net_per_pc: 0.5 }] }
      const { ws } = await runInContext('buildContractSheet(order)', context({ order }))
      expect(ws.E13.v).toBe(expected)
      expect(ws.G19.v).toBe(20)
    },
  )

  it.each([
    { line: { purchase_qty: null, qty: 12 }, expected: 12 },
    { line: { purchase_qty: 0, qty: 12 }, expected: 0 },
    { line: { qty: 7, material_qty: 10, spoilage_qty: 2 }, expected: 7 },
    { line: { material_qty: 10, spoilage_qty: 2 }, expected: 12 },
  ])('uses the same purchase quantity for HSY amount, remark and shipping weight: $line', async ({ line, expected }) => {
    const order = { po_no: '2026900219', items: [{ ...line, price: 2.5, currency: '¥', ship_unit: 'KGM', net_per_pc: 0.25 }] }
    const c = context({ order, form: { getFieldsValue: () => order }, items: order.items })
    for (const call of ['buildContractSheet(order)', 'buildContractSheet()']) {
      const { ws } = await runInContext(call, c)
      expect([ws.D13.v, ws.G13.v, ws.H13.v, ws.G19.v]).toEqual([expected / 4, expected * 2.5, '数量：' + expected + 'pcs', expected * 2.5])
    }
  })

  it('华胜益单张和批量导出按物料 ID 填入英文名称与物料编码', async () => {
    const items = [2, 1].map(material_id => ({ material_id, product_code: 'A', purchase_qty: 5, price: 2, currency: '¥' }))
    const order = { po_no: '2026900219', items }
    const c = context({ order, form: { getFieldsValue: () => order }, items,
      loadPurchaseMaterials: async () => new Map([
        [1, { id: 1, name_en: 'Top cover blister', material_code: '00130019' }],
        [2, { id: 2, name_en: 'Cup blister cover', material_code: '13010022' }],
      ]) })
    for (const call of ['buildContractSheet(order)', 'buildContractSheet()']) {
      const { ws } = await runInContext(call, c)
      expect([ws.I13.v, ws.J13.v, ws.I14.v, ws.J14.v]).toEqual(['Cup blister cover', '13010022', 'Top cover blister', '00130019'])
      expect(ws.G19.v).toBe(20)
    }
  })

  it.each(['IRRIHS0001', 'IRRMHS0001'])('keeps the ten-column USD template for %s', async po_no => {
    const c = context({ order: { po_no, items: [{ purchase_qty: 5, price: 2, currency: 'US$' }] } })
    const { ws } = await runInContext('buildContractSheet(order)', c)
    expect(ws.F9.v).toContain('USD')
    expect(ws.I9.v).toBe('英文名称')
    expect(ws.J9.v).toBe('物料编码')
    expect(ws.G10.v).toBe(10)
  })

  it.each([true, false])('blocks unverified foreign prices in RMB contracts (batch=%s)', async batch => {
    const order = { id: 9, po_no: '2026900219', items: [{ price: 0.25, currency: 'US$', purchase_qty: 12 }] }
    const c = context({ order, form: { getFieldsValue: () => order }, items: order.items })
    const build = () => runInContext(batch ? 'buildContractSheet(order)' : 'buildContractSheet()', c)
    await expect(build()).rejects.toThrow(/外币/)
    order.items[0].currency = 'CNY'
    expect((await build()).entity).toBe('HSY')
  })

  it('previews the whole-order date and exports it without replacing the original source dates', async () => {
    const lines = [1, 2].map(id => ({ product_code: '35874', material_name: 'FSC', purchase_qty: 10, price: 1,
      ship_unit: 'PCE', source_po_no: `2026900${id}`, source_delivery_date: `2026-10-${22 + id}` }))
    const c = context({ setApplyDeliveryDateAll: vi.fn(), setItems: (apply: (items: typeof lines) => unknown) => { c.items = apply(lines) } })
    runInContext("changeWholeDeliveryDate(dayjs('2026-12-01'))", c)
    expect(c.setApplyDeliveryDateAll).toHaveBeenCalledWith(true)
    expect(c.items.map((it: typeof lines[number]) => it.source_delivery_date)).toEqual(['2026-10-23', '2026-10-24'])
    c.order = { id: 1, po_no: '20269001', supplier: 'Supplier', order_date: '2026-10-19', delivery_date: '2026-12-01', items: c.items }
    const { ws } = await runInContext('buildContractSheet(order)', c)
    expect(ws.H13.v).toBe('数量：10pcs')
    expect(ws.H14.v).toBe('数量：10pcs')
    expect(ws.A21.v).toContain('2026年12月1日')
    expect(ws.G19.v).toBe(20)
  })
  it('allows different order dates, opens confirmation without writing, then sends the selected target and IDs', async () => {
    const c = context()
    runInContext('openOrderMerge()', c)
    expect(c.api.post).not.toHaveBeenCalled()
    expect(c.setMergeOrdersOpen).toHaveBeenCalledWith(true)
    await runInContext('mergeOrders()', c)
    expect(c.api.post).toHaveBeenCalledWith('/purchase/merge', { target_id: 2, ids: [1, 2] })
    expect(c.setPoSelKeys).toHaveBeenCalledWith([])
    expect(c.load).toHaveBeenCalledOnce()
  })
  it('retains the selection and confirmation when the server rejects the merge', async () => {
    const c = context({ api: { post: vi.fn(async () => { throw new Error('occupied') }) } })
    await runInContext('mergeOrders()', c)
    expect(c.setPoSelKeys).not.toHaveBeenCalled()
    expect(c.setMergeOrdersOpen).not.toHaveBeenCalled()
    expect(c.setMergingOrders).toHaveBeenLastCalledWith(false)
  })
  it('does not offer merging sent orders', () => {
    const c = context({ selectedOrders: [{ id: 1, status: 'draft' }, { id: 2, status: 'sent' }] })
    runInContext('openOrderMerge()', c)
    expect(c.setMergeOrdersOpen).not.toHaveBeenCalled()
    expect(c.message.warning).toHaveBeenCalled()
  })
  it('keeps source rows and amounts but exports quantity-only notes and the whole-order date', async () => {
    const line = { product_code: '35874', material_name: 'FSC', spec: 'same', purchase_qty: 20200, ship_unit: 'PCE' }
    const c = context({ order: {
      id: 1, po_no: '20269001', supplier: 'Supplier', order_date: '2026-10-19', delivery_date: '2026-11-01',
      items: [
        { ...line, price: 0.08, source_po_no: '20269001', source_delivery_date: '2026-10-23' },
        { ...line, price: 0.07, source_po_no: '20269002', source_delivery_date: '2026-10-28' },
      ],
    } })
    const { ws } = await runInContext('buildContractSheet(order)', c)
    expect(ws.G13.v).toBe(1616)
    expect(ws.G14.v).toBe(1414)
    expect(ws.G19.v).toBe(3030)
    expect(ws.H13.v).toBe('数量：20200pcs')
    expect(ws.H14.v).toBe('数量：20200pcs')
    expect(ws.A21.v).toContain('2026年11月1日')
    expect(ws['!rows'][12].hpt).toBe(48)
  })
})
