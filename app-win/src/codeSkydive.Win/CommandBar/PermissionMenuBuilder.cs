using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Shared three-tier permission menu: the exact same rows render in the HUD dropdown and the Settings permission
/// pane (plan §1, §6.6). Rows: 40 DIP high, 16 DIP icon, 13pt Medium title, 11pt secondary subtitle, trailing
/// check on the selected row, soft accent highlight <c>#332E5BFF</c>, hover <c>#14FFFFFF</c>.
/// </summary>
public static class PermissionMenuBuilder
{
    const double RowHeight = 40;
    static readonly Color SelectedTint = Color.FromArgb(51, 0x2E, 0x5B, 0xFF);
    static readonly Color HoverTint = Color.FromArgb(20, 255, 255, 255);
    static readonly Brush Primary = new SolidColorBrush(Color.FromArgb(255, 0xE6, 0xE8, 0xEB));
    static readonly Brush Secondary = new SolidColorBrush(Color.FromArgb(255, 0xA0, 0xA4, 0xAC));

    static string Glyph(string mode) => mode switch
    {
        ExecutionPolicy.AlwaysAsk => "\uE897", // Help/question
        ExecutionPolicy.AllowAll => "\uE73E", // Check
        _ => "\uEA18",                        // Shield
    };

    /// <summary>Dark 292 px card with the three policy rows; host toggles <see cref="UIElement.Visibility"/>.</summary>
    public static FrameworkElement BuildCard(string selectedMode, Action<string> onSelected)
    {
        var card = new Grid
        {
            Width = 292,
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(8, 6, 8, 6),
            Background = new SolidColorBrush(Color.FromArgb(255, 0x25, 0x26, 0x2B)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(38, 255, 255, 255)),
            BorderThickness = new Thickness(1),
            HorizontalAlignment = HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Top,
            Visibility = Visibility.Collapsed,
        };
        card.Children.Add(BuildRows(selectedMode, onSelected));
        return card;
    }

    /// <summary>Three selectable rows stacked vertically; reused when a host rebuilds the open menu's selected state.</summary>
    public static StackPanel BuildRows(string selectedMode, Action<string> onSelected)
    {
        var rows = new StackPanel { Spacing = 2 };
        foreach (var mode in ExecutionPolicy.Modes)
            rows.Children.Add(BuildRow(mode, mode == selectedMode, () => onSelected(mode)));
        return rows;
    }

    /// <summary>One selectable policy row (exposed so the Settings pane can reuse the exact row visuals).</summary>
    public static Button BuildRow(string mode, bool selected, Action onClick)
    {
        var hoverBg = new Border
        {
            CornerRadius = new CornerRadius(9),
            Background = selected ? new SolidColorBrush(SelectedTint) : new SolidColorBrush(Colors.Transparent),
        };
        var row = new Grid { ColumnSpacing = 10, Padding = new Thickness(10, 4, 10, 4), VerticalAlignment = VerticalAlignment.Center };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var icon = new FontIcon
        {
            Glyph = Glyph(mode),
            FontSize = 16,
            Foreground = Primary,
            Width = 16,
            VerticalAlignment = VerticalAlignment.Center,
        };
        var textStack = new StackPanel { Spacing = 1 };
        var title = new TextBlock
        {
            Text = OverhaulStrings.PermissionTitle(mode),
            FontFamily = new FontFamily("Segoe UI Variable Text"),
            FontSize = 13,
            FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = Primary,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxLines = 1,
        };
        var subtitle = new TextBlock
        {
            Text = OverhaulStrings.PermissionSubtitle(mode),
            FontFamily = new FontFamily("Segoe UI Variable Text"),
            FontSize = 11,
            Foreground = Secondary,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxLines = 2,
        };
        textStack.Children.Add(title);
        textStack.Children.Add(subtitle);

        var check = new FontIcon
        {
            Glyph = "\uE73E",
            FontSize = 13,
            FontWeight = Microsoft.UI.Text.FontWeights.Bold,
            Foreground = Primary,
            Opacity = selected ? 1.0 : 0.0,
            Width = 16,
            VerticalAlignment = VerticalAlignment.Center,
        };
        Grid.SetColumn(icon, 0);
        Grid.SetColumn(textStack, 1);
        Grid.SetColumn(check, 2);
        row.Children.Add(icon);
        row.Children.Add(textStack);
        row.Children.Add(check);

        var host = new Grid { Height = RowHeight, HorizontalAlignment = HorizontalAlignment.Stretch };
        host.Children.Add(hoverBg);
        host.Children.Add(row);

        var btn = new Button
        {
            Content = host,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Background = new SolidColorBrush(Colors.Transparent),
            BorderThickness = new Thickness(0),
            UseSystemFocusVisuals = false,
            Padding = new Thickness(0),
        };
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, OverhaulStrings.PermissionTitle(mode));
        btn.PointerEntered += (_, _) =>
        {
            if (!selected) hoverBg.Background = new SolidColorBrush(HoverTint);
        };
        btn.PointerExited += (_, _) =>
        {
            if (!selected) hoverBg.Background = new SolidColorBrush(Colors.Transparent);
        };
        btn.Click += (_, _) => onClick();
        return btn;
    }
}
