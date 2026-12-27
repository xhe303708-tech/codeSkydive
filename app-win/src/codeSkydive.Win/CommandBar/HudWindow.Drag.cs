using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Input;
using Windows.Foundation;
using System.Runtime.InteropServices;

namespace codeSkydive.CommandBar;

/// <summary>
/// Drag persistence, placement lock, and pointer-based window dragging. Because WinUI 3's
/// <c>InputNonClientPointerSource</c> swallows HTCAPTION mouse input before top-level windows see it, dragging
/// starts on XAML <c>PointerPressed</c> over non-interactive surfaces (<see cref="DragHandleTest"/>) and follows
/// the screen cursor via <see cref="HudPointerMover"/> until the left button is released, then persists.
/// </summary>
public sealed partial class HudWindow
{
    /// <summary>Default grip strip height in client DIPs when <see cref="DragHandleTest"/> is null.</summary>
    const double DragStripDip = 12;

    /// <summary>
    /// Hit-test delegate populated by <c>HudView</c>. Point is in client DIP coordinates relative to the window
    /// root; returns true on drag surfaces (capsule background, card chrome) and false on interactive controls.
    /// </summary>
    public Func<Point, bool>? DragHandleTest { get; set; }

    /// <summary>True when the placement lock is on: the window cannot be dragged and will not re-center itself.</summary>
    public bool PlacementLocked { get; private set; }

    /// <summary>Raised after the placement lock changes, so Lane 8's lock toggle button can refresh its state.</summary>
    public event Action? PlacementLockChanged;

    bool isDragging;
    HudWin32.SubclassProc? dragSubclass;

    [DllImport("user32.dll")] static extern bool GetWindowRect(nint hWnd, out HudWin32.RECT lpRect);

    void RegisterDragSubclass()
    {
        // Never inherit a stuck lock from disk: bars start unlocked and draggable, and stale locks are cleared once.
        PlacementLocked = false;
        HudPlacement.SaveLocked(false);
        dragSubclass = DragWndProc;
        HudWin32.SetWindowSubclass(hwnd, dragSubclass, 0x05D2, 0);
    }

    void UnregisterDragSubclass()
    {
        if (dragSubclass is { } proc) HudWin32.RemoveWindowSubclass(hwnd, proc, 0x05D2);
    }

    nint DragWndProc(nint hWnd, uint msg, nint wParam, nint lParam, nuint id, nuint data)
    {
        switch (msg)
        {
            case HudWin32.WM_DISPLAYCHANGE:
                ApplyRoundedCornersAndClamp();
                break;
        }
        return HudWin32.DefSubclassProc(hWnd, msg, wParam, lParam);
    }

    void RegisterPointerDrag(FrameworkElement host)
    {
        host.AddHandler(UIElement.PointerPressedEvent, new PointerEventHandler(OnHostPointerPressed), true);
    }

    void OnHostPointerPressed(object sender, PointerRoutedEventArgs e)
    {
        if (PlacementLocked || isDragging || flight.IsFlying) return;
        if (!e.GetCurrentPoint(scaleHost).Properties.IsLeftButtonPressed) return;
        var pos = e.GetCurrentPoint(scaleHost).Position;
        var onHandle = DragHandleTest?.Invoke(pos) ?? (pos.Y <= DragStripDip);
        if (!onHandle) return;

        if (flight.IsLanding) flight.Cancel();
        isDragging = true;
        HudPointerMover.Track(window, hwnd, OnDragEnd);
    }

    void OnDragEnd()
    {
        isDragging = false;
        GetWindowRect(hwnd, out var rc);
        placedX = rc.Left;
        placedY = rc.Top;
        placedW = rc.Right - rc.Left;
        lastH = rc.Bottom - rc.Top;
        hasPlaced = true;
        hasUserDragged = true;
        PersistPlacement();
        if (material == "liquid") backdrop.Follow(force: true);
        UpdateBackdropShapes();
        outputFloat.BarChanged();
        runBadge.Sync();
    }

    /// <summary>Updates the lock flag, persists it immediately, and raises <see cref="PlacementLockChanged"/>.</summary>
    public void SetPlacementLocked(bool locked) => InvokeOnUi(() =>
    {
        PlacementLocked = locked;
        HudPlacement.SaveLocked(locked);
        PlacementLockChanged?.Invoke();
    });

    /// <summary>Clears the saved custom position, re-centers the default top anchor, and persists the result.</summary>
    public void ResetPlacement() => InvokeOnUi(() =>
    {
        HudPlacement.ClearPosition();
        hasPlaced = false;
        hasUserDragged = false;
        flight.Cancel();
        PositionAndResize();
        PersistPlacement();
    });

    void ApplyRoundedCornersAndClamp()
    {
        int square = HudWin32.DWMWCP_DONOTROUND;
        HudWin32.DwmSetWindowAttribute(hwnd, HudWin32.DWMWA_WINDOW_CORNER_PREFERENCE, ref square, sizeof(int));
        if (!hasPlaced) return;
        var (w, h) = TargetPixelSize();
        var work = HudPlacement.WorkAreaAt(placedX, placedY);
        var x = Math.Clamp(placedX, work.Left, Math.Max(work.Left, work.Right - w));
        var y = Math.Clamp(placedY, work.Top, Math.Max(work.Top, work.Bottom - h));
        if (x == placedX && y == placedY) return;
        placedX = x;
        placedY = y;
        HudWin32.SetWindowPos(hwnd, HudWin32.FloatLayer, x, y, w, h,
            HudWin32.SWP_NOACTIVATE | HudWin32.SWP_NOZORDER);
    }

    void PersistPlacement() => HudPlacement.Save(placedX, placedY, PlacementLocked);

    double RasterScale() => Math.Max(96u, HudWin32.GetDpiForWindow(hwnd)) / 96.0;

    void InvokeOnUi(Action action)
    {
        if (window.DispatcherQueue.HasThreadAccess) action();
        else window.DispatcherQueue.TryEnqueue(new DispatcherQueueHandler(action));
    }
}
