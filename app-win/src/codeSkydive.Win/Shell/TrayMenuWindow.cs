using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using codeSkydive.CommandBar;
using Windows.System;
using WinRT.Interop;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Dark compact tray menu card. It replaces the native HMENU with a themed WinUI popup that floats above
/// the taskbar icon, takes keyboard focus for Escape/arrow navigation, and dismisses after focus leaves.
/// </summary>
internal sealed partial class TrayMenuWindow : IDisposable
{
    const double WidthDip = 300;
    const double RowHeightDip = 38;
    // 2 DIP border + 16 DIP content margin + 54 DIP header (40 + 6/8 margins) + 3 separators × 9 DIP.
    const double BaseHeightDip = 99;
    const double GapDip = 10;

    readonly Window _window;
    readonly nint _hwnd;
    readonly Border _card;
    readonly StackPanel _content;
    readonly List<Button> _focusable = [];
    readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _deactivateTimer;
    readonly Action _openBar, _stop, _requirements, _settings, _updates, _quit;
    readonly Func<string> _status, _updateTitle;
    readonly Func<string?> _version;
    readonly Func<ServiceMode> _mode;
    bool _visible, _activating, _disposed;

    public bool IsVisible => _visible;

    public TrayMenuWindow(
        Action openBar, Action stop, Action requirements, Action settings, Action updates, Action quit,
        Func<string> status, Func<string> updateTitle, Func<string?> version, Func<ServiceMode> mode)
    {
        _openBar = openBar; _stop = stop; _requirements = requirements;
        _settings = settings; _updates = updates; _quit = quit;
        _status = status; _updateTitle = updateTitle;
        _version = version; _mode = mode;

        _window = new Window { Title = "codeSkydive Menu", SystemBackdrop = new ClearBackdrop() };
        _hwnd = WindowNative.GetWindowHandle(_window);
        // WS_EX_TOOLWINDOW (set by ConfigureFloatingWindow) already keeps this out of Alt-Tab/taskbar.
        // Do not set AppWindow.IsShownInSwitchers here: it throws NotImplementedException before first show.
        HudWin32.ConfigureFloatingWindow(_window, _hwnd, noActivate: false);
        _window.SystemBackdrop = new ClearBackdrop();

        _content = new StackPanel { Margin = new Thickness(8) };
        _card = new Border
        {
            Width = WidthDip,
            CornerRadius = new CornerRadius(16),
            BorderThickness = new Thickness(1),
            RequestedTheme = ElementTheme.Dark,
            Background = TraySurfaceBrush,
            BorderBrush = TrayOutlineBrush,
            Child = _content,
        };
        _window.Content = _card;
        _card.AddHandler(UIElement.KeyDownEvent, new KeyEventHandler(OnKeyDown), true);

        _deactivateTimer = _window.DispatcherQueue.CreateTimer();
        _deactivateTimer.Interval = TimeSpan.FromMilliseconds(90);
        _deactivateTimer.IsRepeating = false;
        _deactivateTimer.Tick += (_, _) =>
        {
            if (_visible && HudWin32.GetForegroundWindow() != _hwnd) Hide();
        };
        _window.Activated += (_, e) =>
        {
            if (!_visible || _activating) return;
            if (e.WindowActivationState == WindowActivationState.Deactivated)
            {
                _deactivateTimer.Stop();
                _deactivateTimer.Start();
            }
            else _deactivateTimer.Stop();
        };
    }

    public void Show((int X, int Y)? anchor)
    {
        if (_disposed) return;
        if (_visible) Hide();
        _deactivateTimer.Stop();
        BuildRows();
        var heightDip = BaseHeightDip + _focusable.Count * RowHeightDip;
        _activating = true;
        try
        {
            _window.AppWindow.Show(activateWindow: false);
            Place(anchor, heightDip);
            _window.Activate();
            HudFocus.TakeForeground(_hwnd);
            if (_focusable.Count > 0) _focusable[0].Focus(FocusState.Programmatic);
            _visible = true;
        }
        finally
        {
            _activating = false;
        }
    }

    void Place((int X, int Y)? anchor, double heightDip)
    {
        var (ax, ay) = anchor ?? (0, 0);
        if (anchor is null)
        {
            var fallback = HudPlacement.WorkAreaAt(ax, ay);
            ax = fallback.Right - 20;
            ay = fallback.Bottom - 8;
        }
        var dpi = HudWin32.MonitorDpiAt(ax, ay);
        var scale = Math.Max(1.0, dpi / 96.0);
        var wPx = (int)Math.Ceiling(WidthDip * scale);
        var hPx = (int)Math.Ceiling(heightDip * scale);
        var work = HudPlacement.WorkAreaAt(ax, ay);
        var gap = (int)Math.Round(GapDip * scale);
        var x = ax - wPx / 2;
        var y = ay - hPx - gap;
        if (y < work.Top) y = ay + gap;
        x = Math.Clamp(x, work.Left, Math.Max(work.Left, work.Right - wPx));
        y = Math.Clamp(y, work.Top, Math.Max(work.Top, work.Bottom - hPx));
        HudWin32.SetWindowPos(_hwnd, HudWin32.FloatLayer, x, y, wPx, hPx, HudWin32.SWP_SHOWWINDOW);
        var radius = Math.Max(1, (int)Math.Round(16 * scale));
        var region = HudWin32.CreateRoundRectRgn(0, 0, wPx + 1, hPx + 1, radius * 2, radius * 2);
        if (region != 0 && !HudWin32.SetWindowRgn(_hwnd, region, true)) HudWin32.DeleteObject(region);
    }

    void OnKeyDown(object sender, KeyRoutedEventArgs e)
    {
        if (e.Key == VirtualKey.Escape) { Hide(); e.Handled = true; return; }
        if (e.Key is not (VirtualKey.Down or VirtualKey.Up) || _focusable.Count == 0) return;
        if (_card.XamlRoot is not { } root) return;
        var focused = FocusManager.GetFocusedElement(root) as DependencyObject;
        var current = _focusable.FindIndex(button => ReferenceEquals(button, focused));
        var step = e.Key == VirtualKey.Down ? 1 : -1;
        var next = current < 0 ? (step > 0 ? 0 : _focusable.Count - 1) : (current + step + _focusable.Count) % _focusable.Count;
        _focusable[next].Focus(FocusState.Programmatic);
        e.Handled = true;
    }

    public void Hide()
    {
        if (!_visible) return;
        _visible = false;
        _deactivateTimer.Stop();
        try { _window.AppWindow.Hide(); } catch { }
        HudWin32.ShowWindow(_hwnd, HudWin32.SW_HIDE);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _visible = false;
        _deactivateTimer.Stop();
        _window.Close();
    }
}
