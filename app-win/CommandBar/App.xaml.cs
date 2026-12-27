using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using codeSkydive.CommandBar;
using codeSkydive.Design;
using codeSkydive.Design.Glass;
using codeSkydive.Win.Shell;
using Windows.Graphics;

namespace codeSkydive;

public partial class App : Application
{
    Window? galleryWindow;
    HudWindow? hudWindow;
    PointOverlay? pointOverlay;

    public App()
    {
        try
        {
            this.UnhandledException += (_, e) => LogCrash("XamlUnhandled", e.Exception);
            AppDomain.CurrentDomain.UnhandledException += (_, e) => LogCrash("DomainUnhandled", e.ExceptionObject as Exception);
            TaskScheduler.UnobservedTaskException += (_, e) => LogCrash("UnobservedTask", e.Exception);
            Environment.SetEnvironmentVariable("CODESKYDIVE_HUD_CAPTURE", "1");
            Environment.SetEnvironmentVariable("CODESKYDIVE_HUD_DEBUG", "1");
            var cli = Environment.GetCommandLineArgs();
            Loc.Initialize(ReadOption(cli, "--lang") ?? "zh-Hans");
            DesignTheme.ApplyStartupTheme(this);
            InitializeComponent();
        }
        catch (Exception ex)
        {
            LogCrash("AppCtor", ex);
            throw;
        }
    }

    static void LogCrash(string where, Exception? ex)
    {
        try
        {
            var dir = Path.Combine(Path.GetTempPath(), "osd-hud-verify");
            Directory.CreateDirectory(dir);
            File.AppendAllText(Path.Combine(dir, "barharness-crash.txt"), $"[{DateTime.Now:HH:mm:ss.fff}] {where}:\n{ex}\n----\n");
        }
        catch { }
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        try { OnLaunchedCore(args); }
        catch (Exception ex) { LogCrash("OnLaunched", ex); throw; }
    }

