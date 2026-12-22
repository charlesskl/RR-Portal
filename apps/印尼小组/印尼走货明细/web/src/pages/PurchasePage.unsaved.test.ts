import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const source = readFileSync(new URL('./PurchasePage.tsx', import.meta.url), 'utf8')
const tree = ts.createSourceFile('PurchasePage.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const functions: string[] = []
function collect(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name &&
    ['purchaseSnapshot', 'requestClosePurchase', 'closePurchase', 'savePurchase'].includes(node.name.text)) {
    functions.push(node.getText(tree))
  }
  ts.forEachChild(node, collect)
}
collect(tree)
const code = ts.transpileModule(functions.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText

function editor() {
  const header = { po_no: 'T-1', supplier: 'A', notes: '' }
  const items = [{ qty: 1 }]
  const context = createContext({
    form: { getFieldsValue: () => header }, items, opening: false, confirmDiscard: false, applyDeliveryDateAll: false,
    purchaseSession: { current: 1 }, savingPurchase: { current: false }, originalPurchase: { current: null },
    setEditing: vi.fn(), setCreating: vi.fn(), setDrawerFull: vi.fn(), setOpening: vi.fn(), setSaving: vi.fn(),
    save: vi.fn(), setConfirmDiscard: (open: boolean) => { context.confirmDiscard = open },
  })
  runInContext(code + '\noriginalPurchase.current = purchaseSnapshot(form.getFieldsValue(true),items)', context)
  return { context, items, header }
}

it('unchanged orders and edits reverted to the saved values can close immediately', () => {
  const { context, header } = editor()
  header.notes = 'temp'
  header.notes = ''
  context.requestClosePurchase()
  expect(context.setEditing).toHaveBeenCalledWith(null)
  expect(context.confirmDiscard).toBe(false)
})

it.each(['header', 'quantity', 'line', 'allDates'])('retains %s changes until explicit discard', change => {
  const { context, header, items } = editor()
  if (change === 'header') header.notes = 'test'
  if (change === 'quantity') items[0].qty++
  if (change === 'line') items.pop()
  if (change === 'allDates') context.applyDeliveryDateAll = true
  context.requestClosePurchase()
  expect(context.confirmDiscard).toBe(true)
  context.setConfirmDiscard(false)
  expect(context.setEditing).not.toHaveBeenCalled()
  expect(context.save).not.toHaveBeenCalled()
  context.requestClosePurchase()
  context.closePurchase()
  expect(context.setEditing).toHaveBeenCalledWith(null)
  expect(context.purchaseSession.current).toBe(2)
})

it('only a successful save replaces the snapshot and a pending save cannot close', async () => {
  const { context, header, items } = editor()
  header.supplier = 'B'
  const failed = context.savePurchase()
  context.requestClosePurchase()
  expect(context.setEditing).not.toHaveBeenCalled()
  await failed
  context.requestClosePurchase()
  expect(context.confirmDiscard).toBe(true)
  context.setConfirmDiscard(false)
  context.save.mockResolvedValue({ header, lines: items })
  await context.savePurchase()
  context.requestClosePurchase()
  expect(context.setEditing).toHaveBeenCalledWith(null)
})
