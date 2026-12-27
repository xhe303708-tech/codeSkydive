using System.Runtime.InteropServices;
using Microsoft.UI.Dispatching;
using codeSkydive.CommandBar;
using codeSkydive.Design;
using Windows.UI;

namespace codeSkydive.Companion;

/// <summary>
/// A click-through, non-activating, per-monitor DPI aware layered Win32 window for one agent cursor.
/// Glides smoothly to each step target without moving the physical cursor, and replays pre-rasterised
/// click-ripple frames on every action so the user can see where the agent clicked.
/// </summary>
internal sealed partial class AgentCursorWindow : IDisposable
{
    const string ClassName = "codeSkydiveAgentCursorWnd";
    const uint WS_POPUP = 0x80000000;
    const uint WS_EX_LAYERED = 0x00080000;
    const uint WS_EX_TRANSPARENT = 0x00000020;
    const uint WS_EX_TOPMOST = 0x00000008;
    const uint WS_EX_TOOLWINDOW = 0x00000080;
    const uint WS_EX_NOACTIVATE = 0x08000000;
    const uint ULW_ALPHA = 0x00000002;
    const byte AC_SRC_OVER = 0x00;
    const byte AC_SRC_ALPHA = 0x01;

    static bool classRegistered;
    static readonly WndProcDelegate SharedWndProc = DefWindowProc;

    delegate nint WndProcDelegate(nint hWnd, uint msg, nint wParam, nint lParam);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct WNDCLASSEX
    {
        public uint cbSize, style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra, cbWndExtra;
        public nint hInstance, hIcon, hCursor, hbrBackground;
        public string? lpszMenuName;
        public string lpszClassName;
        public nint hIconSm;
    }

