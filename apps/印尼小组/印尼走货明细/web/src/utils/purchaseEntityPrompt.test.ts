import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const tree = ts.createSourceFile('PurchasePage.tsx', readFileSync(new URL('../pages/PurchasePage.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let handler = ''
function collect(node: ts.Node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'askPurchaseEntity') handler = node.getText(tree)
  ts.forEachChild(node, collect)
}
collect(tree)

function prompt() {
  const confirm = vi.fn(), warning = vi.fn()
  const context = createContext({ Modal: { confirm }, message: { warning }, Select: 'Select',
    React: { createElement: (component: unknown, props: any) => ({ component, props }) } })
  runInContext(ts.transpileModule(handler, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
  } }).outputText, context)
  const result = runInContext('askPurchaseEntity()', context) as Promise<string | null>
  return { dialog: confirm.mock.calls[0][0], result, warning }
}

it('requires an explicit industry/global/HSY choice before advancing to workshop selection', async () => {
  const { dialog, result, warning } = prompt()
  expect(dialog.content.props.options.map((option: any) => option.value)).toEqual(['HD_INDUSTRY', 'HD_GLOBAL', 'HSY'])
  expect(dialog.content.props.defaultValue).toBeUndefined()
  expect(dialog.okText).toBe('下一步：车间代号')
  await expect(dialog.onOk()).rejects.toThrow('请选择下单主体')
  expect(warning).toHaveBeenCalledWith('请选择下单主体')
  dialog.content.props.onChange('HD_GLOBAL')
  dialog.onOk()
  await expect(result).resolves.toBe('HD_GLOBAL')
})

it('returns to material selection when entity selection is cancelled', async () => {
  const { dialog, result } = prompt()
  dialog.onCancel()
  await expect(result).resolves.toBeNull()
})
