using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media.Animation;

namespace codeSkydive.CommandBar;

/// <summary>Shared QuarticEase Storyboard helpers for the quick card's GPU-only open/close transitions.</summary>
internal static class HudMorphCurve
{
    /// <summary>
    /// Adds a GPU (independent) animation. Never set <c>EnableDependentAnimation</c>: animating <c>Height</c> relaid
    /// out the whole command bar on the UI thread every frame and made the quick card expansion stutter.
    /// </summary>
    public static void Add(Storyboard sb, DependencyObject target, string path, double to, Duration dur,
        EasingFunctionBase ease, double? from = null)
    {
        var a = new DoubleAnimation { To = to, Duration = dur, EasingFunction = ease };
        if (from.HasValue) a.From = from.Value;
        Storyboard.SetTarget(a, target);
        Storyboard.SetTargetProperty(a, path);
        sb.Children.Add(a);
    }
}
