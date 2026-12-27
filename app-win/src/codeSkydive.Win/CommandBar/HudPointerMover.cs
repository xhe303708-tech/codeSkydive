using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Media;
using System.Runtime.InteropServices;

namespace codeSkydive.CommandBar;

/// <summary>
/// Direct 1:1 window drag by screen cursor delta. WinUI 3's <c>InputNonClientPointerSource</c> intercepts
/// <c>HTCAPTION</c> hits before they ever become <c>WM_NCLBUTTONDOWN</c> on the top-level HWND, so native caption
/// dragging never fires for XAML-island windows. Tracking <c>GetCursorPos</c> on the dispatcher queue moves the
/// HWND in physical pixels without touching XAML pointer capture (buttons, text boxes and scrollers stay normal).
/// </summary>
internal static class HudPointerMover
{
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
    [DllImport("user32.dll")] static extern bool GetWindowRect(nint hWnd, out HudWin32.RECT lpRect);

    public static bool IsLeftButtonDown() => (GetAsyncKeyState(0x01) & 0x8000) != 0;

    public static bool IsOverInteractive(object? source)
    {
        if (source is not DependencyObject node) return false;
        for (int depth = 0; depth < 14 && node is not null; depth++)
        {
            if (node is ButtonBase or TextBox or ComboBox or Slider or ToggleSwitch or ScrollViewer or ListViewBase)
                return true;
            if (node.GetType().Name == "NumberBox") return true;
            node = VisualTreeHelper.GetParent(node);
        }
        return false;
    }

    public static void Track(Window window, nint hwnd, Action? onEnded = null)
    {
        HudWin32.GetCursorPos(out var start);
        GetWindowRect(hwnd, out var rc);
        int originX = rc.Left, originY = rc.Top, lastX = originX, lastY = originY;
        int elapsedMs = 0;

        DispatcherQueueTimer? timer = window.DispatcherQueue.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(12);
        timer.IsRepeating = true;
        timer.Tick += (t, _) =>
        {
            elapsedMs += 12;
            if (!IsLeftButtonDown() || elapsedMs > 30000)
            {
                t?.Stop();
                onEnded?.Invoke();
                return;
            }
            HudWin32.GetCursorPos(out var cur);
            int nx = originX + (cur.X - start.X), ny = originY + (cur.Y - start.Y);
            if (nx == lastX && ny == lastY) return;
            lastX = nx; lastY = ny;
            HudWin32.SetWindowPos(hwnd, 0, nx, ny, 0, 0,
                HudWin32.SWP_NOSIZE | HudWin32.SWP_NOZORDER | HudWin32.SWP_NOACTIVATE);
        };
        timer.Start();
    }
}
