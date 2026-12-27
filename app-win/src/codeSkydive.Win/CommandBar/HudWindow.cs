using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Companion;
using codeSkydive.Win.Settings;
using codeSkydive.Win.Shell;
using WinRT.Interop;
namespace codeSkydive.CommandBar;
/// <summary>
/// Borderless, topmost, light-frosted command bar window. Window bounds always follow the real measured size of
/// <see cref="HudView"/> (never a hardcoded 600x136 box with reserved menu space), so content is never clipped and
/// no empty backdrop band hangs underneath. Dragging uses XAML pointer capture-free cursor tracking over non-controls.
/// </summary>
public sealed partial class HudWindow : IDisposable
{
    readonly Window window;
    readonly HudBackdrop backdrop = new();
    readonly ClearBackdrop clearBackdrop = new();
    readonly nint hwnd;
    readonly HudView view;
    readonly Canvas scaleHost;
    readonly ScaleTransform scaleTransform = new();
    readonly PanelFlight flight;
    readonly HotkeyCenter hotkeys;
    readonly VoiceKeyMonitor voiceKey;
    readonly CursorCompanion companion;
    readonly GuideOverlay guideOverlay;
    readonly RunBadge runBadge;
    readonly OutputFloat outputFloat;
    readonly TaskBoard board = new();
    nint previousForeground;
    double scale = 1.0;
    bool visible;
    /// <summary>The bar hid itself for a run (HideForRun), so a finished task should bring it back for follow-ups.</summary>
    bool collapsedForRun;
    int placedX, placedY, placedW, lastH;
    bool hasPlaced;
    bool hasUserDragged;
    bool hasCliScale;
    bool focusPending;
    bool resizeQueued;
    public HudModel Model { get; }
    public bool IsVisible => visible;
    public HudWindow(string serviceUrl = "http://127.0.0.1:18790", Action? onOpenSettings = null, Action? onOpenSetup = null)
    {
        window = new Window { Title = "codeSkydive Command Bar", SystemBackdrop = new ClearBackdrop() };
        hwnd = WindowNative.GetWindowHandle(window);
        HudWin32.ConfigureFloatingWindow(window, hwnd, noActivate: false);
        RegisterDragSubclass();
        Model = new HudModel(window.DispatcherQueue, serviceUrl);
        companion = new CursorCompanion(window.DispatcherQueue);
        guideOverlay = new GuideOverlay(new AgentClient(serviceUrl), window.DispatcherQueue);
        runBadge = new RunBadge(Model, () => Show(takeKey: true), () => visible, BarFramePx);
        outputFloat = new OutputFloat(Model, BarFramePx, () => visible);
        view = new HudView(Model, board, onOpenSettings ?? (() => { }), QueueResizeForContent);
        view.AttachOwner(this);
        Model.OpenAccount = () => { VoiceMenuCard.RequestAccountPane(); onOpenSettings?.Invoke(); };
        Model.TurnOnBrowser = id => { BrowserControl.RequestConfirm(id); SettingsPanes.Request(SettingsPaneId.Browsers); onOpenSettings?.Invoke(); };
        Model.OpenSetup = onOpenSetup; Model.OpenSettings = onOpenSettings; CreditsWatch.OpenAccount = Model.OpenAccount;
        view.EscapeRequested += HandleEscape; view.InputPressed += () => { if (visible) OnInputFocused(); };
        view.RenderTransform = new TransformGroup { Children = { flightScale, scaleTransform, appearTranslate } };
        view.RenderTransformOrigin = new Windows.Foundation.Point(0, 0);
        scaleHost = new Canvas { Background = new SolidColorBrush(Colors.Transparent) };
        scaleHost.Children.Add(view);
        flight = SetUpFlight();
        window.Content = scaleHost;
        RegisterPointerDrag(scaleHost);
        if (HudPlacement.LoadSaved() is { } savedPos)
        {
            placedX = savedPos.X;
            placedY = savedPos.Y;
            (placedW, lastH) = TargetPixelSize();
            hasPlaced = true;
            hasUserDragged = true;
        }
        ApplyNativeMaterial();
        view.SizeChanged += (_, _) => { if (visible) QueueResizeForContent(); };
        ApplyCliScale();
        hotkeys = new HotkeyCenter(hwnd);
        hotkeys.RegisterFromPrefs(summon: Toggle, stop: () => Model.Stop());
        view.Refresh(); GuardClose();
        voiceKey = new VoiceKeyMonitor(window.DispatcherQueue);
        WatchVoiceKey();
        WireModelEvents();
        StartDoubleEscWatcher();
        window.Activated += (_, e) => OnActivated(e);
    }
    public void Toggle()
    {
        // A bar left visible after a finished task was shown without focus; the summon hotkey should bring it
        // forward for the next instruction instead of hiding it. Only a focused bar toggles off.
        if (visible && HudWin32.GetForegroundWindow() == hwnd) Hide();
        else Show(takeKey: true);
    }
    public void Show(bool takeKey = true, bool listenOnOpen = true) => Show(takeKey, anchor: null, listenOnOpen: listenOnOpen, explicitUser: false);
    public void Show(bool takeKey, (int X, int Y)? anchor, bool listenOnOpen = true, bool explicitUser = false)
    {
        if (global::codeSkydive.Win.Shell.ShellApp.QuietMode || global::codeSkydive.Win.Shell.ShellApp.GameFocusActive)
        {
            if (!explicitUser) return;
            if (global::codeSkydive.Win.Shell.ShellApp.QuietMode)
                global::codeSkydive.Win.Shell.ShellApp.LeaveQuietMode();
        }
        if (flight.IsLanding) flight.Cancel();
        collapsedForRun = false;
        var fg = HudWin32.GetForegroundWindow();
        if (fg != 0 && fg != hwnd) previousForeground = fg;
        CreditsWatch.Poke();
        HudWin32.SetNoActivate(hwnd, !takeKey);
        // Always show through AppWindow first so WinUI's ContentIsland / DesktopChildSiteBridge unhides in sync
        // (raw ShowWindow(SW_HIDE) in Hide left AppWindow thinking it was already visible).
        window.AppWindow.Show(activateWindow: false);
        HudWin32.ShowWindow(hwnd, HudWin32.SW_SHOWNOACTIVATE);
        view.Opacity = 1;
        appearTranslate.Y = 0;
        InvalidateMeasureCache();
        view.ResetQuickCard();
        PositionAndResize();
        var (flightW, flightH) = TargetPixelSize();
        flight.Prepare(anchor, flightW, flightH);
        if (takeKey)
        {
            window.Activate();
            TakeKeyboard();
            if (listenOnOpen && AppPrefs.Shared.ListenOnOpen && !Model.IsListening && !Model.IsVoiceMode) Model.ToggleListening();
        }
        if (window.AppWindow.Presenter is OverlappedPresenter p) p.IsAlwaysOnTop = !HudWin32.SteppedBack;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, 0, 0, 0, 0,
            HudWin32.SWP_NOMOVE | HudWin32.SWP_NOSIZE | (takeKey ? 0u : HudWin32.SWP_NOACTIVATE) | HudWin32.SWP_SHOWWINDOW);
        visible = true;
        EnsureVisibleContentSoon();
        MarkShown();
        if (anchor is null) { UpdateBackdropShapes(); PlayAppearFade(); }
        flight.Launch(placedX, placedY, flightW, flightH);
        runBadge.Sync();
        outputFloat.BarChanged();
        var cli = Environment.GetCommandLineArgs();
        if (cli.Any(a => a.Equals("--agent-menu-open", StringComparison.OrdinalIgnoreCase)))
            view.SetAgentMenuOpen(true);
        if (cli.Any(a => a.Equals("--voice-menu-open", StringComparison.OrdinalIgnoreCase)))
            view.SetVoiceMenuOpen(true);
        if (cli.Any(a => a.Equals("--permission-menu-open", StringComparison.OrdinalIgnoreCase)))
            view.SetPermissionMenuOpen(true);
        window.DispatcherQueue.TryEnqueue(() => { view.Refresh(); ResizeForContent(); });
    }
    public void Hide()
    {
        if (!visible) return;
        if (Model.IsVoiceMode) Model.ExitVoiceMode(); // a hidden command bar must never leave an invisible session listening
        collapsedForRun = false;
        visible = false;
        Model.SetOutputOpen(false); // an expanded output transcript collapses when the bar is tucked away
        InvalidateMeasureCache();
        view.ResetQuickCard();
        focusPending = false;
        var (w, h) = TargetPixelSize();
        var landed = false;
        void LandNow()
        {
            if (landed || visible) return; // A reopen before the timer fired keeps the bar visible.
            landed = true;
            try { window.AppWindow.Hide(); } catch { }
            HudWin32.ShowWindow(hwnd, HudWin32.SW_HIDE);
            backdrop.OnHidden();
            RestorePreviousForeground();
            runBadge.Sync();
            outputFloat.BarChanged();
            CreditsWatch.BarClosed();
        }
        // Direct hide, with a message-pump timer fallback so SW_HIDE never depends on a Storyboard completing.
        if (flight.Anchor is not null && Design.Motion.SkydiveMotion.Enabled)
        {
            flight.Land(placedX, placedY, w, h, LandNow);
            LandFallback(LandNow, 600);
        }
        else
        {
            PlayDisappearFade(LandNow);
            LandFallback(LandNow, 250);
        }
    }
    void HideForRun()
    {
        visible = false;
        view.ResetQuickCard();
        focusPending = false;
        try { window.AppWindow.Hide(); } catch { }
        HudWin32.ShowWindow(hwnd, HudWin32.SW_HIDE);
        backdrop.OnHidden();
        RestorePreviousForeground();
    }
    public void StepScale(int steps) { hasCliScale = false; SetScale(HudScale.Stepped(scale, steps)); }
    public void SetScale(double value)
    {
        if (hasCliScale) return;
        scale = HudScale.Clamp(value);
        scaleTransform.ScaleX = scaleTransform.ScaleY = scale;
        runBadge.SetScale(scale);
        outputFloat.SetScale(scale);
        if (visible) PositionAndResize();
    }
    DateTime focusPendingUntil = DateTime.MinValue;
    void TakeKeyboard()
    {
        HudWin32.SetNoActivate(hwnd, false);
        focusPending = true;
        focusPendingUntil = DateTime.UtcNow.AddSeconds(1.5);
        HudFocus.TakeForeground(hwnd);
        FocusInputNow();
        window.DispatcherQueue.TryEnqueue(Microsoft.UI.Dispatching.DispatcherQueuePriority.Low, FocusInputNow);
    }
    void OnInputFocused()
    {
        // inputBox already received focus: never enqueue FocusInputNow here, which previously kept stealing focus
        // back from buttons 20ms after their PointerPressed and cancelled every physical Click.
        focusPending = false;
        HudWin32.SetNoActivate(hwnd, false);
        if (HudWin32.GetForegroundWindow() != hwnd) HudFocus.TakeForeground(hwnd);
    }
    void FocusInputNow()
    {
        if (!visible || !focusPending || DateTime.UtcNow > focusPendingUntil) { focusPending = false; return; }
        if (view.XamlRoot is { } xr && Microsoft.UI.Xaml.Input.FocusManager.GetFocusedElement(xr) is FrameworkElement focused
            && !ReferenceEquals(focused, view))
        {
            // Focus already landed on a control inside our window (button, text box, menu item): leave it there.
            focusPending = false;
            return;
        }
        if (view.FocusInput() && HudWin32.GetForegroundWindow() == hwnd) focusPending = false;
    }
    void HandleEscape() { if (Model.IsBusy) Model.Stop(); else if (view.IsQuickOpen) view.SetQuickOpen(false); else Hide(); }
    (int X, int Y, int W, int H) BarFramePx()
    {
        var (wPx, hPx) = TargetPixelSize();
        if (hasPlaced) return (placedX, placedY, placedW, hPx);
        var (x, y, _) = HudPlacement.ComputePosition(wPx, hPx);
        return (x, y, wPx, hPx);
    }
    void PositionAndResize()
    {
        var (wPx, hPx) = TargetPixelSize();
        int x, y;
        if (hasUserDragged && hasPlaced) { x = placedX; y = placedY; }
        else (x, y, _) = HudPlacement.ComputePosition(wPx, hPx);
        var work = HudPlacement.WorkAreaAt(x, y);
        x = Math.Clamp(x, work.Left, Math.Max(work.Left, work.Right - wPx));
        y = Math.Clamp(y, work.Top, Math.Max(work.Top, work.Bottom - hPx));
        placedX = x; placedY = y; placedW = wPx; lastH = hPx; hasPlaced = true;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, wPx, hPx, HudWin32.SWP_NOACTIVATE | (isDragging ? HudWin32.SWP_NOMOVE : 0));
        UpdateBackdropShapes(); outputFloat.BarChanged(); runBadge.Sync();
    }
    void QueueResizeForContent()
    {
        if (resizeQueued) return;
        resizeQueued = true;
        InvalidateMeasureCache();
        window.DispatcherQueue.TryEnqueue(() => { resizeQueued = false; ResizeForContent(); });
    }
    void ResizeForContent()
    {
        if (!visible || flight.IsFlying || isDragging || view.IsMorphingCard) return;
        if (!hasPlaced) { PositionAndResize(); return; }
        var (wPx, hPx) = TargetPixelSize();
        var work = HudPlacement.WorkAreaAt(placedX, placedY);
        var targetX = hasUserDragged ? placedX : placedX + (placedW - wPx) / 2;
        var newX = Math.Clamp(targetX, work.Left, Math.Max(work.Left, work.Right - wPx));
        var newY = Math.Clamp(placedY, work.Top, Math.Max(work.Top, work.Bottom - hPx));
        var changed = newX != placedX || newY != placedY || wPx != placedW || hPx != lastH;
        placedX = newX; placedY = newY; placedW = wPx; lastH = hPx;
        if (!changed) return;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, newX, newY, wPx, hPx, HudWin32.SWP_NOACTIVATE | HudWin32.SWP_NOZORDER);
        UpdateBackdropShapes();
        outputFloat.BarChanged();
    }
    (int W, int H) TargetPixelSize()
    {
        var (wDip, hDip) = MeasuredDipSize(); // cached between content changes (see HudWindow.Measure.cs)
        var dpi = Math.Max(96u, HudWin32.GetDpiForWindow(hwnd));
        var k = scale * dpi / 96.0;
        return ((int)Math.Ceiling(wDip * k), (int)Math.Ceiling(hDip * k));
    }
    public void Dispose()
    {
        UnregisterDragSubclass();
        if (backdrop.IsLiquid) backdrop.RevertLiquid(window);
        hotkeys.Dispose();
        voiceKey.Dispose();
        runBadge.Dispose();
        outputFloat.Dispose();
        companion.Dispose();
        guideOverlay.Dispose();
        DisposeDoubleEsc();
        Model.Dispose();
        disposing = true; window.Close();
    }
}
