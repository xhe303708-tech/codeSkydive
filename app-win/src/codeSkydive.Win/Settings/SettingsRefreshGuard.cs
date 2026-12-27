using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Prevents timer- or service-driven refreshes from clearing a settings panel while the user is hovering
/// or pressing inside it (destroying the Button between pointer-down and pointer-up swallows Click).
/// Deferred actions coalesce to the latest one and run once the pointer leaves and no mouse button is held.
/// </summary>
internal static class SettingsRefreshGuard
{
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);

    static readonly Dictionary<FrameworkElement, bool> Hover = new();
    static readonly Dictionary<FrameworkElement, Action> Pending = new();
    static readonly HashSet<FrameworkElement> TimerArmed = new();

    public static bool IsLeftButtonDown => (GetAsyncKeyState(0x01) & 0x8000) != 0;

    public static void Track(FrameworkElement host)
    {
        if (Hover.ContainsKey(host)) return;
        Hover[host] = false;
        host.PointerEntered += (_, _) => Hover[host] = true;
        host.PointerExited += (_, _) =>
        {
            Hover[host] = false;
            FlushIfSafe(host);
        };
        host.Unloaded += (_, _) =>
        {
            Hover.Remove(host);
            Pending.Remove(host);
            TimerArmed.Remove(host);
        };
    }

    public static bool IsPointerOver(FrameworkElement host) =>
        Hover.TryGetValue(host, out var inside) && inside;

    public static void RunOrDefer(FrameworkElement host, Action action)
    {
        if (!Hover.ContainsKey(host)) Track(host);
        if (!IsPointerOver(host) && !IsLeftButtonDown)
        {
            Pending.Remove(host);
            action();
            return;
        }
        Pending[host] = action;
        Schedule(host);
    }

    static void Schedule(FrameworkElement host)
    {
        if (TimerArmed.Contains(host) || host.XamlRoot is null) return;
        TimerArmed.Add(host);
        var timer = host.DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(350);
        timer.IsRepeating = false;
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            TimerArmed.Remove(host);
            FlushIfSafe(host);
        };
        timer.Start();
    }

    static void FlushIfSafe(FrameworkElement host)
    {
        if (!Pending.TryGetValue(host, out var action)) return;
        if (host.XamlRoot is null) { Pending.Remove(host); return; }
        if (IsPointerOver(host) || IsLeftButtonDown) { Schedule(host); return; }
        Pending.Remove(host);
        action();
    }
}
