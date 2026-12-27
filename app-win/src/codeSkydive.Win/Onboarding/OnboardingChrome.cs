using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.UI;
using codeSkydive.Design;

namespace codeSkydive.Win.Onboarding;

/// <summary>Shared surfaces and colours of the redesigned onboarding flow, sampled from the app mark.</summary>
internal static class OnboardingChrome
{
    public static readonly Color TextPrimary = BrandTheme.Snow;
    public static readonly Color TextSecondary = Color.FromArgb(204, 208, 225, 255);
    public static readonly Color TextMuted = Color.FromArgb(150, 160, 190, 240);
    public static readonly Color CardBorder = Color.FromArgb(52, 136, 174, 255);
    public static readonly Color Divider = Color.FromArgb(30, 160, 192, 255);
    public static readonly Color Accent = BrandTheme.Periwinkle;
    public static readonly Color Sky = BrandTheme.Sky;

    public static LinearGradientBrush VerticalGradient(Color top, Color bottom)
    {
        var brush = new LinearGradientBrush
        {
            StartPoint = new Windows.Foundation.Point(0.15, 0),
            EndPoint = new Windows.Foundation.Point(0.85, 1),
        };
        brush.GradientStops.Add(new GradientStop { Color = top, Offset = 0 });
        brush.GradientStops.Add(new GradientStop { Color = bottom, Offset = 1 });
        return brush;
    }

    public static Brush CardBrush() => VerticalGradient(
        Color.FromArgb(40, 180, 208, 255), Color.FromArgb(20, 96, 133, 255));

    public static Brush TileBrush(bool active = false) => new SolidColorBrush(active
        ? Color.FromArgb(52, 107, 143, 255)
        : Color.FromArgb(26, 207, 226, 255));

    public static SolidColorBrush Brush(Color color) => new(color);

    public static T AddHover<T>(T button, Action<bool> onHover) where T : Microsoft.UI.Xaml.Controls.Button
    {
        button.PointerEntered += (_, _) => onHover(true);
        button.PointerExited += (_, _) => onHover(false);
        return button;
    }

    public static Border CreateSceneRow(
        List<(Border Row, Border Bar, FrameworkElement Icon, TextBlock Title)> list,
        FrameworkElement lead, string title, int sceneIndex, double textMaxWidth, Action<int> onPick)
    {
        var titleBlock = new TextBlock
        {
            Text = title, FontSize = 18, FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = new SolidColorBrush(TextSecondary), TextWrapping = TextWrapping.Wrap,
            MaxWidth = textMaxWidth, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center
        };
        var row = new Grid { ColumnSpacing = 14 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        lead.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(lead, 0); row.Children.Add(lead);
        Grid.SetColumn(titleBlock, 1); row.Children.Add(titleBlock);
        var bar = new Border
        {
            Height = 2, Width = 0, CornerRadius = new CornerRadius(1),
            HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(0, 8, 0, 0),
            Background = BrandTheme.RingGradient(new Windows.Foundation.Point(0, 0.5), new Windows.Foundation.Point(1, 0.5))
        };
        var content = new StackPanel();
        content.Children.Add(row); content.Children.Add(bar);
        var wrap = new Border { CornerRadius = new CornerRadius(20), Padding = new Thickness(20, 16, 20, 12), Child = content };
        wrap.PointerPressed += (_, _) => onPick(sceneIndex);
        list.Add((wrap, bar, lead, titleBlock));
        return wrap;
    }
}
