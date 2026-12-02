export type ContractLine = {
  productNo: string; materialName: string; materialSpec?: string | null; color?: string | null;
  unitWeightG?: number | null; totalWeightKg?: number | null; quantity?: number | null;
  unitPrice?: number | null; amount?: number | null; remark?: string | null;
};
export const contractHeaders = ["款号", "部位（物料名称）", "用料名称", "颜色", "单重 G", "总重 KG", "合同数量", "单价", "金额（HK$）", "备注"];
export function ContractCells({ line }: { line: ContractLine }) {
  return <>{[line.productNo, line.materialName, line.materialSpec, line.color, line.unitWeightG,
    line.totalWeightKg, line.quantity, line.unitPrice, line.amount, line.remark].map((value, i) =>
      <td key={i} className="px-3 py-2 whitespace-pre-wrap border-b border-app-border-light">{value == null || value === "" ? "—" : typeof value === "number" ? value.toLocaleString("zh-CN", { maximumFractionDigits: 10 }) : value}</td>)}</>;
}
export default function ContractDetailsTable({ lines }: { lines: ContractLine[] }) {
  if (!lines.length) return null;
  return <section className="my-4">
    <p className="text-sm text-text-secondary mb-2">合同原始明细：物料名称对应部位。空数量以“—”显示，原合同数据随订单保存；本次承接数量以核对表为准。</p>
    <div className="overflow-x-auto border border-app-border rounded-card"><table className="w-full text-sm min-w-[1100px]" aria-label="合同原始明细">
      <thead className="bg-[#f0fdf4] text-[#047857]"><tr>{contractHeaders.map(h => <th key={h} className="text-left px-3 py-2 whitespace-nowrap">{h}</th>)}</tr></thead>
      <tbody>{lines.map((line, i) => <tr key={i}><ContractCells line={line} /></tr>)}</tbody>
    </table></div>
  </section>;
}
