import type { ReactNode } from 'react'
import { Button, InputNumber, Space, Typography } from 'antd'
import type { ColumnType } from 'antd/es/table'
import { FilterFilled } from '@ant-design/icons'
import type { TrackingNumberRange } from '../utils/materialTrackingFilters'

export function trackingHeaderFilter<T>(title: string, content: ReactNode, active: boolean, reset: () => void):
  Pick<ColumnType<T>, 'filterDropdown' | 'filterIcon' | 'filteredValue'> {
  return {
    filteredValue: active ? ['active'] : null,
    filterIcon: () => <FilterFilled aria-label={`${title}筛选`} style={{ color: active ? '#1677ff' : undefined }} />,
    filterDropdown: ({ close }) => <div style={{ padding: 12, width: 320 }} onKeyDown={event => event.stopPropagation()}>
      <Space direction="vertical" style={{ width: '100%' }} size={12}>
        <Typography.Text strong>{title}筛选</Typography.Text>
        {content}
        <Space><Button size="small" onClick={reset}>重置本列</Button><Button size="small" type="primary" onClick={close}>完成</Button></Space>
      </Space>
    </div>,
  }
}

export function TrackingNumberRangeInput({ label, value, onChange, maximum }: {
  label: string; value?: TrackingNumberRange; onChange: (value: TrackingNumberRange) => void; maximum?: number
}) {
  return <div>
    <Typography.Text>{label}</Typography.Text>
    <Space.Compact style={{ width: '100%', marginTop: 4 }}>
      <InputNumber aria-label={`${label}最小值`} placeholder="最小值" min={0} max={maximum} value={value?.min ?? null}
        onChange={number => onChange({ ...value, min: number ?? undefined })} style={{ width: '50%' }} />
      <InputNumber aria-label={`${label}最大值`} placeholder="最大值" min={0} max={maximum} value={value?.max ?? null}
        onChange={number => onChange({ ...value, max: number ?? undefined })} style={{ width: '50%' }} />
    </Space.Compact>
    {value?.min != null && value?.max != null && value.min > value.max && <Typography.Text type="danger">最小值不能大于最大值</Typography.Text>}
  </div>
}
