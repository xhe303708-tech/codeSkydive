namespace codeSkydive.Companion;

/// <summary>
/// Action speed glide parameters (Deliberate / Balanced / Fast) for the agent cursor. The formula in
/// <see cref="GlideMs"/> mirrors glideMsForDistance in src/action-speed.js so Node's pre-click wait and
/// the cursor's glide stay in lockstep (Balanced keeps the legacy 170 ms floor).
/// </summary>
internal static class AgentCursorMotion
{
    static (double Base, double PerPx, double Min, double Max, double Extra) Profile(string? speed) => speed switch
    {
        "deliberate" => (200, 0.28, 240, 380, 60),
        "fast" => (80, 0.09, 105, 190, 15),
        _ => (130, 0.16, 170, 300, 25),
    };

    /// <summary>Cursor glide duration in milliseconds for a distance measured in physical pixels.</summary>
    public static double GlideMs(double distancePx, string? speed)
    {
        var (b, per, min, max, _) = Profile(speed);
        return Math.Round(Math.Clamp(b + per * Math.Max(0, distancePx), min, max));
    }

    public static double PreGlideExtraMs(string? speed) => Profile(speed).Extra;

    /// <summary>
    /// Total pre-click lead time used when the cursor materialises directly at a click target: matches
    /// preGlideMsFor(0, speed) in src/action-speed.js so the press feedback lands with the real click.
    /// </summary>
    public static double InitialArrivalMs(string? speed) => GlideMs(0, speed) + PreGlideExtraMs(speed);
}
