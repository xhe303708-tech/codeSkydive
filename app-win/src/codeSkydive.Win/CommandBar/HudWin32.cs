using System.Runtime.InteropServices;

namespace codeSkydive.CommandBar;

/// <summary>Win32 interop for borderless topmost windows, monitor work areas, focus restoration, and hotkeys.</summary>
internal static class HudWin32
{
    public const int GWL_STYLE = -16;
    public const int GWL_EXSTYLE = -20;
    public const int WS_CAPTION = 0x00C00000;
    public const int WS_THICKFRAME = 0x00040000;
    public const int WS_BORDER = 0x00800000;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_NOACTIVATE = 0x08000000;
    public const int WS_EX_TOPMOST = 0x00000008;

    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOZORDER = 0x0004;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_FRAMECHANGED = 0x0020;
    public const uint SWP_SHOWWINDOW = 0x0040;
    public const uint SWP_HIDEWINDOW = 0x0080;
    public static readonly nint HWND_TOPMOST = new(-1);
    public static readonly nint HWND_BOTTOM = new(1);

    /// <summary>
    /// Where the command bar's floating windows sit: above every window, or behind every window while a browser
    /// confirmation is open in Settings (issue #65: the output card covered the dialog's title). macOS shows that
    /// confirmation as an alert above the card; on Windows the card steps back instead and returns once it closes.
    /// </summary>
    public static nint FloatLayer => SteppedBack ? HWND_BOTTOM : HWND_TOPMOST;
    public static bool SteppedBack { get; private set; }
    static event Action? LayerChanged;

    /// <summary>Sends every floating window behind (true) or back on top (false), without moving, showing or activating it.</summary>
    public static void StepBack(bool back)
    {
        if (SteppedBack == back) return;
        SteppedBack = back;
        LayerChanged?.Invoke();
    }