    [StructLayout(LayoutKind.Sequential)] struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential)] struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }
    [StructLayout(LayoutKind.Sequential)]
    struct BITMAPINFOHEADER
    {
        public uint biSize;
        public int biWidth, biHeight;
        public ushort biPlanes, biBitCount;
        public uint biCompression, biSizeImage;
        public int biXPelsPerMeter, biYPelsPerMeter;
        public uint biClrUsed, biClrImportant;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern nint CreateWindowEx(uint exStyle, string lpClassName, string lpWindowName, uint style,
        int x, int y, int nWidth, int nHeight, nint hWndParent, nint hMenu, nint hInstance, nint lpParam);
    [DllImport("user32.dll")] static extern bool DestroyWindow(nint hWnd);
    [DllImport("user32.dll")] static extern nint DefWindowProc(nint hWnd, uint msg, nint wParam, nint lParam);
    [DllImport("user32.dll")] static extern nint GetDC(nint hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(nint hWnd, nint hDC);
    [DllImport("user32.dll")]
    static extern bool UpdateLayeredWindow(nint hWnd, nint hdcDst, ref HudWin32.POINT pptDst, ref SIZE psize,
        nint hdcSrc, ref HudWin32.POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, uint dwFlags);
    [DllImport("gdi32.dll")] static extern nint CreateCompatibleDC(nint hdc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(nint hdc);
    [DllImport("gdi32.dll")] static extern nint SelectObject(nint hdc, nint h);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint ho);
    [DllImport("gdi32.dll")] static extern nint CreateDIBSection(nint hdc, ref BITMAPINFOHEADER pbmi, uint usage, out nint ppvBits, nint hSection, uint offset);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandle(string? lpModuleName);

    readonly DispatcherQueue dispatcher;
    readonly CursorTint tint;
    readonly int slot;
    public int Slot => slot;
    readonly Action onDismiss;
    nint hwnd;
    string currentAgent = "";
    string? currentCaption;
    uint currentDpi;
    int widthPx, heightPx;
    double curX, curY, startX, startY, targetX, targetY;
    DateTime glideStart;
    bool visible;
    DispatcherQueueTimer? glideTimer, hideTimer, pulseTimer;
    (byte[] Pixels, int WidthPx, int HeightPx) baseFrame;
    (byte[] Pixels, int WidthPx, int HeightPx)[] pulseFrames = [];

    public CursorTint Tint => tint;

    public AgentCursorWindow(DispatcherQueue dispatcher, string agent, CursorTint tint, int slot, Action onDismiss)
    {
        this.dispatcher = dispatcher;
        this.tint = tint;
        this.slot = slot;
        this.onDismiss = onDismiss;
        EnsureClass();
        hwnd = CreateWindowEx(
            WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            ClassName, "codeSkydive Cursor", WS_POPUP, 0, 0, 1, 1, 0, 0, GetModuleHandle(null), 0);
    }

    public void Follow(string agent, ScreenPoint? pointPx, string? caption, double idleTimeoutSec, bool approach = false)
    {
        if (hwnd == 0) return;
        if ((global::codeSkydive.Win.Shell.ShellApp.GameFocusActive || global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw) || global::codeSkydive.Win.Shell.ShellApp.QuietMode)
        { Dispose(); onDismiss(); return; }
        // Without a real step target never materialise on top of (or drift after) the user's physical mouse.
        if (pointPx is not { } p)
        {
            if (visible) DismissAfter(idleTimeoutSec);
            return;
        }
        double px = p.X, py = p.Y;

        var dpi = HudWin32.MonitorDpiAt((int)Math.Round(px), (int)Math.Round(py));
        var scale = Math.Max(1.0, dpi / 96.0);
        var wasVisible = visible;
        var oldTipX = curX + AgentCursorRenderer.TipDipX * scale;
        var oldTipY = curY + AgentCursorRenderer.TipDipY * scale;
        var distPx = Math.Sqrt(Math.Pow(px - oldTipX, 2) + Math.Pow(py - oldTipY, 2));
        var speed = global::codeSkydive.Win.Shell.AppPrefs.Shared.ActionSpeed;
        currentGlideSec = AgentCursorMotion.GlideMs(distPx, speed) / 1000.0;
        var destX = px - AgentCursorRenderer.TipDipX * scale;
        var destY = py - AgentCursorRenderer.TipDipY * scale;
        if (!visible)
        {
            curX = targetX = destX;
            curY = targetY = destY;
        }
        if (agent != currentAgent || caption != currentCaption || dpi != currentDpi || baseFrame.Pixels is null)
        {
            currentAgent = agent;
            currentCaption = caption;
            currentDpi = dpi;
            RenderBitmap(dpi);
        }

        if (!visible)
        {
            visible = true;
            HudWin32.ShowWindow(hwnd, HudWin32.SW_SHOWNOACTIVATE);
            HudWin32.SetWindowPos(hwnd, HudWin32.HWND_TOPMOST, (int)Math.Round(curX), (int)Math.Round(curY), widthPx, heightPx,
                HudWin32.SWP_NOACTIVATE | HudWin32.SWP_SHOWWINDOW);
        }
        else
        {
            startX = curX; startY = curY;
            targetX = destX; targetY = destY;
            glideStart = DateTime.UtcNow;
            StartGlide();
        }
        DismissAfter(idleTimeoutSec);
        // Click feedback lands on arrival, never mid-glide. Approach only pre-positions; click follows immediately after.
        if (approach) ScheduleFeedbackAfterArrival(0, true);
        else if (wasVisible && distPx < 10) ScheduleFeedbackAfterArrival(0, false, true);
        else if (!wasVisible) ScheduleFeedbackAfterArrival(AgentCursorMotion.InitialArrivalMs(speed), false);
        else pendingPress = true;
    }

    public void DismissAfter(double seconds)
    {
        hideTimer?.Stop();
        hideTimer = dispatcher.CreateTimer();
        hideTimer.Interval = TimeSpan.FromSeconds(Math.Max(0.1, seconds));
        hideTimer.IsRepeating = false;
        hideTimer.Tick += (_, _) => { Dispose(); onDismiss(); };
        hideTimer.Start();
    }

    double TipPxX() => AgentCursorRenderer.TipDipX * Math.Max(1.0, currentDpi / 96.0);
    double TipPxY() => AgentCursorRenderer.TipDipY * Math.Max(1.0, currentDpi / 96.0);

    void StartGlide()
    {
        if (glideTimer is not null) return;
        glideTimer = dispatcher.CreateTimer();
        glideTimer.Interval = TimeSpan.FromMilliseconds(16);
        glideTimer.Tick += (_, _) =>
        {
            var t = Math.Min(1.0, (DateTime.UtcNow - glideStart).TotalSeconds / Math.Max(0.05, currentGlideSec));
            var e = 1 - Math.Pow(1 - t, 3);
            curX = startX + (targetX - startX) * e;
            curY = startY + (targetY - startY) * e;
            if (hwnd != 0)
                HudWin32.SetWindowPos(hwnd, HudWin32.HWND_TOPMOST, (int)Math.Round(curX), (int)Math.Round(curY), 0, 0,
                    HudWin32.SWP_NOSIZE | HudWin32.SWP_NOACTIVATE);
            if (t >= 1.0) { glideTimer?.Stop(); glideTimer = null; OnGlideArrived(); }
        };
        glideTimer.Start();
    }

    void RenderBitmap(uint dpi)
    {
        var dark = DesignTheme.IsDark;
        baseFrame = AgentCursorRenderer.Render(currentAgent, currentCaption, tint, dark, dpi);
        (float r, byte a)[] stages = [(14f, 150), (24f, 115), (36f, 78), (48f, 38)];
        pulseFrames = stages.Select(s => AgentCursorRenderer.RenderFrame(currentAgent, currentCaption, tint, dark, dpi, s.r, s.a)).ToArray();
        pressDownFrame = AgentCursorRenderer.RenderFrame(currentAgent, currentCaption, tint, dark, dpi, 13f, 170, 0.90f);
        pressReboundFrame = AgentCursorRenderer.RenderFrame(currentAgent, currentCaption, tint, dark, dpi, 20f, 120, 1.03f);
        widthPx = baseFrame.WidthPx; heightPx = baseFrame.HeightPx;
        if (visible) UploadFrame(baseFrame);
    }

    void UploadFrame((byte[] Pixels, int WidthPx, int HeightPx) frame)
    {
        if (hwnd == 0 || frame.Pixels is null) return;
        var screenDc = GetDC(0);
        var memDc = CreateCompatibleDC(screenDc);
        var bmi = new BITMAPINFOHEADER
        {
            biSize = (uint)Marshal.SizeOf<BITMAPINFOHEADER>(),
            biWidth = frame.WidthPx,
            biHeight = -frame.HeightPx,
            biPlanes = 1,
            biBitCount = 32,
        };
        var hBmp = CreateDIBSection(memDc, ref bmi, 0, out var bits, 0, 0);
        if (hBmp != 0 && bits != 0)
        {
            Marshal.Copy(frame.Pixels, 0, bits, Math.Min(frame.Pixels.Length, frame.WidthPx * frame.HeightPx * 4));
            var old = SelectObject(memDc, hBmp);
            var dst = new HudWin32.POINT { X = (int)Math.Round(curX), Y = (int)Math.Round(curY) };
            var src = new HudWin32.POINT { X = 0, Y = 0 };
            var size = new SIZE { cx = frame.WidthPx, cy = frame.HeightPx };
            var blend = new BLENDFUNCTION { BlendOp = AC_SRC_OVER, SourceConstantAlpha = 255, AlphaFormat = AC_SRC_ALPHA };
            UpdateLayeredWindow(hwnd, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, ULW_ALPHA);
            SelectObject(memDc, old);
            DeleteObject(hBmp);
        }
        DeleteDC(memDc);
        ReleaseDC(0, screenDc);
    }

    static void EnsureClass()
    {
        if (classRegistered) return;
        var wc = new WNDCLASSEX
        {
            cbSize = (uint)Marshal.SizeOf<WNDCLASSEX>(),
            lpfnWndProc = SharedWndProc,
            hInstance = GetModuleHandle(null),
            lpszClassName = ClassName,
        };
        RegisterClassEx(ref wc);
        classRegistered = true;
    }

    public void Dispose()
    {
        glideTimer?.Stop(); glideTimer = null;
        hideTimer?.Stop(); hideTimer = null;
        pulseTimer?.Stop(); pulseTimer = null;
        StopFeedbackTimers();
        if (hwnd != 0) { DestroyWindow(hwnd); hwnd = 0; }
        visible = false;
    }
}
