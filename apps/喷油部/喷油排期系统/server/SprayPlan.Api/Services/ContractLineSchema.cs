using Microsoft.EntityFrameworkCore;
using SprayPlan.Api.Data;

namespace SprayPlan.Api.Services;

public static class ContractLineSchema
{
    public static async Task Ensure(AppDbContext db)
    {
        await db.Database.OpenConnectionAsync();
        try
        {
            await using var command = db.Database.GetDbConnection().CreateCommand();
            command.CommandText = "PRAGMA table_info('order_part_qtys')";
            await using var reader = await command.ExecuteReaderAsync();
            bool exists = false, hasColumn = false;
            while (await reader.ReadAsync()) { exists = true; hasColumn |= reader.GetString(1) == "contractDetails"; }
            await reader.DisposeAsync();
            if (exists && !hasColumn)
                await db.Database.ExecuteSqlRawAsync("ALTER TABLE order_part_qtys ADD COLUMN contractDetails TEXT NOT NULL DEFAULT '[]'");
        }
        finally { await db.Database.CloseConnectionAsync(); }
    }
}
