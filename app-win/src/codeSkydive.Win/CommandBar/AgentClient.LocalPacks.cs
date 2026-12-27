using System.Net.Http;
using System.Text.Json;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>One pack or the runtime entry in <c>GET /local-packs</c> (src/modelpacks/manager.js list()).</summary>
public sealed record LocalPackItem(
    string Id, string Name, string State, double Progress, bool Installed, string? Error,
    long DownloadedBytes, long TotalBytes, double SpeedBps, long SizeBytes, string? Dir,
    string? Version = null, string? GpuBackend = null, double VramMiB = 0,
    string? Languages = null, long DirSizeBytes = 0, long? EtaSec = null);

/// <summary>Persisted model-pack settings returned by the service.</summary>
public sealed record LocalPackSettings(string Mode, string? StorageDir, int IdleMinutes, bool EnableLocalGrounding,
    bool EnableLocalMonitor, bool ReplayCacheEnabled, string? CustomLocalBaseUrl, string MirrorMode);

/// <summary>Full snapshot for the Settings &gt; Local AI pane.</summary>
public sealed record LocalPacksSnapshot(LocalPackItem? Model, LocalPackItem Runtime, LocalPackSettings Settings);

/// <summary>HTTP helpers for <c>/local-packs</c> on the loopback service (same partial pattern as AgentClient.Permission).</summary>
public sealed partial class AgentClient
{
    /// <summary>GET <c>/local-packs</c>: runtime block, model packs and persisted settings. Null when unreachable.</summary>
    public async Task<LocalPacksSnapshot?> GetLocalPacksAsync(CancellationToken ct = default)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(5));
            using var resp = await SharedHttp.GetAsync(new Uri(baseUri, "local-packs"), cts.Token);
            if (!resp.IsSuccessStatusCode) return null;
            var text = await resp.Content.ReadAsStringAsync(cts.Token);
            using var doc = JsonDocument.Parse(string.IsNullOrWhiteSpace(text) ? "{}" : text);
            var root = doc.RootElement;
            LocalPackItem runtime = new("runtime-llama", "Not installed", "not-installed", 0, false, null, 0, 0, 0, 0, null);
            if (root.TryGetProperty("runtime", out var r) && r.ValueKind == JsonValueKind.Object)
                runtime = ParsePackItem(r, "runtime-llama");
            LocalPackItem? model = null;
            if (root.TryGetProperty("packs", out var p) && p.ValueKind == JsonValueKind.Array)
                foreach (var el in p.EnumerateArray())
                {
                    var id = el.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
                    if (id == "local-maiui-2b") model = ParsePackItem(el, id);
                }
            var settings = ParseSettings(root);
            return new LocalPacksSnapshot(model, runtime, settings);
        }
        catch { return null; }
    }

    /// <summary>POST a local-packs action (<c>install</c>/<c>cancel</c>/<c>remove</c>/<c>release</c>/<c>settings</c>).</summary>
    public async Task<(bool Ok, string? Error)> PostLocalPackAsync(string route, Dictionary<string, object?> body,
        CancellationToken ct = default)
    {
        try
        {
            var (status, doc) = await PostAsync($"local-packs/{route}", body, TimeSpan.FromSeconds(12));
            using (doc)
            {
                if (status is >= 200 and < 300) return (true, null);
                var err = doc.RootElement.TryGetProperty("error", out var e) && e.ValueKind == JsonValueKind.String
                    ? e.GetString() : null;
                return (false, err ?? $"HTTP {status}");
            }
        }
        catch (Exception ex) { return (false, ex.Message); }
    }

    static LocalPackItem ParsePackItem(JsonElement el, string id)
    {
        static long L(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.TryGetInt64(out var n) ? n : 0;
        static double D(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;
        static string? S(JsonElement o, string k) => o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        var state = S(el, "state") ?? "not-installed";
        var languages = el.TryGetProperty("languages", out var lg) && lg.ValueKind == JsonValueKind.Array
            ? string.Join("/", lg.EnumerateArray().Select(x => x.GetString())) : null;
        long? eta = el.TryGetProperty("etaSec", out var e) && e.TryGetInt64(out var eN) ? eN : null;
        return new LocalPackItem(
            S(el, "id") ?? id, S(el, "name") ?? id, state, D(el, "progress"),
            el.TryGetProperty("installed", out var ins) && ins.ValueKind == JsonValueKind.True,
            S(el, "error"), L(el, "downloadedBytes"), L(el, "totalBytes"), D(el, "speedBps"),
            L(el, "sizeBytes"), S(el, "dir") ?? S(el, "path"), S(el, "version"), S(el, "gpuBackend"),
            D(el, "vramEstimate"), languages, L(el, "dirSizeBytes"), eta);
    }

    static LocalPackSettings ParseSettings(JsonElement root)
    {
        var s = root.TryGetProperty("settings", out var sEl) && sEl.ValueKind == JsonValueKind.Object ? sEl : default;
        static string? S(JsonElement o, string k) => o.ValueKind == JsonValueKind.Object && o.TryGetProperty(k, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
        static bool B(JsonElement o, string k, bool def) => o.ValueKind == JsonValueKind.Object && o.TryGetProperty(k, out var v)
            ? v.ValueKind is JsonValueKind.True or JsonValueKind.False ? v.GetBoolean() : def : def;
        static int I(JsonElement o, string k, int def) => o.ValueKind == JsonValueKind.Object && o.TryGetProperty(k, out var v) && v.TryGetInt32(out var n) ? n : def;
        return new LocalPackSettings(S(s, "mode") ?? "dcc-hybrid", S(s, "storageDir"), I(s, "idleMinutes", 10),
            B(s, "enableLocalGrounding", true), B(s, "enableLocalMonitor", true), B(s, "replayCacheEnabled", false),
            S(s, "customLocalBaseUrl"), S(s, "mirrorMode") ?? "auto");
    }
}
