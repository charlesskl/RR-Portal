using System.Text.Json;
using SprayPlan.Api.Services;

namespace SprayPlan.Api.Tests;

public class ContractLineTests
{
    public static List<PdfWord> Words() => JsonSerializer.Deserialize<List<PdfWord>>(File.ReadAllText(
        Path.Combine(AppContext.BaseDirectory, "Fixtures", "words_contract36.json")))!;

    [Fact]
    public void ActualContract36_All24RowsAndAllColumns_IncludingBlankQuantity()
    {
        var rows = PdfTableExtractor.ExtractProductRows(Words());
        Assert.Equal(24, rows.Count);
        Assert.All(rows, r => Assert.Equal("JC120", r.ProductNo));
        var first = Assert.Single(rows[0].ContractLines!);
        Assert.Equal(new ContractLine("JC120", "JC阿克西R11", "ABS 558I", "透明浅粉", 11, 110, 10000, .12, 1200, "UV打印"), first);
        var blank = rows.Single(r => r.ItemRaw == "JC斯库普斯R5");
        Assert.Equal(0, blank.Qty);
        Assert.Null(Assert.Single(blank.ContractLines!).Quantity);
        Assert.Equal(0, blank.ContractLines![0].Amount);
        Assert.Equal("JC萨莉R6", rows[7].ItemRaw);
        Assert.Equal(80000, rows[7].Qty);
        Assert.Equal(9600, rows[7].ContractLines![0].Amount);
        Assert.Equal(34800, rows.Sum(r => r.ContractLines![0].Amount));
        Assert.Equal("JC金色莱米R24", rows[^1].ItemRaw);
        Assert.Equal("FDTA-A26036", PdfTableExtractor.ExtractHead(Words()).ExternalOrderNo);
        Assert.Equal(24, PdfImportParse.BuildDraftLines(PdfTableExtractor.ExtractRows(Words())).Count);
    }

    [Fact]
    public void DifferentColorsRetainOriginalDetails_WhenDemandIsAggregatedAndMatched()
    {
        var a = new ContractLine("JC120", "盖", "ABS 750", "红", 11, 1, 100, .12, 12, "UV打印");
        var b = a with { Color = "蓝", Quantity = 200, Amount = 24 };
        var draft = Assert.Single(PdfImportParse.BuildDraftLines([
            new("盖", 100, .12, [a]), new("盖", 200, .12, [b])]));
        Assert.Equal(300, draft.TotalQty);
        Assert.Equal(2, draft.MergedRows);
        Assert.Equal(new[] { a, b }, draft.ContractLines);
        var matched = Assert.Single(PdfImportParse.MatchItems([draft], ["盖"]));
        Assert.Equal(new[] { a, b }, matched.ContractLines);
        Assert.Equal(new[] { a, b }, ContractLineSnapshot.Read(ContractLineSnapshot.Write(matched.ContractLines)));
    }

    [Fact]
    public void PurchaseLayout_UsesMaterialTypeAndIgnoresMouldAndTargetColumns()
    {
        var fixture = Path.Combine(AppContext.BaseDirectory, "Fixtures", "words_xingxin_purchase_price_change.json");
        var words = JsonSerializer.Deserialize<List<PdfWord>>(File.ReadAllText(fixture))!;
        var quantity = words.Single(w => w.Text == "3700");
        words.Add(quantity with { Text = "999", Left = 581, Right = 596 });
        var row = PdfTableExtractor.ExtractProductRows(words)[0];
        var detail = Assert.Single(row.ContractLines!);
        Assert.Equal("搪胶PVC 60度", detail.MaterialSpec);
        Assert.Null(detail.UnitWeightG);
        Assert.Equal(3700, detail.Quantity);
        Assert.Equal(2.5, detail.UnitPrice);
        Assert.Equal(9250m, detail.Amount);
    }

    [Fact]
    public void CurrencyPrefixedPriceOnBlankQuantityRow_RemainsSeparate()
    {
        var words = Words();
        var row = words.Single(w => w.Text == "JC斯库普斯R5");
        var i = words.FindIndex(w => w.Left > 390 && w.Left < 430 && Math.Abs(w.Top - row.Top) < 3);
        Assert.True(i >= 0);
        words[i] = words[i] with { Text = "HK$0.12" };
        var rows = PdfTableExtractor.ExtractProductRows(words);
        Assert.Equal(24, rows.Count);
        var detail = Assert.Single(rows.Single(r => r.ItemRaw == row.Text).ContractLines!);
        Assert.Null(detail.Quantity);
        Assert.Equal(.12, detail.UnitPrice);
    }

    [Theory]
    [InlineData("订单编号2026092101", "2026092101")]
    [InlineData("订单编号：FDTA-A26036", "FDTA-A26036")]
    public void OrderNumberInLabel_RemainsIntact(string label, string expected)
    {
        var words = Words();
        var i = words.FindIndex(w => w.Text.Contains("订单编号"));
        words[i] = words[i] with { Text = label };
        Assert.Equal(expected, PdfTableExtractor.ExtractHead(words).ExternalOrderNo);
    }

    [Theory]
    [InlineData("MA120", "MA120", false)]
    [InlineData("JC-120", "JC-120", false)]
    [InlineData("JC120", "JC120", false)]
    [InlineData("JC120 MA", "JC120", true)]
    [InlineData("15787MA", "15787", true)]
    public void AlphanumericProductCodesAndMaRemainCompatible(string input, string code, bool ma)
    {
        var parsed = PdfImportParse.ParseProductNoAndMa(input);
        Assert.Equal(code, parsed.ProductNo); Assert.Equal(ma, parsed.IsMa);
    }
}
