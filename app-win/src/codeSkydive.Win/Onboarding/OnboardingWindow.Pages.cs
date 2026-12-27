using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.Win.Onboarding;

/// <summary>
/// Onboarding pages that live in their own classes. The Geek edition is the only edition: connect a
/// model the user deploys and runs themselves, with no account or sign-in.
/// </summary>
public sealed partial class OnboardingWindow
{
    private UIElement BuildGeekPage() =>
        OnboardingGeekPage.Build(onContinue: () => GoToPage(PageSetup), onOpenModel: _onOpenModel);

    private UIElement BuildSetupPage() =>
        OnboardingSetupPage.Build(onContinue: () => GoToPage(PageVoice), onLater: () => GoToPage(PageVoice));

    private UIElement BuildVoicePage()
    {
        _voicePage = new OnboardingVoicePage(
            DispatcherQueue,
            onContinue: () => GoToPage(PageShortcuts),
            onSkip: () => GoToPage(PageShortcuts));
        return _voicePage.Element;
    }

    /// <summary>"‹ Back" at the top left, under the caption: one page back.</summary>
    private static Button MakeBackButton(Action onClick)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
        row.Children.Add(new FontIcon { Glyph = "\uE76B", FontSize = 11, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary), VerticalAlignment = VerticalAlignment.Center });
        row.Children.Add(new TextBlock { Text = Loc.T("Onb_Back"), FontSize = 13, FontWeight = Microsoft.UI.Text.FontWeights.Medium, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) });
        var face = new Border
        {
            Height = 30,
            CornerRadius = new CornerRadius(15),
            Padding = new Thickness(11, 0, 13, 0),
            Background = new SolidColorBrush(Color.FromArgb(26, 158, 188, 255)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(58, 136, 174, 255)),
            BorderThickness = new Thickness(1),
            HorizontalAlignment = HorizontalAlignment.Left,
            VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(42, 34, 0, 0),
            Child = row
        };
        var btn = MakeAccessibleButton(face, Loc.T("Onb_Back"), onClick);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetAutomationId(btn, "onboarding-back");
        return btn;
    }
}
