using Microsoft.UI.Dispatching;

namespace codeSkydive.Companion;

/// <summary>
/// Click feedback choreography: on arrival the arrow presses in (0.90 scale), rebounds (1.03) and expands
/// its ripple. The press hold equals Action speed's preGlideExtraMs so the first ripple lands on the real
/// click instant (src/action-speed.js preGlideMsFor), instead of pulsing while the cursor is still gliding.
/// </summary>
internal sealed partial class AgentCursorWindow
{
    double currentGlideSec = 0.17;
    bool pendingPress;
    bool pressAtTarget;
    DispatcherQueueTimer? pressDelayTimer;
    long lastFeedbackTick;
    (byte[] Pixels, int WidthPx, int HeightPx) pressDownFrame = (Array.Empty<byte>(), 0, 0);
    (byte[] Pixels, int WidthPx, int HeightPx) pressReboundFrame = (Array.Empty<byte>(), 0, 0);

    /// <summary>
    /// Schedules click feedback for after arrival. Approach-only pre-positioning (approach: true) glides
    /// without pressing; a later click step at the same point fires feedback immediately.
    /// </summary>
    void ScheduleFeedbackAfterArrival(double delayMs, bool approach, bool atTarget = false)
    {
        pressAtTarget = atTarget;
        pressDelayTimer?.Stop();
        pressDelayTimer = null;
        if (approach) { pendingPress = false; return; }
        if (delayMs <= 1)
        {
            pendingPress = false;
            PlayClickFeedback();
            return;
        }
        pendingPress = true;
        pressDelayTimer = dispatcher.CreateTimer();
        pressDelayTimer.Interval = TimeSpan.FromMilliseconds(delayMs);
        pressDelayTimer.IsRepeating = false;
        pressDelayTimer.Tick += (_, _) =>
        {
            pressDelayTimer?.Stop();
            pressDelayTimer = null;
            if (!pendingPress) return;
            pendingPress = false;
            PlayClickFeedback();
        };
        pressDelayTimer.Start();
    }

    void OnGlideArrived()
    {
        if (!pendingPress) return;
        pendingPress = false;
        pressDelayTimer?.Stop();
        pressDelayTimer = null;
        PlayClickFeedback();
    }

    void PlayClickFeedback()
    {
        if (hwnd == 0 || !visible || baseFrame.Pixels is null || baseFrame.Pixels.Length == 0 || pulseFrames.Length == 0) return;
        var now = Environment.TickCount64;
        if (now - lastFeedbackTick < 100) return; // never stack two ripples on one landing
        lastFeedbackTick = now;

        var pressHold = pressAtTarget ? 14.0 : Math.Max(16.0, AgentCursorMotion.PreGlideExtraMs(global::codeSkydive.Win.Shell.AppPrefs.Shared.ActionSpeed));
        var seq = new List<((byte[] Pixels, int WidthPx, int HeightPx) Frame, double HoldMs)>();
        if (pressDownFrame.Pixels is { Length: > 0 }) seq.Add((pressDownFrame, pressHold));
        if (pressReboundFrame.Pixels is { Length: > 0 }) seq.Add((pressReboundFrame, 24));
        foreach (var f in pulseFrames) if (f.Pixels is { Length: > 0 }) seq.Add((f, 48));
        if (seq.Count == 0) return;
        pulseTimer?.Stop();
        ShowFeedbackFrame(seq, 0);
    }

    void ShowFeedbackFrame(List<((byte[] Pixels, int WidthPx, int HeightPx) Frame, double HoldMs)> seq, int index)
    {
        pulseTimer?.Stop();
        pulseTimer = null;
        if (hwnd == 0 || index >= seq.Count)
        {
            if (hwnd != 0) UploadFrame(baseFrame);
            return;
        }
        UploadFrame(seq[index].Frame);
        pulseTimer = dispatcher.CreateTimer();
        pulseTimer.Interval = TimeSpan.FromMilliseconds(seq[index].HoldMs);
        pulseTimer.IsRepeating = false;
        pulseTimer.Tick += (_, _) => ShowFeedbackFrame(seq, index + 1);
        pulseTimer.Start();
    }

    void StopFeedbackTimers()
    {
        pendingPress = false;
        pressDelayTimer?.Stop();
        pressDelayTimer = null;
        pulseTimer?.Stop();
        pulseTimer = null;
    }
}
