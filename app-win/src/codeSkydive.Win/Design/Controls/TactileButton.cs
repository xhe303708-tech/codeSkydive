using System.Runtime.CompilerServices;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using codeSkydive.Design.Motion;
using Windows.Foundation;
using Windows.System;

namespace codeSkydive.Design.Controls;

/// <summary>
/// Tactile press feedback for bare Buttons: a quick, crisp scale-down on pointer/key press (~110 ms ease-out)
/// and a clean settle back to 1.0 (~190 ms quartic ease-out) on release, cancel, or capture loss. Listens with
/// handledEventsToo=true so bare templates and inner pointer handlers never swallow it. Respects reduced motion.
/// </summary>
public static class TactileButton
{
    static readonly ConditionalWeakTable<Button, State> states = new();

    sealed class State(ScaleTransform scale)
    {
        public readonly ScaleTransform Scale = scale;
        public Storyboard? Running;
        public bool Pressed;
    }

    public static void Attach(Button button, double pressedScale = 0.94)
    {
        if (states.TryGetValue(button, out _)) return;
        var scale = new ScaleTransform { ScaleX = 1, ScaleY = 1 };
        button.RenderTransformOrigin = new Point(0.5, 0.5);
        button.RenderTransform = scale;
        var state = new State(scale);
        states.Add(button, state);

        button.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler((s, e) =>
        {
            if (e.GetCurrentPoint(button).Properties.IsLeftButtonPressed) Down(button, state, pressedScale);
        }), handledEventsToo: true);
        button.AddHandler(UIElement.PointerReleasedEvent, new PointerEventHandler((s, e) => Up(button, state)), handledEventsToo: true);
        button.AddHandler(UIElement.PointerCaptureLostEvent, new PointerEventHandler((s, e) => Up(button, state)), handledEventsToo: true);
        button.KeyDown += (s, e) =>
        {
            if (e.Key is VirtualKey.Space or VirtualKey.Enter && e.KeyStatus.RepeatCount <= 1) Down(button, state, pressedScale);
        };
        button.KeyUp += (s, e) =>
        {
            if (e.Key is VirtualKey.Space or VirtualKey.Enter) Up(button, state);
        };
    }

    static void Down(Button button, State state, double pressedScale)
    {
        state.Pressed = true;
        Animate(state, pressedScale, 110, isEaseInOut: false);
    }

    static void Up(Button button, State state)
    {
        if (!state.Pressed) return;
        state.Pressed = false;
        Animate(state, 1.0, 190, isEaseInOut: false);
    }

    static void Animate(State state, double target, double milliseconds, bool isEaseInOut)
    {
        state.Running?.Stop();
        state.Running = null;
        if (!SkydiveMotion.Enabled)
        {
            state.Scale.ScaleX = state.Scale.ScaleY = target;
            return;
        }
        var sb = new Storyboard();
        foreach (var prop in new[] { "ScaleX", "ScaleY" })
        {
            var anim = new DoubleAnimation
            {
                To = target,
                Duration = new Duration(TimeSpan.FromMilliseconds(milliseconds)),
                EasingFunction = milliseconds <= 120 ? new CubicEase { EasingMode = EasingMode.EaseOut } : new QuarticEase { EasingMode = EasingMode.EaseOut }
            };
            Storyboard.SetTarget(anim, state.Scale);
            Storyboard.SetTargetProperty(anim, prop);
            sb.Children.Add(anim);
        }
        state.Running = sb;
        sb.Completed += (_, _) => { if (ReferenceEquals(state.Running, sb)) state.Running = null; };
        sb.Begin();
    }
}
