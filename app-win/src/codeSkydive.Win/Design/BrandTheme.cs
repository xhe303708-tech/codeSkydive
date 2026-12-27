using Microsoft.UI.Xaml.Media;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.Design;

/// <summary>
/// codeSkydive brand palette sampled from the glass-petal logo: deep navy ink, periwinkle and
/// sky-blue glass, aqua/lavender highlights and white rim light. Every Windows surface takes its
/// accent from here so onboarding, settings, command bar, tray menu and launch card read as one product.
/// </summary>
public static class BrandTheme
{
    public static readonly Color Ink = Hex(0x071229);
    public static readonly Color InkDeep = Hex(0x050C1C);
    public static readonly Color InkRaised = Hex(0x0D1B3A);
    public static readonly Color InkSurface = Hex(0x12244A);
    public static readonly Color InkLine = Hex(0x263E6E);

    public static readonly Color Blue = Hex(0x5880F4);
    public static readonly Color Periwinkle = Hex(0x6A84F7);
    public static readonly Color AccentDeep = Hex(0x3558D6);
    public static readonly Color AccentDark = Hex(0x2A46B8);
    public static readonly Color Sky = Hex(0x79B4F8);
    public static readonly Color Aqua = Hex(0xB2E3FB);
    public static readonly Color Lavender = Hex(0xCCD2FB);
    public static readonly Color Ice = Hex(0xD8E3FC);
    public static readonly Color Snow = Hex(0xF4F8FF);
    public static readonly Color Milk = Hex(0xFAFCFF);

    public static readonly Color Paper = Hex(0xF5F8FF);
    public static readonly Color Card = Hex(0xFCFDFF);
    public static readonly Color Soft = Hex(0xEDF3FF);
    public static readonly Color Line = Hex(0xDCE5F5);
    public static readonly Color LineStrong = Hex(0xC3D2EE);
    public static readonly Color InkText = Hex(0x101E3D);
    public static readonly Color InkMuted = Hex(0x52648A);
    public static readonly Color InkSubtle = Hex(0x7E8FB5);

    public static readonly Color SidebarText = Hex(0xF1F6FF);
    public static readonly Color SidebarMuted = Hex(0xA9BCE4);
    public static readonly Color SidebarLine = Hex(0x2EFFFFFF);

    public static Color Hex(uint rgb, byte alpha = 255) => Color.FromArgb(
        alpha, (byte)((rgb >> 16) & 0xFF), (byte)((rgb >> 8) & 0xFF), (byte)(rgb & 0xFF));

    public static Color WithAlpha(Color color, byte alpha) => Color.FromArgb(alpha, color.R, color.G, color.B);

    /// <summary>The logo's cool glass sweep, for decorative strokes, rings and active progress.</summary>
    public static LinearGradientBrush RingGradient(Point? start = null, Point? end = null)
    {
        var brush = new LinearGradientBrush
        {
            StartPoint = start ?? new Point(0, 0),
            EndPoint = end ?? new Point(1, 1),
        };
        brush.GradientStops.Add(new GradientStop { Color = Blue, Offset = 0.0 });
        brush.GradientStops.Add(new GradientStop { Color = Periwinkle, Offset = 0.35 });
        brush.GradientStops.Add(new GradientStop { Color = Sky, Offset = 0.68 });
        brush.GradientStops.Add(new GradientStop { Color = Aqua, Offset = 0.9 });
        brush.GradientStops.Add(new GradientStop { Color = Hex(0xEEF5FF), Offset = 1.0 });
        return brush;
    }

    /// <summary>High-emphasis call to action: deep enough for pure white text, still visibly the brand blue.</summary>
    public static LinearGradientBrush PrimaryButtonGradient(Point? start = null, Point? end = null)
    {
        var brush = new LinearGradientBrush
        {
            StartPoint = start ?? new Point(0, 0),
            EndPoint = end ?? new Point(1, 0),
        };
        brush.GradientStops.Add(new GradientStop { Color = Hex(0x2D47B2), Offset = 0.0 });
        brush.GradientStops.Add(new GradientStop { Color = Hex(0x3B5AD6), Offset = 0.55 });
        brush.GradientStops.Add(new GradientStop { Color = Hex(0x4565E3), Offset = 1.0 });
        return brush;
    }

    /// <summary>Deep navy hero surface with a periwinkle bloom, like the dark core of the glass mark.</summary>
    public static LinearGradientBrush HeroGradient(Point? start = null, Point? end = null)
    {
        var brush = new LinearGradientBrush
        {
            StartPoint = start ?? new Point(0.05, 0.0),
            EndPoint = end ?? new Point(0.95, 1.0),
        };
        brush.GradientStops.Add(new GradientStop { Color = Hex(0x13264F), Offset = 0.0 });
        brush.GradientStops.Add(new GradientStop { Color = Hex(0x0B1734), Offset = 0.55 });
        brush.GradientStops.Add(new GradientStop { Color = Hex(0x1B2D65), Offset = 1.0 });
        return brush;
    }
}
