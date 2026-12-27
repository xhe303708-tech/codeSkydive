using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Media.Animation;
using codeSkydive.Design.Motion;
using codeSkydive.Win.Settings;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Content of the single compact quick settings card under the light command bar. Three rows (Model, Voice,
/// Permissions) toggle inline option lists, one expanded at a time. Selecting an option keeps the card open and
/// moves the checkmark in place; the prominent gear row opens the full Settings window.
/// </summary>
internal sealed partial class HudQuickMenu
{
    internal sealed class Section
    {
        public required string Key { get; init; }
        public required QuickSectionHeader Header { get; init; }
        public required Grid Container { get; init; }
        public required StackPanel Items { get; init; }
    }

    readonly HudModel model;
    readonly Action onOpenSettings;
    readonly Action<string?> onSectionToggle;
    readonly Action onCloseCard;
    readonly Action resetPlacement;
    readonly DispatcherQueue dispatcher;
    readonly StackPanel root;
    readonly List<Section> sections;

    public Panel Root => root;
    public string? ExpandedSection { get; private set; }

    public HudQuickMenu(HudModel model, Action onOpenSettings, Action<string?> onSectionToggle, Action onCloseCard,
        Action resetPlacement, DispatcherQueue dispatcher)
    {
        this.model = model;
        this.onOpenSettings = onOpenSettings;
        this.onSectionToggle = onSectionToggle;
        this.onCloseCard = onCloseCard;
        this.resetPlacement = resetPlacement;
        this.dispatcher = dispatcher;

        root = new StackPanel { Spacing = 3, Margin = new Thickness(10, 10, 10, 8) };
        sections =
        [
            MakeSection("model", "\uE950", HudStrings.T("Menu_Model")),
            MakeSection("voice", "\uE720", HudStrings.T("Menu_Voice")),
            MakeSection("permission", "\uEA18", HudStrings.T("Menu_Permission")),
        ];
        foreach (var s in sections)
        {
            root.Children.Add(s.Header.Button);
            root.Children.Add(s.Container);
        }

        root.Children.Add(HudQuickRows.Separator());
        root.Children.Add(HudQuickRows.NavRow(HudStrings.T("Menu_AllSettings"), "\uE713", OpenAllSettings, prominent: true));

        var utility = new Grid { Margin = new Thickness(0, 2, 0, 0) };
        utility.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        utility.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        var resetBtn = HudQuickRows.MiniAction("\uE718", () => HudStrings.T("Menu_ResetPosition"), () => resetPlacement());
        Grid.SetColumn(resetBtn, 0);
        utility.Children.Add(resetBtn);
        var speakerBtn = MakeSpeakerButton();
        Grid.SetColumn(speakerBtn, 1);
        utility.Children.Add(speakerBtn);
        root.Children.Add(utility);

        model.PermissionChanged += () => dispatcher.TryEnqueue(UpdateSummaries);
        UpdateSummaries();
        SetSection(null);
    }

    Button MakeSpeakerButton()
    {
        var icon = new FontIcon
        {
            Glyph = model.VoiceFeedbackOn ? "\uE767" : "\uE74F", FontSize = 12.5,
            Foreground = HudLightGlass.InkSub, VerticalAlignment = VerticalAlignment.Center,
        };
        var text = HudLightGlass.Text(SpeakerText(), 12, HudLightGlass.InkSub, Microsoft.UI.Text.FontWeights.Medium);
        var sp = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, HorizontalAlignment = HorizontalAlignment.Right };
        sp.Children.Add(icon); sp.Children.Add(text);
        var bg = new Border { CornerRadius = new CornerRadius(8), Background = HudLightGlass.Clear, Padding = new Thickness(8, 5, 8, 5), Child = sp };
        var btn = codeSkydive.Design.Controls.ControlPalette.CreateBareButton();
        btn.Content = bg;
        btn.HorizontalAlignment = HorizontalAlignment.Right;
        btn.PointerEntered += (_, _) => { bg.Background = HudLightGlass.HoverFill; text.Foreground = HudLightGlass.Ink; icon.Foreground = HudLightGlass.Accent; };
        btn.PointerExited += (_, _) => { bg.Background = HudLightGlass.Clear; text.Foreground = HudLightGlass.InkSub; icon.Foreground = HudLightGlass.InkSub; };
        codeSkydive.Design.Controls.TactileButton.Attach(btn, 0.95);
        btn.Click += (_, _) => model.ToggleVoiceFeedback();

        void Sync()
        {
            icon.Glyph = model.VoiceFeedbackOn ? "\uE767" : "\uE74F";
            text.Text = SpeakerText();
        }
        model.VoiceFeedbackChanged += () => dispatcher.TryEnqueue(Sync);
        return btn;
    }

    string SpeakerText() => HudStrings.T(model.VoiceFeedbackOn ? "Menu_SpeakerOn" : "Menu_SpeakerOff");

    void OpenAllSettings() { onCloseCard(); onOpenSettings(); }

    Section MakeSection(string key, string glyph, string title)
    {
        var header = new QuickSectionHeader(glyph, title, () => onSectionToggle(key));
        var items = new StackPanel { Spacing = 2 };
        // Soft bottom fade instead of a guillotine cut through half a text row; bottom padding keeps the last full row crisp.
        var scroll = new ScrollViewer
        {
            Content = items,
            MaxHeight = 470,
            VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
            HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled,
            Padding = new Thickness(2, 2, 2, 8),
        };
        var container = new Grid { Visibility = Visibility.Collapsed, HorizontalAlignment = HorizontalAlignment.Stretch };
        container.Children.Add(scroll);
        return new Section { Key = key, Header = header, Container = container, Items = items };
    }

    public void SetSection(string? section)
    {
        ExpandedSection = section is "model" or "voice" or "permission" ? section : null;
        foreach (var s in sections)
        {
            var open = s.Key == ExpandedSection;
            s.Header.SetExpanded(open);
            s.Container.Visibility = open ? Visibility.Visible : Visibility.Collapsed;
            s.Items.Children.Clear();
            if (!open) continue;
            switch (s.Key)
            {
                case "model": FillModel(s.Items); break;
                case "voice": FillVoice(s.Items); break;
                case "permission": FillPermission(s.Items); break;
            }
        }
        UpdateSummaries();
    }

    /// <summary>Re-renders the currently open section after a local selection change and gives a soft confirmation fade.</summary>
    internal void RefreshOpenSection()
    {
        UpdateSummaries();
        if (ExpandedSection is not { } key) return;
        SetSection(key);
        if (!SkydiveMotion.Enabled) return;
        var open = sections.First(s => s.Key == key).Items;
        var sb = new Storyboard();
        codeSkydive.CommandBar.HudMorphCurve.Add(sb, open, "Opacity", 1, new Duration(TimeSpan.FromSeconds(0.18)),
            new CubicEase { EasingMode = EasingMode.EaseOut }, 0.55);
        sb.Begin();
    }

    /// <summary>Applies immediate optimistic checkmark move to clicked option without disturbing row heights.</summary>
    internal void PreviewPick(Button clicked)
    {
        var open = sections.FirstOrDefault(s => s.Key == ExpandedSection);
        if (open is null) return;
        foreach (var child in open.Items.Children)
            if (child is Button b && b != clicked) HudQuickRows.SetSelected(b, false);
        HudQuickRows.SetSelected(clicked, true);
    }

    public void UpdateSummaries()
    {
        foreach (var s in sections)
        {
            var text = s.Key switch
            {
                "model" => ModelSummary(),
                "voice" => VoiceMenuCard.Title(),
                _ => codeSkydive.Win.Strings.OverhaulStrings.PermissionShort(model.PermissionMode),
            };
            if (s.Header.ValueText.Text != text) s.Header.ValueText.Text = text;
        }
    }

    internal string ModelSummary()
    {
        if (model.Health is not { Ok: true }) return HudStrings.T("Menu_ServiceOffline");
        var d = model.Health.Decider;
        if (d is { Delegating: true })
            return d.Bridges.FirstOrDefault(b => b.Active)?.Label ?? Loc.T("Agent_Attached");
        if (d is { Decider: "mcp" }) return Loc.T("Agent_McpOnly");
        if (d is { Realtime: true })
        {
            var live = d.Providers.FirstOrDefault(p => p.Kind == "streaming" && p.Name == d.Provider);
            return live?.Label ?? Loc.T("Agent_LiveVideo");
        }
        var current = d is null ? null : d.Providers.FirstOrDefault(p => p.Kind != "streaming" && p.Name == d.Provider);
        return current?.Model ?? model.Health.Model ?? Loc.T("Bar_Model");
    }

    void CloseAndOpenVoiceSettings()
    {
        onCloseCard();
        VoiceMenuCard.RequestVoicePane();
        onOpenSettings();
    }

}
