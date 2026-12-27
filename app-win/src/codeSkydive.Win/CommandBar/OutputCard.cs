using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.Foundation;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>Light-glass answer float: hugs collapsed text, expands to a transcript, and folds by clicking the
/// header/card or chevron; the close button dismisses it.</summary>
public sealed partial class OutputCard : Grid
{
    public const double MaxCardWidth = 420;
    const double MinCardWidth = 260;
    const double Gap = 8;

    readonly Border cardHost;
    readonly Grid iconHost;
    readonly TextBlock headerText;
    readonly FontIcon chevron;
    readonly ScrollViewer transcriptScroll;
    readonly StackPanel transcriptList;
    readonly Button closeBtn;
    readonly Button chevronBtn;
    readonly Border closeBg;
    readonly Button actionBtn;
    readonly TextBlock actionLabel;
    readonly Action? onSignIn;
    readonly Action? onSetup;
    bool offeringSetup;
    string? offeringBrowser;
    HudModel? shownModel;
    readonly Action onToggleExpand;
    readonly Action onDismiss;
    readonly Action? onDragStarted;
    readonly Action? onRequestFocus;
    Point? dragOrigin;
    Point? tapOrigin;
    bool dragged;
    string lastTranscriptKey = "";
    HudPhase shownPhase = (HudPhase)(-1);
    bool wasOpen;

    public OutputCard(Action onToggleExpand, Action onDismiss, Action? onDragStarted = null, Action? onRequestFocus = null,
        Action? onSignIn = null, Action? onSetup = null)
    {
        this.onToggleExpand = onToggleExpand;
        this.onDismiss = onDismiss;
        this.onDragStarted = onDragStarted;
        this.onRequestFocus = onRequestFocus;
        this.onSignIn = onSignIn;
        this.onSetup = onSetup;

        MaxWidth = MaxCardWidth;
        HorizontalAlignment = HorizontalAlignment.Left;
        VerticalAlignment = VerticalAlignment.Top;
        RequestedTheme = ElementTheme.Light;

        iconHost = new Grid { Width = 20, Height = 20, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 3, 0, 0) };
        headerText = new TextBlock
        {
            FontFamily = HudLightGlass.TextFont,
            FontSize = 13.5,
            FontWeight = Microsoft.UI.Text.FontWeights.Medium,
            Foreground = HudLightGlass.Ink,
            LineHeight = 21,
            VerticalAlignment = VerticalAlignment.Top,
        };

        var headerRow = new Grid { ColumnSpacing = 10, Padding = new Thickness(14, 11, 10, 11), MinHeight = 42 };
        headerRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        headerRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        headerRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(iconHost, 0); Grid.SetColumn(headerText, 1);
        headerRow.Children.Add(iconHost);

        var textBtn = ControlPalette.CreateBareButton();
        textBtn.HorizontalAlignment = HorizontalAlignment.Stretch;
        textBtn.HorizontalContentAlignment = HorizontalAlignment.Stretch;
        textBtn.VerticalContentAlignment = VerticalAlignment.Top;
        textBtn.Content = headerText;
        textBtn.Click += (_, _) => { if (!dragged) this.onToggleExpand(); dragged = false; };
        Grid.SetColumn(textBtn, 1);
        headerRow.Children.Add(textBtn);

