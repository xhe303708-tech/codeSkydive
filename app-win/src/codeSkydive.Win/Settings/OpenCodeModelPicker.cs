using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Searchable single-select model picker drawn inside Settings (no system Flyout/Popup): a trigger row and
/// an inline panel grouped as free models, then each logged-in/configured provider's account, with badges
/// (free / vision) and a tick on the selected model. Modelled on the AI model menus in the desktop apps and
/// the app's existing inline pickers (MacInlinePicker, RelayModelPicker).
/// </summary>
internal sealed class OpenCodeModelPicker
{
    static OpenCodeModelPicker? openInstance;

    readonly StackPanel root = new() { Spacing = 4 };
    readonly StackPanel rows = new() { Spacing = 2 };
    readonly Border listCard;
    readonly Border searchShell;
    readonly TextBox searchBox;
    readonly TextBlock valueText;
    readonly TextBlock emptyText;
    readonly FontIcon chevron;
    readonly Action<string?> onSelected;
    IReadOnlyList<OpenCodeCli.OpenCodeModel> models = [];
    string? selectedId;
    bool open;

    public FrameworkElement Element => root;

    public OpenCodeModelPicker(Action<string?> onSelected)
    {
        this.onSelected = onSelected;

        valueText = new TextBlock
        {
            Text = Loc.T("Model_OpenCodeDefault"),
            FontSize = 13,
            Foreground = new SolidColorBrush(SettingsChrome.TextPrimary),
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center,
        };
        chevron = new FontIcon
        {
            Glyph = "\uE70D",
            FontSize = 10,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary),
            VerticalAlignment = VerticalAlignment.Center,
        };
        var triggerContent = new Grid { ColumnSpacing = 8, Width = 248, MaxWidth = 248 };
        triggerContent.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        triggerContent.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(valueText, 0);
        Grid.SetColumn(chevron, 1);
        triggerContent.Children.Add(valueText);
        triggerContent.Children.Add(chevron);

        var trigger = new Button
        {
            Content = triggerContent,
            Background = new SolidColorBrush(SettingsChrome.Hex(0xEDF4FF)),
            BorderThickness = new Thickness(0),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(10, 4, 8, 4),
            MinHeight = 28,
            MinWidth = 80,
            MaxWidth = 300,
            HorizontalAlignment = HorizontalAlignment.Right,
            VerticalAlignment = VerticalAlignment.Center,
            UseSystemFocusVisuals = false,
            IsTabStop = false,
        };
        foreach (var key in new[] { "ButtonBackground", "ButtonBackgroundDisabled" })
            trigger.Resources[key] = new SolidColorBrush(SettingsChrome.Hex(0xEDF4FF));
            trigger.Resources["ButtonBackgroundPointerOver"] = new SolidColorBrush(SettingsChrome.Hex(0xDFEEFF));
            trigger.Resources["ButtonBackgroundPressed"] = new SolidColorBrush(SettingsChrome.Hex(0xCCE2FF));
        var fg = new SolidColorBrush(SettingsChrome.TextPrimary);
        foreach (var key in new[] { "ButtonForeground", "ButtonForegroundPointerOver", "ButtonForegroundPressed" })
            trigger.Resources[key] = fg;
        trigger.Click += (_, _) => Toggle();
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(trigger, Loc.T("Model_OpenCodeModel"));

        var label = new TextBlock
        {
            Text = Loc.T("Model_OpenCodeModel"),
            FontSize = 13,
            Foreground = new SolidColorBrush(SettingsChrome.TextPrimary),
            VerticalAlignment = VerticalAlignment.Center,
        };
        var row = new Grid { ColumnSpacing = 12, MinHeight = 32, VerticalAlignment = VerticalAlignment.Center };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(label, 0);
        Grid.SetColumn(trigger, 1);
        row.Children.Add(label);
        row.Children.Add(trigger);

