using System.Security.Claims;
using System.Text.Json;
using IndoShipping.Domain.Entities;
using IndoShipping.Infrastructure.Persistence;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace IndoShipping.Api.Controllers;

// Keep this route under api/users. ApiPermissionMiddleware checks the active
// account's current administrator permissions on every request.
[ApiController]
[Authorize]
[Route("api/users/permission-packages")]
public class PermissionPackagesController(AppDbContext db) : ControllerBase
{
    private const string SettingsKey = "nexusIndoPermissionPackages";
    private const string AdminBits = "111111111";
    private const int Limit = 100;

    public sealed record Package(Guid Id, string Name, string Read, string Edit);
    public sealed record CreateRequest(string Name, string Read, string Edit);
    public sealed record ApplyRequest(int UserId, Guid PackageId, string ExpectedRead, string ExpectedEdit, bool ConfirmAdmin);

    private int ActorId => int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier)
        ?? User.FindFirstValue("sub"), out var id) ? id : 0;

    private Task<bool> IsAdmin(CancellationToken ct) => db.Users.AnyAsync(u =>
        u.Id == ActorId && u.IsActive && u.Userbqrpower == AdminBits && u.Usereditpower == AdminBits, ct);

    private static List<Package> ReadPackages(SettingEntry? entry) => entry?.Value is { } json
        ? JsonSerializer.Deserialize<List<Package>>(json) ?? throw new InvalidDataException("Invalid permission package catalog")
        : [];

    private static bool IsBits(string? value) => value is { Length: 9 } && value.All(c => c is '0' or '1');
    private static bool IsPolicy(string read, string edit) =>
        IsBits(read) && IsBits(edit) && !edit.Where((bit, i) => bit == '1' && read[i] != '1').Any();

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct)
    {
        if (!await IsAdmin(ct)) return Forbid();
        var setting = await db.Settings.AsNoTracking().SingleOrDefaultAsync(s => s.Key == SettingsKey, ct);
        var actorId = ActorId;
        var users = await db.Users.AsNoTracking().OrderBy(u => u.Id).Select(u => new
        {
            u.Id, u.Username, u.DisplayName, u.IsActive,
            Read = u.Userbqrpower, Edit = u.Usereditpower, IsSelf = u.Id == actorId,
        }).ToListAsync(ct);
        return Ok(new { Packages = ReadPackages(setting), Users = users });
    }

    [HttpPost]
    public async Task<IActionResult> Create(CreateRequest request, CancellationToken ct)
    {
        var name = request.Name?.Trim();
        if (name is not { Length: > 0 and <= 60 } || !IsPolicy(request.Read, request.Edit))
            return BadRequest(new { error = "请检查权限包名称与访问、编辑配置" });
        if (!await IsAdmin(ct)) return Forbid();

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        // Serialize creation even when the first catalog row does not yet exist.
        await db.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(794021681)", ct);
        if (!await IsAdmin(ct)) return Forbid();
        var setting = await db.Settings.SingleOrDefaultAsync(s => s.Key == SettingsKey, ct);
        var packages = ReadPackages(setting);
        if (packages.Count >= Limit || packages.Any(p => string.Equals(p.Name, name, StringComparison.OrdinalIgnoreCase)))
            return Conflict(new { error = "权限包名称已存在或数量已达上限" });

        var package = new Package(Guid.NewGuid(), name, request.Read, request.Edit);
        packages.Add(package);
        if (setting is null)
        {
            setting = new SettingEntry { Key = SettingsKey };
            db.Settings.Add(setting);
        }
        setting.Value = JsonSerializer.Serialize(packages);
        setting.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Ok(package);
    }

    [HttpPost("apply")]
    public async Task<IActionResult> Apply(ApplyRequest request, CancellationToken ct)
    {
        if (!await IsAdmin(ct) || request.UserId == ActorId) return Forbid();
        if (!IsBits(request.ExpectedRead) || !IsBits(request.ExpectedEdit))
            return BadRequest(new { error = "请刷新后重新核对账号权限" });

        var setting = await db.Settings.AsNoTracking().SingleOrDefaultAsync(s => s.Key == SettingsKey, ct);
        var package = ReadPackages(setting).SingleOrDefault(p => p.Id == request.PackageId);
        if (package is null) return NotFound();
        if (!IsPolicy(package.Read, package.Edit)) return Conflict(new { error = "权限包配置无效" });
        if (package.Read == AdminBits && package.Edit == AdminBits && !request.ConfirmAdmin)
            return BadRequest(new { error = "此包包含原系统管理员权限，需要明确确认" });

        var actorId = ActorId;
        // 两名管理员同时给对方降权时，按固定顺序锁定双方，再使用最新权限判断。
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        await db.Database.ExecuteSqlInterpolatedAsync($"""
            SELECT "Id" FROM "Users" WHERE "Id" IN ({actorId}, {request.UserId}) ORDER BY "Id" FOR UPDATE
            """, ct);
        var changes = await db.Users.Where(u => u.Id == request.UserId && u.IsActive &&
                u.Userbqrpower == request.ExpectedRead && u.Usereditpower == request.ExpectedEdit &&
                db.Users.Any(actor => actor.Id == actorId && actor.IsActive &&
                    actor.Userbqrpower == AdminBits && actor.Usereditpower == AdminBits))
            .ExecuteUpdateAsync(update => update.SetProperty(u => u.Userbqrpower, package.Read)
                .SetProperty(u => u.Usereditpower, package.Edit), ct);
        if (changes != 1) return Conflict(new { error = "账号状态或权限已经变化，请刷新后重试" });
        await tx.CommitAsync(ct);
        return Ok(new { request.UserId, PackageId = package.Id });
    }
}
