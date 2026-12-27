using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Model catalog section of the in-app relay editor page: catalog rows with role badges and delete buttons, the
/// Fetch models button opening the inline model multi-select panel right below the catalog, manual model entry,
/// and the separate Vision and Planner model inline dropdowns with a text-only model warning.
/// </summary>
internal sealed partial class RelayDialog
{
    UIElement BuildCatalogSections()
    {
        fetchButton = AppFormControls.MakeButton(Loc.T("Relay_FetchModels"), () => _ = FetchModelsAsync(), primary: true, minWidth: 100);
        fetchButton.IsEnabled = urlBox.Text.Trim().Length > 0;
        fetchButton.HorizontalAlignment = HorizontalAlignment.Right;
        var headGrid = new Grid { ColumnSpacing = 10, Margin = new Thickness(0, 6, 0, 0), VerticalAlignment = VerticalAlignment.Center };
        headGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        headGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(116) });
        var title = new TextBlock { Text = Loc.T("Relay_ModelCatalog"), FontSize = 14, FontWeight = VoiceParts.Semibold, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), VerticalAlignment = VerticalAlignment.Center };
        Grid.SetColumn(title, 0); Grid.SetColumn(fetchButton, 1);
        headGrid.Children.Add(title); headGrid.Children.Add(fetchButton);

        catalogPanel = new StackPanel { Spacing = 4 };
        manualBox = AppFormControls.TextInput("", Loc.T("Relay_ManualModelPlaceholder"), 380, out var manualShell);
        manualShell.Width = double.NaN;
        manualBox.Width = double.NaN;
        manualShell.HorizontalAlignment = HorizontalAlignment.Stretch;
        var addBtn = AppFormControls.MakeButton(Loc.T("Relay_AddModel"), () =>
        {
            if (CommitManualBox()) RefreshCatalog();
        }, minWidth: 60);
        addBtn.HorizontalAlignment = HorizontalAlignment.Right;
        manualBox.KeyDown += (_, e) =>
        {
            if (e.Key == Windows.System.VirtualKey.Enter) { e.Handled = true; if (CommitManualBox()) RefreshCatalog(); }
        };
        var manualRow = new Grid { ColumnSpacing = 10, Margin = new Thickness(0, 6, 0, 0) };
        manualRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        manualRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(76) });
        Grid.SetColumn(manualShell, 0); Grid.SetColumn(addBtn, 1);
        manualRow.Children.Add(manualShell); manualRow.Children.Add(addBtn);

        pickerHost = new StackPanel { Margin = new Thickness(0, 6, 0, 0) };

        visionPicker = new MacInlinePicker(Loc.T("Relay_VisionModel"), [], 0, i =>
        {
            if (i >= 0 && i < catalog.Count) visionModel = catalog[i];
            RefreshCatalog(refreshRolesOnly: true);
        });
        plannerPicker = new MacInlinePicker(Loc.T("Relay_PlannerModel"), [], 0, i =>
        {
            if (i >= 0 && i < catalog.Count) plannerModel = catalog[i];
            RefreshCatalog(refreshRolesOnly: true);
        });
        visionWarn = SettingsChrome.MakeCaption("", 11);
        visionWarn.Foreground = new SolidColorBrush(SettingsChrome.StatusAmber);
        visionWarn.Margin = new Thickness(14, 4, 14, 0);

        var roleStack = new StackPanel { Spacing = 0, Margin = new Thickness(0, 8, 0, 0) };
        roleStack.Children.Add(SettingsChrome.MakeGroupedCard([visionPicker.Element, plannerPicker.Element], 36));
        roleStack.Children.Add(visionWarn);
        roleStack.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Relay_VisionModelSub") + "；" + Loc.T("Relay_PlannerModelSub")));

        var outer = new StackPanel { Spacing = 8, Margin = new Thickness(0, 4, 0, 0) };
        outer.Children.Add(headGrid);
        outer.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Relay_CatalogHint")));
        outer.Children.Add(SettingsChrome.MakeCard(catalogPanel, new Thickness(12, 8, 12, 8), 10));
        outer.Children.Add(manualRow);
        outer.Children.Add(pickerHost);
        outer.Children.Add(roleStack);
        return outer;
    }

    bool CommitManualBox()
    {
        var id = manualBox.Text.Trim();
        manualBox.Text = "";
        if (id.Length == 0) return false;
        AddModel(id);
        return true;
    }

    void AddModel(string id)
    {
        id = id.Trim();
        if (id.Length == 0) return;
        if (!catalog.Contains(id)) catalog.Add(id);
        if (string.IsNullOrEmpty(visionModel) || !catalog.Contains(visionModel)) visionModel = catalog[0];
        if (string.IsNullOrEmpty(plannerModel) || !catalog.Contains(plannerModel)) plannerModel = catalog[0];
    }

    string DefaultModel()
    {
        var dm = defaultModel.Trim();
        if (dm.Length > 0 && catalog.Contains(dm)) return dm;
        return catalog.FirstOrDefault() ?? "";
    }

    void RefreshCatalog(bool refreshRolesOnly = false)
    {
        if (visionModel.Length == 0 || !catalog.Contains(visionModel)) visionModel = DefaultModel();
        if (plannerModel.Length == 0 || !catalog.Contains(plannerModel)) plannerModel = DefaultModel();

        if (!refreshRolesOnly)
        {
            catalogPanel.Children.Clear();
            if (catalog.Count == 0) catalogPanel.Children.Add(SettingsChrome.MakeCaption(Loc.T("Relay_CatalogEmpty"), 12));
            foreach (var id in catalog.ToList())
            {
                var localId = id;
                var text = new TextBlock { Text = localId, FontSize = 12, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), TextWrapping = TextWrapping.Wrap, MaxWidth = 310, VerticalAlignment = VerticalAlignment.Center };
                var tags = new WrapPanel { Spacing = 6 };
                tags.Children.Add(text);
                if (localId == visionModel && visionModel.Length > 0) tags.Children.Add(SettingsChrome.MakePillBadge(Loc.T("Relay_TagVision"), VoiceParts.Accent));
                if (localId == plannerModel && plannerModel.Length > 0) tags.Children.Add(SettingsChrome.MakePillBadge(Loc.T("Relay_TagPlanner"), VoiceParts.Accent));

                var removeBtn = AppFormControls.MakeButton("", () =>
                {
                    catalog.Remove(localId);
                    if (defaultModel == localId) defaultModel = catalog.FirstOrDefault() ?? "";
                    RefreshCatalog();
                }, minWidth: 26);
                removeBtn.Height = 24; removeBtn.MinHeight = 24; removeBtn.Padding = new Thickness(0);
                removeBtn.Content = new FontIcon { Glyph = "\uE711", FontSize = 10, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
                Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(removeBtn, $"{Loc.T("Relay_Remove")} {localId}");

                var row = new Grid { ColumnSpacing = 8, Padding = new Thickness(2, 3, 2, 3), VerticalAlignment = VerticalAlignment.Center };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(32) });
                Grid.SetColumn(tags, 0); Grid.SetColumn(removeBtn, 1);
                row.Children.Add(tags); row.Children.Add(removeBtn);
                catalogPanel.Children.Add(row);
            }
        }

        if (catalog.Count == 0)
        {
            visionPicker.SetItems([Loc.T("Relay_PickFromCatalogFirst")], 0);
            plannerPicker.SetItems([Loc.T("Relay_PickFromCatalogFirst")], 0);
            visionWarn.Text = "";
            return;
        }
        var items = catalog.ToArray();
        visionPicker.SetItems(items, Math.Max(0, Array.IndexOf(items, visionModel)));
        plannerPicker.SetItems(items, Math.Max(0, Array.IndexOf(items, plannerModel)));
        visionWarn.Text = visionModel.Length == 0 ? "" : NonVisionWarning(visionModel);
    }

    static string NonVisionWarning(string model)
    {
        var m = model.ToLowerInvariant();
        if (new[] { "embed", "bge-", "rerank", "whisper", "tts", "transcribe", "stable-diffusion", "flux" }.Any(k => m.Contains(k)))
            return Loc.T("Relay_VisionWarnStrong");
        if (new[] { "vl", "vision", "4o", "4.1", "gemini", "claude-3", "claude-sonnet", "claude-opus", "claude-haiku", "4v", "4.5v", "4.6v", "pixtral", "llava", "internvl", "qvq", "omni" }.Any(k => m.Contains(k)))
            return "";
        return Loc.T("Relay_VisionCheckHint");
    }

    async Task FetchModelsAsync()
    {
        if (isBusy || urlBox.Text.Trim().Length == 0) return;
        SetBusy(true);
        resultPanel.Children.Clear();
        var r = await RelayClient.Models(service, Body(false));
        SetBusy(false);
        if (r is null) { ShowError(Loc.T("Relay_NoAnswer")); return; }

        if (r.Ok == true && r.Models is { Count: > 0 } ids)
        {
            ApplyDetectedFormat(r.Format, r.Auth);
            ShowInlinePicker(ids, FormatFullLabel(r.Format));
            return;
        }

        pickerHost.Children.Clear();
        var err = r.Error ?? r.Hint ?? Loc.T("Relay_ModelsEmpty");
        AppendResult(string.Join("\n", new[] { r.Error, r.Hint }.Where(s => !string.IsNullOrWhiteSpace(s)).DefaultIfEmpty(err)!), SettingsChrome.StatusRed);
    }

    void ShowInlinePicker(List<string> ids, string formatLabel)
    {
        pickerHost.Children.Clear();
        var panel = RelayModelPicker.BuildPanel(ids, catalog, formatLabel, chosen =>
        {
            var fetched = new HashSet<string>(ids, StringComparer.Ordinal);
            // Keep models added by hand or from an earlier source that this listing does not contain; merge in ticks.
            var merged = new List<string>();
            foreach (var m in catalog) if (!fetched.Contains(m) && !merged.Contains(m)) merged.Add(m);
            foreach (var m in chosen) if (!merged.Contains(m)) merged.Add(m);
            catalog.Clear();
            catalog.AddRange(merged);
            if (catalog.Count > 0 && !catalog.Contains(defaultModel)) defaultModel = catalog[0];
            pickerHost.Children.Clear();
            RefreshCatalog();
            resultPanel.Children.Clear();
            AppendResult(Loc.Format("Relay_CatalogUpdated", catalog.Count), SettingsChrome.StatusGreen);
        }, () =>
        {
            pickerHost.Children.Clear();
            AppendResult(Loc.Format("Relay_ModelsFound", ids.Count), SettingsChrome.TextSecondary);
        });
        pickerHost.Children.Add(panel);
    }
}
