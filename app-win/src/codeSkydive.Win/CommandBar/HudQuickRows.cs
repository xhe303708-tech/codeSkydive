using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>View handles for one collapsible section header inside the quick settings card.</summary>
internal sealed class QuickSectionHeader
{
    public readonly Button Button;
    public readonly Border Bg;
    public readonly TextBlock ValueText;
    public readonly FontIcon Chevron;
    bool expanded;
    bool hover;

    public QuickSectionHeader(string glyph, string title, Action onClick)
    {
        Bg = new Border { CornerRadius = new CornerRadius(11), Background = HudLightGlass.Clear, Padding = new Thickness(10, 0, 10, 0) };
        var row = new Grid { Height = 42, ColumnSpacing = 10 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var iconBox = new Border
        {
            Width = 26, Height = 26, CornerRadius = new CornerRadius(8),
            Background = new SolidColorBrush(Color.FromArgb(28, 107, 143, 255)),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new FontIcon { Glyph = glyph, FontSize = 14, Foreground = HudLightGlass.Accent },
        };
        var label = HudLightGlass.Text(title, 14, HudLightGlass.Ink, Microsoft.UI.Text.FontWeights.SemiBold);
        ValueText = HudLightGlass.Text("", 12, HudLightGlass.InkSub, Microsoft.UI.Text.FontWeights.Normal);
        ValueText.HorizontalAlignment = HorizontalAlignment.Right;
        ValueText.TextTrimming = TextTrimming.CharacterEllipsis;
        ValueText.MaxLines = 1;
        ValueText.MaxWidth = 168;
        Chevron = new FontIcon { Glyph = "\uE70D", FontSize = 11, Foreground = HudLightGlass.InkMute, Margin = new Thickness(4, 0, 0, 0) };

        Grid.SetColumn(iconBox, 0); Grid.SetColumn(label, 1); Grid.SetColumn(ValueText, 2); Grid.SetColumn(Chevron, 3);
        row.Children.Add(iconBox); row.Children.Add(label); row.Children.Add(ValueText); row.Children.Add(Chevron);
        Bg.Child = row;

        Button = ControlPalette.CreateBareButton();
        Button.HorizontalAlignment = HorizontalAlignment.Stretch;
        Button.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        Button.Content = Bg;
        Button.PointerEntered += (_, _) => { hover = true; SyncBg(); };
        Button.PointerExited += (_, _) => { hover = false; SyncBg(); };
        Button.Click += (_, _) => onClick();
        TactileButton.Attach(Button, 0.985);
    }

    public void SetExpanded(bool open, Brush? hoverBackground = null)
    {
        expanded = open;
        Chevron.Glyph = open ? "\uE70E" : "\uE70D";
        SyncBg();
    }

    void SyncBg() => Bg.Background = expanded
        ? new SolidColorBrush(Color.FromArgb(32, 107, 143, 255))
        : hover ? HudLightGlass.HoverFill : HudLightGlass.Clear;
}

/// <summary>Light glass option and group label rows for the quick settings card (no shared static mutable brushes).</summary>
internal static partial class HudQuickRows
{
    sealed class RowVisual(Border bg, FontIcon check, TextBlock title, bool selected)
    {
        public readonly Border Bg = bg;
        public readonly FontIcon Check = check;
        public readonly TextBlock Title = title;
        public bool Selected = selected;
    }

    public static Button Option(string title, bool selected, Action onClick, string? subtitle = null, string? detail = null) =>
        MakeOption(title, selected, _ => onClick(), subtitle, detail);

    public static Button Option(string title, bool selected, Action<Button> onClick, string? subtitle = null, string? detail = null) =>
        MakeOption(title, selected, onClick, subtitle, detail);

    static Button MakeOption(string title, bool selected, Action<Button> onClick, string? subtitle, string? detail)
    {
        var bg = new Border { CornerRadius = new CornerRadius(10), Background = selected ? HudLightGlass.SelectedFill : HudLightGlass.Clear };
        var row = new Grid { ColumnSpacing = 8, Padding = new Thickness(10, 5, 10, 5), MinHeight = subtitle is null ? 36 : 46 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var check = new FontIcon
        {
            Glyph = "\uE73E", FontSize = 12, Width = 16,
            Foreground = HudLightGlass.Accent, Opacity = selected ? 1 : 0,
            VerticalAlignment = VerticalAlignment.Center,
        };
        var textStack = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        var titleBlock = new TextBlock
        {
            Text = title, FontSize = 13, FontFamily = HudLightGlass.TextFont,
            Foreground = HudLightGlass.Ink,
            FontWeight = selected ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Medium,
            TextTrimming = TextTrimming.CharacterEllipsis, MaxLines = 1,
        };
        textStack.Children.Add(titleBlock);
        if (!string.IsNullOrEmpty(subtitle))
        {
            var sub = HudLightGlass.Text(subtitle, 12, HudLightGlass.InkSub);
            sub.TextWrapping = TextWrapping.NoWrap;
            sub.TextTrimming = TextTrimming.CharacterEllipsis;
            sub.MaxLines = 1;
            textStack.Children.Add(sub);
        }
        Grid.SetColumn(check, 0); Grid.SetColumn(textStack, 1);
        row.Children.Add(check); row.Children.Add(textStack);
        if (!string.IsNullOrEmpty(detail))
        {
            var d = HudLightGlass.Text(detail, 12, HudLightGlass.InkSub);
            d.HorizontalAlignment = HorizontalAlignment.Right;
            d.TextTrimming = TextTrimming.CharacterEllipsis;
            d.MaxLines = 1;
            d.MaxWidth = 92;
            d.Margin = new Thickness(8, 0, 0, 0);
            Grid.SetColumn(d, 2);
            row.Children.Add(d);
        }
        bg.Child = row;

        var btn = ControlPalette.CreateBareButton();
        var visual = new RowVisual(bg, check, titleBlock, selected);
        btn.Tag = visual;
        btn.HorizontalAlignment = HorizontalAlignment.Stretch;
        btn.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        btn.Content = bg;
        btn.PointerEntered += (_, _) => bg.Background = visual.Selected ? new SolidColorBrush(Color.FromArgb(48, 107, 143, 255)) : HudLightGlass.HoverFill;
        btn.PointerExited += (_, _) => bg.Background = visual.Selected ? HudLightGlass.SelectedFill : HudLightGlass.Clear;
        TactileButton.Attach(btn, 0.985);
        btn.Click += (_, _) => onClick(btn);
        return btn;
    }

    /// <summary>Updates an option row's selected look in place without rebuilding layout (optimistic click feedback).</summary>
    public static void SetSelected(Button btn, bool selected)
    {
        if (btn.Tag is not RowVisual v) return;
        v.Selected = selected;
        v.Check.Opacity = selected ? 1 : 0;
        v.Title.FontWeight = selected ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Medium;
        v.Bg.Background = selected ? HudLightGlass.SelectedFill : HudLightGlass.Clear;
    }

    /// <summary>Indented sub-group caption aligned with option text so it never reads as an unselected option.</summary>
    public static TextBlock Label(string title, string keyLang) => new()
    {
        Text = title, FontSize = 12, FontFamily = HudLightGlass.TextFont,
        FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = HudLightGlass.InkSub,
        Margin = new Thickness(34, 8, 8, 3), MaxLines = 1, TextTrimming = TextTrimming.CharacterEllipsis,
    };

    public static Border Separator() => new()
    {
        Height = 1,
        Background = new SolidColorBrush(Color.FromArgb(26, 90, 107, 133)),
        Margin = new Thickness(10, 6, 10, 6),
    };
}
