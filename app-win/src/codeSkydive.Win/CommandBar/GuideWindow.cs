using System.Runtime.InteropServices;
using Microsoft.Graphics.Canvas;
using Microsoft.UI.Dispatching;

namespace codeSkydive.CommandBar;

/// <summary>
/// One persistent annotation's layered topmost window. Everywhere except the hovered top-left X pill the
/// window keeps WS_EX_TRANSPARENT so clicks pass straight through to the app underneath. Hover is tracked
/// with a shared read-only cursor-position poll (no mouse hook): when the physical cursor enters the
/// window bounds the X pill appears; only while the cursor is inside the X pill is WS_EX_TRANSPARENT
/// cleared, so clicking X removes the annotation and that click never reaches the app below.
/// </summary>
internal sealed partial class GuideWindow : IDisposable
{
    const string ClassName = "codeSkydiveGuideWnd";
    const uint WS_POPUP = 0x80000000;
    const uint WS_EX_LAYERED = 0x00080000, WS_EX_TRANSPARENT = 0x00000020, WS_EX_TOPMOST = 0x8, WS_EX_TOOLWINDOW = 0x80, WS_EX_NOACTIVATE = 0x08000000;
    const int GWL_EXSTYLE = -20;
    const uint WM_LBUTTONUP = 0x0202;
    const int SW_HIDE = 0, SW_SHOWNOACTIVATE = 4;

