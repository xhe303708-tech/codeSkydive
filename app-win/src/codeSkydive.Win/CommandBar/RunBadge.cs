using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Light ice-blue running indicator shown at top-center while the bar's run goes on and the bar itself is tucked
/// away: a single compact frosted capsule with our glass cursor badge on the left, the current activity phrase in
/// the middle, and the dark Stop circle on the right. Window moves happen only when geometry changes.
/// </summary>
internal sealed class RunBadge : IDisposable
{
    readonly HudModel model;
    readonly Func<bool> barVisible;
    readonly Func<(int X, int Y, int W, int H)> barFrame;
    readonly Window window;
    readonly nint hwnd;
    readonly Canvas scaleHost;
    readonly Border capsuleHost;
    readonly ScaleTransform scaleTransform = new();
    readonly TextBlock activityText;
    double scale = 1.0;
    bool visible;
    int curX, curY, curW, curH;

    public RunBadge(HudModel model, Action openBar, Func<bool> barVisible, Func<(int X, int Y, int W, int H)> barFrame)
    {
        this.model = model;
        this.barVisible = barVisible;
        this.barFrame = barFrame;

        window = new Window { Title = "codeSkydive Running", SystemBackdrop = new ClearBackdrop() };
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(window);
        HudWin32.ConfigureFloatingWindow(window, hwnd, noActivate: true);

        activityText = new TextBlock
        {
            FontFamily = HudLightGlass.TextFont,
            FontSize = 12.5,
            FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = HudLightGlass.Ink,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxLines = 1,
            MaxWidth = 256,
            VerticalAlignment = VerticalAlignment.Center,
        };

        var markBtn = ControlPalette.CreateBareButton();
        markBtn.Width = markBtn.MinWidth = 28;
        markBtn.Height = markBtn.MinHeight = 28;
        markBtn.VerticalAlignment = VerticalAlignment.Center;
        markBtn.Content = HudLightGlass.BrandCursor(28);
        markBtn.Click += (_, _) => openBar();
        HoverTip.Attach(markBtn, Loc.T("Badge_OpenBar"));

        var stopVisual = new Grid { Width = 20, Height = 20, CornerRadius = new CornerRadius(10), Background = new SolidColorBrush(Color.FromArgb(255, 0x1B, 0x25, 0x38)) };
        stopVisual.Children.Add(new Border { Width = 6, Height = 6, CornerRadius = new CornerRadius(1.5), Background = new SolidColorBrush(Colors.White) });
        var stopBtn = ControlPalette.CreateBareButton();
        stopBtn.Width = stopBtn.MinWidth = 24;
        stopBtn.Height = stopBtn.MinHeight = 24;
        stopBtn.VerticalAlignment = VerticalAlignment.Center;
        stopBtn.Content = stopVisual;
        stopBtn.Click += (_, _) => model.Stop();
        HoverTip.Attach(stopBtn, Loc.T("Badge_Stop"));

        var row = new Grid { ColumnSpacing = 9 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(markBtn, 0); Grid.SetColumn(activityText, 1); Grid.SetColumn(stopBtn, 2);
        row.Children.Add(markBtn); row.Children.Add(activityText); row.Children.Add(stopBtn);

        capsuleHost = new Border
        {
            MinHeight = 40,
            MaxWidth = 380,
            CornerRadius = new CornerRadius(20),
            Padding = new Thickness(8, 5, 8, 5),
            HorizontalAlignment = HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Top,
            RenderTransform = scaleTransform,
            RenderTransformOrigin = new Windows.Foundation.Point(0, 0),
        };
        HudLightGlass.DressCapsule(capsuleHost, 20);
        capsuleHost.Child = row;
        scaleHost = new Canvas { Background = new SolidColorBrush(Colors.Transparent) };
        scaleHost.Children.Add(capsuleHost);
        window.Content = scaleHost;
        HudLightGlass.ApplyCaptureAffinity(hwnd);

        model.StateChanged += OnModelChanged;
        OnModelChanged();
    }

    public void SetScale(double value)
    {
        scale = HudScale.Clamp(value);
        scaleTransform.ScaleX = scaleTransform.ScaleY = scale;
        if (visible) Place(force: true);
    }

    public void Sync(bool? running = null)
    {
        var shouldShow = !global::codeSkydive.Win.Shell.ShellApp.QuietMode && !global::codeSkydive.Win.Shell.ShellApp.GameFocusActive && (running ?? model.Phase == HudPhase.Running) && !barVisible();
        if (!shouldShow)
        {
            if (visible)
            {
                visible = false;
                try { window.AppWindow.Hide(); } catch { }
                HudWin32.ShowWindow(hwnd, HudWin32.SW_HIDE);
            }
            return;
        }

        var text = string.IsNullOrEmpty(model.Activity) ? Loc.T("Bar_Planning") : model.Activity;
        var textChanged = activityText.Text != text;
        if (textChanged) activityText.Text = text;
        if (!visible)
        {
            visible = true;
            Place(force: true);
            window.AppWindow.Show(activateWindow: false);
            if (window.AppWindow.Presenter is Microsoft.UI.Windowing.OverlappedPresenter p) p.IsAlwaysOnTop = !HudWin32.SteppedBack;
            HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, 0, 0, 0, 0,
                HudWin32.SWP_NOMOVE | HudWin32.SWP_NOSIZE | HudWin32.SWP_NOACTIVATE | HudWin32.SWP_SHOWWINDOW);
            return;
        }
        // Already on screen: only a text change can change the badge width. Never re-show the window or touch
        // SetWindowPos on every streamed token: that forced a redraw/z-order pass for each state update.
        if (textChanged) Place();
    }

    void OnModelChanged() => Sync();

    void Place(bool force = false)
    {
        var bar = barFrame();
        var dpi = HudWin32.MonitorDpiAt(bar.X + bar.W / 2, bar.Y);
        var (wPx, hPx) = TargetPixelSize(dpi);
        var x = bar.X + (bar.W - wPx) / 2;
        var y = bar.Y;
        if (!force && x == curX && y == curY && wPx == curW && hPx == curH) return;
        curX = x; curY = y; curW = wPx; curH = hPx;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, wPx, hPx, HudWin32.SWP_NOACTIVATE | HudWin32.SWP_SHOWWINDOW);
    }

    (int W, int H) TargetPixelSize(uint dpi)
    {
        capsuleHost.Measure(new Windows.Foundation.Size(400, 120));
        var k = scale * dpi / 96.0;
        return ((int)Math.Ceiling(capsuleHost.DesiredSize.Width * k), (int)Math.Ceiling(capsuleHost.DesiredSize.Height * k));
    }

    public void Dispose()
    {
        model.StateChanged -= OnModelChanged;
        window.Close();
    }
}
