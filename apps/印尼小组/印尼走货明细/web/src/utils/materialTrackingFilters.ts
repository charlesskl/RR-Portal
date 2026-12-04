export interface FilterableTrackingMaterial {
  product_code: string; item_no?: string; material_name?: string; category?: string; lead_category?: string
  supplier?: string; order_nos: string[]; status: string; tracking_type: string; workflow_status: string; due_date?: string
}

export interface MaterialTrackingFilters {
  keyword?: string; scope?: string; typeScope?: string; risks?: string[]
  suppliers?: string[]; categories?: string[]; steps?: string[]; dueFrom?: string; dueTo?: string
}

export const materialTrackingSteps = (value: string) => value.split('·').map(step => step.trim()).filter(Boolean)
export const materialTrackingCategory = (row: FilterableTrackingMaterial) => (row.lead_category || row.category || '').trim()

export function filterTrackingMaterials<T extends FilterableTrackingMaterial>(items: T[], filters: MaterialTrackingFilters): T[] {
  const keyword = (filters.keyword || '').trim().toLowerCase()
  const type = ({ 外购物料: 'purchase', 塑胶件: 'plastic', 搪胶件: 'vinyl' } as Record<string, string>)[filters.typeScope || '']
  return items.filter(row => {
    if (type && row.tracking_type !== type) return false
    if (filters.scope === '待处理' && row.status === 'covered') return false
    if (filters.scope === '已完成' && row.status !== 'covered') return false
    if (filters.scope === '未配置' && row.status !== 'unconfigured') return false
    if (filters.risks?.length && !filters.risks.includes(row.status)) return false
    if (filters.suppliers?.length && !filters.suppliers.includes((row.supplier || '').trim())) return false
    if (filters.categories?.length && !filters.categories.includes(materialTrackingCategory(row))) return false
    if (filters.steps?.length && !materialTrackingSteps(row.workflow_status).some(step => filters.steps!.includes(step))) return false
    const due = row.due_date?.slice(0, 10)
    if ((filters.dueFrom || filters.dueTo) && !due) return false
    if (filters.dueFrom && due! < filters.dueFrom) return false
    if (filters.dueTo && due! > filters.dueTo) return false
    return !keyword || [row.product_code, row.item_no, row.material_name, row.category, row.lead_category, row.supplier, ...(row.order_nos || [])]
      .some(value => String(value || '').toLowerCase().includes(keyword))
  })
}
