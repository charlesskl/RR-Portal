using System.Security.Claims;
using Dapper;
using IndoShipping.Api.Controllers;
using IndoShipping.Infrastructure.Persistence;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Xunit;

namespace IndoShipping.Api.Tests;

public sealed class PermissionPackageTests
{
    const string All = "111111111", None = "000000000", Read = "100000000";
    static PermissionPackagesController As(AppDbContext db, int id) => new(db)
    {
        ControllerContext = new ControllerContext
        {
            HttpContext = new DefaultHttpContext
            {
                User = new ClaimsPrincipal(new ClaimsIdentity(
                    new[] { new Claim(ClaimTypes.NameIdentifier, id.ToString()) }, "test"))
            }
        }
    };

    [Fact]
    public async Task Only_current_admin_can_create_and_apply_with_confirmation_and_current_permissions()
    {
        await InSchema(async (first, second, sql) => {
            var admin = As(first, 1);
            var reader = As(second, 3);
            Assert.IsType<ForbidResult>(await reader.List(default));
            Assert.IsType<ForbidResult>(await reader.Create(new("test", Read, None), default));
            Assert.IsType<BadRequestObjectResult>(await admin.Create(new("test", None, Read), default));
            var created = Assert.IsType<OkObjectResult>(await admin.Create(new("Admin", All, All), default));
            var package = Assert.IsType<PermissionPackagesController.Package>(created.Value);
            Assert.IsType<ConflictObjectResult>(await admin.Create(new(" admin ", All, All), default));
            var apply = new PermissionPackagesController.ApplyRequest(3, package.Id, Read, None, false);
            Assert.IsType<ForbidResult>(await reader.Apply(apply, default));
            Assert.IsType<ForbidResult>(await admin.Apply(apply with { UserId = 1 }, default));
            Assert.IsType<BadRequestObjectResult>(await admin.Apply(apply, default));
            apply = apply with { ConfirmAdmin = true };
            Assert.IsType<OkObjectResult>(await admin.Apply(apply, default));
            Assert.IsType<ConflictObjectResult>(await admin.Apply(apply, default));
            Assert.IsType<OkObjectResult>(await reader.List(default));
            await sql.ExecuteAsync("""UPDATE "Users" SET "IsActive"=false WHERE "Id"=3""");
            Assert.IsType<ForbidResult>(await reader.List(default));
        });
    }

    [Fact]
    public async Task Concurrent_packages_cannot_remove_both_administrators()
    {
        await InSchema(async (first, second, sql) => {
            var a = As(first, 1);
            var b = As(second, 2);
            var created = Assert.IsType<OkObjectResult>(await a.Create(new("reader", Read, None), default));
            var id = Assert.IsType<PermissionPackagesController.Package>(created.Value).Id;
            var results = await Task.WhenAll(a.Apply(new(2,id,All,All,false),default), b.Apply(new(1,id,All,All,false),default));
            Assert.Single(results.OfType<OkObjectResult>());
            Assert.Equal(1, await sql.ExecuteScalarAsync<int>("""
                SELECT count(*) FROM "Users" WHERE "IsActive" AND "Userbqrpower"=@All AND "Usereditpower"=@All
                """, new { All }));
        });
    }

    static async Task InSchema(Func<AppDbContext, AppDbContext, NpgsqlConnection, Task> run)
    {
        var input = Environment.GetEnvironmentVariable("SUPPLIER_SYNC_TEST_CONNECTION");
        if (string.IsNullOrWhiteSpace(input)) return;
        var schema = "permission_test_" + Guid.NewGuid().ToString("N");
        var cs = new NpgsqlConnectionStringBuilder(input) { SearchPath = schema, Pooling = false }.ConnectionString;
        await using var sql = new NpgsqlConnection(cs);
        await sql.OpenAsync();
        await sql.ExecuteAsync($"CREATE SCHEMA {schema}");
        try
        {
            await sql.ExecuteAsync("""
                CREATE TABLE "Users" ("Id" integer PRIMARY KEY, "IsActive" boolean DEFAULT true,
                    "Username" text DEFAULT '', "DisplayName" text DEFAULT '', "Userbqrpower" char(9), "Usereditpower" char(9));
                INSERT INTO "Users" ("Id","Userbqrpower","Usereditpower") VALUES (1,@All,@All),(2,@All,@All),(3,@Read,@None);
                CREATE TABLE settings (key varchar(128) PRIMARY KEY, value text, updated_at timestamp);
                """, new { All, Read, None });
            var options = new DbContextOptionsBuilder<AppDbContext>().UseNpgsql(cs).Options;
            await using var first = new AppDbContext(options);
            await using var second = new AppDbContext(options);
            await run(first, second, sql);
        }
        finally { await sql.ExecuteAsync($"DROP SCHEMA {schema} CASCADE"); }
    }
}
