using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using codeSkydive.Design.Controls;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Ice-blue glass palette and factories for the command bar and its overlays, sampled from the logo's glass
/// petals. Each dressed panel is registered with <see cref="HudGlass.Register"/> so <see cref="HudBackdrop"/>
/// blurs the real desktop behind the glass shape only, while the capsule's own tint and rim paint on top.
/// </summary>
internal static class HudLightGlass
{
    public static readonly FontFamily TextFont = new("Segoe UI Variable Text, Microsoft YaHei UI");

    static readonly Color InkRgb = Color.FromArgb(255, 0x10, 0x1E, 0x3D);
    static readonly Color InkSubRgb = Color.FromArgb(255, 0x52, 0x64, 0x8A);
    static readonly Color InkMuteRgb = Color.FromArgb(255, 0x7E, 0x8F, 0xB5);
    static readonly Color AccentRgb = Color.FromArgb(255, 0x35, 0x58, 0xD6);

    public static SolidColorBrush Ink => new(InkRgb);
    public static SolidColorBrush InkSub => new(InkSubRgb);
    public static SolidColorBrush InkMute => new(InkMuteRgb);
    public static SolidColorBrush Accent => new(AccentRgb);
    public static SolidColorBrush White => new(Colors.White);
    public static SolidColorBrush HoverFill => new(Color.FromArgb(20, 107, 143, 255));
    public static SolidColorBrush SelectedFill => new(Color.FromArgb(38, 107, 143, 255));
    public static SolidColorBrush Clear => new(Colors.Transparent);

    static LinearGradientBrush GlassFill(byte topAlpha, byte bottomAlpha, Color topRgb, Color bottomRgb)
    {
        var b = new LinearGradientBrush { StartPoint = new Point(0.5, 0), EndPoint = new Point(0.5, 1) };
        b.GradientStops.Add(new GradientStop { Color = Color.FromArgb(topAlpha, topRgb.R, topRgb.G, topRgb.B), Offset = 0 });
        b.GradientStops.Add(new GradientStop { Color = Color.FromArgb(bottomAlpha, bottomRgb.R, bottomRgb.G, bottomRgb.B), Offset = 1 });
        return b;
    }

    static Brush GlassRim()
    {
        var rim = new LinearGradientBrush { StartPoint = new Point(0.5, 0), EndPoint = new Point(0.5, 1) };
        rim.GradientStops.Add(new GradientStop { Color = Color.FromArgb(235, 255, 255, 255), Offset = 0 });
        rim.GradientStops.Add(new GradientStop { Color = Color.FromArgb(170, 190, 214, 255), Offset = 0.55 });
        rim.GradientStops.Add(new GradientStop { Color = Color.FromArgb(210, 156, 182, 255), Offset = 1 });
        return rim;
    }

    /// <summary>Ice-blue frosted pill for the main capsule, status badge and task rows.</summary>
    public static void DressCapsule(Border host, double radius, bool frostedBlur = false)
    {
        host.Background = frostedBlur
            ? GlassFill(210, 196, Color.FromArgb(255, 247, 251, 255), Color.FromArgb(255, 226, 238, 255))
            : GlassFill(245, 238, Color.FromArgb(255, 250, 252, 255), Color.FromArgb(255, 232, 242, 255));
        host.BorderBrush = GlassRim();
        host.BorderThickness = new Thickness(1);
        HudGlass.Register(host, radius);
    }

    /// <summary>
    /// Clean reading glass for option cards. Intentionally NOT registered in HudGlass: the card morphs its height and
    /// clips with a rectangle, which would expose rectangular blur masks; a dense milky tint keeps text crisp and
    /// corners clean instead.
    /// </summary>
    public static void DressCard(Border host, double radius = 20)
    {
        host.Background = GlassFill(248, 242, Color.FromArgb(255, 252, 253, 255), Color.FromArgb(255, 238, 245, 255));
        host.BorderBrush = GlassRim();
        host.BorderThickness = new Thickness(1);
    }

    /// <summary>Small rounded icon button with a lightweight brush swap on pointer over (no template rebuild).</summary>
    public static Button IconButton(string glyph, double size, string tip, Action onClick, double fontSize = 15)
    {
        var bg = new Border
        {
            Width = size,
            Height = size,
            CornerRadius = new CornerRadius(size / 2),
            Background = Clear,
        };
        bg.Child = new FontIcon { Glyph = glyph, FontSize = fontSize, Foreground = InkSub };
        var btn = ControlPalette.CreateBareButton();
        btn.Content = bg;
        btn.VerticalAlignment = VerticalAlignment.Center;
        btn.HorizontalAlignment = HorizontalAlignment.Center;
        btn.PointerEntered += (_, _) => bg.Background = HoverFill;
        btn.PointerExited += (_, _) => bg.Background = Clear;
        TactileButton.Attach(btn, 0.88);
        btn.Click += (_, _) => onClick();
        if (!string.IsNullOrEmpty(tip)) HoverTip.Attach(btn, tip);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, tip ?? glyph);
        return btn;
    }

    /// <summary>codeSkydive's brand flower logo inside the capsule and run badge (loaded from Assets/codeSkydive.png).</summary>
    public static FrameworkElement BrandCursor(double boxSize = 28)
    {
        var host = new Grid { Width = boxSize, Height = boxSize, IsHitTestVisible = false };
        var iconPath = System.IO.Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.png");
        if (File.Exists(iconPath))
        {
            host.Children.Add(new Image
            {
                Source = new Microsoft.UI.Xaml.Media.Imaging.BitmapImage(new System.Uri(iconPath)),
                Width = boxSize,
                Height = boxSize,
                Stretch = Stretch.Uniform,
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
            });
        }
        return host;
    }

    static Geometry PointerGeometry()
    {
        var figure = new PathFigure { StartPoint = new Point(2, 2), IsClosed = true, IsFilled = true };
        figure.Segments.Add(new LineSegment { Point = new Point(15, 8.5) });
        figure.Segments.Add(new LineSegment { Point = new Point(9.2, 10.2) });
        figure.Segments.Add(new LineSegment { Point = new Point(7.6, 16) });
        var geo = new PathGeometry();
        geo.Figures.Add(figure);
        return geo;
    }

    /// <summary>Keep HUD windows capturable (affinity 0): WDA_EXCLUDEFROMCAPTURE paints black boxes in captures and breaks transparent WinUI composition.</summary>
    public static void ApplyCaptureAffinity(nint hwnd)
    {
        if (hwnd == 0) return;
        HudWin32.SetWindowDisplayAffinity(hwnd, 0);
    }

    public static TextBlock Text(string text, double size, Brush foreground, Windows.UI.Text.FontWeight? weight = null) => new()
    {
        Text = text,
        FontFamily = TextFont,
        FontSize = size,
        FontWeight = weight ?? Microsoft.UI.Text.FontWeights.Normal,
        Foreground = foreground,
        VerticalAlignment = VerticalAlignment.Center,
    };
}
