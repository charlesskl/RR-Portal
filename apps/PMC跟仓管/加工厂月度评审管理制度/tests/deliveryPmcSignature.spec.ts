import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { parseDeliveryExcelFiles } from '../src/utils/deliveryExcelImport'

const factoryMap = { '测试加工厂': 'factory-1' }
function purchaseRows(kind: string, footer: unknown[][]): unknown[][] {
  const metadata = [
    ['供应商：', '测试加工厂', '', '厂商：', '测试加工厂', '', '订单编号：', 'A20261005'],
    ['联络人：', '厂方联系人', '', '联络人：', '业务联系人'],
  ]
  if (kind === '注塑') return [...metadata,
    ['款号', '工模名称', '数量', '加工单价', '加工金额'],
    ['157151', '牙齿加工', 10000, 0.1, 1000], ['合计'], ...footer,
  ]
  if (kind === '喷油') return [...metadata,
    ['货号', '货物名称', '加工类别', '数量', '单价(含税)', '金额'],
    ['157151', '牙齿加工', '喷油', 10000, 0.1, 1000], ['合计'], ...footer,
  ]
  return [...metadata,
    ['货 号', '货 品 名 称', '数量', '单位', '单价(含\n税价)', '金额(¥)', '商品名称'],
    ['157151', '牙齿加工', 10000, 'pcs', 0.1, 1000, '玩具半成品'], ['合计'], ...footer,
  ]
}
async function parse(rows: unknown[][]) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), '采购合同')
  const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer
  return parseDeliveryExcelFiles([{ name: '采购合同.xlsx', arrayBuffer: async () => bytes }], factoryMap)
}

describe.each(['注塑', '喷油', '装配'])('东莞%s采购签署识别', (kind) => {
  it.each([
    [['甲方：                  主管：                 采购：        刘艳        业务：                   乙方：']],
    [['甲方：甲方签字  主管：主管签字  采购：刘艳  业务：业务签字  乙方：乙方签字']],
    [['甲方：', '', '主管：', '主管签字', '采 购:', '', '刘艳', '业务：', '业务签字', '乙方：', '乙方签字']],
    [['甲方：＿ 主管：＿ 采购：＿刘艳＿ 业务：＿ 乙方：＿']],
  ])('从合并或拆分的签署栏提取采购姓名 %#', async (row) => {
    const result = await parse(purchaseRows(kind, [row]))
    expect(result).toMatchObject({ failedRows: 0, readFailedFiles: [], unrecognizedFiles: [] })
    expect(result.payloads).toHaveLength(1)
    expect(result.payloads[0]).toMatchObject({ pmc: '刘艳', factory: 'factory-1', item_no: '157151', quantity: 10000, amount: 1000 })
  })
  it('合同备注提到客户采购时仍保留签署人的姓名', async () => {
    const result = await parse(purchaseRows(kind, [
      ['甲方： 采购：刘艳 业务： 乙方：'],
      ['备注：由客户采购：包装材料另行提供'],
    ]))
    expect(result.payloads[0].pmc).toBe('刘艳')
  })
  it('空采购栏之后是联系人时也保持为空', async () => {
    const result = await parse(purchaseRows(kind, [['甲方：', '采购：', '', '联系人：厂方联系人', '乙方：']]))
    expect(result.payloads[0].pmc).toBe('')
  })
  it('保留旧采购签核标签', async () => {
    const result = await parse(purchaseRows(kind, [['供应商确认：供方签字 采购签核：刘艳 主管：主管签字 经理：经理签字']]))
    expect(result.payloads[0].pmc).toBe('刘艳')
  })
  it('采购栏空白时不误用业务、乙方签字或联系人', async () => {
    const result = await parse(purchaseRows(kind, [['甲方：甲方签字 主管：主管签字 采购：_____ 业务：业务签字 乙方：乙方签字']]))
    expect(result.payloads[0].pmc).toBe('')
  })
})

it('连续装配合同各自提取采购姓名', async () => {
  const rows = [...purchaseRows('装配', [['甲方： 采购：刘艳 业务： 乙方：']]),
    ...purchaseRows('装配', [['甲方： 采购：采购乙 业务： 乙方：']])]
  const result = await parse(rows)
  expect(result.payloads.map(row => row.pmc)).toEqual(['刘艳', '采购乙'])
})
