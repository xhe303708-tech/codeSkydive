using System.Text.Json;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Reply narration and approval-prompt TTS hooks (src/voice/tts-config.js). The hook is installed once
/// lazily; every early entry point calls <see cref="EnsureTtsHook"/> before any run can finish.
/// speakMode and speakApprovals are read from the local <c>tts-settings.json</c> on each use, so a poll
/// never has to wait for a network status round-trip.
/// </summary>
public sealed partial class HudModel
{
    bool ttsHooked;

    /// <summary>Engine label shown by the speaker button/menu.</summary>
    public string TtsEngineLabel { get; private set; } = "";

    /// <summary>One-line TTS status for the speaker tooltip.</summary>
    public string TtsStatusText { get; private set; } = "";

    public bool TtsSpeaking { get { EnsureTtsHook(); return SpeechOutput.Shared.TtsSpeaking; } }

    /// <summary>Raised when the TTS speaking state or engine label changes.</summary>
    public event Action? TtsStateChanged;

    void EnsureTtsHook()
    {
        if (ttsHooked) return;
        ttsHooked = true;
        RunEnded += OnTtsRunEnded;
        StepReceived += OnTtsStep;
        SpeechOutput.Shared.TtsStateChanged += () => TtsStateChanged?.Invoke();
    }

    static string ReadSetting(string key, string fallback)
    {
        try
        {
            var file = Path.Combine(AppPrefs.StateDir, "tts-settings.json");
            if (!File.Exists(file)) return fallback;
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            if (doc.RootElement.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String)
                return v.GetString() ?? fallback;
        }
        catch { }
        return fallback;
    }

    static bool ReadSpeakApprovals()
    {
        try
        {
            var file = Path.Combine(AppPrefs.StateDir, "tts-settings.json");
            if (!File.Exists(file)) return true;
            using var doc = JsonDocument.Parse(File.ReadAllText(file));
            return !(doc.RootElement.TryGetProperty("speakApprovals", out var v) && v.ValueKind == JsonValueKind.False);
        }
        catch { return true; }
    }

    static string ReadSpeakMode() => ReadSetting("speakMode", "final");

    void OnTtsRunEnded(string? _)
    {
        try
        {
            if (!AppPrefs.Shared.SpeakReplies || ReadSpeakMode() == "off") return;
            if (Phase is not (HudPhase.Finished or HudPhase.Failed)) return; // manual Stop (Idle) never speaks
            if (IsListening && !IsVoiceMode) return; // never speak into a one-shot push-to-talk microphone
            if (Activity.Contains("Error: stopped", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(Activity.Trim(), "stopped", StringComparison.OrdinalIgnoreCase)) return;
            var reply = CleanForSpeech(Activity);
            if (reply.Length == 0) return;
            TtsEngineLabel = SpeechOutput.Shared.LastTtsEngineLabel ?? "";
            SpeakFireAndForget(reply);
        }
        catch { }
    }

    static string CleanForSpeech(string raw)
    {
        var s = (raw ?? "").Trim();
        if (s.Length == 0) return "";
        if (s.Contains("permission: elevated", StringComparison.OrdinalIgnoreCase))
            return "目标窗口权限受限，暂时无法直接点击。";
        s = System.Text.RegularExpressions.Regex.Replace(s, @"https?://\S+", " ");
        s = System.Text.RegularExpressions.Regex.Replace(s, @"```[\s\S]*?```", " ");
        s = System.Text.RegularExpressions.Regex.Replace(s, @"[`*_#>|]{1,}", " ");
        s = s.Replace("\r", " ").Replace("\n", "。 ");
        s = System.Text.RegularExpressions.Regex.Replace(s, @"\s{2,}", " ").Trim();
        var stack = s.IndexOf("   at ", StringComparison.Ordinal);
        if (stack > 0) s = s[..stack].Trim();
        s = System.Text.RegularExpressions.Regex.Replace(s, @"^(?:error|failed)[:：]\s*", "", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        const int maxChars = 150;
        if (s.Length > maxChars) s = s[..maxChars].TrimEnd('，', ',', '、', ' ') + "。";
        return s;
    }

    void OnTtsStep(string _, string __, ScreenPoint? ___, string line)
    {
        try
        {
            if (!AppPrefs.Shared.SpeakReplies || ReadSpeakMode() != "steps") return;
            if (string.IsNullOrWhiteSpace(line)) return;
            SpeakFireAndForget($"{codeSkydive.Win.Strings.TtsStrings.T("Tts_StepPrefix")} {line.Trim()}");
        }
        catch { }
    }

    void SpeakFireAndForget(string text) => _ = SpeechOutput.Shared.SpeakTextAsync(text);

    /// <summary>
    /// Speaks a newly appeared approval prompt once, only when approval prompts are enabled and the
    /// narration mode is not off. Dispatched to the UI thread; any playback failure is swallowed.
    /// </summary>
    void SpeakApprovalPrompt(string id, string? summary)
    {
        try
        {
            if (!AppPrefs.Shared.SpeakReplies || ReadSpeakMode() == "off" || !ReadSpeakApprovals()) return;
            var text = codeSkydive.Win.Strings.TtsStrings.T("Tts_ApprovalPrompt");
            if (!string.IsNullOrWhiteSpace(summary)) text = $"{text} · {summary.Trim()}";
            dispatcher.TryEnqueue(() =>
            {
                try { _ = SpeechOutput.Shared.SpeakTextAsync(text); } catch { }
            });
        }
        catch { }
    }

    /// <summary>Speaks a short localized test phrase from the Voice settings / speaker menu.</summary>
    public async Task TestSpeakAsync()
    {
        EnsureTtsHook();
        var phrase = codeSkydive.Win.Strings.TtsStrings.T("Tts_TestPhrase");
        TtsEngineLabel = phrase;
        TtsStatusText = SpeechOutput.Shared.LastTtsEngineLabel ?? phrase;
        await SpeechOutput.Shared.SpeakTextAsync(phrase);
    }

    /// <summary>Stops the reply voice at once (barge-in, mic start, speaker off, run stop).</summary>
    public void StopReplySpeech() { EnsureTtsHook(); SpeechOutput.Shared.StopSpeaking(); }
}
