using System.Net.Http;
using System.Text;
using System.Text.Json;

namespace codeSkydive.CommandBar;

/// <summary>One downloadable local TTS model, as the service lists it.</summary>
public sealed record TtsModelInfo(string Id, string Name, string Lang, double SizeMb, bool Installed, bool Downloading, double Progress, string? Error);

/// <summary>Service status: current settings, local models and the cached cloud capability probe.</summary>
public sealed record TtsStatus(bool Ok, string Engine, string Voice, double Rate, string SpeakMode, string ModelId,
    string CloudModel, IReadOnlyList<TtsModelInfo> Models, bool CloudSupported, string? CloudReason,
    bool SpeakApprovals = true);

/// <summary>Settings, model downloads and the cloud probe for the Voice output section.</summary>
public sealed partial class SpeechSynthesisClient
{
    async Task<JsonDocument> GetJsonAsync(string path, CancellationToken ct = default)
    {
        using var resp = await Http.GetAsync(Url(path), ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        return JsonDocument.Parse(string.IsNullOrEmpty(text) ? "{}" : text);
    }

    async Task<JsonDocument> PostJsonAsync(string path, object body, CancellationToken ct = default)
    {
        using var resp = await Http.PostAsync(Url(path),
            new StringContent(JsonSerializer.Serialize(body), Encoding.UTF8, "application/json"), ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        return JsonDocument.Parse(string.IsNullOrEmpty(text) ? "{}" : text);
    }

    /// <summary>Reads the current TTS status: settings, installed/downloading models and cached cloud probe.</summary>
    public async Task<TtsStatus> GetStatusAsync(CancellationToken ct = default)
    {
        using var doc = await GetJsonAsync("voice/tts/status", ct);
        var root = doc.RootElement;
        var s = root.TryGetProperty("settings", out var sEl) ? sEl : default;
        var models = new List<TtsModelInfo>();
        if (root.TryGetProperty("models", out var mEl) && mEl.ValueKind == JsonValueKind.Array)
            foreach (var m in mEl.EnumerateArray())
                models.Add(new TtsModelInfo(
                    m.GetProperty("id").GetString() ?? "",
                    m.GetProperty("name").GetString() ?? "",
                    m.TryGetProperty("lang", out var l) && l.ValueKind == JsonValueKind.Array ? string.Join(",", l.EnumerateArray().Select(x => x.GetString())) : "",
                    m.TryGetProperty("sizeMb", out var sz) ? sz.GetDouble() : 0,
                    m.TryGetProperty("installed", out var i) && i.GetBoolean(),
                    m.TryGetProperty("downloading", out var d) && d.GetBoolean(),
                    m.TryGetProperty("progress", out var p) ? p.GetDouble() : 0,
                    m.TryGetProperty("error", out var e) ? e.GetString() : null));
        var cloudSupported = root.TryGetProperty("cloud", out var c) && c.ValueKind == JsonValueKind.Object
            && c.TryGetProperty("supported", out var cs) && cs.GetBoolean();
        var cloudReason = c.ValueKind == JsonValueKind.Object && c.TryGetProperty("reason", out var cr) ? cr.GetString() : null;
        return new TtsStatus(true,
            s.TryGetProperty("engine", out var e2) ? e2.GetString() ?? "auto" : "auto",
            s.TryGetProperty("voice", out var v) ? v.GetString() ?? "" : "",
            s.TryGetProperty("rate", out var r) ? r.GetDouble() : 1.0,
            s.TryGetProperty("speakMode", out var m2) ? m2.GetString() ?? "final" : "final",
            s.TryGetProperty("modelId", out var mid) ? mid.GetString() ?? "melo-zh-en" : "melo-zh-en",
            s.TryGetProperty("cloudModel", out var cm) ? cm.GetString() ?? "tts-1" : "tts-1",
            models, cloudSupported, cloudReason,
            !(s.ValueKind == JsonValueKind.Object && s.TryGetProperty("speakApprovals", out var sa) && sa.ValueKind == JsonValueKind.False));
    }

    /// <summary>Patches the TTS settings (engine, voice, rate, speakMode, modelId).</summary>
    public async Task PostConfigAsync(IReadOnlyDictionary<string, object?> patch, CancellationToken ct = default)
        => await PostJsonAsync("voice/tts/config", patch, ct);

    public async Task InstallModelAsync(string id, CancellationToken ct = default)
        => await PostJsonAsync("voice/tts/install", new { id }, ct);

    public async Task CancelModelAsync(string id, CancellationToken ct = default)
        => await PostJsonAsync("voice/tts/cancel", new { id }, ct);

    public async Task RemoveModelAsync(string id, CancellationToken ct = default)
        => await PostJsonAsync("voice/tts/remove", new { id }, ct);

    /// <summary>Runs the on-demand cloud capability probe; returns supported and its reason or latency.</summary>
    public async Task<(bool Supported, string? Reason)> CloudProbeAsync(CancellationToken ct = default)
    {
        using var doc = await PostJsonAsync("voice/tts/cloud-probe", new { }, ct);
        var root = doc.RootElement;
        var supported = root.TryGetProperty("supported", out var s) && s.GetBoolean();
        var reason = root.TryGetProperty("reason", out var r) ? r.GetString() : null;
        return (supported, reason);
    }
}
