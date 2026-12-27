using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// An in-app dropdown row: collapsed row shows label on the left and the selected value in a drawn capsule on the
/// right; clicking expands the option list inline inside the same grouped card (pushing content below it down).
/// Uses zero WinUI MenuFlyout, Flyout, ComboBox or Popup, so no Windows 11 system menu ever appears.
/// </summary>
internal sealed class MacInlinePicker
{
    static MacInlinePicker? openInstance;

    readonly StackPanel root = new() { Spacing = 4 };
    readonly StackPanel optionsPanel = new() { Spacing = 2 };
    readonly Border listCard;
    readonly TextBlock valueText;
    readonly FontIcon chevron;
    readonly string labelText;
    readonly Action<int> onSelected;
    string[] items;
    int selectedIndex;

    public FrameworkElement Element => root;

    public MacInlinePicker(string label, string[] items, int selectedIndex, Action<int> onSelected)
    {
        labelText = label;
        this.items = items;
        this.selectedIndex = Math.Clamp(selectedIndex, 0, Math.Max(0, items.Length - 1));
        this.onSelected = onSelected;

        valueText = new TextBlock
        {
            Text = this.items.Length > 0 ? this.items[this.selectedIndex] : "",
            FontSize = 13, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary),
            TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center,
        };
        chevron = new FontIcon { Glyph = "\uE70D", FontSize = 10, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary), VerticalAlignment = VerticalAlignment.Center };
        var rowContent = new Grid { ColumnSpacing = 8, Width = 248, MaxWidth = 248 };
        rowContent.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        rowContent.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(valueText, 0); Grid.SetColumn(chevron, 1);
        rowContent.Children.Add(valueText); rowContent.Children.Add(chevron);

        var pillBtn = new Button
        {
            Content = rowContent, Background = new SolidColorBrush(SettingsChrome.Hex(0xEDF4FF)), BorderThickness = new Thickness(0),
            CornerRadius = new CornerRadius(6), Padding = new Thickness(10, 4, 8, 4), MinHeight = 28, MinWidth = 80,
            MaxWidth = 300, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center,
            UseSystemFocusVisuals = false, IsTabStop = false,
        };
        foreach (var key in new[] { "ButtonBackground", "ButtonBackgroundDisabled" }) pillBtn.Resources[key] = new SolidColorBrush(SettingsChrome.Hex(0xEDF4FF));
        pillBtn.Resources["ButtonBackgroundPointerOver"] = new SolidColorBrush(SettingsChrome.Hex(0xDFEEFF));
        pillBtn.Resources["ButtonBackgroundPressed"] = new SolidColorBrush(SettingsChrome.Hex(0xCCE2FF));
        var fg = new SolidColorBrush(SettingsChrome.TextPrimary);
        foreach (var key in new[] { "ButtonForeground", "ButtonForegroundPointerOver", "ButtonForegroundPressed" }) pillBtn.Resources[key] = fg;
        pillBtn.Click += (_, _) => Toggle();

        var row = new Grid { ColumnSpacing = 12, MinHeight = 32, VerticalAlignment = VerticalAlignment.Center };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var labelBlock = new TextBlock { Text = label, FontSize = 13, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(labelBlock, 0); Grid.SetColumn(pillBtn, 1);
        row.Children.Add(labelBlock); row.Children.Add(pillBtn);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(pillBtn, label);

        listCard = new Border
        {
            Background = new SolidColorBrush(SettingsChrome.Hex(0xFFFFFF)), BorderBrush = new SolidColorBrush(SettingsChrome.BorderSubtle),
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(8), Padding = new Thickness(4), Margin = new Thickness(0, 2, 0, 4),
            Visibility = Visibility.Collapsed,
            Child = new ScrollViewer { Content = optionsPanel, MaxHeight = 250, VerticalScrollBarVisibility = ScrollBarVisibility.Auto },
        };
        root.Children.Add(row);
        root.Children.Add(listCard);
    }

    void Toggle()
    {
        if (listCard.Visibility == Visibility.Visible) { Collapse(); return; }
        openInstance?.Collapse();
        openInstance = this;
        RenderOptions();
        listCard.Visibility = Visibility.Visible;
        chevron.Glyph = "\uE70E";
    }

    void Collapse()
    {
        listCard.Visibility = Visibility.Collapsed;
        chevron.Glyph = "\uE70D";
        if (ReferenceEquals(openInstance, this)) openInstance = null;
    }

    public void SetItems(string[] newItems, int newSelected)
    {
        items = newItems;
        selectedIndex = Math.Clamp(newSelected, 0, Math.Max(0, newItems.Length - 1));
        valueText.Text = newItems.Length > 0 ? newItems[selectedIndex] : "";
        if (listCard.Visibility == Visibility.Visible) RenderOptions();
    }

    void RenderOptions()
    {
        optionsPanel.Children.Clear();
        for (var i = 0; i < items.Length; i++)
        {
            var idx = i;
            var chosen = idx == selectedIndex;
            var label = new TextBlock { Text = items[idx], FontSize = 12, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), TextWrapping = TextWrapping.Wrap, VerticalAlignment = VerticalAlignment.Center };
            var tick = new FontIcon { Glyph = "\uE73E", FontSize = 11, Foreground = new SolidColorBrush(VoiceParts.Accent), HorizontalAlignment = HorizontalAlignment.Center, Visibility = chosen ? Visibility.Visible : Visibility.Collapsed };
            var g = new Grid { ColumnSpacing = 8, MinHeight = 28 };
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(22) });
            Grid.SetColumn(label, 0); Grid.SetColumn(tick, 1);
            g.Children.Add(label); g.Children.Add(tick);

            var cell = new Border
            {
                Background = new SolidColorBrush(chosen ? Windows.UI.Color.FromArgb(26, 10, 132, 255) : Windows.UI.Color.FromArgb(0, 0, 0, 0)),
                CornerRadius = new CornerRadius(5), Padding = new Thickness(10, 4, 8, 4), Child = g,
            };
            cell.PointerEntered += (_, _) => { if (idx != selectedIndex) cell.Background = new SolidColorBrush(Windows.UI.Color.FromArgb(24, 46, 107, 255)); };
            cell.PointerExited += (_, _) => { cell.Background = new SolidColorBrush(idx == selectedIndex ? Windows.UI.Color.FromArgb(26, 10, 132, 255) : Windows.UI.Color.FromArgb(0, 0, 0, 0)); };
            cell.PointerPressed += (_, e) =>
            {
                e.Handled = true;
                selectedIndex = idx;
                valueText.Text = items[idx];
                Collapse();
                onSelected(idx);
            };
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(cell, items[idx]);
            optionsPanel.Children.Add(cell);
        }
    }
}
