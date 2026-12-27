using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// A finished or failed run's result card goes by itself (issue #41), as macOS <c>OutputExpiry.swift</c>: after
/// <see cref="AppPrefs.MessageSeconds"/> (20 s by default, 2–60 s; a recalled reply stays at least
/// <see cref="ReplyRecall.HoldSeconds"/>) it fades out and the output is dismissed, as its close button does.
/// The pointer over the card pauses the countdown; once it leaves the countdown starts again from the full time.
/// A card that asks the user to act (Sign in, Set up), a queued instruction, a card offering to turn a browser on
/// (issue #65) and a card clicked into to copy text stay. An opened transcript is a reading state, not a hold-forever
/// state: after an idle spell it collapses back to the compact card and the normal countdown starts.
/// </summary>
internal sealed class OutputExpiry
{
    /// <summary>Standard: long enough to notice a card that appeared away from where the user looked, then read two lines.</summary>
    public const int Min = OutputIdle.Min, Max = OutputIdle.Max, Standard = OutputIdle.Standard;
    public static int Clamp(int seconds) => OutputIdle.Clamp(seconds);
    /// <summary>How long an expanded transcript may sit idle before it auto-collapses (at least 10 s, at most 60 s).</summary>
    public static int OpenIdleSeconds(int messageSeconds) => OutputIdle.OpenIdleSeconds(messageSeconds);

    const double FadeMs = 400;

    readonly HudModel model;
    readonly nint hwnd;
    readonly Window window;
    readonly UIElement content;
    readonly Action<double> setFade;
    /// <summary>The transparent room around the card inside the window, in physical pixels.</summary>
    readonly Func<int> marginPx;
    readonly DispatcherQueueTimer timer;
    DateTime? since;
    DateTime? fadeStart;
    DateTime? openSince;
    bool armed;

    public OutputExpiry(HudModel model, Window window, nint hwnd, UIElement content, Func<int> marginPx, Action<double>? setFade = null)
    {
        this.model = model;
        this.window = window;
        this.hwnd = hwnd;
        this.content = content;
        this.setFade = setFade ?? (v => content.Opacity = v);
        this.marginPx = marginPx;
        timer = window.DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(50);
        timer.Tick += (_, _) => Tick();
    }

    /// <summary>The card has just appeared: its countdown starts.</summary>
    public void Arm()
    {
        Disarm();
        armed = true;
        since = DateTime.UtcNow;
        timer.Start();
    }

    /// <summary>The card went (closed, a new run, expired): no countdown, full opacity for the next one.</summary>
    public void Disarm()
    {
        armed = false;
        timer.Stop();
        since = null;
        fadeStart = null;
        openSince = null;
        setFade(1);
    }

    /// <summary>The card asks the user to act (or waits on the service): it must not go by itself.</summary>
    bool Held =>
        model.Phase is not (HudPhase.Finished or HudPhase.Failed) // queued waits for the service
        || model.OffersSignIn || model.OffersSetup || model.OffersBrowser is not null || model.VoiceFix != SpeechTrouble.None;

    /// <summary>Explicit interaction with the card (scroll, click, key) restarts the expanded transcript's idle grace.</summary>
    public void Touch() { if (model.OutputOpen) openSince = DateTime.UtcNow; }

    bool Hovered()
    {
        if (!HudWin32.GetCursorPos(out var p)) return false;
        var pos = window.AppWindow.Position;
        var size = window.AppWindow.Size;
        var m = marginPx();
        return p.X >= pos.X + m && p.X < pos.X + size.Width - m && p.Y >= pos.Y + m && p.Y < pos.Y + size.Height - m;
    }

    void Tick()
    {
        if (!armed) return;
        var now = DateTime.UtcNow;
        if (fadeStart is { } f)
        {
            var t = (now - f).TotalMilliseconds / FadeMs;
            setFade(Math.Max(0, 1 - t));
            if (t < 1) return;
            // The window hides first (OutputFloat.Vanish), then Disarm brings the opacity back for the next card.
            armed = false;
            timer.Stop();
            model.DismissOutput(expired: true);
            return;
        }
        if (model.OutputOpen)
        {
            // Reading an expanded transcript must never pin the popup on screen forever: after an idle spell (even
            // with the cursor resting on the card or the window focused) collapse to the compact card, then let the
            // normal countdown (or the user-action hold) apply. Only explicit interaction (Touch) restarts this grace.
            if (openSince is not { } opened) { openSince = now; return; }
            if ((now - opened).TotalSeconds < OpenIdleSeconds(AppPrefs.Shared.MessageSeconds)) return;
            openSince = null;
            since = null;
            model.SetOutputOpen(false);
            return;
        }
        openSince = null;
        if (Held) { since = null; return; }
        // The compact card's countdown pauses while the pointer is over it or the user clicked into it to copy.
        if (Hovered() || HudWin32.GetForegroundWindow() == hwnd) { since = null; return; }
        if (since is not { } start) { since = now; return; }
        // Read each tick: a new value from Settings applies to the card already on screen.
        if ((now - start).TotalSeconds >= Math.Max(Clamp(AppPrefs.Shared.MessageSeconds), model.Recall.Hold)) fadeStart = now;
    }
}
