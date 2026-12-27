using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Xaml.Shapes;
using WinRT.Interop;
using codeSkydive.CommandBar;
using codeSkydive.Design.Motion;

namespace codeSkydive.Win.Shell;

/// <summary>
/// The short brand curtain shown when a person launches codeSkydive from its shortcut. Login startup uses
/// <c>--background</c> and never reaches this window. The visual language follows Material 3 Expressive:
/// a light tonal surface, one brand colour, large rounded geometry and a five-capsule marquee indicator.
/// </summary>
public sealed partial class LaunchIntroWindow : IDisposable
{
    const int Width = 620;
    const int Height = 420;
    const double CardWidth = 536;
    const double CardHeight = 348;

    readonly Window window;
    readonly Action onFinished;
    readonly DispatcherQueueTimer safety;
    readonly Storyboard entrance = new();
    readonly Storyboard marquee = new();
    readonly Storyboard outro = new();

    Grid root = null!;
    Border card = null!, versionChip = null!;
    Grid iconHost = null!;
    StackPanel pillsHost = null!;
    readonly List<Border> pills = [];
    TextBlock title = null!, subtitle = null!;
    readonly ScaleTransform cardScale = new(), iconScale = new();
    readonly RotateTransform iconRotate = new();
    readonly TranslateTransform titleShift = new(), subtitleShift = new(), chipShift = new(), pillsShift = new();
    DispatcherQueueTimer? hold;
    bool done;
    bool disposed;

    public LaunchIntroWindow(Action onFinished)
    {
        this.onFinished = onFinished;
        window = new Window { Title = "codeSkydive", SystemBackdrop = new ClearBackdrop() };
        WindowChrome.Configure(window, "codeSkydive", Width, Height, resizable: false);
        var hwnd = WindowNative.GetWindowHandle(window);
        HudWin32.ConfigureFloatingWindow(window, hwnd, noActivate: false);
        BuildArt();
        window.Content = root;

        safety = window.DispatcherQueue.CreateTimer();
        safety.IsRepeating = false;
        safety.Interval = TimeSpan.FromMilliseconds(3200);
        safety.Tick += (_, _) => { safety.Stop(); Finish(); };
        window.Closed += (_, _) =>
        {
            safety.Stop();
            hold?.Stop();
            if (done) return;
            done = true;
            onFinished();
        };
        BuildStoryboards();
    }

    public void Begin()
    {
        if (disposed || done) return;
        WindowChrome.Activate(window);
        if (!SkydiveMotion.Enabled)
        {
            SetFinal();
            safety.Interval = TimeSpan.FromMilliseconds(550);
            safety.Start();
            return;
        }
        safety.Start();
        entrance.Begin();
        marquee.Begin();
    }

    public void BringToFront()
    {
        if (!disposed && !done) WindowChrome.Activate(window);
    }

    void Finish()
    {
        if (done) return;
        done = true;
        safety.Stop();
        hold?.Stop();
        try { entrance.Stop(); } catch { }
        try { marquee.Stop(); } catch { }
        try { outro.Stop(); } catch { }
        try { window.Close(); } catch { }
        onFinished();
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        done = true;
        safety.Stop();
        hold?.Stop();
        try { entrance.Stop(); } catch { }
        try { marquee.Stop(); } catch { }
        try { outro.Stop(); } catch { }
        try { window.Close(); } catch { }
    }
}
