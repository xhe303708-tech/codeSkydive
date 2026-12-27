using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Text.Json;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>Audio bytes from the service, or the flag to speak the system voice instead.</summary>
public sealed record TtsAudio(string? Mime, byte[]? Bytes, string EngineLabel, bool UseSystemFallback, string? Reason);

/// <summary>
/// HTTP client for the local TTS pipeline (/voice/tts/*, src/voice/tts-routes.js). Talks to the service on
/// 127.0.0.1; the base URI comes from LocalServiceUrl when Lane 8's helper is present, otherwise the
/// remembered service port. No proxy, no Origin header; settings and model actions live in
/// <see cref="SpeechSynthesisClient.Settings"/>.
/// </summary>
public sealed partial class SpeechSynthesisClient
{
    static readonly HttpClient Http = new(new SocketsHttpHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(20) };

    static Uri BaseUri()
    {
        try
        {
            var t = Type.GetType("codeSkydive.Win.Shell.LocalServiceUrl, codeSkydive");
            var m = t?.GetMethod("Get", BindingFlags.Public | BindingFlags.Static);
            if (m?.Invoke(null, null) is Uri u && u.IsAbsoluteUri) return new Uri(u.AbsoluteUri.TrimEnd('/') + "/");
        }
        catch { /* helper not present yet: fall back to the remembered port */ }
        return new Uri($"http://127.0.0.1:{AppPrefs.Shared.ServicePort}/");
    }

    static Uri Url(string path) => new Uri(BaseUri(), path);

    /// <summary>Loads the selected local TTS model before the first reply; sound is not played.</summary>
    public async Task PrewarmAsync()
    {
        try
        {
            using var resp = await Http.PostAsync(Url("voice/tts/warm"),
                new StringContent("{}", Encoding.UTF8, "application/json"));
        }
        catch { /* warming is an optimization: a failed warm-up falls back to the normal speak request */ }
    }

    /// <summary>Asks the service to speak <paramref name="text"/>; audio bytes return, otherwise a system-voice fallback.</summary>
    public async Task<TtsAudio> SynthesizeAsync(string text, CancellationToken ct = default)
    {
        using var resp = await Http.PostAsync(Url("voice/tts/speak"),
            new StringContent(JsonSerializer.Serialize(new { text }), Encoding.UTF8, "application/json"), ct);
        var mime = resp.Content.Headers.ContentType?.MediaType ?? "";
        var bytes = await resp.Content.ReadAsByteArrayAsync(ct);
        if (mime.StartsWith("audio/", StringComparison.OrdinalIgnoreCase))
        {
            var engine = resp.Headers.TryGetValues("X-TTS-Engine", out var values) ? string.Join(",", values) : "";
            var label = engine switch
            {
                "local" => codeSkydive.Win.Strings.TtsStrings.T("Tts_Local"),
                "cloud" => codeSkydive.Win.Strings.TtsStrings.T("Tts_Cloud"),
                _ => codeSkydive.Win.Strings.TtsStrings.T("Tts_System"),
            };
            return new TtsAudio(mime, bytes, label, false, null);
        }
        // JSON fallback: the service already chose the system voice (or reports why it could not speak).
        var reason = "";
        try
        {
            using var doc = JsonDocument.Parse(bytes);
            var root = doc.RootElement;
            reason = root.TryGetProperty("reason", out var r) ? r.GetString() ?? "" : "";
        }
        catch { /* non-JSON body: keep the system fallback */ }
        return new TtsAudio(null, null, codeSkydive.Win.Strings.TtsStrings.T("Tts_System"), true, reason);
    }
}
