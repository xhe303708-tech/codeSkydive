using System.Net.Http;
using System.Text;
using System.Text.Json;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>Permission-policy and approval-approval HTTP helpers for the local service (plan §6.6).
/// Matches the existing <see cref="AgentClient"/> URL style: relative routes against <see cref="BaseUri"/>,
/// <c>application/json</c>, no <c>Origin</c> header. JsonDocument instances are disposed inside these methods.</summary>
public sealed partial class AgentClient
{
    /// <summary>Running local service base URI (<c>http://127.0.0.1:&lt;port&gt;/</c>).</summary>
    public Uri BaseUri => baseUri;

    /// <summary>Current policy mode, admin-control flag and pending approvals. Null on transport/parse failure.</summary>
    public async Task<AgentPermissionState?> GetPermissionStateAsync(CancellationToken ct = default)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(5));
            using var resp = await SharedHttp.GetAsync(new Uri(baseUri, "agent/permission"), cts.Token);
            if (!resp.IsSuccessStatusCode) return null;
            var text = await resp.Content.ReadAsStringAsync(cts.Token);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            var root = doc.RootElement;
            var mode = root.TryGetProperty("mode", out var m) && m.ValueKind == JsonValueKind.String ? m.GetString() : null;
            // `admin` is the admin-control snapshot object `{enabled, pipe, pid, healthy, integrity}`; accept a bare bool too.
            var admin = root.TryGetProperty("admin", out var a) &&
                (a.ValueKind == JsonValueKind.True ||
                 (a.ValueKind == JsonValueKind.Object && a.TryGetProperty("enabled", out var en) && en.ValueKind == JsonValueKind.True));
            var pending = ParsePending(root);
            return new AgentPermissionState(mode ?? ExecutionPolicy.AskRisky, admin, pending);
        }
        catch { return null; }
    }

    /// <summary>Open approvals only (<c>GET /agent/permission/pending</c>); empty list on failure.</summary>
    public async Task<List<AgentPermissionPreview>> GetPendingPermissionsAsync(CancellationToken ct = default)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(5));
            using var resp = await SharedHttp.GetAsync(new Uri(baseUri, "agent/permission/pending"), cts.Token);
            if (!resp.IsSuccessStatusCode) return [];
            var text = await resp.Content.ReadAsStringAsync(cts.Token);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            return ParsePending(doc.RootElement);
        }
        catch { return []; }
    }

    /// <summary>POST <c>/agent/permission</c> with <c>{mode}</c>; false on failure (file write still applied locally).</summary>
    public async Task<bool> SetPermissionModeAsync(string mode, CancellationToken ct = default)
    {
        var body = new Dictionary<string, object?> { ["mode"] = mode };
        try
        {
            var (status, doc) = await PostAsync("agent/permission", body, TimeSpan.FromSeconds(5));
            using var _ = doc;
            return status is >= 200 and < 300;
        }
        catch { return false; }
    }

    /// <summary>POST <c>/agent/permission/decide</c> with <c>{approval_id, allow, scope}</c>; false on failure.</summary>
    public async Task<bool> DecidePermissionAsync(string approvalId, bool allow, string scope = "once", CancellationToken ct = default)
    {
        var body = new Dictionary<string, object?>
        {
            ["approval_id"] = approvalId,
            ["allow"] = allow,
            ["scope"] = scope,
        };
        try
        {
            var (status, doc) = await PostAsync("agent/permission/decide", body, TimeSpan.FromSeconds(5));
            using var _ = doc;
            return status is >= 200 and < 300;
        }
        catch { return false; }
    }

    static List<AgentPermissionPreview> ParsePending(JsonElement root)
    {
        var list = new List<AgentPermissionPreview>();
        if (!root.TryGetProperty("pending", out var pending) || pending.ValueKind != JsonValueKind.Array) return list;
        foreach (var el in pending.EnumerateArray())
        {
            var id = el.TryGetProperty("approval_id", out var idEl) && idEl.ValueKind == JsonValueKind.String
                ? idEl.GetString() : el.TryGetProperty("id", out var id2) && id2.ValueKind == JsonValueKind.String ? id2.GetString() : null;
            if (string.IsNullOrEmpty(id)) continue;
            var app = Str(el, "app");
            var action = Str(el, "actionKind") ?? Str(el, "action") ?? Str(el, "action_kind");
            var label = Str(el, "label");
            var description = Str(el, "description") ?? Str(el, "reason");
            var risk = Str(el, "risk");
            var reason = Str(el, "reason");
            var sx = Num(el, "screenX") ?? Num(el, "x");
            var sy = Num(el, "screenY") ?? Num(el, "y");
            long? expires = el.TryGetProperty("expires_at", out var ex) && ex.TryGetInt64(out var ext) ? ext : null;
            var mode = Str(el, "mode");
            list.Add(new AgentPermissionPreview(id, app, action, label, description, risk, reason, sx, sy, expires, mode));
        }
        return list;
    }

    static string? Str(JsonElement el, string key) =>
        el.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    static double? Num(JsonElement el, string key) =>
        el.TryGetProperty(key, out var v) && v.TryGetDouble(out var n) ? n : null;
}
