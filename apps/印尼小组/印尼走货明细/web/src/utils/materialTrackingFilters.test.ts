import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import ts from 'typescript'
import { filterTrackingMaterials, type FilterableTrackingMaterial } from './materialTrackingFilters'

const base: FilterableTrackingMaterial = { product_code: 'E73917C', material_name: 'PB螺丝', category: '其他', lead_category: '五金',
  supplier: '港正', order_nos: ['10141224'], status: 'critical', tracking_type: 'purchase', workflow_status: '未下单', due_date: '2026-12-04' }
const rows = [base, { ...base, status: 'warning', workflow_status: '已下单·待入库', due_date: '2026-12-10' },
  { ...base, status: 'covered', workflow_status: '已完成(含手动确认)' },
  { ...base, supplier: '车间A', tracking_type: 'plastic', status: 'normal', lead_category: '塑胶', workflow_status: '欠排产·部分入库' },
  { ...base, supplier: '', status: 'unconfigured', lead_category: '', category: '', due_date: undefined }]

it('combines independent filters, while multiple choices in one field match either value', () => {
  const original = structuredClone(rows)
  expect(filterTrackingMaterials(rows, { risks: ['critical', 'warning'], suppliers: ['港正'], categories: ['五金'],
    steps: ['未下单', '待入库'], dueFrom: '2026-12-04', dueTo: '2026-12-10', keyword: '10141224' })).toEqual(rows.slice(0, 2))
  expect(filterTrackingMaterials(rows, { risks: ['warning'], steps: ['未下单'] })).toEqual([])
  expect(rows).toEqual(original)
})
it('keeps existing material type and completion scopes effective together with new filters', () => {
  expect(filterTrackingMaterials(rows, { scope: '待处理' })).toHaveLength(4)
  expect(filterTrackingMaterials(rows, { scope: '已完成' })).toEqual([rows[2]])
  expect(filterTrackingMaterials(rows, { scope: '未配置', suppliers: [''] })).toEqual([rows[4]])
  expect(filterTrackingMaterials(rows, { typeScope: '塑胶件', steps: ['部分入库'] })).toEqual([rows[3]])
  expect(filterTrackingMaterials(rows, { typeScope: '外购物料', steps: ['部分入库'] })).toEqual([])
})
it('includes date boundaries, excludes undated records from date searches and searches literal full orders/SKUs', () => {
  expect(filterTrackingMaterials(rows, { dueFrom: '2026-12-04', dueTo: '2026-12-04' })).toEqual([rows[0], rows[2], rows[3]])
  expect(filterTrackingMaterials(rows, { keyword: ' e73917c ', risks: ['warning'] })).toEqual([rows[1]])
  expect(filterTrackingMaterials(rows, { keyword: '五金', risks: ['critical'] })).toEqual([rows[0]])
  expect(filterTrackingMaterials(rows, { keyword: '99999' })).toEqual([])
  expect(filterTrackingMaterials(rows, {})).toEqual(rows)
})
it('the actual clear button resets every filter, the existing scopes, search and pagination', () => {
  const source = readFileSync(new URL('../pages/MaterialAlertsPage.tsx', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let clear = ''
  function visit(node: ts.Node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'clearTrackingFilters') clear = node.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const bindings = Object.fromEntries(['setQ', 'setScope', 'setTypeScope', 'setRisks', 'setSuppliers', 'setCategories', 'setSteps', 'setDueRange', 'setPage'].map(name => [name, vi.fn()]))
  new Function(...Object.keys(bindings), ts.transpile(`${clear}; clearTrackingFilters()`, { target: ts.ScriptTarget.ES2022 }))(...Object.values(bindings))
  expect(bindings.setQ).toHaveBeenCalledWith('')
  expect(bindings.setScope).toHaveBeenCalledWith('全部'); expect(bindings.setTypeScope).toHaveBeenCalledWith('全部类型')
  for (const name of ['setRisks', 'setSuppliers', 'setCategories', 'setSteps']) expect(bindings[name]).toHaveBeenCalledWith([])
  expect(bindings.setDueRange).toHaveBeenCalledWith(null); expect(bindings.setPage).toHaveBeenCalledWith(1)
})
