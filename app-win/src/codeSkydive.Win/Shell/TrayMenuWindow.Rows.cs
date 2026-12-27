using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using codeSkydive.Design;
using codeSkydive.Design.Controls;
using Windows.UI;

namespace codeSkydive.Win.Shell;

/// <summary>Dark compact card content for the custom tray menu: status header, themed rows, shortcut keycaps and separators.</summary>
internal sealed partial class TrayMenuWindow
{
    static readonly Color TraySurfaceColor = Color.FromArgb(255, 13, 25, 52);
    static readonly Color TrayOutlineColor = Color.FromArgb(255, 44, 67, 114);
    static readonly Color TrayInkColor = Color.FromArgb(255, 241, 246, 255);
    static readonly Color TrayInkSubColor = Color.FromArgb(255, 181, 198, 234);
    static readonly Color TrayInkTertiaryColor = Color.FromArgb(255, 126, 147, 190);
    static readonly Color TrayHoverColor = Color.FromArgb(255, 26, 44, 83);
    static readonly Color TraySeparatorColor = Color.FromArgb(255, 29, 48, 88);
    static readonly Color TrayKeyFillColor = Color.FromArgb(255, 23, 41, 76);
    static readonly Color TrayKeyBorderColor = Color.FromArgb(255, 54, 81, 138);
    static readonly Color TrayAccentColor = Color.FromArgb(255, 166, 198, 255);
    static readonly Color TrayDangerColor = Color.FromArgb(255, 255, 122, 136);
    static readonly Color TraySuccessColor = Color.FromArgb(255, 95, 216, 156);

    static readonly SolidColorBrush TraySurfaceBrush = new(TraySurfaceColor);
    static readonly SolidColorBrush TrayOutlineBrush = new(TrayOutlineColor);
    static readonly SolidColorBrush TrayInkBrush = new(TrayInkColor);
    static readonly SolidColorBrush TrayInkSubBrush = new(TrayInkSubColor);
    static readonly SolidColorBrush TrayInkTertiaryBrush = new(TrayInkTertiaryColor);
    static readonly SolidColorBrush TrayHoverBrush = new(TrayHoverColor);
    static readonly SolidColorBrush TraySeparatorBrush = new(TraySeparatorColor);
    static readonly SolidColorBrush TrayKeyFillBrush = new(TrayKeyFillColor);
    static readonly SolidColorBrush TrayKeyBorderBrush = new(TrayKeyBorderColor);
    static readonly SolidColorBrush TrayAccentBrush = new(TrayAccentColor);
    static readonly SolidColorBrush TrayDangerBrush = new(TrayDangerColor);

    void BuildRows()
    {
        _content.Children.Clear();
        _focusable.Clear();
        _content.Children.Add(Header());
        _content.Children.Add(new Border
        {
            Height = 1, Margin = new Thickness(8, 2, 8, 5), Opacity = 0.75,
            Background = BrandTheme.RingGradient(new Windows.Foundation.Point(0, 0.5), new Windows.Foundation.Point(1, 0.5))
        });
        _content.Children.Add(Row(Loc.T("Tray_OpenCommandBar"), ActiveHotkeys.LauncherDisplay, _openBar, accent: true));
        _content.Children.Add(Row(Loc.T("Tray_Stop"), ActiveHotkeys.StopDisplay, _stop));
        _content.Children.Add(Divider());
        _content.Children.Add(Row(Loc.T("Menu_Requirements"), null, _requirements));
        _content.Children.Add(Row(Loc.T("Menu_Settings"), null, _settings));
        _content.Children.Add(Row(_updateTitle(), null, _updates));
        _content.Children.Add(Divider());
        _content.Children.Add(Row(Loc.T("Menu_Quit"), null, _quit, danger: true));
    }

