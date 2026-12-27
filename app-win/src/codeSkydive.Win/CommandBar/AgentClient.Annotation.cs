using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace codeSkydive.CommandBar;

public abstract partial record AgentEvent
{
    /// <summary>
    /// Persistent guidance overlay op from the service (src/agent/annotations.js):
    /// <paramref name="Op"/> is "upsert" (with <paramref name="Item"/>), "remove" (with <paramref name="Id"/>) or "clear".
    /// </summary>
    public sealed record Annotation(string? RunId, string Op, GuideItem? Item, string? Id) : AgentEvent(RunId);
}

/// <summary>Snapshot and clear HTTP endpoints for persistent guide annotations (GET/POST /agent/annotations).</summary>
public sealed partial class AgentClient
{
    static AgentEvent.Annotation DecodeAnnotation(JsonElement root, string? run)
    {
        var op = GetString(root, "op") ?? "upsert";
        GuideItem? item = root.TryGetProperty("item", out var it) && it.ValueKind == JsonValueKind.Object ? ParseGuideItem(it) : null;
        return new AgentEvent.Annotation(run, op, item, GetString(root, "id"));
    }

    static GuideItem? ParseGuideItem(JsonElement o)
    {
        var id = GetString(o, "id");
        if (string.IsNullOrWhiteSpace(id)) return null;
        var x = o.TryGetProperty("x", out var xp) && xp.TryGetDouble(out var xv) ? xv : 0;
        var y = o.TryGetProperty("y", out var yp) && yp.TryGetDouble(out var yv) ? yv : 0;
        var size = o.TryGetProperty("size", out var sp) && sp.TryGetDouble(out var sv) && sv > 0 ? sv : 64;
        return new GuideItem(id, GetString(o, "kind") ?? "ring", x, y, size,
            GetString(o, "label") ?? "", GetString(o, "text") ?? "", ParseStrokes(o));
    }

    /// <summary>Fetches the authoritative annotation list; null on network/parse failure (never clears on failure).</summary>
    public async Task<List<GuideItem>?> GetAnnotationsAsync(CancellationToken ct = default)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(3));
            using var req = new HttpRequestMessage(HttpMethod.Get, new Uri(baseUri, "agent/annotations"));
            using var resp = await SharedHttp.SendAsync(req, cts.Token);
            if (!resp.IsSuccessStatusCode) return null;
            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
            var list = new List<GuideItem>();
            if (doc.RootElement.TryGetProperty("items", out var arr) && arr.ValueKind == JsonValueKind.Array)
                foreach (var el in arr.EnumerateArray())
                    if (el.ValueKind == JsonValueKind.Object && ParseGuideItem(el) is { } item) list.Add(item);
            return list;
        }
        catch { return null; }
    }

    /// <summary>Tells the service to remove one annotation (id given) or all (id null), updating the shared store and broadcasting SSE.</summary>
    public async Task ClearAnnotationAsync(string? id, CancellationToken ct = default)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(3));
            var payload = JsonSerializer.Serialize(new { action = "clear", id = string.IsNullOrEmpty(id) ? null : id });
            using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(baseUri, "agent/annotations"))
            {
                Content = new StringContent(payload, Encoding.UTF8, "application/json"),
            };
            using var resp = await SharedHttp.SendAsync(req, cts.Token);
        }
        catch { /* best effort: SSE / next snapshot also reconciles */ }
    }
}
