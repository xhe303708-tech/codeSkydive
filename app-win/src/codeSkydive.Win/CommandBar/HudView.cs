using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using Microsoft.UI.Xaml.Shapes;
using codeSkydive.Design.Controls;
using codeSkydive.Win.Shell;
using Windows.Foundation;
using Windows.System;
using Windows.UI;

namespace codeSkydive.CommandBar;

/// <summary>
/// Ice-blue command bar view: one narrow frosted capsule (glass cursor badge, input/listening text, mic and a
/// contextual send/stop circle, plus a tiny status-dot chevron that opens one quick settings card underneath).
/// All sections stack in a single vertical panel so cards never overlap or get clipped.
/// </summary>
public sealed partial class HudView : Grid
{
    readonly HudModel model;
    readonly TaskBoard board;
    readonly Action onOpenSettings;
    readonly Action onLayoutChanged;

    readonly Border capsuleHost;
    readonly Grid inputSlot;
    readonly Grid listenSlot;
    readonly TextBox inputBox;
    readonly TextBlock listenText;
    readonly Border[] waveBars = new Border[5];
    readonly ScaleTransform[] waveScales = new ScaleTransform[5];

    readonly Button micBtn;
    readonly Border micDisc;
    readonly FontIcon micIcon;
    readonly Button actionBtn;
    readonly Border actionDisc;
    readonly FontIcon sendIcon;
    readonly Border stopSquare;
    readonly Button quickBtn;
    readonly Border quickDisc;
    readonly FontIcon quickChevron;
    readonly Ellipse healthDot;

    readonly Grid quickCardSlot;
    readonly Border quickCard;
    readonly ScaleTransform quickScale;
    readonly TranslateTransform quickTranslate;
    readonly HudQuickMenu quickMenu;
    readonly Grid elevatedSlot;
    readonly Grid approvalSlot;
    readonly StackPanel taskList;
    bool updatingText;

    public event Action? InputPressed;
    public event Action? EscapeRequested;

