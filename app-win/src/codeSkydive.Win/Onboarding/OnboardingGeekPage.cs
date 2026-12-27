using System.Diagnostics;
using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.Win.Onboarding;

/// <summary>
/// Onboarding page 3 for the Geek edition: says plainly that this edition runs on a model the user deploys and
/// connects (a local model or a relay), what that needs, where to set it up (Settings › Model) and the guide
/// (docs/models.md). Back (top left) returns to the edition choice. Same copy as macOS OnboardingGeek.swift.
/// </summary>
internal static class OnboardingGeekPage
{
    private const string GuideUrl = "";

    public static UIElement Build(Action onContinue, Action? onOpenModel)
    {
        var cols = new Grid { Padding = new Thickness(44, 84, 44, 28), ColumnSpacing = 40 };
        cols.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(408) });
        cols.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(504) });
        cols.Children.Add(BuildNeedsCard());

        var right = new Grid();
        right.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        right.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        right.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        right.Children.Add(OnboardingWindow.MakeHeader(Loc.T("Onb_GeekTitle"), Loc.T("Onb_GeekSubtitle")));

        var steps = new StackPanel { Spacing = 14 };
        steps.Children.Add(MakeStep(1, Loc.T("Onb_GeekStep1Title"), Loc.T("Onb_GeekStep1Body")));
        steps.Children.Add(MakeStep(2, Loc.T("Onb_GeekStep2Title"), Loc.T("Onb_GeekStep2Body")));
        steps.Children.Add(MakeStep(3, Loc.T("Onb_GeekStep3Title"), Loc.T("Onb_GeekStep3Body")));
        var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, Margin = new Thickness(0, 2, 0, 0) };
        if (onOpenModel is not null) actions.Children.Add(OnboardingWindow.MakeActionPill(Loc.T("Onb_GeekOpenModel"), onOpenModel));
        actions.Children.Add(OnboardingWindow.MakeActionPill(Loc.T("Onb_GeekGuide"), OpenGuide, accent: false));
        steps.Children.Add(actions);
        var card = new Border
        {
            Margin = new Thickness(0, 18, 0, 14), VerticalAlignment = VerticalAlignment.Top,
            Background = OnboardingChrome.CardBrush(),
            BorderBrush = new SolidColorBrush(OnboardingChrome.CardBorder), BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(24), Padding = new Thickness(22, 18, 22, 20), Child = steps
        };
        Grid.SetRow(card, 1);
        right.Children.Add(card);

        var next = OnboardingWindow.MakePrimaryButton(Loc.T("Onb_Continue"), wide: true, onContinue);
        Grid.SetRow(next, 2);
        right.Children.Add(next);
        Grid.SetColumn(right, 1);
        cols.Children.Add(right);
        return cols;
    }

    private static Border BuildNeedsCard()
    {
        var items = new StackPanel { Spacing = 16, VerticalAlignment = VerticalAlignment.Center };
        var title = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        title.Children.Add(new TextBlock { Text = Loc.T("Onb_GeekNeedsTitle"), FontSize = 23, FontWeight = Microsoft.UI.Text.FontWeights.Bold, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) });
        title.Children.Add(MakeTag(Loc.T("Edition_Geek")));
        items.Children.Add(title);
        items.Children.Add(MakeBenefitRow("\uE7B3", Loc.T("Onb_GeekNeedModelTitle"), Loc.T("Onb_GeekNeedModelBody")));
        items.Children.Add(MakeBenefitRow("\uE8D7", Loc.T("Onb_GeekNeedKeyTitle"), Loc.T("Onb_GeekNeedKeyBody")));
        items.Children.Add(MakeBenefitRow("\uE90F", Loc.T("Onb_GeekNeedDeployTitle"), Loc.T("Onb_GeekNeedDeployBody")));
        return new Border
        {
            Width = 408, Height = 492, CornerRadius = new CornerRadius(26),
            Background = BrandTheme.HeroGradient(),
            BorderBrush = new SolidColorBrush(Color.FromArgb(56, 136, 174, 255)), BorderThickness = new Thickness(1),
            Padding = new Thickness(28, 26, 28, 26), VerticalAlignment = VerticalAlignment.Center, Child = items
        };
    }

    private static Grid MakeStep(int number, string title, string body)
    {
        var g = new Grid { ColumnSpacing = 12 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.Children.Add(new Border
        {
            Width = 22, Height = 22, CornerRadius = new CornerRadius(11), VerticalAlignment = VerticalAlignment.Top,
            Background = BrandTheme.PrimaryButtonGradient(new Windows.Foundation.Point(0, 0.5), new Windows.Foundation.Point(1, 0.5)),
            Child = new TextBlock { Text = number.ToString(), FontSize = 12, FontWeight = Microsoft.UI.Text.FontWeights.Bold, Foreground = new SolidColorBrush(Colors.White), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center }
        });
        var text = new StackPanel { Spacing = 2 };
        text.Children.Add(new TextBlock { Text = title, FontSize = 14.5, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) });
        text.Children.Add(new TextBlock { Text = body, FontSize = 12, Foreground = new SolidColorBrush(OnboardingWindow.Secondary), TextWrapping = TextWrapping.Wrap });
        Grid.SetColumn(text, 1);
        g.Children.Add(text);
        return g;
    }

    private static Border MakeTag(string text) => new()
    {
        Height = 20, CornerRadius = new CornerRadius(10), Padding = new Thickness(8, 0, 8, 0),
        Background = new SolidColorBrush(Color.FromArgb(30, 106, 132, 247)),
        BorderBrush = new SolidColorBrush(Color.FromArgb(64, 136, 174, 255)), BorderThickness = new Thickness(1),
        VerticalAlignment = VerticalAlignment.Center,
        Child = new TextBlock { Text = text, FontSize = 11, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(Color.FromArgb(255, 216, 227, 252)), VerticalAlignment = VerticalAlignment.Center }
    };

    private static Grid MakeBenefitRow(string glyph, string title, string body)
    {
        var g = new Grid { ColumnSpacing = 14 };
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        g.Children.Add(new Border
        {
            Width = 42, Height = 42, CornerRadius = new CornerRadius(12),
            Background = OnboardingChrome.TileBrush(),
            BorderBrush = new SolidColorBrush(Color.FromArgb(42, 184, 211, 255)),
            BorderThickness = new Thickness(1),
            VerticalAlignment = VerticalAlignment.Top,
            Child = new FontIcon { Glyph = glyph, FontSize = 18, Foreground = new SolidColorBrush(OnboardingChrome.Sky) }
        });
        var text = new StackPanel { Spacing = 3 };
        text.Children.Add(new TextBlock { Text = title, FontSize = 15, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) });
        text.Children.Add(new TextBlock { Text = body, FontSize = 12, Foreground = new SolidColorBrush(OnboardingWindow.Secondary), TextWrapping = TextWrapping.Wrap });
        Grid.SetColumn(text, 1);
        g.Children.Add(text);
        return g;
    }

    private static void OpenGuide()
    {
        try { Process.Start(new ProcessStartInfo(GuideUrl) { UseShellExecute = true }); } catch { }
    }
}
