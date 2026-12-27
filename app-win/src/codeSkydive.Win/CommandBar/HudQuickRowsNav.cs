using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using Windows.UI;

namespace codeSkydive.CommandBar;

internal static partial class HudQuickRows
{
    /// <summary>
    /// Full-width navigation row (icon tile + label + right chevron) for jumping to Settings or a settings sub-pane.
    /// prominent=true highlights the primary "All settings" destination.
    /// </summary>
    public static Button NavRow(string text, string glyph, Action onClick, bool prominent = false)
    {
        var normalBg = prominent ? Color.FromArgb(24, 107, 143, 255) : Microsoft.UI.Colors.Transparent;
        var hoverBg = Color.FromArgb(prominent ? (byte)46 : (byte)24, 107, 143, 255);
        var bg = new Border
        {
            CornerRadius = new CornerRadius(11),
            Background = new SolidColorBrush(normalBg),
            Padding = new Thickness(10, 0, 10, 0),
        };
        var row = new Grid { Height = prominent ? 44 : 38, ColumnSpacing = 10 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var iconBox = new Border
        {
            Width = 26, Height = 26, CornerRadius = new CornerRadius(8),
            Background = new SolidColorBrush(Color.FromArgb(prominent ? (byte)42 : (byte)26, 107, 143, 255)),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new FontIcon { Glyph = glyph, FontSize = 14, Foreground = HudLightGlass.Accent },
        };
        var title = HudLightGlass.Text(text, 13, prominent ? HudLightGlass.Ink : HudLightGlass.InkSub,
            prominent ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Medium);
        var chevron = new FontIcon
        {
            Glyph = "\uE76C", FontSize = 11, Foreground = HudLightGlass.InkMute,
            VerticalAlignment = VerticalAlignment.Center,
        };
        Grid.SetColumn(iconBox, 0); Grid.SetColumn(title, 1); Grid.SetColumn(chevron, 2);
        row.Children.Add(iconBox); row.Children.Add(title); row.Children.Add(chevron);
        bg.Child = row;

        var btn = ControlPalette.CreateBareButton();
        btn.HorizontalAlignment = HorizontalAlignment.Stretch;
        btn.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        btn.Content = bg;
        btn.PointerEntered += (_, _) => bg.Background = new SolidColorBrush(hoverBg);
        btn.PointerExited += (_, _) => bg.Background = new SolidColorBrush(normalBg);
        TactileButton.Attach(btn, 0.985);
        btn.Click += (_, _) => onClick();
        return btn;
    }

    /// <summary>Compact utility action for the bottom utility bar (reset position / toggle voice feedback).</summary>
    public static Button MiniAction(string glyph, Func<string> labelText, Action onClick, bool alignRight = false, Func<TextBlock, TextBlock>? customize = null)
    {
        var text = HudLightGlass.Text(labelText(), 12, HudLightGlass.InkSub, Microsoft.UI.Text.FontWeights.Medium);
        text.VerticalAlignment = VerticalAlignment.Center;
        var fg = new FontIcon
        {
            Glyph = glyph, FontSize = 12.5, Foreground = HudLightGlass.InkSub,
            VerticalAlignment = VerticalAlignment.Center,
        };
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
        sp.Children.Add(fg); sp.Children.Add(text);
        var bg = new Border
        {
            CornerRadius = new CornerRadius(8),
            Background = HudLightGlass.Clear,
            Padding = new Thickness(8, 5, 8, 5),
            Child = sp,
        };
        var btn = ControlPalette.CreateBareButton();
        btn.Content = bg;
        btn.HorizontalAlignment = alignRight ? HorizontalAlignment.Right : HorizontalAlignment.Left;
        btn.VerticalAlignment = VerticalAlignment.Center;
        btn.PointerEntered += (_, _) => { bg.Background = HudLightGlass.HoverFill; text.Foreground = HudLightGlass.Ink; fg.Foreground = HudLightGlass.Accent; };
        btn.PointerExited += (_, _) => { bg.Background = HudLightGlass.Clear; text.Foreground = HudLightGlass.InkSub; fg.Foreground = HudLightGlass.InkSub; };
        TactileButton.Attach(btn, 0.95);
        btn.Click += (_, _) => onClick();
        customize?.Invoke(text);
        return btn;
    }

}