        searchBox = AppFormControls.TextInput("", Loc.T("Model_OpenCodeSearch"), 320, out searchShell);
        searchShell.Width = double.NaN;
        searchBox.Width = double.NaN;
        searchShell.HorizontalAlignment = HorizontalAlignment.Stretch;
        searchBox.TextChanged += (_, _) => RenderRows();

        emptyText = SettingsChrome.MakeCaption(Loc.T("Model_OpenCodeNoMatches"), 12);
        emptyText.Visibility = Visibility.Collapsed;

        listCard = new Border
        {
            Background = new SolidColorBrush(SettingsChrome.Hex(0xFFFFFF)),
            BorderBrush = new SolidColorBrush(SettingsChrome.BorderSubtle),
            BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(6),
            Margin = new Thickness(0, 2, 0, 4),
            Visibility = Visibility.Collapsed,
            Child = new StackPanel
            {
                Spacing = 4,
                Children =
                {
                    searchShell,
                    new ScrollViewer
                    {
                        Content = rows,
                        MaxHeight = 320,
                        VerticalScrollBarVisibility = ScrollBarVisibility.Auto,
                    },
                    emptyText,
                },
            },
        };

        root.Children.Add(row);
        root.Children.Add(listCard);
    }

    /// <summary>Replace the list and selected model (after detection, login, or a config reload).</summary>
    public void SetModels(IReadOnlyList<OpenCodeCli.OpenCodeModel> list, string? selected)
    {
        models = list;
        selectedId = selected;
        UpdateValue();
        if (open) RenderRows();
    }

    void UpdateValue()
    {
        var id = selectedId ?? "";
        var picked = id.Length > 0 ? models.FirstOrDefault(m => string.Equals(m.Id, id, StringComparison.OrdinalIgnoreCase)) : null;
        valueText.Text = id.Length == 0 ? Loc.T("Model_OpenCodeDefault") : (picked?.Name ?? id);
    }

    void Toggle()
    {
        if (open) { Close(); return; }
        openInstance?.Close();
        openInstance = this;
        open = true;
        RenderRows();
        listCard.Visibility = Visibility.Visible;
        chevron.Glyph = "\uE70E";
        try { searchBox.Focus(FocusState.Programmatic); } catch { /* the popup can open before focus is allowed */ }
    }

    void Close()
    {
        open = false;
        listCard.Visibility = Visibility.Collapsed;
        chevron.Glyph = "\uE70D";
        if (ReferenceEquals(openInstance, this)) openInstance = null;
    }

    void RenderRows()
    {
        rows.Children.Clear();
        var query = (searchBox.Text ?? "").Trim();
        bool Matches(OpenCodeCli.OpenCodeModel m, string label) =>
            query.Length == 0
            || label.Contains(query, StringComparison.OrdinalIgnoreCase)
            || m.Id.Contains(query, StringComparison.OrdinalIgnoreCase)
            || (m.Provider ?? "").Contains(query, StringComparison.OrdinalIgnoreCase);

        var free = models.Where(m => m.Free && m.Tools && Matches(m, m.Name)).OrderByDescending(m => m.Vision).ThenBy(m => m.Name).ToList();
        var showDefault = query.Length == 0 || Loc.T("Model_OpenCodeDefault").Contains(query, StringComparison.OrdinalIgnoreCase) || "default".Contains(query, StringComparison.OrdinalIgnoreCase);
        if (free.Count > 0 || showDefault)
        {
            AddHeader(Loc.T("Model_OpenCodeFreeTitle"));
            if (showDefault) AddRow(null, Loc.T("Model_OpenCodeDefault"), false, false, "");
            foreach (var m in free) AddRow(m.Id, m.Name, m.Free, m.Vision, m.Provider);
        }
        foreach (var group in models.Where(m => !m.Free && m.Tools).GroupBy(m => m.Provider ?? "").OrderBy(g => g.Key))
        {
            var items = group.Where(m => Matches(m, m.Name)).OrderBy(m => m.Name).ToList();
            if (items.Count == 0) continue;
            AddHeader(Loc.Format("Model_OpenCodeProviderAccount", ProviderName(group.Key)));
            foreach (var m in items) AddRow(m.Id, m.Name, m.Free, m.Vision, m.Provider);
        }
        emptyText.Visibility = rows.Children.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    void AddHeader(string text)
    {
        rows.Children.Add(new TextBlock
        {
            Text = text,
            FontSize = 11,
            FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            Foreground = new SolidColorBrush(SettingsChrome.TextSecondary),
            Margin = new Thickness(8, 7, 8, 3),
        });
    }

    void AddRow(string? id, string name, bool free, bool vision, string provider)
    {
        var selected = id is null ? string.IsNullOrEmpty(selectedId) : string.Equals(selectedId, id, StringComparison.OrdinalIgnoreCase);
        var label = new TextBlock
        {
            Text = name,
            FontSize = 13,
            Foreground = new SolidColorBrush(SettingsChrome.TextPrimary),
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center,
        };
        var badges = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, VerticalAlignment = VerticalAlignment.Center };
        if (free)
        {
            var pill = SettingsChrome.MakePillBadge(Loc.T("Model_OpenCodeFree"), SettingsChrome.StatusGreen);
            pill.Padding = new Thickness(6, 1, 6, 1);
            badges.Children.Add(pill);
        }
        if (vision)
        {
            var pill = SettingsChrome.MakePillBadge(Loc.T("Model_OpenCodeVision"), SettingsChrome.TextSecondary);
            pill.Padding = new Thickness(6, 1, 6, 1);
            badges.Children.Add(pill);
        }
        var tick = new FontIcon
        {
            Glyph = "\uE73E",
            FontSize = 11,
            Foreground = new SolidColorBrush(SettingsChrome.Accent),
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Visibility = selected ? Visibility.Visible : Visibility.Collapsed,
        };
        var content = new Grid { ColumnSpacing = 8, MinHeight = 30 };
        content.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        content.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        content.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(20) });
        Grid.SetColumn(label, 0);
        Grid.SetColumn(badges, 1);
        Grid.SetColumn(tick, 2);
        content.Children.Add(label);
        content.Children.Add(badges);
        content.Children.Add(tick);

        var button = new Button
        {
            Content = content,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent),
            BorderThickness = new Thickness(0),
            CornerRadius = new CornerRadius(6),
            Padding = new Thickness(8, 5, 8, 5),
            MinHeight = 32,
            UseSystemFocusVisuals = false,
        };
        button.Resources["ButtonBackground"] = new SolidColorBrush(Microsoft.UI.Colors.Transparent);
            button.Resources["ButtonBackgroundPointerOver"] = new SolidColorBrush(Windows.UI.Color.FromArgb(18, 46, 107, 255));
            button.Resources["ButtonBackgroundPressed"] = new SolidColorBrush(Windows.UI.Color.FromArgb(30, 46, 107, 255));
        button.Resources["ButtonForeground"] = new SolidColorBrush(SettingsChrome.TextPrimary);
        button.Resources["ButtonForegroundPointerOver"] = new SolidColorBrush(SettingsChrome.TextPrimary);
        button.Resources["ButtonForegroundPressed"] = new SolidColorBrush(SettingsChrome.TextPrimary);
        button.Click += (_, _) =>
        {
            selectedId = id;
            UpdateValue();
            Close();
            onSelected(id);
        };
        var tip = id ?? Loc.T("Model_OpenCodeDefault");
        ToolTipService.SetToolTip(button, tip);
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(button, name);
        rows.Children.Add(button);
    }

    static string ProviderName(string id)
    {
        var raw = (id ?? "").Trim();
        return raw.ToLowerInvariant() switch
        {
            "deepseek" => "DeepSeek",
            "openai" => "OpenAI",
            "anthropic" => "Anthropic",
            "google" => "Google",
            "openrouter" => "OpenRouter",
            "xai" => "xAI",
            "mistral" => "Mistral",
            "groq" => "Groq",
            "opencode" => "OpenCode",
            "" => "OpenCode",
            _ => char.ToUpperInvariant(raw[0]) + raw[1..],
        };
    }
}