    FrameworkElement Header()
    {
        var grid = new Grid { Height = 40, Margin = new Thickness(6, 6, 6, 8), ColumnSpacing = 10 };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.png");
        if (File.Exists(iconPath))
        {
            var icon = new Image
            {
                Source = new BitmapImage(new Uri(iconPath)),
                Width = 34,
                Height = 34,
                Stretch = Stretch.Uniform,
                VerticalAlignment = VerticalAlignment.Center,
            };
            Grid.SetColumn(icon, 0);
            grid.Children.Add(icon);
        }

        var text = new StackPanel { Spacing = 3, VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock
        {
            Text = Loc.T("AppTitle"),
            FontFamily = new FontFamily("Segoe UI Variable Display"),
            FontSize = 14.5,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = TrayInkBrush,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxLines = 1,
        });

        var statusGrid = new Grid { ColumnSpacing = 6 };
        statusGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        statusGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        statusGrid.Children.Add(new Border
        {
            Width = 7,
            Height = 7,
            CornerRadius = new CornerRadius(3.5),
            Background = new SolidColorBrush(StatusColor()),
            VerticalAlignment = VerticalAlignment.Center,
        });
        var status = new TextBlock
        {
            Text = _status(),
            FontFamily = new FontFamily("Segoe UI Variable Text"),
            FontSize = 11,
            Foreground = TrayInkSubBrush,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxLines = 1,
            VerticalAlignment = VerticalAlignment.Center,
        };
        Grid.SetColumn(status, 1);
        statusGrid.Children.Add(status);
        text.Children.Add(statusGrid);
        Grid.SetColumn(text, 1);
        grid.Children.Add(text);

        var versionLabel = _version();
        if (!string.IsNullOrWhiteSpace(versionLabel))
        {
            var version = new TextBlock
            {
                Text = char.IsDigit(versionLabel[0]) || versionLabel.StartsWith('v') ? (versionLabel.StartsWith('v') ? versionLabel : "v" + versionLabel) : versionLabel,
                FontFamily = new FontFamily("Segoe UI Variable Text"),
                FontSize = 10.5,
                Foreground = TrayInkTertiaryBrush,
                VerticalAlignment = VerticalAlignment.Center,
                HorizontalAlignment = HorizontalAlignment.Right,
            };
            Grid.SetColumn(version, 2);
            grid.Children.Add(version);
        }
        return grid;
    }

    Color StatusColor() => _mode() switch
    {
        ServiceMode.Owned or ServiceMode.External => TraySuccessColor,
        ServiceMode.Down => TrayDangerColor,
        _ => TrayAccentColor,
    };

    static Border Divider() => new()
    {
        Height = 1,
        Background = TraySeparatorBrush,
        Margin = new Thickness(8, 4, 8, 4),
    };

    Button Row(string title, string? shortcut, Action action, bool accent = false, bool danger = false)
    {
        var baseBrush = accent
            ? new SolidColorBrush(Color.FromArgb(44, 107, 143, 255))
            : new SolidColorBrush(Color.FromArgb(0, 0, 0, 0));
        var hoverBrush = accent
            ? new SolidColorBrush(Color.FromArgb(82, 107, 143, 255))
            : TrayHoverBrush;
        var hover = new Border { CornerRadius = new CornerRadius(8), Background = baseBrush };
        var row = new Grid
        {
            Height = RowHeightDip,
            Padding = new Thickness(10, 0, 10, 0),
            ColumnSpacing = 10,
        };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var label = new TextBlock
        {
            Text = title,
            FontFamily = new FontFamily("Segoe UI Variable Text"),
            FontSize = 13.5,
            FontWeight = accent ? Microsoft.UI.Text.FontWeights.SemiBold : Microsoft.UI.Text.FontWeights.Normal,
            Foreground = danger ? TrayDangerBrush : accent ? TrayAccentBrush : TrayInkBrush,
            TextTrimming = TextTrimming.CharacterEllipsis,
            MaxLines = 1,
            VerticalAlignment = VerticalAlignment.Center,
        };
        row.Children.Add(label);
        if (!string.IsNullOrEmpty(shortcut))
        {
            var chip = ShortcutChip(shortcut);
            Grid.SetColumn(chip, 1);
            row.Children.Add(chip);
        }

        var host = new Grid();
        host.Children.Add(hover);
        host.Children.Add(row);
        var button = ControlPalette.CreateBareButton();
        button.Content = host;
        button.HorizontalAlignment = HorizontalAlignment.Stretch;
        button.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        button.VerticalContentAlignment = VerticalAlignment.Center;
        AutomationProperties.SetName(button, title);
        button.PointerEntered += (_, _) => hover.Background = hoverBrush;
        button.PointerExited += (_, _) => { if (button.FocusState == FocusState.Unfocused) hover.Background = baseBrush; };
        button.GotFocus += (_, _) => hover.Background = hoverBrush;
        button.LostFocus += (_, _) => { if (!button.IsPointerOver) hover.Background = baseBrush; };
        button.Click += (_, _) =>
        {
            Hide();
            try { action(); }
            catch (Exception ex) { CrashLog.Write("tray-menu-action", ex); }
        };
        _focusable.Add(button);
        return button;
    }

    static Border ShortcutChip(string text) => new()
    {
        Background = TrayKeyFillBrush,
        BorderBrush = TrayKeyBorderBrush,
        BorderThickness = new Thickness(1),
        CornerRadius = new CornerRadius(6),
        Padding = new Thickness(7, 2, 7, 2),
        VerticalAlignment = VerticalAlignment.Center,
        Child = new TextBlock
        {
            Text = text,
            FontFamily = new FontFamily("Segoe UI Variable Text"),
            FontSize = 10.5,
            Foreground = TrayInkSubBrush,
        },
    };
}
