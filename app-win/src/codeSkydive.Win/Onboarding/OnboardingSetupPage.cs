using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Imaging;
using codeSkydive.Design;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.Win.Onboarding;

/// <summary>
/// Onboarding page 3: Windows environment and microphone readiness. A brand hero gives the page a clear
/// centre while the right-hand card turns each check into a scannable, actionable row.
/// </summary>
internal static class OnboardingSetupPage
{
    public static UIElement Build(Action onContinue, Action onLater)
    {
        var cols = new Grid { Padding = new Thickness(44, 82, 44, 26), ColumnSpacing = 40 };
        cols.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(408) });
        cols.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(504) });

        // Left: brand hero with live readiness summary.
        var statusIcon = new FontIcon
        {
            Glyph = "\uE7BA", FontSize = 17, HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary)
        };
        var statusBadge = new Border
        {
            Width = 42, Height = 42, CornerRadius = new CornerRadius(21),
            Background = new SolidColorBrush(Color.FromArgb(54, 106, 132, 247)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(158, 146, 180, 255)),
            BorderThickness = new Thickness(2),
            HorizontalAlignment = HorizontalAlignment.Right,
            VerticalAlignment = VerticalAlignment.Bottom,
            Margin = new Thickness(18, 0, 18, 14),
            Child = statusIcon
        };

        var hero = new Grid { Width = 232, Height = 232, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        hero.Children.Add(new Microsoft.UI.Xaml.Shapes.Ellipse
        {
            Width = 226, Height = 226, Fill = new SolidColorBrush(Color.FromArgb(20, 106, 132, 247))
        });
        hero.Children.Add(new Microsoft.UI.Xaml.Shapes.Ellipse
        {
            Width = 184, Height = 184, Stroke = BrandTheme.RingGradient(new Point(0.08, 0.02), new Point(0.92, 0.98)),
            StrokeThickness = 4, Opacity = 0.96
        });
        hero.Children.Add(new Microsoft.UI.Xaml.Shapes.Ellipse
        {
            Width = 158, Height = 158, Fill = new SolidColorBrush(Color.FromArgb(18, 121, 180, 248)),
            Stroke = new SolidColorBrush(Color.FromArgb(36, 136, 174, 255)), StrokeThickness = 1
        });
        var iconPath = Path.Combine(AppContext.BaseDirectory, "Assets", "codeSkydive.png");
        if (File.Exists(iconPath))
            hero.Children.Add(new Image { Source = new BitmapImage(new Uri(iconPath)), Width = 108, Height = 108, Stretch = Stretch.Uniform });
        hero.Children.Add(statusBadge);

        var leftTitle = new TextBlock
        {
            Text = Loc.T("Onb_ReqTitle"), FontSize = 23, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary), HorizontalAlignment = HorizontalAlignment.Center,
            TextAlignment = TextAlignment.Center, TextWrapping = TextWrapping.Wrap
        };
        var leftNote = new TextBlock
        {
            Text = Loc.T("Onb_SetupLeftNote"), FontSize = 13, LineHeight = 21,
            Foreground = new SolidColorBrush(OnboardingChrome.TextSecondary), TextWrapping = TextWrapping.Wrap,
            TextAlignment = TextAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center, MaxWidth = 328
        };
        var bars = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 7, HorizontalAlignment = HorizontalAlignment.Center };
        var readinessBars = new Border[4];
        for (var i = 0; i < readinessBars.Length; i++)
        {
            readinessBars[i] = new Border
            {
                Width = 42, Height = 4, CornerRadius = new CornerRadius(2),
                Background = new SolidColorBrush(Color.FromArgb(38, 184, 211, 255))
            };
            bars.Children.Add(readinessBars[i]);
        }

        var leftText = new StackPanel { Spacing = 10, HorizontalAlignment = HorizontalAlignment.Center };
        leftText.Children.Add(leftTitle);
        leftText.Children.Add(leftNote);
        leftText.Children.Add(bars);

        var leftBody = new Grid { RowSpacing = 10 };
        leftBody.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        leftBody.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        leftBody.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var topRow = new Grid();
        topRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        topRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topRow.Children.Add(MakeStepBadge());
        var windowsTag = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center };
        windowsTag.Children.Add(new FontIcon { Glyph = "\uE770", FontSize = 12, Foreground = new SolidColorBrush(OnboardingChrome.TextMuted) });
        windowsTag.Children.Add(new TextBlock { Text = "Windows", FontSize = 11.5, CharacterSpacing = 70, Foreground = new SolidColorBrush(OnboardingChrome.TextMuted), VerticalAlignment = VerticalAlignment.Center });
        Grid.SetColumn(windowsTag, 1);
        topRow.Children.Add(windowsTag);
        leftBody.Children.Add(topRow);
        Grid.SetRow(hero, 1);
        leftBody.Children.Add(hero);
        Grid.SetRow(leftText, 2);
        leftBody.Children.Add(leftText);

        var leftCard = new Border
        {
            Height = 492,
            CornerRadius = new CornerRadius(26),
            Background = BrandTheme.HeroGradient(),
            BorderBrush = new SolidColorBrush(Color.FromArgb(58, 136, 174, 255)),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(24, 22, 24, 24),
            VerticalAlignment = VerticalAlignment.Center,
            Child = leftBody
        };
        cols.Children.Add(leftCard);

        // Right: title and the four live checks.
        var right = new Grid();
        right.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        right.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        right.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var head = new StackPanel { Spacing = 8 };
        head.Children.Add(new Border
        {
            Width = 30, Height = 3, CornerRadius = new CornerRadius(2), HorizontalAlignment = HorizontalAlignment.Left,
            Background = BrandTheme.RingGradient(new Point(0, 0.5), new Point(1, 0.5))
        });
        head.Children.Add(new TextBlock
        {
            Text = Loc.T("Onb_GiveHand"), FontSize = 34, LineHeight = 42, FontWeight = Microsoft.UI.Text.FontWeights.Bold,
            Foreground = OnboardingWindow.MakeHeadlineBrush(), TextWrapping = TextWrapping.Wrap
        });
        head.Children.Add(new TextBlock
        {
            Text = OverhaulStrings.T("Onb_ReqSubtitle"), FontSize = 14, LineHeight = 22,
            Foreground = new SolidColorBrush(OnboardingChrome.TextSecondary), TextWrapping = TextWrapping.Wrap
        });
        Grid.SetRow(head, 0);
        right.Children.Add(head);

        var rowsStack = new StackPanel();
        var card = new Border
        {
            Margin = new Thickness(0, 18, 0, 12),
            VerticalAlignment = VerticalAlignment.Top,
            Background = OnboardingChrome.CardBrush(),
            BorderBrush = new SolidColorBrush(OnboardingChrome.CardBorder),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(24),
            Child = rowsStack
        };
        Grid.SetRow(card, 1);
        right.Children.Add(card);

        var continueBtn = OnboardingWindow.MakePrimaryButton(Loc.T("Onb_Continue"), wide: true, onContinue);
        continueBtn.IsEnabled = false;
        continueBtn.Opacity = 0.45;
        var footer = new StackPanel { Spacing = 2 };
        footer.Children.Add(continueBtn);
        footer.Children.Add(OnboardingWindow.MakeSecondaryLink(Loc.T("Onb_SetUpLater"), onLater));
        Grid.SetRow(footer, 2);
        right.Children.Add(footer);

        void SetSummary(string glyph, string title, string note, bool ready)
        {
            statusIcon.Glyph = glyph;
            statusIcon.Foreground = new SolidColorBrush(ready ? WindowChrome.StatusGreen : OnboardingChrome.TextPrimary);
            statusBadge.Background = new SolidColorBrush(ready
                ? Color.FromArgb(38, 95, 216, 138) : Color.FromArgb(50, 106, 132, 247));
            statusBadge.BorderBrush = new SolidColorBrush(ready
                ? Color.FromArgb(132, 95, 216, 138) : Color.FromArgb(154, 146, 180, 255));
            leftTitle.Text = title;
            leftNote.Text = note;
        }

        async Task RefreshAsync()
        {
            rowsStack.Children.Clear();
            var r = await RequirementsChecker.CheckAsync();

            var micDetail = r.MicScripted
                ? Loc.T("Req_MicReady")
                : !r.MicPrivacyAllowed
                    ? Loc.T("Req_MicPrivacyOff")
                    : !r.MicDeviceFound
                        ? Loc.T("Req_MicNoDevice")
                        : Loc.T("Req_MicReady");
            var micActionLabel = !r.MicPrivacyAllowed ? Loc.T("Req_OpenMicSettings") : Loc.T("Requirements_Recheck");
            Action micAction = !r.MicPrivacyAllowed
                ? () => { RequirementsChecker.OpenMicrophoneSettings(); _ = RefreshAsync(); }
                : () => _ = RefreshAsync();

            OnboardingWindow.AddApprovalRow(rowsStack, "\uE720", Loc.T("Req_Microphone"), r.MicReady,
                micDetail, micActionLabel, micAction, divider: false);
            OnboardingWindow.AddApprovalRow(rowsStack, "\uE7F4", Loc.T("Req_Helper"), r.HelperFound,
                r.HelperFound ? (r.HelperAnswers ? Loc.T("Req_HelperAnswering") : r.HelperPath) : Loc.T("Req_HelperMissing"),
                Loc.T("Requirements_Recheck"), () => _ = RefreshAsync(), divider: true);
            OnboardingWindow.AddApprovalRow(rowsStack, "\uE7F8", Loc.T("Req_Session"), r.InteractiveSession,
                r.InteractiveSession ? Loc.Format("Req_SessionOk", r.SessionId) : Loc.T("Req_SessionFail"),
                Loc.T("Requirements_Recheck"), () => _ = RefreshAsync(), divider: true);
            var integrityDetail = r.IsElevatedIntegrity
                ? OverhaulStrings.T("Req_IntegrityHighNote")
                : string.Equals(r.IntegrityLevel, "medium", StringComparison.OrdinalIgnoreCase)
                    ? OverhaulStrings.T("Req_IntegrityMediumNote")
                    : OverhaulStrings.T("Req_IntegrityOtherNote");
            OnboardingWindow.AddApprovalRow(rowsStack, "\uE72E", OverhaulStrings.T("Req_IntegrityTitle"), r.NormalIntegrity,
                integrityDetail, Loc.T("Requirements_Recheck"), () => _ = RefreshAsync(), divider: true);

            bool[] ready = [r.MicReady, r.HelperFound, r.InteractiveSession, r.NormalIntegrity];
            for (var i = 0; i < readinessBars.Length; i++)
                readinessBars[i].Background = ready[i]
                    ? BrandTheme.RingGradient(new Point(0, 0.5), new Point(1, 0.5))
                    : new SolidColorBrush(Color.FromArgb(38, 184, 211, 255));

            if (r.VoiceReady)
                SetSummary("\uE73E", Loc.T("Onb_ReqTitle"), Loc.T("Onb_SetupAllReadyNote"), ready: true);
            else if (r.AllReady && !r.MicReady)
                SetSummary("\uE720", Loc.T("Onb_SetupMicNeededTitle"),
                    !r.MicPrivacyAllowed ? Loc.T("Req_MicPrivacyOff") : Loc.T("Req_MicNoDevice"), ready: false);
            else
                SetSummary("\uE7BA", Loc.T("Onb_SetupFixNeededTitle"), Loc.T("Onb_SetupFixNeededNote"), ready: false);

            continueBtn.IsEnabled = r.AllReady;
            continueBtn.Opacity = r.AllReady ? 1 : 0.45;
        }
        _ = RefreshAsync();

        Grid.SetColumn(right, 1);
        cols.Children.Add(right);
        return cols;
    }

    private static Border MakeStepBadge() => new()
    {
        CornerRadius = new CornerRadius(14), Padding = new Thickness(11, 5, 11, 5),
        Background = new SolidColorBrush(Color.FromArgb(30, 106, 132, 247)),
        BorderBrush = new SolidColorBrush(Color.FromArgb(64, 136, 174, 255)),
        BorderThickness = new Thickness(1), HorizontalAlignment = HorizontalAlignment.Left,
        Child = new TextBlock
        {
            Text = "03 / 05", FontSize = 11.5, CharacterSpacing = 50,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(Color.FromArgb(255, 216, 227, 252))
        }
    };
}