        var tools = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 2, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, -1, 0, 0) };
        chevron = new FontIcon { Glyph = "\uE70D", FontSize = 12, Foreground = HudLightGlass.InkSub };
        chevronBtn = ControlPalette.CreateBareButton();
        chevronBtn.Content = new Border { Width = 26, Height = 26, CornerRadius = new CornerRadius(13), Child = Centered(chevron) };
        HoverTip.Attach(chevronBtn, Loc.T("Bar_Output"));
        chevronBtn.Click += (_, _) => this.onToggleExpand();

        closeBg = new Border { Width = 26, Height = 26, CornerRadius = new CornerRadius(13), Background = HudLightGlass.Clear };
        closeBg.Child = Centered(OutputGlyphs.Close());
        closeBtn = ControlPalette.CreateBareButton();
        closeBtn.Content = closeBg;
        closeBtn.PointerEntered += (_, _) => closeBg.Background = HudLightGlass.HoverFill;
        closeBtn.PointerExited += (_, _) => closeBg.Background = HudLightGlass.Clear;
        closeBtn.Click += (_, _) => this.onDismiss();
        tools.Children.Add(chevronBtn); tools.Children.Add(closeBtn);
        Grid.SetColumn(tools, 2);
        headerRow.Children.Add(tools);

        transcriptList = new StackPanel { Spacing = 6, Padding = new Thickness(14, 0, 14, 12) };
        transcriptList.AddHandler(PointerPressedEvent, new PointerEventHandler((_, _) => this.onRequestFocus?.Invoke()), true);
        transcriptScroll = new ScrollViewer
        {
            MaxHeight = 210,
            Visibility = Visibility.Collapsed,
            Content = transcriptList,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
        };
        AutoHideScrollBar.Attach(transcriptScroll);

        (actionBtn, actionLabel) = MakeActionButton(() =>
        {
            if (offeringBrowser is { } browser) shownModel?.TurnOnBrowser?.Invoke(browser);
            else if (offeringSetup) this.onSetup?.Invoke();
            else this.onSignIn?.Invoke();
        });
        actionBtn.Margin = new Thickness(14, 0, 14, 12);
        actionBtn.HorizontalAlignment = HorizontalAlignment.Left;

        var bodyStack = new StackPanel { Spacing = 0, HorizontalAlignment = HorizontalAlignment.Stretch };
        InitPrompt(bodyStack);
        bodyStack.Children.Add(headerRow);
        bodyStack.Children.Add(actionBtn);
        bodyStack.Children.Add(transcriptScroll);

        cardHost = new Border
        {
            MinWidth = MinCardWidth,
            MaxWidth = MaxCardWidth,
            HorizontalAlignment = HorizontalAlignment.Left,
            CornerRadius = new CornerRadius(20),
        };
        HudLightGlass.DressCard(cardHost, 20);
        cardHost.Child = bodyStack;
        cardHost.AddHandler(PointerPressedEvent, new PointerEventHandler(OnCardPointerPressed), true);
        cardHost.AddHandler(PointerMovedEvent, new PointerEventHandler(OnCardPointerMoved), true);
        cardHost.AddHandler(PointerReleasedEvent, new PointerEventHandler((_, _) => OnCardPointerReleased()), true);
        Children.Add(cardHost);
    }

    static UIElement Centered(UIElement child)
    {
        var host = new Grid();
        child.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
        child.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
        child.IsHitTestVisible = false;
        host.Children.Add(child);
        return host;
    }

    void OnCardPointerPressed(object sender, PointerRoutedEventArgs e)
    {
        tapOrigin = null;
        if (!e.GetCurrentPoint(cardHost).Properties.IsLeftButtonPressed) return;
        if (StartsOnInteractive(e.OriginalSource as DependencyObject)) return;
        var p = e.GetCurrentPoint(cardHost).Position;
        // Never start a window drag over the transcript scroll area (the user may be selecting text).
        var tr = transcriptScroll.TransformToVisual(cardHost).TransformBounds(new Rect(0, 0, transcriptScroll.ActualWidth, transcriptScroll.ActualHeight));
        if (transcriptScroll.Visibility == Visibility.Visible && tr.Contains(p))
        {
            // Tapping text selects it; tapping the empty transcript area folds the card.
            if (!OverText(e.OriginalSource as DependencyObject)) tapOrigin = p;
            return;
        }
        dragOrigin = p;
        dragged = false;
        tapOrigin = p;
    }

    void OnCardPointerMoved(object sender, PointerRoutedEventArgs e)
    {
        if (tapOrigin is { } tap)
        {
            var at = e.GetCurrentPoint(cardHost).Position;
            if (Math.Abs(at.X - tap.X) >= 6 || Math.Abs(at.Y - tap.Y) >= 6) tapOrigin = null;
        }
        if (dragOrigin is not { } start || onDragStarted is null) return;
        if (!e.GetCurrentPoint(cardHost).Properties.IsLeftButtonPressed) { dragOrigin = null; return; }
        var cur = e.GetCurrentPoint(cardHost).Position;
        if (Math.Abs(cur.X - start.X) < 6 && Math.Abs(cur.Y - start.Y) < 6) return;
        dragOrigin = null;
        tapOrigin = null;
        dragged = true;
        onDragStarted();
    }

    void OnCardPointerReleased()
    {
        var tap = tapOrigin;
        tapOrigin = null;
        dragOrigin = null;
        if (dragged) { dragged = false; return; }
        if (tap is not null) this.onToggleExpand();
    }

    public void Update(HudModel model)
    {
        // The vector icon only depends on the phase: swapping it on every activity tick rebuilt XAML children for nothing.
        if (shownPhase != model.Phase)
        {
            shownPhase = model.Phase;
            iconHost.Children.Clear();
            iconHost.Children.Add(OutputGlyphs.ForPhase(model.Phase));
        }

        UpdatePrompt(model);
        var open = model.OutputOpen;
        var closable = model.Phase is not (HudPhase.Running or HudPhase.Idle);

        var answer = model.Activity;
        headerText.Text = open ? Loc.T("Bar_Output") : (string.IsNullOrWhiteSpace(answer) ? Loc.T("Bar_Stopped") : answer);
        headerText.TextWrapping = open ? TextWrapping.NoWrap : TextWrapping.Wrap;
        headerText.TextTrimming = TextTrimming.CharacterEllipsis;
        headerText.MaxLines = open ? 1 : 4;
        chevron.Glyph = open ? "\uE70E" : "\uE70D";
        chevron.Visibility = Visibility.Visible; // always leave a visible click-to-fold control
        closeBtn.Visibility = closable ? Visibility.Visible : Visibility.Collapsed;

        var voiceFix = model.VoiceFix != SpeechTrouble.None;
        offeringSetup = (model.OffersSetup || voiceFix) && !model.OffersSignIn;
        offeringBrowser = model.OffersBrowser;
        shownModel = model;
        var browserName = offeringBrowser is { } bid ? BrowserControl.Names.GetValueOrDefault(bid, bid) : null;
        actionLabel.Text = browserName is not null ? Loc.Format("Browsers_BarTurnOn", browserName)
            : voiceFix ? SpeechTroubles.FixLabel(model.VoiceFix) : Loc.T(offeringSetup ? "Bar_CheckSetup" : "Bar_SignIn");
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(actionBtn, actionLabel.Text);
        actionBtn.Visibility = (model.OffersSignIn || offeringSetup || browserName is not null) && !open ? Visibility.Visible : Visibility.Collapsed;

        transcriptScroll.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
        cardHost.MaxWidth = MaxCardWidth;
        cardHost.Width = open ? MaxCardWidth : double.NaN;

        if (open)
        {
            var lines = (model.Transcript.Count > 0 ? model.Transcript : [answer]).Where(l => !string.IsNullOrWhiteSpace(l)).TakeLast(12).ToList();
            var key = string.Join("\n", lines);
            var changed = key != lastTranscriptKey;
            if (changed)
            {
                lastTranscriptKey = key;
                transcriptList.Children.Clear();
                foreach (var line in lines)
                {
                    transcriptList.Children.Add(new TextBlock
                    {
                        Text = line,
                        FontFamily = HudLightGlass.TextFont,
                        FontSize = 12.5,
                        LineHeight = 19,
                        Foreground = new SolidColorBrush(Color.FromArgb(255, 0x33, 0x41, 0x55)),
                        TextWrapping = TextWrapping.Wrap,
                        IsTextSelectionEnabled = true,
                    });
                }
            }
            if (changed || !wasOpen)
                transcriptScroll.ChangeView(null, transcriptScroll.ScrollableHeight, null, disableAnimation: true);
        }
        wasOpen = open;
    }

    static (Button, TextBlock) MakeActionButton(Action onAction)
    {
        var label = HudLightGlass.Text(Loc.T("Bar_SignIn"), 12, HudLightGlass.Accent, Microsoft.UI.Text.FontWeights.SemiBold);
        label.Margin = new Thickness(12, 5, 12, 5);
        var bg = new Border { CornerRadius = new CornerRadius(12), Background = HudLightGlass.SelectedFill, Child = label };
        var b = ControlPalette.CreateBareButton();
        b.Content = bg;
        b.VerticalAlignment = VerticalAlignment.Center;
        b.Visibility = Visibility.Collapsed;
        b.Click += (_, _) => onAction();
        return (b, label);
    }
}
