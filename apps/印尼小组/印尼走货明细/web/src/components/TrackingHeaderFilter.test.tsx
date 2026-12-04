import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { trackingHeaderFilter, TrackingNumberRangeInput } from './TrackingHeaderFilter'

it('exposes an accessible header filter with an active icon and column-local reset', () => {
  const reset = vi.fn(), close = vi.fn()
  const options = trackingHeaderFilter('订单需求', <span>筛选内容</span>, true, reset)
  expect(options.filteredValue).toEqual(['active'])
  const icon = typeof options.filterIcon === 'function' ? options.filterIcon(true) : options.filterIcon
  expect(renderToStaticMarkup(<>{icon}</>)).toContain('订单需求筛选')
  expect(renderToStaticMarkup(<>{icon}</>)).toContain('#1677ff')
  if (typeof options.filterDropdown !== 'function') throw new Error('Expected a header dropdown')
  const dropdown = options.filterDropdown({ prefixCls: 'ant-dropdown', close, setSelectedKeys: vi.fn(), selectedKeys: [], confirm: vi.fn(), visible: true })
  const html = renderToStaticMarkup(<>{dropdown}</>)
  expect(html).toContain('重置本列'); expect(html.replace(/\s/g, '')).toContain('完成'); expect(html).toContain('筛选内容')
  expect(trackingHeaderFilter('订单需求', null, false, reset).filteredValue).toBeNull()
})
it('renders zero boundaries, inclusive quantity inputs and a clear invalid-range message', () => {
  const html = renderToStaticMarkup(<TrackingNumberRangeInput label="库存" value={{ min: 0, max: 0 }} onChange={() => {}} />)
  expect(html).toContain('库存最小值'); expect(html).toContain('库存最大值')
  expect(html).toContain('value="0"')
  expect(renderToStaticMarkup(<TrackingNumberRangeInput label="库存" value={{ min: 10, max: 1 }} onChange={() => {}} />))
    .toContain('最小值不能大于最大值')
})
it('wires every material tracking table column to a header dropdown rather than a separate filter toolbar', () => {
  const source = readFileSync(new URL('../pages/MaterialAlertsPage.tsx', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const wired: string[] = []
  function visit(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'columns' && node.initializer && ts.isArrayLiteralExpression(node.initializer)) {
      for (const column of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(column)) continue
        const title = column.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText(tree) === 'title') as ts.PropertyAssignment
        const dropdown = column.properties.some(p => ts.isSpreadAssignment(p) && /(?:trackingHeaderFilter|dateColumnFilter|numberColumnFilter)/.test(p.expression.getText(tree)))
        if (title && ts.isStringLiteral(title.initializer) && dropdown) wired.push(title.initializer.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  expect(wired).toEqual(['风险', '货号 / 物料', '流程 / 完成率', '对应订单', '最早接单日', '周期/产能', '最早应交日', '订单需求', '已采购/已排产', '入库 / 出库 / 库存', '欠数'])
})