    static readonly object Sync = new();
    static readonly Dictionary<nint, GuideWindow> Live = [];
    static bool classRegistered;
    static readonly WndProcDelegate StaticProc = StaticWndProc;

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
        public uint biSize; public int biWidth, biHeight; public ushort biPlanes, biBitCount;
        public uint biCompression, biSizeImage; public int biXPelsPerMeter, biYPelsPerMeter; public uint biClrUsed, biClrImportant;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassEx(ref WNDCLASSEX lpwcx);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern nint CreateWindowEx(uint exStyle, string lpClassName, string lpWindowName, uint style, int x, int y, int w, int h, nint parent, nint menu, nint inst, nint param);
    [DllImport("user32.dll")] static extern bool DestroyWindow(nint hWnd);
    [DllImport("user32.dll")] static extern nint DefWindowProc(nint hWnd, uint msg, nint wParam, nint lParam);
    [DllImport("user32.dll")] static extern nint GetDC(nint hWnd);
    [DllImport("user32.dll")] static extern int ReleaseDC(nint hWnd, nint dc);
    [DllImport("user32.dll", EntryPoint = "ShowWindow")] static extern bool NativeShowWindow(nint hWnd, int cmd);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern nint GetWindowLongPtr(nint hWnd, int idx);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] static extern nint SetWindowLongPtr(nint hWnd, int idx, nint val);
    [DllImport("user32.dll")]
    static extern bool UpdateLayeredWindow(nint hWnd, nint hdcDst, ref HudWin32.POINT pptDst, ref SIZE psize, nint hdcSrc, ref HudWin32.POINT pptSrc, uint crKey, ref BLENDFUNCTION pblend, uint dwFlags);
    [DllImport("gdi32.dll")] static extern nint CreateCompatibleDC(nint hdc);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(nint hdc);
    [DllImport("gdi32.dll")] static extern nint SelectObject(nint hdc, nint h);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(nint ho);
    [DllImport("gdi32.dll")] static extern nint CreateDIBSection(nint hdc, ref BITMAPINFOHEADER pbmi, uint usage, out nint ppvBits, nint hSection, uint offset);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern nint GetModuleHandle(string? lpModuleName);

    readonly Action<string> onClose;
    GuideItem item;
    nint hwnd;
    uint dpi;
    int originXPx, originYPx;
    double lastWDip, lastHDip;
    bool overWindow, overClose, hidden, clickThrough = true;

    public GuideWindow(GuideItem item, Action<string> onClose, bool startHidden = false)
    {
        this.item = item;
        this.onClose = onClose;
        hidden = startHidden;
        dpi = HudWin32.MonitorDpiAt((int)Math.Round(item.X), (int)Math.Round(item.Y));
        EnsureClass();
        hwnd = CreateWindowEx(WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            ClassName, "codeSkydive Guide", WS_POPUP, 0, 0, 1, 1, 0, 0, GetModuleHandle(null), 0);
        if (hwnd != 0) lock (Sync) Live[hwnd] = this;
    }

    public bool Created => hwnd != 0;
    public string Id => item.Id;

    public void Update(GuideItem next)
    {
        var nextDpi = HudWin32.MonitorDpiAt((int)Math.Round(next.X), (int)Math.Round(next.Y));
        var changed = !item.SameContent(next) || nextDpi != dpi;
        item = next;
        if (!changed) return;
        dpi = nextDpi;
        Render();
    }

    public void SetHidden(bool hide)
    {
        if (hwnd == 0 || hidden == hide) return;
        hidden = hide;
        if (hide)
        {
            NativeShowWindow(hwnd, SW_HIDE);
            overWindow = overClose = false;
            ApplyClickThrough(true);
        }
        else Render();
    }

    public void HandleHover(int cursorX, int cursorY)
    {
        if (hwnd == 0) return;
        if (hidden) return;
        var s = Math.Max(1f, dpi / 96f);
        var cx = (cursorX - originXPx) / s;
        var cy = (cursorY - originYPx) / s;
        var nowClose = GuideLayout.IsInCloseRect(cx, cy);
        var nowWin = nowClose || GuideLayout.IsInsideBounds(cx, cy, lastWDip, lastHDip);
        if (nowWin == overWindow && nowClose == overClose) return;
        overWindow = nowWin;
        overClose = nowClose;
        Render();
        ApplyClickThrough(!nowClose);
    }

    void ApplyClickThrough(bool passThrough)
    {
        if (hwnd == 0 || clickThrough == passThrough) return;
        clickThrough = passThrough;
        var ex = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
        var next = passThrough ? ex | WS_EX_TRANSPARENT : ex & ~(long)WS_EX_TRANSPARENT;
        SetWindowLongPtr(hwnd, GWL_EXSTYLE, (nint)next);
        // SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED — never activates or moves.
        HudWin32.SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x0037);
    }

    void Present(byte[] pixels, int w, int h)
    {
        if (hwnd == 0 || w <= 0 || h <= 0) return;
        lastWDip = w / Math.Max(1f, dpi / 96f);
        lastHDip = h / Math.Max(1f, dpi / 96f);
        var screenDc = GetDC(0);
        var memDc = CreateCompatibleDC(screenDc);
        var bmi = new BITMAPINFOHEADER { biSize = (uint)Marshal.SizeOf<BITMAPINFOHEADER>(), biWidth = w, biHeight = -h, biPlanes = 1, biBitCount = 32 };
        var hBmp = CreateDIBSection(memDc, ref bmi, 0, out var bits, 0, 0);
        if (hBmp != 0 && bits != 0)
        {
            Marshal.Copy(pixels, 0, bits, Math.Min(pixels.Length, w * h * 4));
            var old = SelectObject(memDc, hBmp);
            var dst = new HudWin32.POINT { X = originXPx, Y = originYPx };
            var src = new HudWin32.POINT { X = 0, Y = 0 };
            var size = new SIZE { cx = w, cy = h };
            var blend = new BLENDFUNCTION { BlendOp = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
            UpdateLayeredWindow(hwnd, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, 2);
            SelectObject(memDc, old);
            DeleteObject(hBmp);
            HudWin32.SetWindowPos(hwnd, HudWin32.HWND_TOPMOST, originXPx, originYPx, w, h, HudWin32.SWP_NOACTIVATE | (hidden ? 0 : HudWin32.SWP_SHOWWINDOW));
        }
        DeleteDC(memDc);
        ReleaseDC(0, screenDc);
    }

    static nint StaticWndProc(nint hWnd, uint msg, nint wParam, nint lParam)
    {
        if (msg == WM_LBUTTONUP)
        {
            GuideWindow? win;
            lock (Sync) Live.TryGetValue(hWnd, out win);
            // Only reachable while the cursor is inside the X pill (WS_EX_TRANSPARENT off there only).
            if (win is not null && win.overClose && !win.hidden) { win.onClose(win.Id); return 0; }
        }
        return DefWindowProc(hWnd, msg, wParam, lParam);
    }

    static void EnsureClass()
    {
        if (classRegistered) return;
        var wc = new WNDCLASSEX { cbSize = (uint)Marshal.SizeOf<WNDCLASSEX>(), lpfnWndProc = StaticProc, hInstance = GetModuleHandle(null), lpszClassName = ClassName };
        RegisterClassEx(ref wc);
        classRegistered = true;
    }

    public void Dispose()
    {
        if (hwnd == 0) return;
        lock (Sync) Live.Remove(hwnd);
        DestroyWindow(hwnd);
        hwnd = 0;
    }
}