    public HudView(HudModel model, TaskBoard board, Action onOpenSettings, Action onLayoutChanged)
    {
        this.model = model;
        this.board = board;
        this.onOpenSettings = onOpenSettings;
        this.onLayoutChanged = onLayoutChanged;
        RequestedTheme = ElementTheme.Light;
        Background = new SolidColorBrush(Colors.Transparent);
        Padding = new Thickness(6, 4, 6, 6);
        HorizontalAlignment = HorizontalAlignment.Left;
        VerticalAlignment = VerticalAlignment.Top;

        var stack = new StackPanel { Spacing = 10, HorizontalAlignment = HorizontalAlignment.Center };

        capsuleHost = new Border { CornerRadius = new CornerRadius(22), MinWidth = 324, MaxWidth = 460, HorizontalAlignment = HorizontalAlignment.Center };
        HudLightGlass.DressCapsule(capsuleHost, 22, frostedBlur: true);
        var row = new Grid { Margin = new Thickness(12, 0, 7, 0), MinHeight = 44, ColumnSpacing = 7 };
        for (var i = 0; i < 5; i++) row.ColumnDefinitions.Add(new ColumnDefinition { Width = i == 1 ? new GridLength(1, GridUnitType.Star) : GridLength.Auto });

        var brand = HudLightGlass.BrandCursor(28);
        brand.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(brand, 0);
        row.Children.Add(brand);

        inputBox = new TextBox
        {
            FontFamily = HudLightGlass.TextFont, FontSize = 14, MinHeight = 32,
            Background = new SolidColorBrush(Colors.Transparent),
            BorderBrush = new SolidColorBrush(Colors.Transparent),
            BorderThickness = new Thickness(0),
            Foreground = HudLightGlass.Ink,
            Padding = new Thickness(0), Margin = new Thickness(0),
            VerticalContentAlignment = VerticalAlignment.Center,
            AcceptsReturn = false, TextWrapping = TextWrapping.NoWrap,
        };
        foreach (var key in new[] { "TextControlBackground", "TextControlBackgroundPointerOver", "TextControlBackgroundFocused" })
            inputBox.Resources[key] = new SolidColorBrush(Colors.Transparent);
        foreach (var key in new[] { "TextControlBorderBrush", "TextControlBorderBrushPointerOver", "TextControlBorderBrushFocused" })
            inputBox.Resources[key] = new SolidColorBrush(Colors.Transparent);
        inputBox.Resources["TextControlForeground"] = HudLightGlass.Ink;
        inputBox.Resources["TextControlPlaceholderForeground"] = HudLightGlass.InkMute;
        inputBox.TextChanged += (_, _) =>
        {
            if (!updatingText)
            {
                model.Text = inputBox.Text;
                if (model.Phase is HudPhase.Failed or HudPhase.Finished or HudPhase.Queued) model.DismissOutput();
                Refresh();
            }
        };
        inputBox.KeyDown += OnInputKeyDown;
        inputBox.GotFocus += (_, _) => InputPressed?.Invoke();

        inputSlot = new Grid { MinHeight = 32, VerticalAlignment = VerticalAlignment.Center };
        inputSlot.Children.Add(inputBox);

        var waveGrid = new Grid { Width = 28, Height = 20, VerticalAlignment = VerticalAlignment.Center, ColumnSpacing = 2 };
        for (var i = 0; i < 5; i++)
        {
            waveGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var scaleY = new ScaleTransform { ScaleY = 0.28 };
            waveScales[i] = scaleY;
            var bar = new Border
            {
                Width = 3.5, Height = 18, CornerRadius = new CornerRadius(2),
                Background = HudLightGlass.Accent, RenderTransform = scaleY, RenderTransformOrigin = new Point(0.5, 0.5),
            };
            waveBars[i] = bar;
            Grid.SetColumn(bar, i);
            waveGrid.Children.Add(bar);
        }
        listenText = HudLightGlass.Text("", 14, HudLightGlass.Ink, Microsoft.UI.Text.FontWeights.Medium);
        listenText.TextTrimming = TextTrimming.CharacterEllipsis;
        listenText.MaxLines = 1;
        listenText.HorizontalAlignment = HorizontalAlignment.Stretch;
        listenSlot = new Grid { ColumnSpacing = 10, MinHeight = 32, Visibility = Visibility.Collapsed, VerticalAlignment = VerticalAlignment.Center };
        listenSlot.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        listenSlot.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        Grid.SetColumn(waveGrid, 0); Grid.SetColumn(listenText, 1);
        listenSlot.Children.Add(waveGrid); listenSlot.Children.Add(listenText);

        var contentHost = new Grid { VerticalAlignment = VerticalAlignment.Center };
        contentHost.Children.Add(inputSlot);
        contentHost.Children.Add(listenSlot);
        Grid.SetColumn(contentHost, 1);
        row.Children.Add(contentHost);

        quickDisc = new Border { Width = 40, Height = 30, CornerRadius = new CornerRadius(15), Background = HudLightGlass.Clear };
        var qRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
        healthDot = new Ellipse { Width = 6, Height = 6, Fill = new SolidColorBrush(Color.FromArgb(255, 0x22, 0xC5, 0x5E)) };
        quickChevron = new FontIcon { Glyph = "\uE70D", FontSize = 11, Foreground = HudLightGlass.InkSub };
        qRow.Children.Add(healthDot); qRow.Children.Add(quickChevron);
        quickDisc.Child = qRow;
        quickBtn = ControlPalette.CreateBareButton();
        quickBtn.Content = quickDisc;
        HoverTip.Attach(quickBtn, HudStrings.T("Bar_QuickTip"));
        quickBtn.PointerEntered += (_, _) => quickDisc.Background = HudLightGlass.HoverFill;
        quickBtn.PointerExited += (_, _) => quickDisc.Background = quickOpen ? HudLightGlass.HoverFill : HudLightGlass.Clear;
        TactileButton.Attach(quickBtn, 0.88);
        quickBtn.Click += (_, _) => SetQuickOpen(!quickOpen);
        Grid.SetColumn(quickBtn, 2);
        row.Children.Add(quickBtn);

        micDisc = new Border { Width = 32, Height = 32, CornerRadius = new CornerRadius(16), Background = HudLightGlass.Clear };
        micIcon = new FontIcon { Glyph = "\uE720", FontSize = 16, Foreground = HudLightGlass.InkSub };
        micDisc.Child = micIcon;
        micBtn = ControlPalette.CreateBareButton();
        micBtn.Content = micDisc;
        micBtn.PointerEntered += (_, _) => micDisc.Background = HudLightGlass.HoverFill;
        micBtn.PointerExited += (_, _) => micDisc.Background = model.IsListening || model.IsVoiceMode ? new SolidColorBrush(Color.FromArgb(40, 107, 143, 255)) : HudLightGlass.Clear;
        TactileButton.Attach(micBtn, 0.86);
        micBtn.Click += (_, _) => model.ToggleListening();
        Grid.SetColumn(micBtn, 3);
        row.Children.Add(micBtn);

        actionDisc = new Border { Width = 30, Height = 30, CornerRadius = new CornerRadius(15), Background = HudLightGlass.Accent };
        sendIcon = new FontIcon { Glyph = "\uE70E", FontSize = 16, FontWeight = Microsoft.UI.Text.FontWeights.Bold, Foreground = HudLightGlass.White };
        stopSquare = new Border { Width = 9, Height = 9, CornerRadius = new CornerRadius(2), Background = HudLightGlass.White, Visibility = Visibility.Collapsed };
        var aHost = new Grid();
        aHost.Children.Add(sendIcon); aHost.Children.Add(stopSquare);
        actionDisc.Child = aHost;
        actionBtn = ControlPalette.CreateBareButton();
        actionBtn.Content = actionDisc;
        actionBtn.Click += (_, _) => OnActionClick();
        actionBtn.PointerEntered += (_, _) => actionDisc.Opacity = 0.88;
        actionBtn.PointerExited += (_, _) => actionDisc.Opacity = 1;
        TactileButton.Attach(actionBtn, 0.88);
        Grid.SetColumn(actionBtn, 4);
        row.Children.Add(actionBtn);

        capsuleHost.Child = row;
        stack.Children.Add(capsuleHost);

        quickScale = new ScaleTransform { ScaleX = 1, ScaleY = 1 };
        quickTranslate = new TranslateTransform { Y = 0 };
        var transforms = new TransformGroup();
        transforms.Children.Add(quickScale);
        transforms.Children.Add(quickTranslate);
        quickCard = new Border
        {
            CornerRadius = new CornerRadius(20), MinWidth = 344, MaxWidth = 420,
            HorizontalAlignment = HorizontalAlignment.Center,
            RenderTransformOrigin = new Point(0.5, 0), RenderTransform = transforms,
        };
        HudLightGlass.DressCard(quickCard, 20);
        quickMenu = new HudQuickMenu(model, onOpenSettings, ToggleQuickSection, () => SetQuickOpen(false),
            () => Owner?.ResetPlacement(), DispatcherQueue);
        quickCard.Child = quickMenu.Root;
        quickCardSlot = new Grid { HorizontalAlignment = HorizontalAlignment.Center, Visibility = Visibility.Collapsed };
        quickCardSlot.Children.Add(quickCard);
        stack.Children.Add(quickCardSlot);

        elevatedSlot = new Grid { HorizontalAlignment = HorizontalAlignment.Center };
        approvalSlot = new Grid { HorizontalAlignment = HorizontalAlignment.Center };
        taskList = new StackPanel { Spacing = 6, HorizontalAlignment = HorizontalAlignment.Center };
        stack.Children.Add(elevatedSlot);
        stack.Children.Add(approvalSlot);
        stack.Children.Add(taskList);
        Children.Add(stack);

        InitElevatedBanner();
        InitApprovalCard();

        model.StateChanged += ScheduleRefresh;
        model.LevelsChanged += () => { if (model.IsListening) ScheduleWaveBars(); };
        board.Changed += () => { tasksDirty = true; ScheduleRefresh(); };
        model.RunStarted += () => { if (quickOpen) DispatcherQueue.TryEnqueue(() => SetQuickOpen(false)); };
        SizeChanged += (_, _) => onLayoutChanged();
        KeyDown += (_, e) => { if (e.Key == VirtualKey.Escape) { e.Handled = true; EscapeRequested?.Invoke(); } };
        InstallQuickTipFilter();

        Refresh();
        taskList.Children.Clear();
        RefreshTasks();
    }

    void OnInputKeyDown(object sender, KeyRoutedEventArgs e)
    {
        if (e.Key == VirtualKey.Enter) { e.Handled = true; model.Submit(); }
        else if (e.Key == VirtualKey.Escape) { e.Handled = true; EscapeRequested?.Invoke(); }
    }

    public bool FocusInput()
    {
        Focus(FocusState.Programmatic);
        if (model.IsListening) return true;
        return inputBox.Focus(FocusState.Programmatic);
    }
}
