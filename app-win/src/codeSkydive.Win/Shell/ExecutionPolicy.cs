using System.Text.Json;

namespace codeSkydive.Win.Shell;

/// <summary>
/// File-backed three-tier operation confirmation policy (<c>execution-permission.json</c>, plan §4).
/// Readers tolerate missing/malformed files; writes are atomic (tmp + move). Invalid modes fall back to
/// <c>ask-risky</c>. Shared by the HUD dropdown and the Settings permission pane so both read one source of truth.
/// </summary>
public static class ExecutionPolicy
{
    public const string AlwaysAsk = "always-ask";
    public const string AskRisky = "ask-risky";
    public const string AllowAll = "allow-all";

    public static readonly string[] Modes = [AlwaysAsk, AskRisky, AllowAll];

    public static string ModeFilePath => Path.Combine(AppPrefs.StateDir, "execution-permission.json");

    /// <summary>Coerces any unknown/null/empty value to the <c>ask-risky</c> default.</summary>
    public static string Normalize(string? mode) =>
        Modes.Contains(mode, StringComparer.Ordinal) ? mode! : AskRisky;

    /// <summary>Current mode from disk; <c>ask-risky</c> when the file is absent or corrupt.</summary>
    public static string ReadMode()
    {
        try
        {
            if (!File.Exists(ModeFilePath)) return AskRisky;
            using var doc = JsonDocument.Parse(File.ReadAllText(ModeFilePath));
            var mode = doc.RootElement.TryGetProperty("mode", out var m) && m.ValueKind == JsonValueKind.String
                ? m.GetString() : null;
            return Normalize(mode);
        }
        catch { return AskRisky; }
    }

    /// <summary>Atomically writes <paramref name="mode"/> with an epoch-ms timestamp.</summary>
    public static void WriteMode(string mode)
    {
        var clean = Normalize(mode);
        try
        {
            Directory.CreateDirectory(AppPrefs.StateDir);
            var tmp = ModeFilePath + $".tmp.{Environment.ProcessId}";
            var payload = new Dictionary<string, object?>
            {
                ["mode"] = clean,
                ["updatedAt"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            };
            File.WriteAllText(tmp, JsonSerializer.Serialize(payload));
            File.Move(tmp, ModeFilePath, overwrite: true);
        }
        catch { /* Best-effort: the in-memory HUD state still updates optimistically. */ }
    }
}
