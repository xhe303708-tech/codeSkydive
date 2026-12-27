namespace codeSkydive.CommandBar;

/// <summary>
/// Transcript hygiene for the output card: progress words the capsule already shows ("规划中…" / "规划中",
/// "Planning…" / "Planning") must not pile up as duplicate rows, and the transcript stays bounded.
/// </summary>
internal static class HudTranscript
{
    public const int MaxLines = 80;

    static readonly char[] TailNoise = ['…', '.', '。', '!', '！', '?', '？', ' ', '\t'];

    /// <summary>Comparison form of a row: collapsed whitespace, no trailing ellipsis/period noise, case-folded.</summary>
    public static string Fold(string? line)
    {
        var s = (line ?? "").Trim();
        if (s.Length == 0) return "";
        s = string.Join(' ', s.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)).TrimEnd(TailNoise);
        return s.ToLowerInvariant();
    }

    public static bool Same(string? a, string? b)
    {
        var fa = Fold(a);
        return fa.Length > 0 && fa == Fold(b);
    }

    /// <summary>Adds a row unless it repeats the previous one (ignoring trailing ellipsis/period noise), bounded to 80 rows.</summary>
    public static void Note(List<string> transcript, string? line)
    {
        if (string.IsNullOrWhiteSpace(line)) return;
        if (transcript.Count > 0 && Same(transcript[^1], line))
        {
            transcript[^1] = line; // keep the newest wording ("规划中…" -> "规划中")
            return;
        }
        transcript.Add(line);
        if (transcript.Count > MaxLines) transcript.RemoveRange(0, transcript.Count - MaxLines);
    }
}
