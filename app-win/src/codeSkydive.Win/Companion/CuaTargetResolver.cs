using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using codeSkydive.CommandBar;

namespace codeSkydive.Companion;

/// <summary>
/// Resolves the top-level window a CUA step points at, preferring the HWND/frame carried by the step
/// event. Window-relative coordinates are then in the same physical-pixel space the DSH CUA animator uses.
/// </summary>
internal static class CuaTargetResolver
{
    const int GwlExStyle = -20;
    const long WsExTransparent = 0x20, WsExToolWindow = 0x80;
    const int DwmwaExtendedFrameBounds = 9;
    const int DwmwaCloaked = 14;

    delegate bool EnumWindowsProc(nint hwnd, nint lParam);

    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, nint lParam);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(nint hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(nint hwnd, out Rect rect);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(nint hwnd, int attribute, out Rect rect, int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(nint hwnd, int attribute, out int value, int size);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hwnd, out uint processId);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern nint GetWindowLongPtr(nint hwnd, int index);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(nint hwnd, StringBuilder name, int capacity);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(nint hwnd, StringBuilder text, int capacity);

    internal static bool TryResolve(ScreenPoint point, long? windowHint, ScreenRect? frameHint, string? app,
        out long window, out ScreenRect frame)
    {
        window = 0;
        frame = default;
        if (windowHint is > 0)
        {
            var hinted = (nint)windowHint.Value;
            if (TryWindowRect(hinted, out frame))
            {
                window = windowHint.Value;
                return true;
            }
            if (frameHint is { } fallback && GetWindowThreadProcessId(hinted, out _) != 0)
            {
                window = windowHint.Value;
                frame = fallback;
                return true;
            }
        }

        long found = 0;
        ScreenRect foundRect = default;
        var foundScore = -1;
        var ownProcess = (uint)Environment.ProcessId;
        EnumWindows((hwnd, _) =>
        {
            if (!IsCandidate(hwnd, ownProcess, point, out var rect)) return true;
            var score = CandidateScore(hwnd, rect, frameHint, app);
            if (score <= foundScore) return true;
            found = hwnd;
            foundRect = rect;
            foundScore = score;
            // An exact frame match is the window the last screenshot was taken from; no later
            // top-level window can beat it for this step.
            return score < 100;
        }, 0);
        if (found == 0) return false;
        window = found;
        frame = foundRect;
        return true;
    }

    static bool IsCandidate(nint hwnd, uint ownProcess, ScreenPoint point, out ScreenRect rect)
    {
        rect = default;
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;
        if (DwmGetWindowAttribute(hwnd, DwmwaCloaked, out int cloaked, sizeof(int)) == 0 && cloaked != 0) return false;
        GetWindowThreadProcessId(hwnd, out var process);
        if (process == 0 || process == ownProcess) return false;
        var style = GetWindowLongPtr(hwnd, GwlExStyle).ToInt64();
        if ((style & (WsExTransparent | WsExToolWindow)) != 0) return false;
        var className = new StringBuilder(64);
        if (GetClassName(hwnd, className, className.Capacity) <= 0) return false;
        if (className.ToString() is "Progman" or "WorkerW") return false;
        if (!TryWindowRect(hwnd, out var candidate)) return false;
        if (point.X < candidate.X || point.Y < candidate.Y
            || point.X >= candidate.X + candidate.Width || point.Y >= candidate.Y + candidate.Height) return false;
        rect = candidate;
        return true;
    }

    /// <summary>
    /// Ranks eligible windows for the step. The cached screenshot frame identifies the exact
    /// operated window even when another app is above it; the app/window title breaks ties when
    /// the step carries no frame.
    /// </summary>
    static int CandidateScore(nint hwnd, ScreenRect rect, ScreenRect? frameHint, string? app)
    {
        var score = 0;
        if (frameHint is { } hinted && FrameMatch(rect, hinted) >= 0.85) score += 100;
        if (!string.IsNullOrWhiteSpace(app) && MatchesApp(hwnd, app!)) score += 20;
        return score;
    }

    static double FrameMatch(ScreenRect a, ScreenRect b)
    {
        var left = Math.Max(a.X, b.X);
        var top = Math.Max(a.Y, b.Y);
        var right = Math.Min(a.X + a.Width, b.X + b.Width);
        var bottom = Math.Min(a.Y + a.Height, b.Y + b.Height);
        if (right <= left || bottom <= top) return 0;
        var intersection = (right - left) * (bottom - top);
        var union = a.Width * a.Height + b.Width * b.Height - intersection;
        return union > 0 ? intersection / union : 0;
    }

    static bool MatchesApp(nint hwnd, string app)
    {
        var wanted = Normalize(app);
        if (wanted.Length == 0) return false;
        var title = new StringBuilder(256);
        if (GetWindowText(hwnd, title, title.Capacity) > 0
            && SameApp(wanted, Normalize(title.ToString()))) return true;
        GetWindowThreadProcessId(hwnd, out var processId);
        if (processId == 0) return false;
        try
        {
            using var process = Process.GetProcessById((int)processId);
            return SameApp(wanted, Normalize(process.ProcessName));
        }
        catch { return false; }
    }

    static bool SameApp(string wanted, string candidate) =>
        candidate.Length > 0 && (candidate == wanted || candidate.Contains(wanted, StringComparison.Ordinal)
            || wanted.Contains(candidate, StringComparison.Ordinal));

    static string Normalize(string value)
    {
        var normalized = new StringBuilder(value.Length);
        foreach (var ch in value)
            if (char.IsLetterOrDigit(ch)) normalized.Append(char.ToLowerInvariant(ch));
        return normalized.ToString();
    }

    internal static bool TryWindowRect(nint hwnd, out ScreenRect rect)
    {
        rect = default;
        if (GetWindowThreadProcessId(hwnd, out var process) == 0 || process == 0) return false;
        if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;
        if (DwmGetWindowAttribute(hwnd, DwmwaExtendedFrameBounds, out Rect bounds, Marshal.SizeOf<Rect>()) != 0)
            if (!GetWindowRect(hwnd, out bounds)) return false;
        var width = bounds.Right - bounds.Left;
        var height = bounds.Bottom - bounds.Top;
        if (width <= 0 || height <= 0) return false;
        rect = new(bounds.Left, bounds.Top, width, height);
        return true;
    }
}
