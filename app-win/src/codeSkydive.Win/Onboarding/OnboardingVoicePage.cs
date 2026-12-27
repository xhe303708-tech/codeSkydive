using Microsoft.UI;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.CommandBar;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.Win.Onboarding;

/// <summary>
/// Onboarding page 4 (index 3): Interactive first voice task.
/// Teaches the voice key and mic button, offers 3 reliable Windows demo prompts, stops a silent take
/// after 12 s, and provides clear fallbacks.
/// </summary>
internal sealed partial class OnboardingVoicePage : IDisposable
{
    private readonly DispatcherQueue _dispatcher;
    private readonly Action _onContinue;
    private readonly Action _onSkip;
    private readonly VoiceInput _voice;
    private readonly AgentClient _client;
    private readonly CancellationTokenSource _sseCts = new();
    private readonly DispatcherQueueTimer _idleGuard;

    private readonly LevelMeter _meter = new() { Visibility = Visibility.Collapsed };
    private readonly TextBlock _statusTitle;
    private readonly TextBlock _statusDetail;
    private readonly StackPanel _fallbackActions = new() { Orientation = Orientation.Horizontal, Spacing = 8 };
    private readonly Button _micBtn;
    private readonly Grid _typeRow;
    private readonly TextBox _typeBox;
    private readonly TextBlock _micBtnLabel;
    private readonly FontIcon _micBtnIcon;
    private readonly Button _nextBtn;

    private bool _listening;
    private bool _succeeded;
    private bool _disposed;
    private bool _hasSpeech;
    private string? _activeRunId;
    private readonly double[] _levels = [0.12, 0.12, 0.12, 0.12, 0.12];

    public UIElement Element { get; }

