using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Inline model multi-select panel embedded directly in the relay editor page after Fetch models succeeds (not a
/// dialog). Search filters without losing ticks, manual models added outside this listing are merged back by the
/// caller, and rows use drawn checkboxes instead of Windows 11 CheckBox chrome.
/// </summary>
internal static class RelayModelPicker
{
    const int MaxRendered = 500;

    public static UIElement BuildPanel(List<string> all, IEnumerable<string> currentCatalog, string formatLabel, Action<List<string>> onApply, Action onClose)
    {
        var current = new HashSet<string>(currentCatalog, StringComparer.Ordinal);
        var selected = new HashSet<string>(all.Where(current.Contains), StringComparer.Ordinal);
        if (current.Count == 0) foreach (var id in all) selected.Add(id); // First fetch with an empty catalog ticks everything.
        var shownIds = new List<string>();
        var shownBoxes = new List<(string Id, Border Box, FontIcon Tick)>();

        var countPill = SettingsChrome.MakePillBadge("", VoiceParts.Accent);
        void UpdateCount() => SetPillText(countPill, Loc.Format("Relay_PickedCount", selected.Count));
        UpdateCount();

        TextBox searchBox;
        Border searchShell;

        var rowsPanel = new StackPanel { Spacing = 2 };
        var noneText = SettingsChrome.MakeCaption(Loc.T("Relay_NoMatchingModels"), 12);
        noneText.Visibility = Visibility.Collapsed;
        var capNote = SettingsChrome.MakeCaption("", 11);
        capNote.Visibility = Visibility.Collapsed;

        void SyncBox((string Id, Border Box, FontIcon Tick) item)
        {
            var on = selected.Contains(item.Id);
            item.Box.Background = new SolidColorBrush(on ? VoiceParts.Accent : SettingsChrome.Hex(0xFFFFFF));
            item.Box.BorderBrush = new SolidColorBrush(on ? VoiceParts.Accent : SettingsChrome.Hex(0xCFE0F9));
            item.Tick.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
        }

        void Filter()
        {
            var q = (searchBox.Text ?? "").Trim();
            rowsPanel.Children.Clear();
            shownIds.Clear();
            shownBoxes.Clear();
            var matched = 0;
            foreach (var id in all)
            {
                if (q.Length > 0 && !id.Contains(q, StringComparison.OrdinalIgnoreCase)) continue;
                matched++;
                if (shownIds.Count >= MaxRendered) continue;
                shownIds.Add(id);
                var localId = id;
                var box = new Border { Width = 20, Height = 20, CornerRadius = new CornerRadius(5), VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 2, 0, 0) };
                var tick = new FontIcon { Glyph = "\uE73E", FontSize = 11, Foreground = new SolidColorBrush(Microsoft.UI.Colors.White), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
                box.Child = tick;
                SyncBox((localId, box, tick));
                shownBoxes.Add((localId, box, tick));

                var text = new TextBlock { Text = localId, FontSize = 12, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), VerticalAlignment = VerticalAlignment.Center };
                var g = new Grid { ColumnSpacing = 10, VerticalAlignment = VerticalAlignment.Center };
                g.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                g.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(74) });
                Grid.SetColumn(box, 0); Grid.SetColumn(text, 1);
                g.Children.Add(box); g.Children.Add(text);
                if (current.Contains(localId))
                {
                    var tag = SettingsChrome.MakePillBadge(Loc.T("Relay_AlreadyInCatalog"), SettingsChrome.TextSecondary);
                    tag.HorizontalAlignment = HorizontalAlignment.Right;
                    tag.Padding = new Thickness(6, 2, 6, 2);
                    Grid.SetColumn(tag, 2); g.Children.Add(tag);
                }

                var row = new Border { Child = g, Padding = new Thickness(8, 5, 8, 5), CornerRadius = new CornerRadius(5), Background = new SolidColorBrush(Windows.UI.Color.FromArgb(0, 0, 0, 0)) };
                row.PointerEntered += (_, _) => row.Background = new SolidColorBrush(Windows.UI.Color.FromArgb(22, 46, 107, 255));
                row.PointerExited += (_, _) => row.Background = new SolidColorBrush(Windows.UI.Color.FromArgb(0, 0, 0, 0));
                row.PointerPressed += (_, _) =>
                {
                    if (selected.Contains(localId)) selected.Remove(localId); else selected.Add(localId);
                    SyncBox((localId, box, tick));
                    UpdateCount();
                };
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(row, localId);
                rowsPanel.Children.Add(row);
            }
            noneText.Visibility = matched == 0 ? Visibility.Visible : Visibility.Collapsed;
            capNote.Visibility = matched > MaxRendered ? Visibility.Visible : Visibility.Collapsed;
            capNote.Text = Loc.Format("Relay_ModelCapNote", MaxRendered, matched);
        }

        void FillChecks(bool value, bool onlyVisible)
        {
            foreach (var id in (onlyVisible ? shownIds : all).ToList())
            {
                if (value) selected.Add(id); else selected.Remove(id);
            }
            foreach (var b in shownBoxes) SyncBox(b);
            UpdateCount();
        }

        searchBox = AppFormControls.TextInput("", Loc.T("Relay_ModelSearch"), 320, out searchShell);
        searchShell.Width = double.NaN;
        searchBox.Width = double.NaN;
        searchShell.HorizontalAlignment = HorizontalAlignment.Stretch;
        searchBox.TextChanged += (_, _) => Filter();

        var tools = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        tools.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_SelectVisible"), () => FillChecks(true, true)));
        tools.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_ClearTicks"), () => FillChecks(false, false)));

        var topGrid = new Grid { ColumnSpacing = 8 };
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        topGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var closeBtn = AppFormControls.MakeButton(Loc.T("Relay_Cancel"), onClose, minWidth: 60);
        Grid.SetColumn(closeBtn, 1);
        var titleText = new TextBlock { Text = Loc.T("Relay_ChooseModel"), FontSize = 14, FontWeight = VoiceParts.Semibold, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(titleText, 0);
        topGrid.Children.Add(titleText); topGrid.Children.Add(closeBtn);

        var header = new StackPanel { Spacing = 6 };
        header.Children.Add(topGrid);
        header.Children.Add(SettingsChrome.MakeCaption(Loc.Format("Relay_FetchViaFormat", all.Count, formatLabel), 12));
        header.Children.Add(SettingsChrome.MakeCaption(Loc.T("Relay_PickHint"), 11));
        header.Children.Add(searchShell);
        header.Children.Add(tools);

        var listScroll = new ScrollViewer { Content = rowsPanel, Height = 240, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        var applyBtn = AppFormControls.MakeButton(Loc.T("Relay_UpdateList"), () => onApply(all.Where(selected.Contains).ToList()), primary: true, minWidth: 120);
        var footer = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
        footer.Children.Add(countPill);
        footer.Children.Add(applyBtn);

        var body = new StackPanel { Spacing = 10 };
        body.Children.Add(header);
        body.Children.Add(SettingsChrome.MakeCard(new StackPanel { Spacing = 6, Children = { listScroll, noneText, capNote } }, new Thickness(8), 8));
        body.Children.Add(footer);

        Filter();
        return new Border
        {
            Background = new SolidColorBrush(SettingsChrome.Hex(0xEDF4FF)), BorderBrush = new SolidColorBrush(SettingsChrome.Hex(0xCFE0F9)),
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(10), Padding = new Thickness(12), Margin = new Thickness(0, 2, 0, 4), Child = body,
        };
    }

    static void SetPillText(Border pill, string text)
    {
        if (pill.Child is TextBlock tb) tb.Text = text;
    }
}
