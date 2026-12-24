import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import dayjs from 'dayjs'
import { describe, expect, it, vi } from 'vitest'
import { autoLinkPurchaseMaterials } from './purchaseNetWeight'
import { purchaseItemCodes } from './purchaseCustoms'
import { normalizeToolCurrency } from './toolPrice'

// Execute the page's actual save path, not a copy of its permission handling.
const page = readFileSync(new URL('../pages/PurchasePage.tsx', import.meta.url), 'utf8')
const tree = ts.createSourceFile('PurchasePage.tsx', page, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const names = ['loadExportOrders', 'ordersForExport', 'isHsyOrder', 'foreignPrice', 'hsyLine', 'applyQuotes', 'save', 'loadPurchaseMaterials', 'loadPurchaseMaterialCandidates', 'applyQuotePrices', 'roundPurchaseQuantity']
const functions: string[] = []
function collect(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name && names.includes(node.name.text)) functions.push(node.getText(tree))
  ts.forEachChild(node, collect)
}
collect(tree)
const executable = ts.transpileModule(functions.join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

const original = { product_code: 'SYNTHETIC-A', material_name: 'Synthetic material', spec: 'S1',
  qty: 12, purchase_qty: 12, price: 0.12345678, net_per_pc: 0.25, ship_unit: 'KGM', notes: 'retain' }
const material = { id: 42, product_code: original.product_code, name_zh: original.material_name,
  spec: original.spec, supplier: 'Synthetic supplier', net_per_pc: 99 }

async function saveWithLookup(failure?: { status: number; path: string }, materialId?: number) {
  const items = [{ ...original, ...(materialId == null ? {} : { material_id: materialId }) }]
  const api = {
    get: vi.fn(async (path: string) => {
      if (path === failure?.path) throw Object.assign(new Error('Synthetic lookup failure'), {
        response: { status: failure.status },
      })
      if (path === '/materials') return { data: [material] }
      if (path === '/dictionaries') return { data: { suppliers: [] } }
      if (path === '/quotes/blob') return { data: [] }
      throw new Error(`Unexpected synthetic request: ${path}`)
    }),
    post: vi.fn(async () => ({ data: { id: 1 } })),
  }
  const message = { info: vi.fn(), warning: vi.fn(), error: vi.fn(), success: vi.fn() }
  const setItems = vi.fn()
  const context = createContext({
    api, message, items, setItems, autoLinkPurchaseMaterials, purchaseItemCodes, normalizeToolCurrency, dayjs, productCodes: [original.product_code],
    form: { validateFields: async () => ({ po_no: 'SYNTHETIC-PO', supplier: material.supplier,
      order_date: '2026-10-13', delivery_date: '2026-10-28' }) },
    creating: true, editing: { id: 0 }, setCreating: vi.fn(), setEditing: vi.fn(), load: vi.fn(),
    applyDeliveryDateAll: false, setApplyDeliveryDateAll: vi.fn(),
  })
  runInContext(executable + '\nglobalThis.completed = save()', context)
  await context.completed
  return { api, message, setItems, items }
}

describe('purchase save with optional material lookup permissions', () => {
  it.each(['IRRIHS0123', '2026900219'])('confirms and synchronizes saved currency even when the number is unchanged (%s)', async oldNo => {
    const items = [{ id: 1, currency: 'US$', price: 0 }, { id: 2, currency: 'USD', price: 0.07 }]
    const patch = vi.fn(), confirm = vi.fn(), setItems = vi.fn()
    const ctx = createContext({
      editing: { id: 7 }, creating: false, purchaseSession: { current: 1 }, originalPurchase: { current: null },
      normalizeToolCurrency, purchaseItemCodes, productCodes: [], setItems, setEditing: vi.fn(), setMergeUndo: vi.fn(),
      message: { success: vi.fn(), error: vi.fn() }, load: vi.fn(), form: { setFieldsValue: vi.fn() },
      api: { patch, get: async (path: string) => ({ data: path === '/purchase/7' ? { po_no: oldNo, items } : [] }) },
      loadPurchaseMaterials: async () => new Map(), resolvePurchaseCustoms: () => [{ company: '华胜益' }],
      poCorrectHsyNumber: () => '2026900219', purchaseOrderNumbers: () => [],
      Modal: { confirm }, Alert: 'Alert', React: { createElement: vi.fn(), Fragment: 'fragment' },
    })
    const handler = page.slice(page.indexOf('async function correctHsyNumber()'), page.indexOf('async function openEdit('))
    const js = ts.transpileModule(handler, { compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText
    await runInContext(executable + js + '\ncorrectHsyNumber()', ctx)
    expect(patch).not.toHaveBeenCalled()
    await confirm.mock.calls[0][0].onOk()
    expect(patch).toHaveBeenCalledWith('/purchase/7', { po_no: '2026900219', expected_po_no: oldNo, confirmed_hsy_prices: [items[1]] })
    expect(setItems.mock.calls[0][0](items)).toEqual(items.map(line => ({ ...line, currency: '¥' })))
  })

  it('repairs zero-priced HSY lines and only replaces foreign prices with matched CNY quotes', async () => {
    const items = ['A', 'B', 'C'].map((material_name, i) => ({
      material_name, spec: 'S1', currency: 'US$', price: i, purchase_qty: 5700, product_code: 'SKU',
    }))
    const quote = { supplier: 'S', productCode: '共用', matName: 'A', spec: 'S1', currency: '¥', minQty: 1, unitPrice: 0.07 }
    const setItems = vi.fn()
    const context = createContext({ items, setItems, productCodes: [], normalizeToolCurrency, purchaseItemCodes,
      purchaseSession: { current: 1 }, currentItems: { current: items }, savingPurchase: { current: false },
      form: { getFieldValue: (k: string) => k === 'po_no' ? '2026900219' : 'S' },
      api: { get: async () => ({ data: [quote, { ...quote, matName: 'B' }, { ...quote, currency: 'USD', unitPrice: 1 }] }) },
      message: { success: vi.fn() } })
    runInContext(executable, context)
    expect(runInContext("isHsyOrder('IRRIHS0522')", context)).toBe(false)
    expect(runInContext('hsyLine(items[0])', context).currency).toBe('¥')
    await runInContext('applyQuotes()', context)
    expect(setItems.mock.calls[0][0].map((line: typeof items[number]) => [line.currency, line.price]))
      .toEqual([['¥', 0.07], ['¥', 0.07], ['US$', 2]])
  })

  it('matches the full screw name and specification before selecting a price tier', () => {
    const context = createContext({ purchaseItemCodes, normalizeToolCurrency })
    runInContext(executable, context)
    const line = { product_code: 'SKU-A', material_name: 'PB螺丝2.6*8不锈钢', spec: '2.6*8PB',
      purchase_qty: 18900, price: 0, currency: 'USD' }
    const quote = { productCode: '共用', matName: line.material_name, spec: '2.6×8PB',
      supplier: 'Supplier', unitPrice: 0.00209, currency: 'USD', minQty: 1 }
    const partial = { ...quote, matName: 'PB螺丝', unitPrice: 0.00058 }
    const mismatch = { ...quote, productCode: 'SKU-A', spec: '2.6*10PB', unitPrice: 0.00058 }
    context.items = [line]
    context.quotes = [quote, partial, mismatch]
    const apply = (overwrite: boolean) => runInContext(
      "applyQuotePrices(items, quotes, 'Supplier', " + overwrite + ")", context)
    expect(apply(false).items[0].price).toBe(0.00209)
    context.items = [{ ...line, price: 0.00058 }]
    expect(apply(false).items[0].price).toBe(0.00058)
    context.quotes = [quote, partial]
    expect(apply(true).items[0].price).toBe(0.00209)
    context.quotes = [mismatch]
    expect(apply(true).hit).toBe(0)
    context.quotes = [partial]
    expect(apply(true).hit).toBe(0)
  })
  it.each([false, true])('only applies qualifying price tiers in the line currency (overwrite=%s)', overwrite => {
    const line = { product_code: 'A', material_name: 'PB 螺丝', spec: ' 2.6×8 PB ', currency: 'US$', purchase_qty: 99, price: 0 }
    const quote = { productCode: 'A', supplier: 'S', matName: 'pb螺丝', spec: '2.6*8pb', currency: 'USD', unitPrice: 2, minQty: 100 }
    const context = createContext({ purchaseItemCodes, normalizeToolCurrency, line, overwrite })
    runInContext(executable, context)
    const apply = (quotes: unknown[]) => {
      context.quotes = quotes
      return runInContext("applyQuotePrices([line], quotes, 'S', overwrite)", context)
    }
    expect(apply([quote]).hit).toBe(0)
    line.purchase_qty = 100
    expect(apply([{ ...quote, currency: '¥' }]).hit).toBe(0)
    expect(apply([quote, { ...quote, unitPrice: 12, currency: '¥' }]).items[0]).toEqual({ ...line, price: 2 })
    line.purchase_qty = 250
    const bulk = { ...quote, minQty: 200, unitPrice: 1 }
    expect(apply([bulk, quote]).items[0].price).toBe(1)
    expect(apply([{ ...quote, productCode: '共用', unitPrice: 3 },
      { ...quote, productCode: '', unitPrice: 4 }]).items[0].price).toBe(3)
  })

  it('uses full SKU quotes without borrowing another pack or the family-code price', () => {
    const code = '94704/1099803/6077834'
    const sibling = '94704/1099803/6077835'
    const context = createContext({ purchaseItemCodes, normalizeToolCurrency })
    runInContext(executable, context)
    context.items = [{ product_code: code, material_name: 'Box', spec: 'S1', purchase_qty: 10, price: 0 }]
    context.quotes = ['94704', sibling, code].map((productCode, index) => ({
      productCode, matName: 'Box', spec: 'S1', supplier: 'Supplier', unitPrice: index + 1, minQty: 0,
    }))
    context.codes = [code, sibling, '94704']
    const result = runInContext("applyQuotePrices(items, quotes, 'Supplier', true, codes)", context)
    expect(result.hit).toBe(1)
    expect(result.items[0].price).toBe(3)
    context.quotes = context.quotes.slice(0, 2)
    expect(runInContext("applyQuotePrices(items, quotes, 'Supplier', true, codes)", context).hit).toBe(0)
  })
  it('links a unique material with access while preserving quantities, price and saved values', async () => {
    const result = await saveWithLookup()
    expect(result.api.post).toHaveBeenCalledTimes(1)
    const [path, payload] = result.api.post.mock.calls[0] as unknown as [string, { items: unknown[] }]
    expect(path).toBe('/purchase')
    expect(payload.items).toEqual([{ ...original, material_id: material.id }])
    expect(result.items).toEqual([original])
    expect(result.message.error).not.toHaveBeenCalled()
  })

  it.each(['/materials', '/dictionaries'])('preserves the original items and saves when %s returns 403', async path => {
    const result = await saveWithLookup({ status: 403, path })
    expect(result.api.post).toHaveBeenCalledTimes(1)
    const [endpoint, payload] = result.api.post.mock.calls[0] as unknown as [string, { items: unknown[] }]
    expect(endpoint).toBe('/purchase')
    expect(payload.items).toEqual([original])
    expect(payload.items[0]).toBe(result.items[0])
    expect(result.setItems).not.toHaveBeenCalled()
    expect(result.message.warning).toHaveBeenCalledWith(expect.stringContaining('权限'))
    expect(result.message.error).not.toHaveBeenCalled()
  })

  it('retains an existing material ID when the by-ID lookup returns 403', async () => {
    const result = await saveWithLookup({ status: 403, path: '/materials/by-ids' }, 42)
    expect(result.api.post).toHaveBeenCalledTimes(1)
    const [, payload] = result.api.post.mock.calls[0] as unknown as [string, { items: unknown[] }]
    expect(payload.items).toEqual([{ ...original, material_id: 42 }])
    expect(payload.items[0]).toBe(result.items[0])
    expect(result.setItems).not.toHaveBeenCalled()
    expect(result.message.warning).toHaveBeenCalledWith(expect.stringContaining('权限'))
    expect(result.message.error).not.toHaveBeenCalled()
  })

  it('still blocks saving on a non-permission lookup failure', async () => {
    const result = await saveWithLookup({ status: 500, path: '/materials' })
    expect(result.api.post).not.toHaveBeenCalled()
    expect(result.setItems).not.toHaveBeenCalled()
    expect(result.message.error).toHaveBeenCalledWith(expect.stringContaining('尚未保存'))
    expect(result.message.warning).not.toHaveBeenCalled()
    expect(result.items).toEqual([original])
  })
})

it('orders Excel and grouped contract exports by PO number without moving the on-screen rows', () => {
  const rows = ['IRRIHS10', '2026900219', ' ', 'IRRIHS2', '2026900207', undefined, ' IRRIHS2 ']
    .map((po_no, id) => ({ id, po_no }))
  const sorted = runInContext(executable + '\nordersForExport(rows)', createContext({ rows }))
  expect(sorted.map((row: { id: number }) => row.id)).toEqual([4, 1, 3, 6, 0, 2, 5])
  expect(rows.map(row => row.id)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(page.match(/ordersForExport\(filtered\)/g)).toHaveLength(2)
})

it.each(['missing', 'renumbered'])('aborts the entire export when an order is %s', async reason => {
  const orders = [{ id: 1, po_no: 'IRRIHS2' }, { id: 2, po_no: 'IRRIHS10' }]
  const error = vi.fn()
  const get = vi.fn(async (path: string) => {
    if (path === '/purchase/1') return { data: { ...orders[0], items: [] } }
    if (reason === 'missing') throw new Error('unavailable')
    return { data: { id: 2, po_no: '2026900220', items: [] } }
  })
  const ctx = createContext({ orders, api: { get }, message: { error } })
  expect(await runInContext(executable + '\nloadExportOrders(orders)', ctx)).toBeNull()
  expect(error).toHaveBeenCalledWith(expect.stringContaining('IRRIHS10'))
})

it('ignores delayed quotes after opening another order', async () => {
  const purchaseSession = { current: 1 }
  const setItems = vi.fn()
  const ctx = createContext({ purchaseSession, setItems, items: [], form: { getFieldValue: () => 'S' },
    api: { get: async () => { purchaseSession.current++; return { data: [] } } } })
  await runInContext(executable + '\napplyQuotes()', ctx)
  expect(setItems).not.toHaveBeenCalled()
})

it('keeps detail and order sequences across batches, including blank numbers', async () => {
  const orders = ['IRRIHS10', 'IRRIHS2', 'IRRIHS3', 'IRRIHS9', '2026900001', '', 'IRRIHS1']
    .map((po_no, id) => ({ id, po_no, items: [{ id: 2 }, { id: 1 }] }))
  const get = async (path: string) => ({ data: orders[Number(path.split('/').pop())] })
  const ctx = createContext({ orders, api: { get } })
  const result = await runInContext(executable + '\nloadExportOrders(ordersForExport(orders))', ctx)
  expect(result).toEqual([4, 6, 1, 2, 3, 0, 5].map(i => orders[i]))
})
