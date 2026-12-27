using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using codeSkydive.Design;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.Win.Onboarding;

/// <summary>Drawn parts of the onboarding pages: feature glyphs, key chips, headers, rows and buttons.</summary>
public sealed partial class OnboardingWindow
{
    private static Grid FitToWindow(Grid page)
    {
        var box = new Viewbox { Stretch = Stretch.None, Child = page };
        var host = new Grid { RequestedTheme = ElementTheme.Dark, Background = page.Background, Children = { box } };
        host.SizeChanged += (_, e) =>
        {
            var fit = Math.Min(e.NewSize.Width / PageWidth, e.NewSize.Height / PageHeight);
            box.Stretch = fit < 0.98 ? Stretch.Uniform : Stretch.None;
        };
        return host;
    }

    private static FrameworkElement MakeFeatureGlyph(int kind)
    {
        var host = new Grid { Width = 40, Height = 28, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        if (kind == 0)
        {
            var bars = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 3, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            foreach (var h in new double[] { 7, 15, 22, 15, 7 })
                bars.Children.Add(new Border { Width = 3, Height = h, CornerRadius = new CornerRadius(1.5), Background = new SolidColorBrush(OnboardingChrome.Sky), VerticalAlignment = VerticalAlignment.Center });
            host.Children.Add(bars);
        }
        else if (kind == 1)
        {
            var back = new Border { Width = 20, Height = 15, CornerRadius = new CornerRadius(3), BorderBrush = new SolidColorBrush(Color.FromArgb(160, 190, 214, 255)), BorderThickness = new Thickness(1.6), HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 2, 4, 0) };
            var front = new Border { Width = 20, Height = 15, CornerRadius = new CornerRadius(3), Background = new SolidColorBrush(BrandTheme.InkSurface), BorderBrush = new SolidColorBrush(OnboardingChrome.TextPrimary), BorderThickness = new Thickness(1.6), HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(6, 0, 0, 2) };
            host.Children.Add(back);
            host.Children.Add(front);
        }
        else
        {
            host.Children.Add(new FontIcon { Glyph = "\uE8B0", FontSize = 22, Foreground = new SolidColorBrush(OnboardingChrome.Sky), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center });
        }
        return host;
    }

