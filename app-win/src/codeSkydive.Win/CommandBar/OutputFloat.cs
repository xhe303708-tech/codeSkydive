using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;
using Windows.Foundation;

namespace codeSkydive.CommandBar;

/// <summary>The output card's floating window: under the bar (or the agent's last cursor), hugs collapsed text, expands
/// to a bounded transcript, stays put when dragged and takes focus only when clicked.</summary>
internal sealed partial class OutputFloat : IDisposable
{
    const double MarginDip = 5;
    const double MaxCardDip = OutputCard.MaxCardWidth; // must match: 330 clipped the expanded card's right side
    const double UnderTipDip = 60;
    const double OverTipDip = 18;
    /// <summary>Vertical reach of the glass cursor badge and capsule above the card when the bar itself is away.</summary>
    const double BadgeReachDip = 106;

    readonly HudModel model;
    readonly Func<(int X, int Y, int W, int H)> barFrame;
    readonly Func<bool> barVisible;
    readonly Window window; readonly ClearBackdrop clearBackdrop = new();
    readonly nint hwnd;
    readonly OutputCard card;
    readonly Grid contentHost;
    readonly Canvas scaleHost;
    readonly ScaleTransform scaleTransform = new();
    /// <summary>Fades a finished result out after AppPrefs.MessageSeconds (issue #41).</summary>
    readonly OutputExpiry expiry;
    ScreenPoint? lastTip;
    HudPhase lastPhase = HudPhase.Idle;
    bool lastOutputOpen;
    double scale = 1.0;
    bool visible;
    bool pinned;
    bool resizeQueued;
    int placedX, placedY, placedW, placedH;

