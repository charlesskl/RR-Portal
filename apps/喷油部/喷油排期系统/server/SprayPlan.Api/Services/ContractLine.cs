using System.Text.Json;

namespace SprayPlan.Api.Services;

// 合同原始明细快照。排期仍按 OrderPartQty.Qty 汇总，修改需求不改写原合同。
public record ContractLine(string ProductNo, string MaterialName, string? MaterialSpec,
    string? Color, decimal? UnitWeightG, decimal? TotalWeightKg, int? Quantity,
    double? UnitPrice, decimal? Amount, string? Remark);

public static class ContractLineSnapshot
{
    public static List<ContractLine> Read(string? json) => string.IsNullOrEmpty(json)
        ? [] : JsonSerializer.Deserialize<List<ContractLine>>(json) ?? [];
    public static string Write(IEnumerable<ContractLine>? lines) => JsonSerializer.Serialize(lines ?? []);
}