    internal static FrameworkElement MakeKeyChip(string combo)
    {
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, MinWidth = 104, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center };
        foreach (var raw in combo.Split('+', StringSplitOptions.RemoveEmptyEntries))
        {
            sp.Children.Add(new Border
            {
                Height = 24,
                MinWidth = 24,
                CornerRadius = new CornerRadius(7),
                Padding = new Thickness(7, 0, 7, 0),
                Background = new SolidColorBrush(Color.FromArgb(30, 190, 214, 255)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(46, 136, 174, 255)),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new TextBlock
                {
                    Text = raw,
                    FontSize = 12,
                    FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                    Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary),
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center
                }
            });
        }
        return sp;
    }

    /// <summary>The page headline: glass white, so the blue-lavender sweep stays the only colour.</summary>
    internal static Brush MakeHeadlineBrush() => new SolidColorBrush(OnboardingChrome.TextPrimary);

    internal static FrameworkElement MakeHeader(string title, string subtitle)
    {
        var row = new Grid { ColumnSpacing = 16 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.png");
        if (File.Exists(iconPath))
        {
            var icon = new Border
            {
                Width = 62, Height = 62, CornerRadius = new CornerRadius(18), Padding = new Thickness(5),
                Background = new SolidColorBrush(Color.FromArgb(30, 106, 132, 247)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(64, 136, 174, 255)),
                BorderThickness = new Thickness(1),
                VerticalAlignment = VerticalAlignment.Center,
                Child = new Image { Source = new BitmapImage(new Uri(iconPath)), Width = 52, Height = 52, Stretch = Stretch.Uniform }
            };
            row.Children.Add(icon);
        }

        var text = new StackPanel { Spacing = 5, VerticalAlignment = VerticalAlignment.Center };
        var rule = new Border { Width = 28, Height = 3, CornerRadius = new CornerRadius(2), HorizontalAlignment = HorizontalAlignment.Left, Background = BrandTheme.RingGradient(new Point(0, 0.5), new Point(1, 0.5)) };
        text.Children.Add(rule);
        text.Children.Add(new TextBlock { Text = title, FontSize = 34, LineHeight = 42, FontWeight = Microsoft.UI.Text.FontWeights.Bold, Foreground = MakeHeadlineBrush() });
        text.Children.Add(new TextBlock { Text = subtitle, FontSize = 14.5, LineHeight = 22, Foreground = new SolidColorBrush(OnboardingChrome.TextSecondary), TextWrapping = TextWrapping.Wrap });
        Grid.SetColumn(text, 1);
        row.Children.Add(text);
        return row;
    }

    internal static Border MakeTrialPill(string text) => new()
    {
        CornerRadius = new CornerRadius(16),
        Padding = new Thickness(12, 6, 12, 6),
        Background = new SolidColorBrush(Color.FromArgb(30, 106, 132, 247)),
        BorderBrush = new SolidColorBrush(Color.FromArgb(64, 146, 180, 255)),
        BorderThickness = new Thickness(1),
        HorizontalAlignment = HorizontalAlignment.Left,
        Child = new TextBlock
        {
            Text = text,
            FontSize = 13,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(Color.FromArgb(255, 216, 227, 252))
        }
    };

    internal static Button MakePrimaryButton(string text, bool wide, Action onClick)
    {
        var label = new TextBlock
        {
            Text = text, FontSize = 18, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(Colors.White), VerticalAlignment = VerticalAlignment.Center
        };
        var arrow = new Border
        {
            Width = 30, Height = 30, CornerRadius = new CornerRadius(15),
            Background = new SolidColorBrush(Color.FromArgb(42, 255, 255, 255)),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new FontIcon { Glyph = "\uE72A", FontSize = 14, Foreground = new SolidColorBrush(Colors.White), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
        };
        FrameworkElement content;
        if (wide)
        {
            var grid = new Grid { ColumnSpacing = 10, Padding = new Thickness(16, 0, 10, 0) };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(30) });
            Grid.SetColumn(label, 1);
            Grid.SetColumn(arrow, 2);
            grid.Children.Add(label);
            grid.Children.Add(arrow);
            content = grid;
        }
        else
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12, Padding = new Thickness(24, 0, 12, 0) };
            row.Children.Add(label);
            row.Children.Add(arrow);
            content = row;
        }

        var face = new Border
        {
            Height = 54,
            CornerRadius = new CornerRadius(27),
            Background = BrandTheme.PrimaryButtonGradient(new Point(0, 0.5), new Point(1, 0.5)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(64, 255, 255, 255)),
            BorderThickness = new Thickness(1),
            Child = content
        };
        var btn = MakeAccessibleButton(face, text, onClick);
        btn.HorizontalAlignment = wide ? HorizontalAlignment.Stretch : HorizontalAlignment.Right;
        btn.IsTabStop = true;
        btn.PointerEntered += (_, _) => { if (btn.IsEnabled) btn.Opacity = 0.9; };
        btn.PointerExited += (_, _) => btn.Opacity = btn.IsEnabled ? 1 : 0.45;
        return btn;
    }

    internal static Button MakeActionPill(string text, Action onClick, bool accent = true)
    {
        var face = new Border
        {
            Height = 32,
            CornerRadius = new CornerRadius(16),
            Padding = new Thickness(13, 0, 13, 0),
            Background = accent
                ? BrandTheme.PrimaryButtonGradient(new Point(0, 0.5), new Point(1, 0.5))
                : new SolidColorBrush(Color.FromArgb(30, 190, 214, 255)),
            BorderBrush = accent
                ? new SolidColorBrush(Color.FromArgb(48, 255, 255, 255))
                : new SolidColorBrush(Color.FromArgb(46, 136, 174, 255)),
            BorderThickness = new Thickness(1),
            VerticalAlignment = VerticalAlignment.Center,
            Child = new TextBlock
            {
                Text = text,
                FontSize = 12,
                FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
                Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary),
                VerticalAlignment = VerticalAlignment.Center
            }
        };
        return MakeAccessibleButton(face, text, onClick);
    }

    internal static Button MakeSecondaryLink(string text, Action onClick)
    {
        var label = new TextBlock
        {
            Text = text,
            FontSize = 14,
            FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = new SolidColorBrush(OnboardingChrome.TextSecondary),
            HorizontalAlignment = HorizontalAlignment.Center,
            Margin = new Thickness(0, 8, 0, 4)
        };
        var btn = MakeAccessibleButton(label, text, onClick);
        btn.PointerEntered += (_, _) => label.Foreground = new SolidColorBrush(OnboardingChrome.Sky);
        btn.PointerExited += (_, _) => label.Foreground = new SolidColorBrush(OnboardingChrome.TextSecondary);
        return btn;
    }

    internal static Button MakeAccessibleButton(FrameworkElement face, string name, Action onClick)
    {
        var btn = ControlPalette.CreateBareButton();
        btn.Content = face;
        btn.HorizontalAlignment = face.HorizontalAlignment;
        btn.VerticalAlignment = face.VerticalAlignment;
        btn.Margin = face.Margin;
        face.Margin = new Thickness(0);
        AutomationProperties.SetName(btn, name);
        btn.Click += (_, _) => onClick();
        return btn;
    }

    internal static void AddApprovalRow(
        StackPanel host, string glyph, string title, bool ok, string detail,
        string actionLabel, Action action, bool divider, string? okLabel = null)
    {
        if (divider)
            host.Children.Add(new Border { Height = 1, Margin = new Thickness(18, 0, 18, 0), Background = new SolidColorBrush(OnboardingChrome.Divider) });
        var grid = new Grid { ColumnSpacing = 14, Padding = new Thickness(18, 14, 18, 14) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var tile = new Border
        {
            Width = 40, Height = 40, CornerRadius = new CornerRadius(12),
            Background = OnboardingChrome.TileBrush(active: !ok),
            BorderBrush = new SolidColorBrush(ok ? Color.FromArgb(42, 184, 211, 255) : Color.FromArgb(70, 106, 132, 247)),
            BorderThickness = new Thickness(1),
            Child = new FontIcon { Glyph = glyph, FontSize = 17, Foreground = new SolidColorBrush(ok ? OnboardingChrome.Sky : BrandTheme.Periwinkle), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
        };
        grid.Children.Add(tile);

        var text = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        text.Children.Add(new TextBlock { Text = title, FontSize = 14.5, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) });
        text.Children.Add(new TextBlock { Text = detail, FontSize = 11.5, Foreground = new SolidColorBrush(OnboardingChrome.TextSecondary), TextWrapping = TextWrapping.Wrap });
        Grid.SetColumn(text, 1);
        grid.Children.Add(text);

        FrameworkElement statusEl;
        if (ok)
        {
            var granted = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, VerticalAlignment = VerticalAlignment.Center };
            granted.Children.Add(new FontIcon { Glyph = "\uE73E", FontSize = 12, Foreground = new SolidColorBrush(WindowChrome.StatusGreen) });
            granted.Children.Add(new TextBlock { Text = okLabel ?? Loc.T("Status_Ready"), FontSize = 12.5, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(WindowChrome.StatusGreen) });
            statusEl = new Border
            {
                CornerRadius = new CornerRadius(14), Padding = new Thickness(10, 5, 11, 5),
                Background = new SolidColorBrush(Color.FromArgb(22, 95, 216, 138)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(44, 95, 216, 138)),
                BorderThickness = new Thickness(1), Child = granted
            };
        }
        else
        {
            statusEl = MakeActionPill(actionLabel, action);
        }
        Grid.SetColumn(statusEl, 2);
        grid.Children.Add(statusEl);
        host.Children.Add(grid);
    }

}
