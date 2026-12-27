using System.Runtime.InteropServices;
using Microsoft.UI.Dispatching;

namespace codeSkydive.CommandBar;

/// <summary>
/// Double Esc within 1 second stops a running task (OpenAI Skydive's Esc-Esc gesture), never eating Esc:
/// the low-level keyboard hook always passes every event on via CallNextHookEx. Presses injected by other
/// software and auto-repeat from holding Esc down are ignored; double Esc is disabled while gaming, in
/// Quiet mode, while recording a shortcut, and when our own command bar owns the foreground (where Esc
/// belongs to the text box / bar, as on Skydive).
/// </summary>
public sealed class DoubleEscMonitor : IDisposable
{
    const int WH_KEYBOARD_LL = 13;
    const int WM_KEYDOWN = 0x0100;
    const int WM_KEYUP = 0x0101;
    const int WM_SYSKEYDOWN = 0x0104;
    const int WM_SYSKEYUP = 0x0105;
    const uint VK_ESCAPE = 0x1B;
    const uint LLKHF_INJECTED = 0x10, LLKHF_LOWER_IL_INJECTED = 0x02;

    [StructLayout(LayoutKind.Sequential)]
    struct KBDLLHOOKSTRUCT
    {
        public uint vkCode, scanCode, flags, time;
        public nuint dwExtraInfo;
    }

    delegate nint LowLevelKeyboardProc(int nCode, nint wParam, nint lParam);

    [DllImport("user32.dll", SetLastError = true)] static extern nint SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, nint hMod, uint dwThreadId);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(nint hhk);
    [DllImport("user32.dll")] static extern nint CallNextHookEx(nint hhk, int nCode, nint wParam, nint lParam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandle(string? lpModuleName);
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hWnd, out uint pid);

    /// <summary>Pure trigger gate, shared with tests and the hook callback.</summary>
    public static bool ShouldTriggerDoubleEsc(bool enabled, bool gameOrQuiet, bool hotkeysSuspended, bool ownWindowForeground, bool taskActive) =>
        enabled && !gameOrQuiet && !hotkeysSuspended && !ownWindowForeground && taskActive;

    public static bool OwnProcessForeground()
    {
        var fg = GetForegroundWindow();
        if (fg == 0) return false;
        GetWindowThreadProcessId(fg, out var pid);
        return pid == (uint)Environment.ProcessId;
    }

    /// <summary>Counts two distinct down/up Esc presses within the window; auto-repeat and injected keys never count.</summary>
    public sealed class EscPressTracker
    {
        readonly double windowMs;
        long firstTick = -1;
        bool down;

        public EscPressTracker(double windowMs = 1000) { this.windowMs = windowMs; }

        public bool Feed(bool isDown, bool isUp, bool injected, long tickMs)
        {
            if (injected) return false;
            if (isUp) { down = false; return false; }
            if (!isDown || down) return false;
            down = true;
            if (firstTick >= 0)
            {
                var dt = tickMs - firstTick;
                if (dt >= 0 && dt <= windowMs) { firstTick = -1; return true; }
            }
            firstTick = tickMs;
            return false;
        }

        public void Reset() { firstTick = -1; down = false; }
    }

    readonly DispatcherQueue dispatcher;
    readonly EscPressTracker tracker = new(1000);
    readonly Func<bool> shouldTrigger;
    readonly Action onStop;
    readonly LowLevelKeyboardProc hookProc;
    nint hook;

    public DoubleEscMonitor(DispatcherQueue dispatcher, Func<bool> shouldTrigger, Action onStop)
    {
        this.dispatcher = dispatcher;
        this.shouldTrigger = shouldTrigger;
        this.onStop = onStop;
        hookProc = HookCallback;
    }

    public bool Running => hook != 0;

    public void Start()
    {
        if (hook == 0) hook = SetWindowsHookEx(WH_KEYBOARD_LL, hookProc, GetModuleHandle(null), 0);
    }

    public void Stop()
    {
        if (hook != 0) { UnhookWindowsHookEx(hook); hook = 0; }
        tracker.Reset();
    }

    nint HookCallback(int nCode, nint wParam, nint lParam)
    {
        if (nCode >= 0)
        {
            var info = Marshal.PtrToStructure<KBDLLHOOKSTRUCT>(lParam);
            if (info.vkCode == VK_ESCAPE && (info.flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)) == 0)
            {
                var msg = (int)wParam;
                var isDown = msg is WM_KEYDOWN or WM_SYSKEYDOWN;
                var isUp = msg is WM_KEYUP or WM_SYSKEYUP;
                if (isDown || isUp) dispatcher.TryEnqueue(() => HandleKey(isDown, isUp));
            }
        }
        // Never swallow Esc: CS2 menus, text boxes and every other app always receive their key.
        return CallNextHookEx(hook, nCode, wParam, lParam);
    }

    void HandleKey(bool isDown, bool isUp)
    {
        if (!tracker.Feed(isDown, isUp, false, Environment.TickCount64)) return;
        tracker.Reset();
        if (shouldTrigger()) onStop();
    }

    public void Dispose() => Stop();
}
