namespace codeSkydive.CommandBar;

/// <summary>Native capture-affinity helper shared with other lanes' secondary overlay windows.</summary>
public sealed partial class HudWindow
{
    /// <summary>
    /// Excludes a window (the HUD itself, a permission highlight overlay, an output card, …) from screenshots and
    /// recordings. Uses <c>WDA_EXCLUDEFROMCAPTURE</c>; falls back to <c>WDA_MONITOR</c> on Windows builds before
    /// that affinity existed. Safe to call with <c>0</c> (no-op).
    /// </summary>
    public static void ExcludeWindowFromCapture(nint hwnd) { if (hwnd != 0) HudWin32.SetWindowDisplayAffinity(hwnd, 0); }
}
