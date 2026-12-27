using Microsoft.UI;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Appearance material for the HUD window: native DWM Mica / acrylic blur, a solid flat surface, or the legacy
/// refractive liquid glass. The saved choice lives in <see cref="HudMaterialSettings"/>; the native chrome and the
/// liquid desktop-feed lifecycle follow the switch.
/// </summary>
public sealed partial class HudWindow
{
    string material = HudMaterialSettings.Material;
    string theme = "light";

    /// <summary>Applies one of <c>acrylic</c> | <c>mica</c> | <c>liquid</c> | <c>flat</c>, persists it, and refreshes the backdrop.</summary>
    public void ApplyHudMaterial(string requested)
    {
        if (!HudMaterialSettings.IsValidMaterial(requested)) return;
        InvokeOnUi(() =>
        {
            material = requested.ToLowerInvariant();
            HudMaterialSettings.Save(material, theme);
            ApplyNativeMaterial();
            RefreshBackdrop();
        });
    }

    /// <summary>Applies <c>dark</c> or <c>light</c>, persists it, and re-tints the material.</summary>
    public void ApplyHudTheme(string requested)
    {
        if (!HudMaterialSettings.IsValidTheme(requested)) return;
        InvokeOnUi(() =>
        {
            theme = requested.ToLowerInvariant();
            HudMaterialSettings.Save(material, theme);
            ApplyNativeMaterial();
            RefreshBackdrop();
        });
    }

    /// <summary>Recomputes the backdrop masks after a content or size change.</summary>
    public void RequestBackdropRefresh() => InvokeOnUi(RefreshBackdrop);

    void ApplyNativeMaterial()
    {
        // Invisible HWND chrome: no window frame extension, no GDI erase fill, no outer rounded-rect shadow.
        // Only the blurred glass shapes inside HudBackdrop and the XAML borders are visible.
        int square = HudWin32.DWMWCP_DONOTROUND;
        HudWin32.DwmSetWindowAttribute(hwnd, HudWin32.DWMWA_WINDOW_CORNER_PREFERENCE, ref square, sizeof(int));
        HudWin32.SetWindowRgn(hwnd, IntPtr.Zero, true);
        var margins = new HudWin32.MARGINS { Left = 0, Right = 0, Top = 0, Bottom = 0 };
        HudWin32.DwmExtendFrameIntoClientArea(hwnd, ref margins);
        HudWin32.ClearFrameTransparent(hwnd);
        HudLightGlass.ApplyCaptureAffinity(hwnd);

        switch (material)
        {
            case "mica":
            case "acrylic":
                // No whole-window acrylic/mica rectangle: HudBackdrop blurs ONLY inside registered glass shapes.
                HudWin32.SetAccentPolicy(hwnd, HudWin32.AccentState.AccentDisable);
                HudWin32.SetSystemBackdropType(hwnd, HudWin32.DWMSBT_NONE);
                SetFlatBackground(null);
                break;
            case "flat":
                HudWin32.SetAccentPolicy(hwnd, HudWin32.AccentState.AccentDisable);
                HudWin32.SetSystemBackdropType(hwnd, HudWin32.DWMSBT_NONE);
                SetFlatBackground(FlatSurfaceBrush());
                break;
            default: // liquid: legacy refractive path, gated by UseLiquid / RevertLiquid.
                HudWin32.SetAccentPolicy(hwnd, HudWin32.AccentState.AccentDisable);
                HudWin32.SetSystemBackdropType(hwnd, HudWin32.DWMSBT_NONE);
                SetFlatBackground(null);
                break;
        }
        EnsureLiquidOrRevert();
        // Never put a HostBackdropBrush SystemBackdrop on the capsule HWND: screenshots/DWM composition show
        // it as an opaque black rectangle. The capsule/card XAML borders draw their own frosted tint.
        if (material != "liquid") window.SystemBackdrop = clearBackdrop;
    }

    void EnsureLiquidOrRevert()
    {
        if (material == "liquid")
        {
            if (!backdrop.IsLiquid) backdrop.UseLiquid(window, hwnd);
        }
        else if (backdrop.IsLiquid)
        {
            backdrop.RevertLiquid(window);
        }
    }

    void RefreshBackdrop()
    {
        if (!visible) return;
        UpdateBackdropShapes();
        if (material == "liquid") backdrop.Follow(force: true);
    }

    /// <summary>
    /// Acrylic tint in ABGR (<c>0xAABBGGRR</c>): deep navy at alpha ~200, so the blur shows through
    /// while text contrast stays high.
    /// </summary>
    uint AccentTintColor() => theme == "light" ? 0xB0FFF9F5 : 0xCC34170C;

    Brush? FlatSurfaceBrush()
    {
        var color = theme == "light"
            ? Color.FromArgb(255, 0xF5, 0xF9, 0xFF)
            : Color.FromArgb(255, 0x0C, 0x17, 0x34);
        return new SolidColorBrush(color);
    }

    void SetFlatBackground(Brush? brush) =>
        scaleHost.Background = brush ?? new SolidColorBrush(Colors.Transparent);
}
