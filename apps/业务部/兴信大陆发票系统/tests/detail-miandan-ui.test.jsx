// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import OtherMiandan from '../src/pages/OtherMiandan'
import { detailHeader, detailRow, workbookBuffer } from './fixtures.js'

vi.mock('../src/lib/loadAsset.js', async () => {
  const { readFileSync } = await import('node:fs')
  return { loadAsset: async () => {
    const bytes = readFileSync('public/miandan-tpl.xlsx')
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  } }
})
afterEach(cleanup)

const upload = (bytes, name = '合成明细.xlsx') => fireEvent.change(screen.getByLabelText('出货明细表面单上传'), {
  target: { files: [{ name, arrayBuffer: async () => bytes }] },
})
const source = () => workbookBuffer({ 'Zanzoon出货': [detailHeader, detailRow()] })

it('uploads, selects, generates and invalidates results when selection changes', async () => {
  render(<OtherMiandan />)
  upload(source())
  await waitFor(() => expect(screen.getByText(/合成明细.xlsx · 已识别 1 张/)).toBeTruthy())
  await waitFor(() => expect(screen.getByText('生成其他客面单').disabled).toBe(false))
  fireEvent.click(screen.getByText('生成其他客面单'))
  await waitFor(() => expect(screen.getByText('下载其他客面单')).toBeTruthy())
  expect(screen.getByText(/金额及公式自检通过/)).toBeTruthy()
  fireEvent.click(screen.getByText('清空客户'))
  expect(screen.getByText('生成其他客面单').disabled).toBe(true)
  expect(screen.queryByText('下载其他客面单')).toBeNull()
})

it('failed same-name replacement cannot leave old data available for generation', async () => {
  render(<OtherMiandan />)
  upload(source())
  await waitFor(() => expect(screen.getByText(/合成明细.xlsx · 已识别/)).toBeTruthy())
  upload(new TextEncoder().encode('broken').buffer)
  await waitFor(() => expect(screen.queryByText(/合成明细.xlsx · 已识别/)).toBeNull())
  expect(screen.getByText('生成其他客面单').disabled).toBe(true)
})
