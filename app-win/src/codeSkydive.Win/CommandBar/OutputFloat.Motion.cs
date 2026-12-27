using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media.Animation;
using codeSkydive.Design.Motion;

namespace codeSkydive.CommandBar;

/// <summary>GPU-composited fade motion for the result card. The native window and its rounded region stay put;
/// only XAML opacity is animated, so there is no per-frame SetWindowPos or backdrop rebuild.</summary>
internal sealed partial class OutputFloat
{
    Storyboard? motionStoryboard;
    int motionGen;
    bool exiting;

    /// <summary>Entrance: fade the card in over its final bounds.</summary>
    void PlayAppearMotion() => Animate(0.05, 1, 220, hideAtEnd: false);

    /// <summary>Expand/collapse: show the resized card with a quick fade from the direction of travel.</summary>
    void PlayLayoutMotion(bool opening) => Animate(opening ? 0.25 : 0.45, 1, 160, hideAtEnd: false);

    /// <summary>User dismiss/new run: brief fade-out before the window is hidden.</summary>
    void BeginVanish()
    {
        if (!visible || exiting) return;
        if (!SkydiveMotion.Enabled || global::codeSkydive.Win.Shell.ShellApp.QuietMode || global::codeSkydive.Win.Shell.ShellApp.GameFocusActive)
        {
            Vanish();
            return;
        }
        Animate(Math.Clamp(contentHost.Opacity, 0.05, 1), 0, 130, hideAtEnd: true);
    }

    /// <summary>Fade callback used by OutputExpiry; opacity only, no native-window movement.</summary>
    void FadeFrame(double value) => contentHost.Opacity = value;

    void Animate(double fromOpacity, double toOpacity, int ms, bool hideAtEnd)
    {
        CancelMotion();
        if (!SkydiveMotion.Enabled || ms <= 0)
        {
            contentHost.Opacity = toOpacity;
            if (hideAtEnd) Vanish(); else contentHost.Opacity = 1;
            return;
        }
        var gen = motionGen;
        exiting = hideAtEnd;
        contentHost.Opacity = fromOpacity;
        var animation = new DoubleAnimation
        {
            From = fromOpacity,
            To = toOpacity,
            Duration = new Duration(TimeSpan.FromMilliseconds(ms)),
            EasingFunction = new CubicEase { EasingMode = EasingMode.EaseOut },
        };
        Storyboard.SetTarget(animation, contentHost);
        Storyboard.SetTargetProperty(animation, "Opacity");
        var storyboard = new Storyboard();
        storyboard.Children.Add(animation);
        storyboard.Completed += (_, _) =>
        {
            if (gen != motionGen) return;
            motionStoryboard = null;
            exiting = false;
            contentHost.Opacity = toOpacity;
            if (hideAtEnd) Vanish(); else contentHost.Opacity = 1;
        };
        motionStoryboard = storyboard;
        try { storyboard.Begin(); }
        catch
        {
            if (gen != motionGen) return;
            motionStoryboard = null;
            exiting = false;
            contentHost.Opacity = toOpacity;
            if (hideAtEnd) Vanish(); else contentHost.Opacity = 1;
        }
    }

    void CancelMotion()
    {
        motionGen++;
        motionStoryboard?.Stop();
        motionStoryboard = null;
        exiting = false;
        contentHost.Opacity = 1;
    }

    void StopMotionOnHide()
    {
        motionGen++;
        motionStoryboard?.Stop();
        motionStoryboard = null;
        exiting = false;
    }
}
