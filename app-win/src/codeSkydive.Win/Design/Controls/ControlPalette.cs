using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Markup;
using Microsoft.UI.Xaml.Media;
using Windows.UI;

namespace codeSkydive.Design.Controls;

/// <summary>
/// Semantic light and dark colors for shared controls, evaluated per element <see cref="FrameworkElement.ActualTheme"/>.
/// </summary>
public static class ControlPalette
{
    static readonly ControlTemplate BareButtonTemplate = (ControlTemplate)XamlReader.Load(
        """
        <ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
                         xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
                         TargetType="Button">
            <ContentPresenter x:Name="ContentPresenter"
                              Background="Transparent"
                              BorderThickness="0"
                              Padding="{TemplateBinding Padding}"
                              Content="{TemplateBinding Content}"
                              ContentTemplate="{TemplateBinding ContentTemplate}"
                              HorizontalContentAlignment="{TemplateBinding HorizontalContentAlignment}"
                              VerticalContentAlignment="{TemplateBinding VerticalContentAlignment}" />
        </ControlTemplate>
        """);

    public static Button CreateBareButton() => new()
    {
        Template = BareButtonTemplate,
        Background = new SolidColorBrush(Colors.Transparent),
        BorderThickness = new Thickness(0),
        Padding = new Thickness(0),
        MinWidth = 0,
        MinHeight = 0,
        HorizontalContentAlignment = HorizontalAlignment.Stretch,
        VerticalContentAlignment = VerticalAlignment.Stretch,
        UseSystemFocusVisuals = false,
    };

    public static Color Rgba(byte r, byte g, byte b, double a) =>
        Color.FromArgb((byte)Math.Round(Math.Clamp(a, 0, 1) * 255), r, g, b);

    public static SolidColorBrush Brush(Color color) => new(color);

    // Kept under the historical names so existing controls pick up the brand accent without a broad API rename.
    public static Color AccentBlue => Color.FromArgb(255, 0x35, 0x58, 0xD6);
    public static Color AccentBlueHover => Color.FromArgb(255, 0x45, 0x68, 0xE8);
    public static Color AccentBluePressed => Color.FromArgb(255, 0x2A, 0x46, 0xB8);
    public static Color DangerRed(bool dark) => dark ? Color.FromArgb(255, 0xFF, 0x45, 0x3A) : Color.FromArgb(255, 0xFF, 0x38, 0x3C);
    public static Color FocusRingColor => AccentBlue;

    public static Color TextPrimaryColor(bool dark) => dark ? Color.FromArgb(255, 0xF4, 0xF8, 0xFF) : Color.FromArgb(255, 0x10, 0x1E, 0x3D);
    public static Color TextSecondaryColor(bool dark) => dark ? Color.FromArgb(255, 0xBF, 0xD0, 0xEF) : Color.FromArgb(255, 0x52, 0x64, 0x8A);
    public static Color TextTertiaryColor(bool dark) => dark ? Color.FromArgb(255, 0x8E, 0xA2, 0xC7) : Color.FromArgb(255, 0x7E, 0x8F, 0xB5);
    public static SolidColorBrush TextPrimary(bool dark) => Brush(TextPrimaryColor(dark));
    public static SolidColorBrush TextSecondary(bool dark) => Brush(TextSecondaryColor(dark));
    public static SolidColorBrush TextTertiary(bool dark) => Brush(TextTertiaryColor(dark));

    public static Color CanvasColor(bool dark) => dark ? Color.FromArgb(255, 0x07, 0x12, 0x29) : Color.FromArgb(255, 0xF5, 0xF8, 0xFF);
    public static Color SurfaceColor(bool dark) => dark ? Color.FromArgb(255, 0x0D, 0x1B, 0x3A) : Color.FromArgb(255, 0xFC, 0xFD, 0xFF);
    public static Color BorderDefault(bool dark) => dark ? Color.FromArgb(255, 0x26, 0x3E, 0x6E) : Color.FromArgb(255, 0xDC, 0xE5, 0xF5);
    public static Color PopupActionFill(bool dark) => dark ? Rgba(120, 120, 128, 0.32) : Rgba(120, 120, 128, 0.16);

    public static Color MenuHoverFill(bool dark) => dark ? Rgba(255, 255, 255, 0.08) : Rgba(0, 0, 0, 0.06);
    public static Color MenuPressedFill(bool dark) => dark ? Rgba(255, 255, 255, 0.14) : Rgba(0, 0, 0, 0.10);

    public static Color HoverTipBg(bool dark) => dark ? Color.FromArgb(255, 0x17, 0x28, 0x4A) : Color.FromArgb(255, 0x0D, 0x19, 0x34);
    public static Color HoverTipInk(bool dark) => dark ? Color.FromArgb(255, 0xF4, 0xF8, 0xFF) : Colors.White;
    public static Color HoverTipKeycap(bool dark) => dark ? Rgba(255, 255, 255, 0.14) : Rgba(255, 255, 255, 0.18);

    public static Color SwitchTrackOff(bool dark) => dark ? Color.FromArgb(255, 0x26, 0x39, 0x5E) : Color.FromArgb(255, 0xD7, 0xE1, 0xF2);
    public static Color SwitchTrackOn => AccentBlue;

    public static Color SegmentTrack(bool dark) => dark ? Rgba(106, 132, 247, 0.20) : Rgba(103, 122, 163, 0.14);
    public static Color SegmentThumb(bool dark) => dark ? Color.FromArgb(255, 0x1D, 0x31, 0x57) : Colors.White;
}
