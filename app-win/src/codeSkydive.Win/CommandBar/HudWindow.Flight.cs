using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using codeSkydive.Design.Motion;

namespace codeSkydive.CommandBar;

/// <summary>
/// The command bar's tray-icon flight (<see cref="PanelFlight"/>): the bar's content scales about its centre under
/// the user's bar scale and fades in/out into place. The standalone companion ring glyph (companion-256.png) is
/// intentionally not drawn: when flight callbacks were throttled, that unscaled ring glyph stayed stuck in the
/// centre of a dark scaled-down bar. Motion is now driven by PanelFlight's UI-thread timer and always completes.
/// </summary>
public sealed partial class HudWindow
{
    readonly ScaleTransform flightScale = new();
    readonly TranslateTransform appearTranslate = new();
    Storyboard? appearStoryboard;

    PanelFlight SetUpFlight()
    {
        return new PanelFlight(FlightLook, (x, y) =>
        {
            if (!hasUserDragged && !PlacementLocked)
                HudWin32.SetWindowPos(hwnd, 0, x, y, 0, 0,
                    HudWin32.SWP_NOSIZE | HudWin32.SWP_NOZORDER | HudWin32.SWP_NOACTIVATE);
            backdrop.Follow();
        });
    }

    /// <summary>
    /// A tray-icon click: opens the bar out of the icon, or folds it back into the icon. A click that closed the bar
    /// (it lost the foreground to the taskbar just before) is not read as a request to open it again.
    /// </summary>
    public void ToggleFromIcon((int X, int Y)? anchor)
    {
        // Explicit tray opens/closes use the same GPU-composited in-place fade as other summons. The old
        // anchored flight moved the native window and rebuilt the glass backdrop every frame, which was
        // visibly janky over a game; keep the anchor parameter for compatibility but do not trigger it here.
        if (visible) { flight.Retarget(null); Hide(); return; }
        if (flight.IsLanding || DateTime.UtcNow - flight.LandedAt < TimeSpan.FromMilliseconds(350)) return;
        Show(takeKey: true, anchor: null, explicitUser: true);
    }

    void FlightLook(double scale, double morph, double opacity)
    {
        var w = view.ActualWidth > 0 ? view.ActualWidth : view.Width;
        var h = view.ActualHeight > 0 ? view.ActualHeight : 56;
        flightScale.CenterX = w / 2;
        flightScale.CenterY = h / 2;
        flightScale.ScaleX = flightScale.ScaleY = scale;
        view.Opacity = Ramp(morph, 0.15, 0.75) * opacity;
        scaleHost.Opacity = 1;
        // A render transform does not raise LayoutUpdated: keep the blurred backdrop inside the shrinking shapes.
        UpdateBackdropShapes();
    }

    /// <summary>Message-pump timer safety net so Hide() still lands SW_HIDE if a Storyboard or frame callback stalls.</summary>
    void LandFallback(Action landNow, int milliseconds)
    {
        var timer = window.DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(milliseconds);
        timer.IsRepeating = false;
        timer.Tick += (_, _) => { timer.Stop(); if (!visible) flight.Cancel(); landNow(); };
        timer.Start();
    }

    /// <summary>No-anchor summon fade: GPU Opacity 0 to 1 and TranslateY -6 to 0 over 0.16s; never resizes the HWND.</summary>
    void PlayAppearFade()
    {
        appearStoryboard?.Stop();
        if (!SkydiveMotion.Enabled) { view.Opacity = 1; appearTranslate.Y = 0; return; }
        view.Opacity = 0;
        appearTranslate.Y = -6;
        var sb = new Storyboard();
        var dur = new Duration(TimeSpan.FromSeconds(0.16));
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        AddFadeAnim(sb, view, "Opacity", 1, dur, ease);
        AddFadeAnim(sb, appearTranslate, "Y", 0, dur, ease);
        sb.Completed += (_, _) => { if (visible) { view.Opacity = 1; appearTranslate.Y = 0; } };
        appearStoryboard = sb;
        sb.Begin();
    }

    /// <summary>Safety net so a stalled Storyboard on a just-shown island can never leave the bar transparent (Opacity=0).</summary>
    void EnsureVisibleContentSoon()
    {
        var timer = window.DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(400);
        timer.IsRepeating = false;
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            if (!visible) return;
            view.Opacity = 1;
            appearTranslate.Y = 0;
            flightScale.ScaleX = flightScale.ScaleY = 1;
        };
        timer.Start();
    }

    /// <summary>No-anchor hide fade: 0.12s EaseIn fade-out before SW_HIDE, then restores transform values.</summary>
    void PlayDisappearFade(Action done)
    {
        appearStoryboard?.Stop();
        if (!SkydiveMotion.Enabled) { view.Opacity = 1; appearTranslate.Y = 0; done(); return; }
        var sb = new Storyboard();
        var dur = new Duration(TimeSpan.FromSeconds(0.12));
        var ease = new CubicEase { EasingMode = EasingMode.EaseIn };
        AddFadeAnim(sb, view, "Opacity", 0, dur, ease);
        AddFadeAnim(sb, appearTranslate, "Y", 6, dur, ease);
        appearStoryboard = sb;
        sb.Completed += (_, _) => { view.Opacity = 1; appearTranslate.Y = 0; done(); };
        sb.Begin();
    }

    static void AddFadeAnim(Storyboard sb, DependencyObject target, string path, double to, Duration dur, EasingFunctionBase ease)
    {
        var a = new DoubleAnimation { To = to, Duration = dur, EasingFunction = ease };
        Storyboard.SetTarget(a, target);
        Storyboard.SetTargetProperty(a, path);
        sb.Children.Add(a);
    }

    /// <summary>0 below <paramref name="a"/>, 1 above <paramref name="b"/>, smoothstep in between.</summary>
    static double Ramp(double x, double a, double b)
    {
        var t = Math.Clamp((x - a) / (b - a), 0, 1);
        return t * t * (3 - 2 * t);
    }
}
