using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Material 3 Expressive motion: a quick emphasized entrance, a calm five-capsule marquee beat and a
/// short fade into the HUD. The repeating indicator lives in its own storyboard so it cannot hold the
/// finite entrance open; only the entrance's completion starts the hand-off timer.
/// </summary>
public sealed partial class LaunchIntroWindow
{
    void BuildStoryboards()
    {
        var ease = new CubicEase { EasingMode = EasingMode.EaseOut };
        Add(entrance, card, "Opacity", 0, 1, 0.28, 0, ease);
        Add(entrance, cardScale, "ScaleX", 0.92, 1, 0.48, 0, ease);
        Add(entrance, cardScale, "ScaleY", 0.92, 1, 0.48, 0, ease);
        Add(entrance, iconHost, "Opacity", 0, 1, 0.28, 0.02, ease);
        var spring = new BackEase { Amplitude = 0.10, EasingMode = EasingMode.EaseOut };
        Add(entrance, iconScale, "ScaleX", 0.78, 1, 0.62, 0.02, spring);
        Add(entrance, iconScale, "ScaleY", 0.78, 1, 0.62, 0.02, spring);
        Add(entrance, iconRotate, "Angle", -4, 0, 0.62, 0.02, ease);
        Add(entrance, versionChip, "Opacity", 0, 1, 0.28, 0.04, ease);
        Add(entrance, chipShift, "Y", -6, 0, 0.32, 0.04, ease);
        Add(entrance, title, "Opacity", 0, 1, 0.32, 0.08, ease);
        Add(entrance, titleShift, "Y", 10, 0, 0.32, 0.08, ease);
        Add(entrance, subtitle, "Opacity", 0, 1, 0.30, 0.15, ease);
        Add(entrance, subtitleShift, "Y", 8, 0, 0.30, 0.15, ease);
        Add(entrance, pillsHost, "Opacity", 0, 1, 0.30, 0.20, ease);
        Add(entrance, pillsShift, "Y", 6, 0, 0.30, 0.20, ease);

        var pulse = new SineEase { EasingMode = EasingMode.EaseInOut };
        for (var i = 0; i < pills.Count; i++)
        {
            var scale = (ScaleTransform)pills[i].RenderTransform;
            AddLoop(marquee, scale, "ScaleY", 0.45, 1.20, 0.64, i * 0.10, pulse);
            AddLoop(marquee, pills[i], "Opacity", 0.35, 1, 0.64, i * 0.10, pulse);
        }

        entrance.Completed += (_, _) => HoldThenOutro();
        var exit = new CubicEase { EasingMode = EasingMode.EaseIn };
        Add(outro, root, "Opacity", 1, 0, 0.22, 0, exit);
        Add(outro, cardScale, "ScaleX", 1, 0.985, 0.22, 0, exit);
        Add(outro, cardScale, "ScaleY", 1, 0.985, 0.22, 0, exit);
        outro.Completed += (_, _) => Finish();
    }

    void HoldThenOutro()
    {
        if (done || disposed) return;
        hold = window.DispatcherQueue.CreateTimer();
        hold.Interval = TimeSpan.FromMilliseconds(750);
        hold.IsRepeating = false;
        hold.Tick += (_, _) =>
        {
            hold?.Stop();
            hold = null;
            if (!done && !disposed) outro.Begin();
        };
        hold.Start();
    }

    static void Add(Storyboard board, DependencyObject target, string property, double from, double to,
        double seconds, double delay, EasingFunctionBase ease)
    {
        var animation = new DoubleAnimation
        {
            From = from,
            To = to,
            Duration = Seconds(seconds),
            BeginTime = TimeSpan.FromSeconds(delay),
            EasingFunction = ease,
        };
        Storyboard.SetTarget(animation, target);
        Storyboard.SetTargetProperty(animation, property);
        board.Children.Add(animation);
    }

    static void AddLoop(Storyboard board, DependencyObject target, string property, double from, double to,
        double seconds, double delay, EasingFunctionBase ease)
    {
        var animation = new DoubleAnimation
        {
            From = from,
            To = to,
            Duration = Seconds(seconds),
            BeginTime = TimeSpan.FromSeconds(delay),
            AutoReverse = true,
            RepeatBehavior = RepeatBehavior.Forever,
            EasingFunction = ease,
        };
        Storyboard.SetTarget(animation, target);
        Storyboard.SetTargetProperty(animation, property);
        board.Children.Add(animation);
    }

    static Duration Seconds(double seconds) => new(TimeSpan.FromSeconds(seconds));

    void SetFinal()
    {
        card.Opacity = 1;
        cardScale.ScaleX = cardScale.ScaleY = 1;
        iconHost.Opacity = 1;
        iconScale.ScaleX = iconScale.ScaleY = 1;
        iconRotate.Angle = 0;
        versionChip.Opacity = 1;
        chipShift.Y = 0;
        title.Opacity = 1;
        titleShift.Y = 0;
        subtitle.Opacity = 1;
        subtitleShift.Y = 0;
        pillsHost.Opacity = 1;
        pillsShift.Y = 0;
        double[] wave = [0.55, 0.80, 1.00, 0.80, 0.55];
        for (var i = 0; i < pills.Count; i++)
        {
            pills[i].Opacity = 0.80;
            if (pills[i].RenderTransform is ScaleTransform scale) scale.ScaleY = wave[i % wave.Length];
        }
    }
}