    void OnLaunchedCore(LaunchActivatedEventArgs args)
    {
        var cli = Environment.GetCommandLineArgs();
        var show = ReadOption(cli, "--show");
        if (cli.Any(a => a.Equals("--design-gallery", StringComparison.OrdinalIgnoreCase))
            || string.Equals(show, "gallery", StringComparison.OrdinalIgnoreCase))
        {
            galleryWindow = new Window { Title = "codeSkydive Design Gallery", Content = new DesignGalleryPage() };
            galleryWindow.AppWindow.Resize(new SizeInt32(1100, 680));
            if (galleryWindow.AppWindow.Presenter is OverlappedPresenter gp) gp.IsAlwaysOnTop = true;
            DesignTheme.AttachWindow(galleryWindow);
            galleryWindow.Activate();
            return;
        }

        var url = Environment.GetEnvironmentVariable("CODESKYDIVE_URL") ?? "http://127.0.0.1:18790";
        hudWindow = new HudWindow(url);
        if (string.Equals(show, "flight-test", StringComparison.OrdinalIgnoreCase)) { RunFlightTest(hudWindow); return; }
        if (double.TryParse(ReadOption(cli, "-hudScale"), out var scale))
            hudWindow.SetScale(scale);

        if (string.Equals(show, "companion", StringComparison.OrdinalIgnoreCase))
        {
            hudWindow.PreviewCompanions();
            return;
        }

        var noActivate = cli.Any(a => a.Equals("--no-activate", StringComparison.OrdinalIgnoreCase)) || !string.IsNullOrEmpty(show);
        if (!string.IsNullOrEmpty(show))
        {
            if (string.Equals(show, "badge", StringComparison.OrdinalIgnoreCase))
            {
                hudWindow.ApplyPreviewState("steer");
                hudWindow.Show(takeKey: false);
                hudWindow.Hide();
                hudWindow.ApplyPreviewState("steer");
                DumpBadgeLayoutLater();            }
            else
            {
                hudWindow.ApplyPreviewState(show);
                hudWindow.Show(takeKey: !noActivate);
            }
        }
        else
        {
            hudWindow.Show(takeKey: !noActivate);
        }

        if (cli.Any(a => a.Equals("--preview-companion", StringComparison.OrdinalIgnoreCase)))
            hudWindow.PreviewCompanions();
        DumpBadgeLayoutLater();

        if (cli.Any(a => a.Equals("--points", StringComparison.OrdinalIgnoreCase)))
        {
            var dq = Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();
            pointOverlay = new PointOverlay(dq);
            var timer = dq.CreateTimer();
            timer.Interval = TimeSpan.FromMilliseconds(800);
            timer.Tick += (_, _) =>
            {
                timer.Stop();
                pointOverlay.Add(1, (int)(GetScreenW() * 0.39), (int)(GetScreenH() * 0.50), "点击这里的按钮");
                pointOverlay.Add(2, (int)(GetScreenW() * 0.58), (int)(GetScreenH() * 0.58), "在输入框输入 12 + 44");
                pointOverlay.Finish(120);
            };
            timer.Start();
        }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern int GetSystemMetrics(int nIndex);
    static int GetScreenW() => GetSystemMetrics(0);
    static int GetScreenH() => GetSystemMetrics(1);

    void DumpBadgeLayoutLater()
    {
        var hud = hudWindow;
        try
        {
            var dq = Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();
            var timer = dq.CreateTimer();
            timer.Interval = TimeSpan.FromMilliseconds(1500);
            timer.Tick += (_, _) =>
            {
                timer.Stop();
                try
                {
                    var lines = new List<string>();
                    var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
                    var badgeField = hud?.GetType().GetField("runBadge", flags);
                    var badge = badgeField?.GetValue(hud);
                    if (badge is not null)
                    {
                        var sc = badge.GetType().GetField("scaleHost", flags)?.GetValue(badge) as Microsoft.UI.Xaml.Controls.Canvas;
                        if (sc is not null)
                        {
                            var rootPanel = sc.Children.Count > 0 ? sc.Children[0] : null;
                            lines.Add($"Badge scaleHost=({sc.ActualWidth},{sc.ActualHeight})");
                            if (rootPanel is Microsoft.UI.Xaml.Controls.StackPanel sp && sp.Children.Count >= 2)
                            {
                                if (sp.Children[1] is FrameworkElement capChild) DumpElementChain(capChild, "capsuleHost", lines);
                            }
                        }
                    }
                    if (hud is not null)
                    {
                        var v = hud.GetType().GetField("view", flags)?.GetValue(hud) as FrameworkElement;
                        var cap = v?.GetType().GetField("capsuleHost", flags)?.GetValue(v) as FrameworkElement;
                        if (v is not null) lines.Add($"HudView pos={v.TransformToVisual(null).TransformPoint(new Windows.Foundation.Point(0,0))} Desired=({v.DesiredSize.Width},{v.DesiredSize.Height}) Actual=({v.ActualWidth},{v.ActualHeight})");
                        if (cap is not null) DumpElementChain(cap, "HudCapsule", lines);
                    }
                    File.WriteAllLines(Path.Combine(Path.GetTempPath(), "osd-hud-verify", "badge-layout.txt"), lines);
                }
                catch (Exception ex)
                {
                    File.WriteAllText(Path.Combine(Path.GetTempPath(), "osd-hud-verify", "badge-layout.txt"), ex.ToString());
                }
            };
            timer.Start();
        }
        catch { }
    }

    static void DumpElementChain(FrameworkElement fe, string label, List<string> lines)
    {
        void Walk(FrameworkElement el, string name, int depth)
        {
            var pt = el.TransformToVisual(null).TransformPoint(new Windows.Foundation.Point(0, 0));
            lines.Add($"{name} [{el.GetType().Name}] clientPos=({pt.X:F1},{pt.Y:F1}) Actual=({el.ActualWidth:F1},{el.ActualHeight:F1}) Desired=({el.DesiredSize.Width:F1},{el.DesiredSize.Height:F1})");
            if (depth >= 4) return;
            if (el is Microsoft.UI.Xaml.Controls.Border b && b.Child is FrameworkElement bc) Walk(bc, name + ".Child", depth + 1);
            else if (el is Microsoft.UI.Xaml.Controls.Grid g)
            {
                for (int i = 0; i < g.Children.Count; i++)
                    if (g.Children[i] is FrameworkElement gc) Walk(gc, $"{name}.Grid[{i}]", depth + 1);
            }
        }
        Walk(fe, label, 0);
    }

    static void DumpVisual(object? obj, string label, List<string> lines, int depth)
    {
        if (obj is null || depth > 14 || lines.Count > 400) return;
        var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
        if (obj is Microsoft.UI.Xaml.FrameworkElement fe)
        {
            try
            {
                var pt = fe.TransformToVisual(null).TransformPoint(new Windows.Foundation.Point(0, 0));
                lines.Add($"{label} [{fe.GetType().Name}] pos=({pt.X:F1},{pt.Y:F1}) Actual=({fe.ActualWidth:F1},{fe.ActualHeight:F1}) Desired=({fe.DesiredSize.Width:F1},{fe.DesiredSize.Height:F1}) Vis={fe.Visibility}");
            }
            catch { }
        }
        var t = obj.GetType();
        foreach (var f in t.GetFields(flags))
        {
            if (f.FieldType == typeof(object)) continue;
            if (f.FieldType.FullName != null && f.FieldType.FullName.StartsWith("codeSkydive.CommandBar."))
            {
                DumpVisual(f.GetValue(obj), $"{label}.{f.Name}", lines, depth + 1);
            }
        }
        if (obj is Microsoft.UI.Xaml.Controls.Panel panel)
        {
            for (int i = 0; i < panel.Children.Count; i++)
                DumpVisual(panel.Children[i], $"{label}.Children[{i}]", lines, depth + 1);
        }
        else if (obj is Microsoft.UI.Xaml.Controls.Border border)
        {
            DumpVisual(border.Child, $"{label}.Child", lines, depth + 1);
        }
        else if (obj is Microsoft.UI.Xaml.Controls.ContentControl cc)
        {
            DumpVisual(cc.Content, $"{label}.Content", lines, depth + 1);
        }
    }

    static string? ReadOption(string[] args, string name)
    {
        for (var i = 0; i < args.Length - 1; i++)
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                return args[i + 1];
        return null;
    }
}
