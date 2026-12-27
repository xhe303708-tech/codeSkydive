namespace codeSkydive.CommandBar;

/// <summary>
/// Probe policy for a quiet active run, kept free of WinUI types for deterministic tests.
/// An active run stays; a run the service no longer names ends after <see cref="LostPolls"/> consecutive probes; a
/// silent service ends after <see cref="DownPolls"/> consecutive probes. A service that does not report the agent
/// field at all (older versions) is treated as active so it is never falsely ended.
/// </summary>
internal static class RunWatchPolicy
{
    public enum Outcome { Keep, FinishLost, FinishService }

    public const int LostPolls = 2, DownPolls = 8;

    public static Outcome Next(bool serviceAnswered, bool runReported, string? activeRun, string runId, ref int lost, ref int down)
    {
        if (!serviceAnswered)
        {
            lost = 0;
            if (++down >= DownPolls) { down = 0; return Outcome.FinishService; }
            return Outcome.Keep;
        }
        down = 0;
        if (!runReported) { lost = 0; return Outcome.Keep; } // legacy /health without agent.active_run: cannot tell
        if (activeRun == runId) { lost = 0; return Outcome.Keep; }
        if (++lost >= LostPolls) { lost = 0; return Outcome.FinishLost; }
        return Outcome.Keep;
    }
}
