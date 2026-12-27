using Microsoft.UI.Dispatching;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Ends the bar's run when the service no longer has it: the run's final event never arrives when the service
/// restarts during the run (Settings &gt; Model "Save and restart", a crash, a bad config) or stops. Without this
/// the bar showed the run as thinking until the user pressed Stop.
/// </summary>
public sealed partial class HudModel
{
    /// <summary>No SSE event for this long triggers an immediate health probe instead of waiting for the 4 s poll.</summary>
    const double GapSeconds = 4;
    int lostPolls, downPolls;
    DateTime lastEventAt, lastProbeAt = DateTime.MinValue;
    bool probeInFlight;
    DispatcherQueueTimer? runWatchTimer;

    void StartRunWatch()
    {
        runWatchTimer = dispatcher.CreateTimer();
        runWatchTimer.Interval = TimeSpan.FromSeconds(1);
        runWatchTimer.Tick += async (_, _) => await WatchTickAsync();
        runWatchTimer.Start();
    }

    void StopRunWatch() { runWatchTimer?.Stop(); runWatchTimer = null; }

    /// <summary>A new run begins: its event clock starts and earlier missing-probe counts do not apply.</summary>
    void BeginRunWatch()
    {
        lastEventAt = DateTime.UtcNow;
        lastProbeAt = DateTime.MinValue;
        lostPolls = downPolls = 0;
        probeInFlight = false;
    }

    /// <summary>An SSE event for the current run arrived: reset the missing-probe counters.</summary>
    void NoteRunEvent()
    {
        lastEventAt = DateTime.UtcNow;
        lostPolls = downPolls = 0;
    }

    /// <summary>
    /// While a run is active and its event stream has gone quiet (SSE reconnect, service restart, dropped final),
    /// probe GET /health right away. A run the service no longer names ends after <see cref="RunWatchPolicy.LostPolls"/>
    /// probes; a silent service ends after <see cref="RunWatchPolicy.DownPolls"/> probes. An active run is never
    /// killed just for being slow, and a service that omits <c>agent.active_run</c> (older builds) is left alone.
    /// </summary>
    async Task WatchTickAsync()
    {
        if (Phase != HudPhase.Running || runId is null || probeInFlight) return;
        var now = DateTime.UtcNow;
        if ((now - lastEventAt).TotalSeconds < GapSeconds || (now - lastProbeAt).TotalSeconds < 1) return;
        probeInFlight = true;
        lastProbeAt = now;
        var h = await client.HealthAsync(cts.Token);
        probeInFlight = false;
        if (Phase != HudPhase.Running) return;
        WatchRun(h);
    }

    void WatchRun(HealthStatus? h)
    {
        if (Phase != HudPhase.Running || runId is null) { lostPolls = downPolls = 0; return; }
        var outcome = RunWatchPolicy.Next(h is not null, h?.Run is not null, h?.Run?.ActiveRun, runId, ref lostPolls, ref downPolls);
        if (outcome == RunWatchPolicy.Outcome.FinishLost) Finish(runId, false, Loc.T("Bar_RunLost"));
        else if (outcome == RunWatchPolicy.Outcome.FinishService) Finish(runId, false, Loc.T("Bar_ServiceStopped"));
    }
}