    public OnboardingVoicePage(
        DispatcherQueue dispatcher,
        Action onContinue,
        Action onSkip)
    {
        _dispatcher = dispatcher;
        _onContinue = onContinue;
        _onSkip = onSkip;
        var baseUrl = $"http://127.0.0.1:{AppPrefs.Shared.ServicePort}";
        _voice = new VoiceInput(dispatcher);
        _client = new AgentClient(baseUrl);

        // 12-second idle guard so a silent take does not run on in onboarding.
        _idleGuard = dispatcher.CreateTimer();
        _idleGuard.Interval = TimeSpan.FromSeconds(12);
        _idleGuard.IsRepeating = false;
        _idleGuard.Tick += (_, _) =>
        {
            if (!_listening || _hasSpeech) return;
            StopListening();
            SetStatus(Loc.T("Onb_VoiceIdleStopped"), Loc.T("Onb_VoiceIdleStoppedHint"), OnboardingWindow.Accent);
        };

        var grid = new Grid { Padding = new Thickness(44, 82, 44, 28), RowSpacing = 16 };
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        grid.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        grid.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

        var voiceKeyLabel = ActiveHotkeys.VoiceKeyLabel(AppPrefs.Shared.VoiceKey);
        grid.Children.Add(OnboardingWindow.MakeHeader(
            Loc.T("Onb_VoiceTitle"),
            Loc.Format("Onb_VoiceSubtitle", voiceKeyLabel)));

        var mid = new Grid { ColumnSpacing = 32, VerticalAlignment = VerticalAlignment.Center };
        mid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(396) });
        mid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var leftStack = new StackPanel { Spacing = 10, VerticalAlignment = VerticalAlignment.Center };
        leftStack.Children.Add(new TextBlock
        {
            Text = Loc.T("Onb_VoiceTryPrompts"),
            FontSize = 13,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary)
        });
        leftStack.Children.Add(MakePromptCard(Loc.T("Onb_Prompt1"), Loc.T("Onb_Prompt1Sub")));
        leftStack.Children.Add(MakePromptCard(Loc.T("Onb_Prompt2"), Loc.T("Onb_Prompt2Sub")));
        leftStack.Children.Add(MakePromptCard(Loc.T("Onb_Prompt3"), Loc.T("Onb_Prompt3Sub")));
        Grid.SetColumn(leftStack, 0);
        mid.Children.Add(leftStack);

        var topRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10 };
        topRow.Children.Add(OnboardingWindow.MakeTrialPill(Loc.T("VoiceMenu_Windows")));
        topRow.Children.Add(OnboardingWindow.MakeKeyChip(voiceKeyLabel));

        _micBtnIcon = new FontIcon { Glyph = "\uE720", FontSize = 20, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) };
        _micBtnLabel = new TextBlock { Text = Loc.T("Onb_VoiceStartBtn"), FontSize = 16, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary) };
        var micFace = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, HorizontalAlignment = HorizontalAlignment.Center };
        micFace.Children.Add(_micBtnIcon);
        micFace.Children.Add(_micBtnLabel);

        _micBtn = new Button
        {
            Content = micFace,
            Height = 52,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            CornerRadius = new CornerRadius(26),
            Background = new SolidColorBrush(Color.FromArgb(34, 106, 132, 247)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(72, 146, 180, 255)),
            BorderThickness = new Thickness(1),
            UseSystemFocusVisuals = false,
            IsTabStop = false
        };
        AutomationProperties.SetName(_micBtn, Loc.T("Onb_VoiceStartBtn"));
        _micBtn.Click += (_, _) => ToggleMic();

        _typeBox = new TextBox
        {
            PlaceholderText = Loc.T("Onb_VoiceTypePlaceholder"),
            FontSize = 14,
            VerticalAlignment = VerticalAlignment.Center,
            UseSystemFocusVisuals = false
        };
        _typeBox.KeyDown += (_, e) => { if (e.Key == Windows.System.VirtualKey.Enter) SubmitTypedTask(); };
        var sendTypedBtn = OnboardingWindow.MakeActionPill(Loc.T("Account_Send"), SubmitTypedTask);
        _typeRow = new Grid { ColumnSpacing = 8, Visibility = Visibility.Collapsed };
        _typeRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        _typeRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        _typeRow.Children.Add(_typeBox);
        Grid.SetColumn(sendTypedBtn, 1);
        _typeRow.Children.Add(sendTypedBtn);

        _statusTitle = new TextBlock
        {
            Text = Loc.T("Onb_VoiceReadyTitle"),
            FontSize = 15,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary),
            TextWrapping = TextWrapping.Wrap
        };
        _statusDetail = new TextBlock
        {
            Text = Loc.T("Onb_VoiceReadyDetail"),
            FontSize = 12,
            Foreground = new SolidColorBrush(OnboardingWindow.Secondary),
            TextWrapping = TextWrapping.Wrap
        };

        var rightCardBody = new StackPanel { Spacing = 14 };
        rightCardBody.Children.Add(topRow);
        rightCardBody.Children.Add(_micBtn);
        rightCardBody.Children.Add(_typeRow);
        rightCardBody.Children.Add(_meter);
        rightCardBody.Children.Add(_statusTitle);
        rightCardBody.Children.Add(_statusDetail);
        rightCardBody.Children.Add(_fallbackActions);

        var rightCard = new Border
        {
            CornerRadius = new CornerRadius(24),
            Background = OnboardingChrome.CardBrush(),
            BorderBrush = new SolidColorBrush(OnboardingChrome.CardBorder),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(24),
            VerticalAlignment = VerticalAlignment.Center,
            Child = rightCardBody
        };
        Grid.SetColumn(rightCard, 1);
        mid.Children.Add(rightCard);

        Grid.SetRow(mid, 1);
        grid.Children.Add(mid);

        var footer = new Grid();
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        footer.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var skipLink = OnboardingWindow.MakeSecondaryLink(Loc.T("Onb_VoiceSkip"), _onSkip);
        skipLink.HorizontalAlignment = HorizontalAlignment.Left;
        skipLink.VerticalAlignment = VerticalAlignment.Center;
        footer.Children.Add(skipLink);

        _nextBtn = OnboardingWindow.MakePrimaryButton(Loc.T("Onb_Next"), wide: false, _onContinue);
        Grid.SetColumn(_nextBtn, 1);
        footer.Children.Add(_nextBtn);
        Grid.SetRow(footer, 2);
        grid.Children.Add(footer);

        Element = grid;
        _ = CheckMicModeAsync();
        _ = FollowEventsAsync(_sseCts.Token);
    }

    private Border MakePromptCard(string prompt, string subtitle)
    {
        var row = new Grid { ColumnSpacing = 10 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var text = new StackPanel { Spacing = 2 };
        text.Children.Add(new TextBlock { Text = $"“{prompt}”", FontSize = 14, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(OnboardingChrome.TextPrimary), TextWrapping = TextWrapping.Wrap });
        text.Children.Add(new TextBlock { Text = subtitle, FontSize = 11, Foreground = new SolidColorBrush(OnboardingWindow.Secondary) });
        row.Children.Add(text);

        var runBtn = OnboardingWindow.MakeActionPill(Loc.T("Onb_VoiceTryText"), () => _ = RunPromptAsync(prompt), accent: false);
        Grid.SetColumn(runBtn, 1);
        row.Children.Add(runBtn);

        return new Border
        {
            CornerRadius = new CornerRadius(16),
            Background = new SolidColorBrush(Color.FromArgb(18, 184, 211, 255)),
            BorderBrush = new SolidColorBrush(Color.FromArgb(38, 136, 174, 255)),
            BorderThickness = new Thickness(1),
            Padding = new Thickness(14, 10, 12, 10),
            Child = row
        };
    }

    public void Dispose()
    {
        _disposed = true;
        _idleGuard.Stop();
        _voice.Dispose();
        _sseCts.Cancel();
        _sseCts.Dispose();
    }
}
