namespace codeSkydive.CommandBar;

/// <summary>Card/transcript timing policy, kept free of WinUI types so it can be tested without an XAML runtime.</summary>
internal static class OutputIdle
{
    /// <summary>Result card lifetime bounds: 20 s by default, 2–60 s from Settings.</summary>
    public const int Min = 2, Max = 60, Standard = 20;
    /// <summary>An expanded transcript collapses after at least this long idle, even with a 2 s message setting.</summary>
    public const int OpenMinSeconds = 10;

    public static int Clamp(int seconds) => Math.Clamp(seconds, Min, Max);

    public static int OpenIdleSeconds(int messageSeconds) => Math.Max(OpenMinSeconds, Clamp(messageSeconds));
}