    static void FollowLayer(Microsoft.UI.Xaml.Window window, nint hwnd)
    {
        void Apply()
        {
            if (window.AppWindow.Presenter is Microsoft.UI.Windowing.OverlappedPresenter p) p.IsAlwaysOnTop = !SteppedBack;
            SetWindowPos(hwnd, FloatLayer, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
        }
        LayerChanged += Apply;
        window.Closed += (_, _) => LayerChanged -= Apply;
    }

    public const int SW_SHOWNOACTIVATE = 4;
    public const int SW_HIDE = 0;

    public const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    public const int DWMWA_BORDER_COLOR = 34;
    public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    public const int DWMWA_SYSTEMBACKDROP_TYPE = 38;
    const uint WM_ERASEBKGND = 0x0014;
    const int BLACK_BRUSH = 4;
    public const int DWMWCP_DONOTROUND = 1;
    public const int DWMWCP_ROUND = 2;
    public const uint DWMWA_COLOR_NONE = 0xFFFFFFFE;

    // DWM system backdrop types (DWMWA_SYSTEMBACKDROP_TYPE).
    public const int DWMSBT_AUTO = 0;
    public const int DWMSBT_NONE = 1;
    public const int DWMSBT_MAINWINDOW = 2; // Mica
    public const int DWMSBT_TRANSIENTWINDOW = 3; // Acrylic over a transient window

    // Non-client hit test and size-move messages.
    public const uint WM_NCHITTEST = 0x0084;
    public const uint WM_ENTERSIZEMOVE = 0x0231;
    public const uint WM_EXITSIZEMOVE = 0x0232;
    public const uint WM_MOVING = 0x0216;
    public const uint WM_DISPLAYCHANGE = 0x007E;
    public const int HTCLIENT = 1;
    public const int HTCAPTION = 2;

    // SetWindowDisplayAffinity: keep the HUD out of screenshots and recordings.
    public const uint WDA_EXCLUDEFROMCAPTURE = 0x11;
    public const uint WDA_MONITOR = 0x01;

    public const uint MONITOR_DEFAULTTONEAREST = 2;
    public const int MDT_EFFECTIVE_DPI = 0;
    public const uint WM_HOTKEY = 0x0312;
    public const uint MOD_ALT = 0x0001;
    public const uint MOD_CONTROL = 0x0002;
    public const uint MOD_SHIFT = 0x0004;
    public const uint MOD_WIN = 0x0008;
    public const uint MOD_NOREPEAT = 0x4000;

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MARGINS { public int Left; public int Right; public int Top; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MONITORINFO
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
    }

    public delegate nint SubclassProc(nint hWnd, uint uMsg, nint wParam, nint lParam, nuint uIdSubclass, nuint dwRefData);

    [DllImport("user32.dll")] public static extern int GetWindowLong(nint hWnd, int nIndex);
    [DllImport("user32.dll")] public static extern int SetWindowLong(nint hWnd, int nIndex, int dwNewLong);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(nint hWnd, nint hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(nint hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(nint hWnd);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
    [DllImport("user32.dll")] public static extern nint MonitorFromPoint(POINT pt, uint dwFlags);
    [DllImport("user32.dll")] public static extern bool GetMonitorInfo(nint hMonitor, ref MONITORINFO lpmi);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(nint hWnd);
    [DllImport("user32.dll")] public static extern bool RegisterHotKey(nint hWnd, int id, uint fsModifiers, uint vk);
    [DllImport("user32.dll")] public static extern bool UnregisterHotKey(nint hWnd, int id);
    [DllImport("user32.dll")] public static extern int GetKeyboardLayoutList(int nBuff, [Out] nint[]? lpList);
    [DllImport("user32.dll")] public static extern bool ReleaseCapture();
    [DllImport("user32.dll")] public static extern nint SendMessage(nint hWnd, uint msg, nint wParam, nint lParam);

    [DllImport("shcore.dll")] public static extern int GetDpiForMonitor(nint hmonitor, int dpiType, out uint dpiX, out uint dpiY);
    [DllImport("dwmapi.dll")] public static extern int DwmExtendFrameIntoClientArea(nint hWnd, ref MARGINS pMarInset);
    [DllImport("user32.dll")] static extern bool GetClientRect(nint hWnd, out RECT lpRect);
    [DllImport("user32.dll")] static extern int FillRect(nint hdc, ref RECT lprc, nint hbr);
    [DllImport("gdi32.dll")] static extern nint GetStockObject(int i);
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(nint hWnd, int attr, ref int attrValue, int attrSize);
    [DllImport("dwmapi.dll")] public static extern int DwmSetWindowAttribute(nint hWnd, int attr, ref uint attrValue, int attrSize);
    [DllImport("comctl32.dll")] public static extern bool SetWindowSubclass(nint hWnd, SubclassProc pfnSubclass, nuint uIdSubclass, nuint dwRefData);
    [DllImport("comctl32.dll")] public static extern bool RemoveWindowSubclass(nint hWnd, SubclassProc pfnSubclass, nuint uIdSubclass);
    [DllImport("comctl32.dll")] public static extern nint DefSubclassProc(nint hWnd, uint uMsg, nint wParam, nint lParam);

    [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(nint hWnd, uint affinity);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(nint hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool SetWindowRgn(nint hWnd, nint hRgn, bool bRedraw);
    [DllImport("gdi32.dll")] public static extern nint CreateRoundRectRgn(int left, int top, int right, int bottom, int w, int h);
    [DllImport("gdi32.dll")] public static extern bool DeleteObject(nint hObject);

    /// <summary>Accent state for the undocumented SetWindowCompositionAttribute blur behind.</summary>
    public enum AccentState
    {
        AccentDisable = 0,
        AccentEnableBlurBehind = 3,
        AccentEnableAcrylicBlurBehind = 4,
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct ACCENT_POLICY
    {
        public uint AccentState;
        public uint AccentFlags;
        public uint GradientColor;
        public uint AnimationId;
    }

    [DllImport("user32.dll")] static extern int SetWindowCompositionAttribute(nint hWnd, ref ACCENT_POLICY data);

    /// <summary>Applies the legacy accent blur behind the window (acrylic) or clears it.</summary>
    public static void SetAccentPolicy(nint hwnd, AccentState state, uint gradientColor = 0)
    {
        var policy = new ACCENT_POLICY
        {
            AccentState = (uint)state,
            AccentFlags = 2,
            GradientColor = gradientColor,
            AnimationId = 0,
        };
        SetWindowCompositionAttribute(hwnd, ref policy);
    }

    /// <summary>Sets the DWM system backdrop type (Mica / transient acrylic / none).</summary>
    public static void SetSystemBackdropType(nint hwnd, int type) =>
        DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, ref type, sizeof(int));

    /// <summary>Applies native Win11 rounded corners (anti-aliased, no GDI staircase clip).</summary>
    public static void ApplyRoundedCorners(nint hwnd)
    {
        int corner = DWMWCP_ROUND;
        DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, sizeof(int));
    }

    /// <summary>Excludes the window from captures; falls back to monitor-only affinity on older builds.</summary>
    public static bool ExcludeFromCapture(nint hwnd)
    {
        if (hwnd == 0) return false;
        if (SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE)) return true;
        return SetWindowDisplayAffinity(hwnd, WDA_MONITOR);
    }

    public static uint MonitorDpiAt(int x, int y)
    {
        var mon = MonitorFromPoint(new POINT { X = x, Y = y }, MONITOR_DEFAULTTONEAREST);
        if (mon != 0 && GetDpiForMonitor(mon, MDT_EFFECTIVE_DPI, out var dx, out _) == 0 && dx > 0)
            return dx;
        return 96;
    }

    public static void ConfigureFloatingWindow(Microsoft.UI.Xaml.Window window, nint hwnd, bool noActivate)
    {
        if (window.AppWindow.Presenter is Microsoft.UI.Windowing.OverlappedPresenter p)
        {
            p.SetBorderAndTitleBar(false, false);
            p.IsResizable = false;
            p.IsMaximizable = false;
            p.IsMinimizable = false;
            p.IsAlwaysOnTop = !SteppedBack;
        }
        var style = GetWindowLong(hwnd, GWL_STYLE);
        SetWindowLong(hwnd, GWL_STYLE, style & ~(WS_CAPTION | WS_THICKFRAME | WS_BORDER));
        var ex = GetWindowLong(hwnd, GWL_EXSTYLE) | WS_EX_TOOLWINDOW | WS_EX_TOPMOST;
        ex = noActivate ? (ex | WS_EX_NOACTIVATE) : (ex & ~WS_EX_NOACTIVATE);
        SetWindowLong(hwnd, GWL_EXSTYLE, ex);

        // No GDI region and no window-level corner frame: glass shapes inside XAML draw their own AA corners,
        // and pixels outside the glass shapes stay fully transparent (no white or black box, no rectangular shadow).
        int square = DWMWCP_DONOTROUND;
        DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref square, sizeof(int));
        SetWindowRgn(hwnd, IntPtr.Zero, true);
        uint borderNone = DWMWA_COLOR_NONE;
        DwmSetWindowAttribute(hwnd, DWMWA_BORDER_COLOR, ref borderNone, sizeof(uint));
        var margins = new MARGINS { Left = 0, Right = 0, Top = 0, Bottom = 0 };
        DwmExtendFrameIntoClientArea(hwnd, ref margins);
        SetSystemBackdropType(hwnd, DWMSBT_NONE);
        ClearFrameTransparent(hwnd);
        FollowLayer(window, hwnd);
    }

    /// <summary>Suppresses WM_ERASEBKGND without painting any GDI colour into the client area.</summary>
    internal static void ClearFrameTransparent(nint hwnd) =>
        SetWindowSubclass(hwnd, SkipErase, 0x05D3, 0);

    static readonly SubclassProc SkipErase = (hWnd, msg, wParam, lParam, _, _) =>
        msg == WM_ERASEBKGND ? 1 : DefSubclassProc(hWnd, msg, wParam, lParam);

    /// <summary>
    /// Keeps the window clear outside its glass. The window erases its background in the system theme's colour:
    /// black in dark mode, which the extended DWM frame shows as transparent, but white in light mode, which showed
    /// as a white box around the bar. Erasing in black always keeps it clear.
    /// </summary>
    internal static void ClearFrameFill(nint hwnd)
    {
        int dark = 1;
        DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, sizeof(int));
        SetWindowSubclass(hwnd, EraseBlack, 0x05D1, 0);
    }

    static readonly SubclassProc EraseBlack = (hWnd, msg, wParam, lParam, _, _) =>
    {
        if (msg != WM_ERASEBKGND || !GetClientRect(hWnd, out var rc)) return DefSubclassProc(hWnd, msg, wParam, lParam);
        FillRect(wParam, ref rc, GetStockObject(BLACK_BRUSH));
        return 1;
    };

    public static void SetNoActivate(nint hwnd, bool noActivate)
    {
        var ex = GetWindowLong(hwnd, GWL_EXSTYLE);
        var next = noActivate ? (ex | WS_EX_NOACTIVATE) : (ex & ~WS_EX_NOACTIVATE);
        if (next != ex)
        {
            SetWindowLong(hwnd, GWL_EXSTYLE, next);
            SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | 0x0020);
        }
    }
}
