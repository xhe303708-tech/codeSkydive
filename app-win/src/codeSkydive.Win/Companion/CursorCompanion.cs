using System.Globalization;
using Microsoft.UI.Dispatching;
using codeSkydive.CommandBar;
using codeSkydive.Design.Motion;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.Companion;

/// <summary>
/// Manages on-screen click-through CUA feedback. Prefers the vendored DSH CUA animator, which draws
/// the virtual pointer, press/ripple, drag tether, cobalt window border and hint pill; falls back to
/// the older <c>codeskydive-native.exe --animator</c> cursor and then the in-process cursor.
/// </summary>
public sealed class CursorCompanion : IDisposable
{
    const double IdleTimeoutSec = 3.5;
    static readonly TimeSpan AnimatorRetryDelay = TimeSpan.FromSeconds(5);
    readonly DispatcherQueue dispatcher;
    readonly Dictionary<string, AgentCursorWindow> cursors = new(StringComparer.Ordinal);
    readonly Action quietHandler;
    CursorAnimatorClient? animator;
    DshCuaAnimatorClient? cuaAnimator;
    DateTime nextAnimatorAttemptUtc = DateTime.MinValue;
    DateTime nextCuaAttemptUtc = DateTime.MinValue;
    bool disposed;

    public CursorCompanion(DispatcherQueue dispatcher)
    {
        this.dispatcher = dispatcher;
        quietHandler = () => dispatcher.TryEnqueue(() =>
        {
            if (IsSuppressed()) DismissAllNow();
        });
        global::codeSkydive.Win.Shell.ShellApp.QuietStateChanged += quietHandler;
    }

    static bool IsSuppressed() =>
        global::codeSkydive.Win.Shell.ShellApp.QuietMode ||
        global::codeSkydive.Win.Shell.ShellApp.GameFocusActive ||
        global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw;

    public void Follow(string id, string agent, ScreenPoint? pointPx, string? caption, double idleTimeoutSec = IdleTimeoutSec,
        bool approach = false, string? action = null, long? window = null, ScreenRect? frame = null,
        ScreenPoint? to = null, int? count = null, int? holdMs = null, Action? onReady = null, string? app = null)
    {
        if (IsSuppressed())
        {
            DismissAllNow();
            onReady?.Invoke();
            return;
        }
        // Without a real step target never materialise on top of (or drift after) the user's mouse.
        if (pointPx is not { } point)
        {
            Dismiss(id, idleTimeoutSec);
            onReady?.Invoke();
            return;
        }

        var cua = action == "preview" ? null : EnsureCuaAnimator();
        if (cua is not null)
        {
            // DSH CUA plays one gesture per operation. The approach event is only a pre-glide hint for
            // the legacy cursor; the following point/click event carries the full travel and press/ripple.
            if (approach)
            {
                StopLegacyCursors();
                onReady?.Invoke();
                return;
            }
            if (FollowCua(cua, id, point, action, window, frame, to, count, holdMs, onReady, app))
            {
                StopLegacyCursors();
                return;
            }
        }

        var activeAnimator = EnsureAnimator();
        if (activeAnimator is not null)
        {
            var speed = global::codeSkydive.Win.Shell.AppPrefs.Shared.ActionSpeed;
            var dark = codeSkydive.Design.DesignTheme.IsDark;
            if (activeAnimator.Follow(id, agent, point.X, point.Y, caption, approach, speed, dark))
            {
                // Follow defaults the idle deadline to 3.5 s; override it with the caller's timeout
                // (Preview passes 30 s). Even if this second write fails the cursor still fades out.
                activeAnimator.Dismiss(id, idleTimeoutSec);
                onReady?.Invoke();
                // The animator process owns all cursor drawing while active; drop any in-process
                // windows left from an earlier fallback so no cursor is ever drawn twice.
                DismissInProcessAll();
                return;
            }
        }
        FollowInProcess(id, agent, point, caption, idleTimeoutSec, approach);
        onReady?.Invoke();
    }

    static bool IsClickAction(string? action)
    {
        var value = (action ?? "").ToLowerInvariant();
        return value.Contains("click", StringComparison.Ordinal)
            || value is "invoke" or "perform_action" or "set_value" or "setvalue" or "performaction";
    }

    static bool IsPointerAction(string? action)
    {
        var value = (action ?? "").ToLowerInvariant();
        return IsClickAction(action) || value is "drag" or "scroll" or "move" or "mouse_move" or "hover" or "open";
    }

