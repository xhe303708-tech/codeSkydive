using Microsoft.UI.Xaml;
using codeSkydive.CommandBar;

namespace codeSkydive;

/// <summary>
/// Regression check for the stuck tray-flight bug: previously PanelFlight was driven by CompositionTarget.Rendering,
/// so suspending rendering mid-land left SW_HIDE unexecuted, IsLanding stuck true, and flightGlyph stuck visible.
/// </summary>
public partial class App
{
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool ShowWindow(nint hWnd, int nCmdShow);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool IsWindowVisible(nint hWnd);

    void RunFlightTest(HudWindow hud)
    {
        var dir = Path.Combine(Path.GetTempPath(), "osd-flight-fix-test");
        Directory.CreateDirectory(dir);
        var lines = new List<string>();
        var failures = 0;
        void Check(string name, bool ok, string detail)
        {
            lines.Add($"{(ok ? "PASS" : "FAIL")}  {name}  {detail}");
            if (!ok) failures++;
            File.WriteAllLines(Path.Combine(dir, "result.txt"), lines);
        }

        var flags = System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic;
        var t = hud.GetType();
        var scaleHost = t.GetField("scaleHost", flags)!.GetValue(hud) as Microsoft.UI.Xaml.Controls.Canvas;
        var view = t.GetField("view", flags)!.GetValue(hud) as FrameworkElement;
        var flightScale = t.GetField("flightScale", flags)!.GetValue(hud) as Microsoft.UI.Xaml.Media.ScaleTransform;
        var hwnd2 = WinRT.Interop.WindowNative.GetWindowHandle(
            (Window)t.GetField("window", flags)!.GetValue(hud)!);

        Check("no-flight-glyph-in-scalehost", scaleHost is { Children.Count: 1 },
            $"scaleHost children = {scaleHost?.Children.Count} (expected 1 = HudView only)");

        var pf = new PanelFlight((s, m, o) => { }, (_, _) => { });
        pf.Prepare((960, 1040), 360, 56);
        pf.Launch(960, 480, 360, 56);
        var landedCount = 0;
        pf.Land(960, 480, 360, 56, () => landedCount++);
        var dq = Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread();

        var stepTimer = dq.CreateTimer();
        var phase = 0;
        stepTimer.Interval = TimeSpan.FromMilliseconds(150);
        stepTimer.Tick += (_, _) =>
        {
            try
            {
                phase++;
                if (phase == 4)
                {
                    stepTimer.Stop();
                    Check("panelflight-land-completes-and-clears-anchor",
                        landedCount == 1 && !pf.IsLanding && !pf.IsFlying && pf.Anchor is null,
                        $"landedCount={landedCount}, IsLanding={pf.IsLanding}, IsFlying={pf.IsFlying}, Anchor={(pf.Anchor is null ? "null" : "non-null")}");

                    hud.Show(false, (775, 24), false);
                    var t2 = dq.CreateTimer();
                    t2.Interval = TimeSpan.FromMilliseconds(160);
                    t2.Tick += (_, _) =>
                    {
                        t2.Stop();
                        hud.Hide();
                        ShowWindow(hwnd2, 6); // SW_MINIMIZE suspends XAML frame callbacks right after Hide
                        var t3 = dq.CreateTimer();
                        t3.Interval = TimeSpan.FromMilliseconds(850);
                        t3.Tick += (_, _) =>
                        {
                            t3.Stop();
                            var hiddenWhileMinimized = !IsWindowVisible(hwnd2);
                            Check("hud-hide-under-suspended-rendering-hides-hwnd",
                                !hud.IsVisible && hiddenWhileMinimized,
                                $"IsVisible={hud.IsVisible}, IsWindowVisible(hwnd)={(hiddenWhileMinimized ? "False" : "True")}");
                            ShowWindow(hwnd2, 9); // SW_RESTORE for reopen check
                            var settledWhileHidden = flightScale is { ScaleX: 1.0 } && view is { Opacity: 1.0 };
                            Check("hud-flight-state-reset-after-hide", settledWhileHidden,
                                $"flightScale={flightScale?.ScaleX}, viewOpacity={view?.Opacity}");

                            hud.Show(false, null, false);
                            var t4 = dq.CreateTimer();
                            t4.Interval = TimeSpan.FromMilliseconds(600);
                            t4.Tick += (_, _) =>
                            {
                                t4.Stop();
                                try { CaptureWindowToPng(hwnd2, Path.Combine(dir, "reopened-bar.png")); }
                                catch (Exception ex) { lines.Add("capture err: " + ex.Message); }
                                Check("hud-reopen-settled-clean",
                                    scaleHost is { Children.Count: 1 } && flightScale is { ScaleX: 1.0 } && view is { Opacity: 1.0 },
                                    $"children={scaleHost?.Children.Count}, scale={flightScale?.ScaleX}, opacity={view?.Opacity}");
                                File.WriteAllLines(Path.Combine(dir, "result.txt"), lines);
                                Environment.Exit(failures == 0 ? 0 : 2);
                            };
                            t4.Start();
                        };
                        t3.Start();
                    };
                    t2.Start();
                }
            }
            catch (Exception ex)
            {
                lines.Add("EXCEPTION: " + ex);
                File.WriteAllLines(Path.Combine(dir, "result.txt"), lines);
                Environment.Exit(3);
            }
        };
        stepTimer.Start();
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool GetWindowRect(nint hWnd, out RECT lpRect);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool PrintWindow(nint hwnd, nint hdcBlt, uint nFlags);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern nint GetWindowDC(nint hWnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern int ReleaseDC(nint hWnd, nint hDC);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern nint CreateCompatibleDC(nint hDC);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern nint CreateCompatibleBitmap(nint hDC, int nWidth, int nHeight);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern nint SelectObject(nint hDC, nint h);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteObject(nint ho);
    [System.Runtime.InteropServices.DllImport("gdi32.dll")] static extern bool DeleteDC(nint hdc);
    [System.Runtime.InteropServices.DllImport("gdiplus.dll")] static extern int GdiplusStartup(out nint token, ref GdiplusStartupInput input, nint output);
    [System.Runtime.InteropServices.DllImport("gdiplus.dll")] static extern int GdipCreateBitmapFromHBITMAP(nint hbm, nint hpal, out nint bitmap);
    [System.Runtime.InteropServices.DllImport("gdiplus.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] static extern int GdipSaveImageToFile(nint image, string filename, ref Guid clsidEncoder, nint encoderParameters);
    [System.Runtime.InteropServices.DllImport("gdiplus.dll")] static extern int GdipDisposeImage(nint image);
    [System.Runtime.InteropServices.DllImport("gdiplus.dll")] static extern void GdiplusShutdown(nint token);
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    struct GdiplusStartupInput { public uint GdiplusVersion; public nint DebugEventCallback; public int SuppressBackgroundThread, SuppressExternalCodecs; }

    static void CaptureWindowToPng(nint hwnd, string path)
    {
        GetWindowRect(hwnd, out var r);
        var w = Math.Max(1, r.Right - r.Left);
        var h = Math.Max(1, r.Bottom - r.Top);
        var hdcScreen = GetWindowDC(hwnd);
        var memDc = CreateCompatibleDC(hdcScreen);
        var hbm = CreateCompatibleBitmap(hdcScreen, w, h);
        var old = SelectObject(memDc, hbm);
        try
        {
            PrintWindow(hwnd, memDc, 2);
            var inp = new GdiplusStartupInput { GdiplusVersion = 1 };
            GdiplusStartup(out var token, ref inp, 0);
            try
            {
                GdipCreateBitmapFromHBITMAP(hbm, 0, out var gimg);
                var pngClsid = new Guid("557CF406-1A04-11D3-9A73-0000F81EF32E");
                GdipSaveImageToFile(gimg, path, ref pngClsid, 0);
                GdipDisposeImage(gimg);
            }
            finally { GdiplusShutdown(token); }
        }
        finally
        {
            SelectObject(memDc, old);
            DeleteObject(hbm);
            DeleteDC(memDc);
            ReleaseDC(hwnd, hdcScreen);
        }
    }
}
