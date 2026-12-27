using System.Runtime.InteropServices;

namespace codeSkydive.CommandBar;

/// <summary>
/// Win32 helpers for the two things a Chinese Windows desktop gets in the way of: an input method that owns a
/// shortcut (its IMM hotkey table), and a summoned command bar that must win the keyboard from another app.
/// </summary>
internal static class HudFocus
{
    [DllImport("imm32.dll")] static extern bool ImmGetHotKey(uint id, out uint modifiers, out uint vk, out nint hkl);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hWnd, out uint pid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool on);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(nint hWnd);
    [DllImport("user32.dll")] static extern nint SetFocus(nint hWnd);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(nint hWnd);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool ClipCursor(nint lpRect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(nint hWnd, nint after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool ShowWindow(nint hWnd, int cmd);
    [DllImport("user32.dll")] static extern bool IsWindow(nint hWnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(nint hWnd, out RECT rect);
    [DllImport("user32.dll")] static extern nint MonitorFromWindow(nint hWnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(nint monitor, ref MONITORINFO info);
    [DllImport("user32.dll")] static extern int GetWindowLong(nint hWnd, int index);

    const byte VkMenu = 0x12;
    const uint KeyEventKeyUp = 0x0002;
    const uint SwpNoSize = 0x0001, SwpNoMove = 0x0002, SwpNoActivate = 0x0010;
    const int SwMinimize = 6, GwlExStyle = -20;
    const long WsExTopmost = 0x00000008;
    const uint MonitorDefaultToNearest = 2;
    static readonly nint HwndTopmost = -1;

    [StructLayout(LayoutKind.Sequential)]
    struct RECT { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    struct MONITORINFO { public int Size; public RECT Monitor; public RECT Work; public uint Flags; }

    /// <summary>
    /// Releases a cursor confinement left behind by another app (a fullscreen game can keep the pointer locked
    /// to a 1x1 rect at the screen centre after Alt-Tab, making every window on the desktop unclickable).
    /// </summary>
    public static void ReleaseCursorClip() => ClipCursor(0);

    /// <summary>
    /// Raises one of our windows into the topmost band so a fullscreen game's always-on-top window cannot sit
    /// above it and swallow the clicks aimed at Settings.
    /// </summary>
    public static void EnsureTopmost(nint hwnd) =>
        SetWindowPos(hwnd, HwndTopmost, 0, 0, 0, 0, SwpNoSize | SwpNoMove | SwpNoActivate);

    /// <summary>A fullscreen, always-on-top game in front of Settings will not yield to Window.Activate and keeps
    /// the pointer clipped; yanking the foreground window down is what Alt-Tab would have done. Returns the
    /// window it minimized, or 0 when the foreground was not such a window.</summary>
    static nint MinimizeFullscreenForeground(nint ours)
    {
        var fg = GetForegroundWindow();
        if (fg == 0 || fg == ours) return 0;
        if ((GetWindowLong(fg, GwlExStyle) & WsExTopmost) == 0) return 0;
        if (!GetWindowRect(fg, out var r)) return 0;
        var monitor = MonitorFromWindow(fg, MonitorDefaultToNearest);
        var info = new MONITORINFO { Size = Marshal.SizeOf<MONITORINFO>() };
        if (monitor == 0 || !GetMonitorInfo(monitor, ref info)) return 0;
        var full = r.Left <= info.Monitor.Left && r.Top <= info.Monitor.Top
                   && r.Right >= info.Monitor.Right && r.Bottom >= info.Monitor.Bottom;
        if (!full) return 0;
        ShowWindow(fg, SwMinimize);
        return fg;
    }

    /// <summary>
    /// Raises our window over a fullscreen game and focuses it. Minimizing the game takes a moment, so a few
    /// short retries run while the game is still the foreground; they stop as soon as the user switches anywhere.
    /// </summary>
    public static void TakeOverFromFullscreen(nint hwnd)
    {
        EnsureTopmost(hwnd);
        var blockedBy = MinimizeFullscreenForeground(hwnd);
        TakeForeground(hwnd);
        if (blockedBy == 0) return;
        _ = Task.Run(async () =>
        {
            foreach (var delay in new[] { 120, 250, 500, 900 })
            {
                await Task.Delay(delay);
                if (!IsWindow(hwnd)) return;
                var fg = GetForegroundWindow();
                if (fg == hwnd) return;
                if (fg != 0 && fg != blockedBy) return;
                EnsureTopmost(hwnd);
                TakeForeground(hwnd);
            }
        });
    }

    /// <summary>
    /// True when an installed Chinese, Japanese or Korean input method lists this chord among its IME hotkeys
    /// (Microsoft Pinyin: Ctrl+Space toggles Chinese/English). RegisterHotKey still succeeds for such a chord, but
    /// the user's input-method switch then stops working, so the command bar treats it as refused.
    /// </summary>
    public static bool ImeOwns(uint modifiers, uint vk)
    {
        foreach (var (first, last) in ImeHotkeyRanges())
            for (var id = first; id <= last; id++)
            {
                if (!ImmGetHotKey(id, out var mods, out var key, out _) || key == 0) continue;
                if (key == vk && (mods & 0x7) == (modifiers & 0x7)) return true;
            }
        return false;
    }

    static IEnumerable<(uint First, uint Last)> ImeHotkeyRanges()
    {
        var count = HudWin32.GetKeyboardLayoutList(0, null);
        if (count <= 0) yield break;
        var list = new nint[count];
        count = HudWin32.GetKeyboardLayoutList(count, list);
        var seen = new HashSet<uint>();
        for (var i = 0; i < count; i++)
        {
            var lang = (int)(list[i] & 0xFFFF);
            (uint, uint)? range = lang switch
            {
                0x0804 or 0x1004 => (0x10, 0x1F),          // IME_CHOTKEY_*: Simplified Chinese
                0x0404 or 0x0C04 or 0x1404 => (0x70, 0x7F), // IME_THOTKEY_*: Traditional Chinese
                0x0411 => (0x30, 0x3F),                     // IME_JHOTKEY_*: Japanese
                0x0412 => (0x50, 0x5F),                     // IME_KHOTKEY_*: Korean
                _ => null
            };
            if (range is { } r && seen.Add(r.Item1)) yield return r;
        }
    }

    /// <summary>
    /// Brings <paramref name="hwnd"/> to the foreground with keyboard focus even when another app holds it: the
    /// foreground lock refuses a bare SetForegroundWindow from a background process, so join the foreground
    /// thread's input queue for the call (no synthetic key press, which would open menus in the other app).
    /// </summary>
    public static void TakeForeground(nint hwnd)
    {
        ReleaseCursorClip();
        var fg = GetForegroundWindow();
        if (fg == hwnd) { SetFocus(hwnd); return; }
        var me = GetCurrentThreadId();
        var other = fg == 0 ? 0 : GetWindowThreadProcessId(fg, out _);
        var attached = other != 0 && other != me && AttachThreadInput(me, other, true);
        try
        {
            BringWindowToTop(hwnd);
            var got = SetForegroundWindow(hwnd);
            SetFocus(hwnd);
            if (!got || GetForegroundWindow() != hwnd)
            {
                // Windows' foreground lock can refuse a background process even after joining the foreground
                // thread (a fullscreen game is a common case). A bare Alt tap makes the shell treat the switch
                // as user-initiated; no other key or pointer input is synthesized.
                keybd_event(VkMenu, 0, 0, UIntPtr.Zero);
                keybd_event(VkMenu, 0, KeyEventKeyUp, UIntPtr.Zero);
                SetForegroundWindow(hwnd);
                SetFocus(hwnd);
            }
        }
        finally
        {
            if (attached) AttachThreadInput(me, other, false);
        }
    }
}
