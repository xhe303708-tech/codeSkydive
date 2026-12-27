namespace codeSkydive.CommandBar;

/// <summary>Backdrop geometry and foreground restoration split out to keep the main window partial under the line limit.</summary>
public sealed partial class HudWindow
{
    void UpdateBackdropShapes()
    {
        if (!visible || scaleHost.XamlRoot is not { } root) return;
        var (wPx, hPx) = TargetPixelSize();
        backdrop.SetShapes(HudGlass.Shapes(scaleHost, root.RasterizationScale), new System.Numerics.Vector2(wPx, hPx), root.RasterizationScale);
    }

    void RestorePreviousForeground()
    {
        if (previousForeground != 0 && previousForeground != hwnd)
            HudWin32.SetForegroundWindow(previousForeground);
    }
}