    public OutputFloat(HudModel model, Func<(int X, int Y, int W, int H)> barFrame, Func<bool> barVisible)
    {
        this.model = model;
        this.barFrame = barFrame;
        this.barVisible = barVisible;

        window = new Window { Title = "codeSkydive Output", SystemBackdrop = clearBackdrop };
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(window);
        HudWin32.ConfigureFloatingWindow(window, hwnd, noActivate: true);

        card = new OutputCard(
            onToggleExpand: () =>
            {
                model.SetOutputOpen(!model.OutputOpen);
            },
            onDismiss: () => model.DismissOutput(),
            onDragStarted: BeginDrag,
            onRequestFocus: TakeFocusForCopy,
            onSignIn: () => model.OpenAccount?.Invoke(),
            onSetup: () => { if (model.VoiceFix != SpeechTrouble.None) model.FixVoice(); else model.OpenSetup?.Invoke(); });
        card.SizeChanged += (_, _) => { if (visible) QueueResize(); };

        contentHost = new Grid
        {
            Padding = new Thickness(MarginDip),
            RequestedTheme = ElementTheme.Light,
            HorizontalAlignment = HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Top,
        };
        contentHost.Children.Add(card);
        contentHost.RenderTransform = scaleTransform;
        contentHost.RenderTransformOrigin = new Point(0, 0);

        scaleHost = new Canvas { Background = new SolidColorBrush(Colors.Transparent) };
        scaleHost.Children.Add(contentHost);
        window.Content = scaleHost;
        window.SystemBackdrop = clearBackdrop;
        HudLightGlass.ApplyCaptureAffinity(hwnd);

        expiry = new OutputExpiry(model, window, hwnd, contentHost,
            () => (int)Math.Round(MarginDip * scale * Math.Max(96u, HudWin32.GetDpiForWindow(hwnd)) / 96.0), FadeFrame);
        scaleHost.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((_, _) => expiry.Touch()), true);
        scaleHost.AddHandler(UIElement.PointerWheelChangedEvent, new PointerEventHandler((_, _) => expiry.Touch()), true);
        scaleHost.KeyDown += (_, _) => expiry.Touch();
        model.StateChanged += OnModelChanged;
        model.Recalled += OnRecalled;
        // Clicking away from an expanded transcript (for example after selecting text) collapses it back to the
        // compact card; the idle countdown then fades that out, so a focused card can never stay forever.
        window.Activated += (_, e) =>
        {
            if (e.WindowActivationState == WindowActivationState.Deactivated && visible) model.SetOutputOpen(false);
            else if (e.WindowActivationState != WindowActivationState.Deactivated) expiry.Touch();
        };
    }

    /// <summary>Records where the bar's run acted (physical screen pixels) so the result appears under the cursor there.</summary>
    public void Follow(ScreenPoint pointPx)
    {
        lastTip = pointPx;
        if (!visible || pinned || AppPrefs.Shared.ResultsAtBar) return;
        var (wPx, hPx) = MeasurePixelSize(HudWin32.MonitorDpiAt((int)Math.Round(pointPx.X), (int)Math.Round(pointPx.Y)));
        var (x, y) = FrameNear(pointPx, wPx, hPx);
        if (Math.Abs(x - placedX) <= 4 && Math.Abs(y - placedY) <= 4) return;
        placedX = x; placedY = y; placedW = wPx; placedH = hPx;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, wPx, hPx, HudWin32.SWP_NOACTIVATE);
        ApplyCardRegion(wPx, hPx, HudWin32.MonitorDpiAt(x + wPx / 2, y));
        UpdateBackdropShapes();
    }

    /// <summary>
    /// An agent's step lands at <paramref name="pointPx"/> (physical screen pixels). When the card lies over that
    /// point it gives way: a background click there must reach the app below, and some controls (a WinForms button)
    /// ignore a click while another window covers them; the helper waits for the card before it clicks. The card
    /// moves under the command bar, or is dismissed when it would cover the point there too.
    /// </summary>
    public void Dodge(ScreenPoint pointPx)
    {
        if (!visible || !Covers(placedX, placedY, placedW, placedH, pointPx)) return;
        var (x, y) = FrameUnderBar(placedW, placedH, Math.Max(96u, HudWin32.GetDpiForWindow(hwnd)));
        if (Covers(x, y, placedW, placedH, pointPx))
        {
            // A queued task waits on the card; dismissing would drop it.
            if (model.Phase != HudPhase.Queued) model.DismissOutput();
            return;
        }
        placedX = x; placedY = y; pinned = true;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, placedW, placedH, HudWin32.SWP_NOACTIVATE);
        ApplyCardRegion(placedW, placedH, HudWin32.MonitorDpiAt(x + placedW / 2, y));
        UpdateBackdropShapes();
    }

    /// <summary>Whether the window rect, with a little slack for the edge of a control beside it, holds the point.</summary>
    static bool Covers(int x, int y, int w, int h, ScreenPoint p)
    {
        const int Slack = 12;
        return p.X >= x - Slack && p.X < x + w + Slack && p.Y >= y - Slack && p.Y < y + h + Slack;
    }

    public void SetScale(double value)
    {
        scale = HudScale.Clamp(value);
        scaleTransform.ScaleX = scaleTransform.ScaleY = scale;
        if (visible) ResizeForContent();
    }

    void OnModelChanged()
    {
        var phase = model.Phase;
        if (phase == HudPhase.Running && lastPhase != HudPhase.Running) lastTip = null;
        var openChanged = model.OutputOpen != lastOutputOpen;
        lastPhase = phase;
        lastOutputOpen = model.OutputOpen;

        if ((global::codeSkydive.Win.Shell.ShellApp.QuietMode || global::codeSkydive.Win.Shell.ShellApp.GameFocusActive) || model.IsListening || phase is HudPhase.Idle or HudPhase.Running)
        {
            BeginVanish();
            return;
        }

        card.Update(model);
        if (!visible) Appear();
        else if (openChanged) { ResizeForContent(); PlayLayoutMotion(model.OutputOpen); }
        else QueueResize();
    }

    void Appear()
    {
        pinned = false;
        HudWin32.SetNoActivate(hwnd, true);
        var near = AppPrefs.Shared.ResultsAtBar ? null : lastTip;
        var anchor = near is { } t ? ((int)Math.Round(t.X), (int)Math.Round(t.Y)) : BarAnchor();
        var dpi = HudWin32.MonitorDpiAt(anchor.Item1, anchor.Item2);
        var (wPx, hPx) = MeasurePixelSize(dpi);
        var (x, y) = near is { } tip ? FrameNear(tip, wPx, hPx) : FrameUnderBar(wPx, hPx, dpi);
        placedX = x; placedY = y; placedW = wPx; placedH = hPx;
        visible = true;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, wPx, hPx, HudWin32.SWP_NOACTIVATE);
        window.AppWindow.Show(activateWindow: false);
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, wPx, hPx,
            HudWin32.SWP_NOACTIVATE | HudWin32.SWP_SHOWWINDOW);
        ApplyCardRegion(wPx, hPx, dpi);
        UpdateBackdropShapes();
        expiry.Arm();
        PlayAppearMotion();
        QueueResize();
    }

    void Vanish()
    {
        if (!visible) return;
        visible = false;
        pinned = false;
        StopMotionOnHide();
        HudWin32.SetNoActivate(hwnd, true);
        try { window.AppWindow.Hide(); } catch { }
        HudWin32.ShowWindow(hwnd, HudWin32.SW_HIDE);
        expiry.Disarm();
    }

    /// <summary>Coalesces the resize requests of a burst of state updates into one measurement and HWND move.</summary>
    void QueueResize()
    {
        if (resizeQueued) return;
        resizeQueued = true;
        window.DispatcherQueue.TryEnqueue(() => { resizeQueued = false; ResizeForContent(); });
    }

    void ResizeForContent()
    {
        if (!visible) return;
        var dpi = Math.Max(96u, HudWin32.GetDpiForWindow(hwnd));
        var (wPx, hPx) = MeasurePixelSize(dpi);
        if (Math.Abs(wPx - placedW) <= 1 && Math.Abs(hPx - placedH) <= 1)
            return;
        var (x, y) = ClampToMonitor(placedX, placedY, wPx, hPx, placedX + wPx / 2, placedY);
        placedX = x; placedY = y; placedW = wPx; placedH = hPx;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, wPx, hPx, HudWin32.SWP_NOACTIVATE);
        ApplyCardRegion(wPx, hPx, dpi);
        UpdateBackdropShapes();
    }

    (int W, int H) MeasurePixelSize(uint dpi)
    {
        // Measure real card DesiredSize in both axes: compact short answers hug content, open cards fit the transcript.
        card.Measure(new Size(MaxCardDip, double.PositiveInfinity));
        var cardW = Math.Clamp(card.DesiredSize.Width, 260, MaxCardDip);
        var cardH = Math.Max(44, Math.Ceiling(card.DesiredSize.Height));
        var pxScale = scale * dpi / 96.0;
        var dipW = cardW + 2 * MarginDip;
        var dipH = cardH + 2 * MarginDip;
        return ((int)Math.Ceiling(dipW * pxScale), (int)Math.Ceiling(dipH * pxScale));
    }

    (int X, int Y) FrameNear(ScreenPoint tip, int wPx, int hPx)
    {
        var dpi = HudWin32.MonitorDpiAt((int)Math.Round(tip.X), (int)Math.Round(tip.Y));
        var pxScale = scale * dpi / 96.0;
        var m = MarginDip * pxScale;
        var x = (int)Math.Round(tip.X - m - 8 * pxScale);
        var y = (int)Math.Round(tip.Y + UnderTipDip * pxScale - m);
        var work = HudPlacement.WorkAreaAt((int)Math.Round(tip.X), (int)Math.Round(tip.Y));
        if (y + hPx > work.Bottom)
            y = (int)Math.Round(tip.Y - OverTipDip * pxScale - hPx + m);
        return ClampToMonitor(x, y, wPx, hPx, (int)Math.Round(tip.X), (int)Math.Round(tip.Y));
    }

    (int X, int Y) FrameUnderBar(int wPx, int hPx, uint dpi)
    {
        var bar = barFrame();
        var pxScale = scale * dpi / 96.0;
        var x = bar.X + (bar.W - wPx) / 2;
        // With the bar away, RunBadge's mark and capsule hang from the bar's top edge: the card goes under them.
        // Keep a clear gap below the capsule's bottom edge so card edges/close button never peek out behind it.
        var under = barVisible() ? bar.Y + bar.H : bar.Y + (int)Math.Round(BadgeReachDip * pxScale);
        var y = under + (int)Math.Round(6 * pxScale);
        return ClampToMonitor(x, y, wPx, hPx, bar.X + bar.W / 2, under);
    }

    (int X, int Y) BarAnchor()
    {
        var bar = barFrame();
        return (bar.X + bar.W / 2, bar.Y + bar.H);
    }

    static (int X, int Y) ClampToMonitor(int x, int y, int wPx, int hPx, int refX, int refY)
    {
        var work = HudPlacement.WorkAreaAt(refX, refY);
        var cx = Math.Clamp(x, work.Left, Math.Max(work.Left, work.Right - wPx));
        var cy = Math.Clamp(y, work.Top, Math.Max(work.Top, work.Bottom - hPx));
        return (cx, cy);
    }

    void BeginDrag()
    {
        HudPointerMover.Track(window, hwnd, () =>
        {
            var pos = window.AppWindow.Position;
            placedX = pos.X;
            placedY = pos.Y;
            pinned = true;
        });
    }

    void TakeFocusForCopy()
    {
        HudWin32.SetNoActivate(hwnd, false);
        HudFocus.TakeForeground(hwnd);
    }

    void UpdateBackdropShapes() { } // Output card uses a clear SystemBackdrop; XAML draws the card surface.

    public void Dispose()
    {
        model.StateChanged -= OnModelChanged;
        model.Recalled -= OnRecalled;
        visible = false;
        window.Close();
    }
}
