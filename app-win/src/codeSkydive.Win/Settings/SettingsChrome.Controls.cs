using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.Win.Settings;

internal static partial class SettingsChrome
{
    public static MacSwitch MakeMacSwitch(bool initial, Action<bool> onChanged) => new(initial, onChanged);

    public static Button MakeMacPopup(string[] items, int selectedIndex, Action<int> onSelected)
    {
        var idx = Math.Clamp(selectedIndex, 0, Math.Max(0, items.Length - 1));
        var label = new TextBlock
        {
            Text = items.Length > 0 ? items[idx] : "",
            FontSize = 13, FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = new SolidColorBrush(TextPrimary), VerticalAlignment = VerticalAlignment.Center,
        };
        var chevrons = new StackPanel { Spacing = -3, VerticalAlignment = VerticalAlignment.Center };
        chevrons.Children.Add(new FontIcon { Glyph = "\uE70E", FontSize = 7, Foreground = new SolidColorBrush(Accent) });
        chevrons.Children.Add(new FontIcon { Glyph = "\uE70D", FontSize = 7, Foreground = new SolidColorBrush(Accent) });
        var badge = new Border
        {
            Width = 18, Height = 20, CornerRadius = new CornerRadius(5),
            Background = new SolidColorBrush(Hex(0xE1EFFF)), Child = chevrons,
        };
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        row.Children.Add(label);
        row.Children.Add(badge);

        var flyout = new MenuFlyout { Placement = Microsoft.UI.Xaml.Controls.Primitives.FlyoutPlacementMode.Bottom };
        var itemList = new List<MenuFlyoutItem>();
        flyout.Opening += (_, _) =>
        {
            for (var k = 0; k < itemList.Count; k++)
            {
                itemList[k].Icon = k == idx ? new FontIcon { Glyph = "", FontSize = 12, Foreground = new SolidColorBrush(Accent) } : null;
                itemList[k].Foreground = new SolidColorBrush(TextPrimary);
                itemList[k].Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
            }
        };
        for (var i = 0; i < items.Length; i++)
        {
            var choice = i;
            var mi = new MenuFlyoutItem { Text = items[i], RequestedTheme = ElementTheme.Light, UseSystemFocusVisuals = false, Foreground = new SolidColorBrush(TextPrimary) };
            itemList.Add(mi);
            mi.Click += (_, _) => { idx = choice; label.Text = items[choice]; onSelected(choice); };
            flyout.Items.Add(mi);
        }

        var btn = new Button
        {
            Content = row, Flyout = flyout, Padding = new Thickness(8, 4, 6, 4),
            BorderThickness = new Thickness(0), CornerRadius = new CornerRadius(6),
            RequestedTheme = ElementTheme.Light,
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), UseSystemFocusVisuals = false,
        };
        btn.PointerEntered += (_, _) => btn.Background = new SolidColorBrush(Color.FromArgb(22, 46, 107, 255));
        btn.PointerExited += (_, _) => btn.Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
        return btn;
    }

    public static Grid MakeMacSlider(double min, double max, double step, double value, bool enabled, Action<double>? onChanged, bool ticks = true)
    {
        const double width = 176;
        var grid = new Grid { Width = width, Height = 24, Opacity = enabled ? 1.0 : 0.45 };

        var tickRow = new Canvas { Width = width, Height = 24, IsHitTestVisible = false };
        var steps = Math.Max(1, (int)Math.Round((max - min) / step));
        for (var i = 0; ticks && i <= steps; i++)
        {
            var tx = 7 + (width - 14) * i / steps;
            var tick = new Border { Width = 1, Height = 5, Background = new SolidColorBrush(Hex(0xBACBE4)) };
            Canvas.SetLeft(tick, tx);
            Canvas.SetTop(tick, 16);
            tickRow.Children.Add(tick);
        }
        grid.Children.Add(tickRow);

        var track = new Border
        {
            Height = 4, CornerRadius = new CornerRadius(2), VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(6, -3, 6, 0), Background = new SolidColorBrush(Hex(0xD2E0F5)),
        };
        grid.Children.Add(track);

        var thumbCanvas = new Canvas { Width = width, Height = 24 };
        var thumb = new Border
        {
            Width = 16, Height = 16, CornerRadius = new CornerRadius(8),
            Background = new SolidColorBrush(Microsoft.UI.Colors.White),
            BorderBrush = new SolidColorBrush(Hex(0x8CB8FF)), BorderThickness = new Thickness(1.5),
        };
        Canvas.SetTop(thumb, 2);
        thumbCanvas.Children.Add(thumb);
        grid.Children.Add(thumbCanvas);

        void PositionThumb(double v)
        {
            var frac = Math.Clamp((v - min) / Math.Max(0.0001, max - min), 0, 1);
            Canvas.SetLeft(thumb, frac * (width - 14));
        }
        PositionThumb(value);

        if (enabled && onChanged != null)
        {
            void UpdateFromX(double x)
            {
                var frac = Math.Clamp((x - 7) / (width - 14), 0, 1);
                var raw = min + frac * (max - min);
                var snapped = Math.Clamp(Math.Round(raw / step) * step, min, max);
                PositionThumb(snapped);
                onChanged(snapped);
            }
            grid.PointerPressed += (_, e) => UpdateFromX(e.GetCurrentPoint(grid).Position.X);
            grid.PointerMoved += (_, e) => { if (e.GetCurrentPoint(grid).Properties.IsLeftButtonPressed) UpdateFromX(e.GetCurrentPoint(grid).Position.X); };
        }
        return grid;
    }

    public static Border MakeCard(UIElement child, Thickness? padding = null, double radius = 12) => new()
    {
        Background = new SolidColorBrush(BgCard),
        BorderBrush = new SolidColorBrush(BorderSubtle),
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(radius),
        Padding = padding ?? new Thickness(16),
        Child = child,
    };

    public static Border MakeGroupedCard(IEnumerable<UIElement> rows, double rowMinHeight = 36)
    {
        var stack = new StackPanel { Spacing = 0 };
        var first = true;
        foreach (var row in rows)
        {
            if (!first)
                stack.Children.Add(new Border { Height = 1, Margin = new Thickness(16, 0, 16, 0), Background = new SolidColorBrush(DividerColor) });
            first = false;
            stack.Children.Add(new Border { MinHeight = rowMinHeight, Padding = new Thickness(16, 6, 16, 6), Child = row });
        }
        return new Border
        {
            Background = new SolidColorBrush(BgCard),
            BorderBrush = new SolidColorBrush(BorderSubtle),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(12),
            Child = stack,
        };
    }

    public static TextBlock MakeCaption(string text, double size = 12) => new()
    {
        Text = text, FontSize = size, Foreground = new SolidColorBrush(TextSecondary), TextWrapping = TextWrapping.Wrap,
    };

    public static TextBlock MakeGroupFooter(string text) => new()
    {
        Text = text, FontSize = 12, Foreground = new SolidColorBrush(TextSecondary), TextWrapping = TextWrapping.Wrap,
        Margin = new Thickness(16, 6, 16, 8),
    };

    public static TextBlock MakeSectionLabel(string text) => new()
    {
        Text = text, FontSize = 12.5, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
        Foreground = new SolidColorBrush(TextSecondary), Margin = new Thickness(16, 12, 0, 5),
    };

    public static Border MakePillBadge(string text, Color tint)
    {
        var fg = Color.FromArgb(255, (byte)(tint.R * 0.68), (byte)(tint.G * 0.68), (byte)(tint.B * 0.68));
        return Capsule.Apply(new Border
        {
            HorizontalAlignment = HorizontalAlignment.Left,
            Background = new SolidColorBrush(Color.FromArgb(36, tint.R, tint.G, tint.B)),
            Padding = new Thickness(10, 3, 10, 3),
            Child = new TextBlock { Text = text, FontSize = 12, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(fg) },
        });
    }

    public static Border MakeKeycap(string text) => new()
    {
        MinWidth = 44, Height = 26, Padding = new Thickness(10, 0, 10, 0),
        Background = new SolidColorBrush(Microsoft.UI.Colors.White),
        BorderBrush = new SolidColorBrush(Hex(0xC9DBF7)),
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(6),
        Child = new TextBlock
        {
            Text = text, FontSize = 12, FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = new SolidColorBrush(TextPrimary),
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
        },
    };
}