    /// <summary>Sends one DSH CUA pointer/border gesture. Returns false when the target window cannot be resolved.</summary>
    static bool FollowCua(DshCuaAnimatorClient animator, string id, ScreenPoint point, string? action,
        long? windowHint, ScreenRect? frameHint, ScreenPoint? to, int? count, int? holdMs, Action? onReady, string? app)
    {
        if (!CuaTargetResolver.TryResolve(point, windowHint, frameHint, app, out var window, out var frame)) return false;
        var handle = window.ToString(CultureInfo.InvariantCulture);
        var x = point.X - frame.X;
        var y = point.Y - frame.Y;
        if (x < 0 || y < 0 || x > frame.Width || y > frame.Height) { onReady?.Invoke(); return true; }
        if (IsClickAction(action))
        {
            var clicks = Math.Clamp(count ?? (action?.Contains("double", StringComparison.OrdinalIgnoreCase) == true ? 2 : 1), 1, 2);
            return animator.PlayAndSettle(id, handle, x, y, "click", clicks, holdMs: holdMs ?? 0, onReady: onReady);
        }
        if (string.Equals(action, "drag", StringComparison.OrdinalIgnoreCase) && to is { } end)
        {
            return animator.PlayAndSettle(id, handle, x, y, "drag", toX: end.X - frame.X, toY: end.Y - frame.Y, durationMs: 300, onReady: onReady);
        }
        // Every resolved step (including typing and key presses) gets the travelling pointer; a keyboard step
        // with no click target still needs the user to see where the agent is acting.
        return animator.PlayAndSettle(id, handle, x, y, "move", onReady: onReady);
    }

    public void Dismiss(string id, double afterSeconds)
    {
        var activeCua = cuaAnimator;
        if (activeCua is not null && activeCua.Active) activeCua.Dismiss(id, afterSeconds);
        var activeAnimator = animator;
        if (activeAnimator is not null && activeAnimator.Active) activeAnimator.Dismiss(id, afterSeconds);
        if (cursors.TryGetValue(id, out var cursor)) cursor.DismissAfter(afterSeconds);
    }

    public void Preview()
    {
        var (x, y, _) = HudPlacement.ComputePosition(600, 136);
        var midX = x + 300;
        var top = y;
        string[] agents = ["Claude Code", "DeepSeek", "Codex", "WorkBuddy", "Grok Bot", "Claude Code · plan 2"];
        for (var i = 0; i < agents.Length; i++)
        {
            var pt = new ScreenPoint(midX - 260 + (i % 3) * 200, top + 200 + (i / 3) * 90);
            Follow($"preview-{i}", agents[i], pt, null, idleTimeoutSec: 30.0, action: "preview");
        }
    }

    public static Color AccentColor(string agent) => CursorTint.PreferredFor(agent).Color;

    /// <summary>Starts the feedback runtime before the first action so a click does not pay its startup.</summary>
    public void Prewarm()
    {
        if (disposed || IsSuppressed()) return;
        _ = EnsureCuaAnimator();
    }

    /// <summary>Lazily starts the full DSH CUA feedback process; missing/unlaunchable binaries fall back.</summary>
    DshCuaAnimatorClient? EnsureCuaAnimator()
    {
        if (disposed) return null;
        if (cuaAnimator is { Active: true }) return cuaAnimator;
        var now = DateTime.UtcNow;
        if (now < nextCuaAttemptUtc) return null;
        nextCuaAttemptUtc = now + AnimatorRetryDelay;
        cuaAnimator ??= new DshCuaAnimatorClient();
        return cuaAnimator.TryStart(!SkydiveMotion.Enabled, Loc.T("Cua_Operating"), Loc.T("Cua_OperatingShort"))
            ? cuaAnimator : null;
    }

    /// <summary>The DSH animator owns all drawing while it is active; old cursor windows must not double-draw.</summary>
    void StopLegacyCursors()
    {
        var activeAnimator = animator;
        if (activeAnimator is not null && activeAnimator.Active) activeAnimator.Clear();
        if (cursors.Count > 0) DismissInProcessAll();
    }

    /// <summary>Lazily starts the animator child; failed launches are retried after a short cooldown.</summary>
    CursorAnimatorClient? EnsureAnimator()
    {
        if (disposed) return null;
        if (animator is { Active: true }) return animator;
        var now = DateTime.UtcNow;
        if (now < nextAnimatorAttemptUtc) return null;
        nextAnimatorAttemptUtc = now + AnimatorRetryDelay;
        animator ??= new CursorAnimatorClient();
        return animator.TryStart() ? animator : null;
    }

    void FollowInProcess(string id, string agent, ScreenPoint point, string? caption, double idleTimeoutSec, bool approach)
    {
        if (!cursors.TryGetValue(id, out var cursor))
        {
            var usedSlots = cursors.Values.Select(c => c.Slot).ToHashSet();
            var slot = 0;
            while (usedSlots.Contains(slot)) slot++;
            var tint = CursorTint.Assign(agent, cursors.Values.Select(c => c.Tint));
            cursor = new AgentCursorWindow(dispatcher, agent, tint, slot, () => cursors.Remove(id));
            cursors[id] = cursor;
        }
        cursor.Follow(agent, point, caption, idleTimeoutSec, approach);
    }

    void DismissInProcessAll()
    {
        var all = cursors.Values.ToList();
        cursors.Clear();
        foreach (var cursor in all) cursor.Dispose();
    }

    void DismissAllNow()
    {
        var activeCua = cuaAnimator;
        if (activeCua is not null && activeCua.Active) activeCua.ClearAll();
        var activeAnimator = animator;
        if (activeAnimator is not null && activeAnimator.Active) activeAnimator.Clear();
        DismissInProcessAll();
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        global::codeSkydive.Win.Shell.ShellApp.QuietStateChanged -= quietHandler;
        var activeAnimator = animator;
        animator = null;
        activeAnimator?.Dispose();
        var activeCua = cuaAnimator;
        cuaAnimator = null;
        activeCua?.Dispose();
        DismissInProcessAll();
    }
}
