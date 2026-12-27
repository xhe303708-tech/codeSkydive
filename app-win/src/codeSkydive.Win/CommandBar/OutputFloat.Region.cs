namespace codeSkydive.CommandBar;

/// <summary>Native clipping for the result card window.</summary>
internal sealed partial class OutputFloat
{
    /// <summary>
    /// Clips the transparent floating window to the visible rounded card. WinUI's clear backdrop can fall back to
    /// an opaque dark window surface on some no-activate tool windows; clipping to the card's exact rounded bounds
    /// removes that backing box and any stray margin pixels, while the XAML card paints the whole visible shape.
    /// </summary>
    void ApplyCardRegion(int wPx, int hPx, uint dpi)
    {
        if (hwnd == 0 || wPx <= 1 || hPx <= 1) return;
        var k = scale * Math.Max(96u, dpi) / 96.0;
        var inset = (int)Math.Round(MarginDip * k);
        var left = Math.Min(inset, wPx / 3);
        var top = Math.Min(inset, hPx / 3);
        var right = Math.Max(left + 1, wPx - inset);
        var bottom = Math.Max(top + 1, hPx - inset);
        var radius = Math.Max(1, (int)Math.Round(20 * k));
        var rgn = HudWin32.CreateRoundRectRgn(left, top, right + 1, bottom + 1, radius * 2, radius * 2);
        if (rgn == 0) return;
        if (!HudWin32.SetWindowRgn(hwnd, rgn, true)) HudWin32.DeleteObject(rgn);
    }
}
