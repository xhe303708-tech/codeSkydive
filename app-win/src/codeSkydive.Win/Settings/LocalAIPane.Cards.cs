using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>UI builders for the Local AI pane: model card, runtime row, storage/network and advanced cards.</summary>
internal sealed partial class LocalAIPane
{
    Border BuildModelCard()
    {
        modelDetail = new TextBlock
        {
            Text = LocalAiStrings.T("LocalAi_MaiuiDetail"),
            FontSize = 12, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary)
        };
        modelBadgeText = new TextBlock { FontSize = 12, VerticalAlignment = VerticalAlignment.Center };

        var badges = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        badges.Children.Add(SettingsChrome.MakePillBadge(LocalAiStrings.T("LocalAi_BadgeRecommended"), SettingsChrome.TextSecondary));
        badges.Children.Add(SettingsChrome.MakePillBadge(LocalAiStrings.T("LocalAi_BadgeLanguage"), SettingsChrome.TextSecondary));
        badges.Children.Add(SettingsChrome.MakePillBadge(LocalAiStrings.T("LocalAi_BadgeLightweight"), SettingsChrome.TextSecondary));

        var head = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, VerticalAlignment = VerticalAlignment.Center };
        head.Children.Add(new TextBlock { Text = LocalAiStrings.T("LocalAi_MaiuiName"), FontSize = 13, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, VerticalAlignment = VerticalAlignment.Center });
        head.Children.Add(badges);
        head.Children.Add(modelBadgeText);

        var facts = new TextBlock
        {
            Text = $"{LocalAiStrings.T("LocalAi_ModelSizeLabel")}  ·  {LocalAiStrings.T("LocalAi_VramLabel")}  ·  {LocalAiStrings.T("LocalAi_LicenseLabel")}",
            FontSize = 11, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary)
        };
        // A drawn bar: a WinUI ProgressBar created in code inside a settings card fails with a stowed exception.
        modelProgress = new Border
        {
            Visibility = Visibility.Collapsed,
            Height = 6,
            Margin = new Thickness(0, 4, 0, 0),
            CornerRadius = new CornerRadius(3),
            Background = new SolidColorBrush(SettingsChrome.Hex(0xE2ECFA)),
            HorizontalAlignment = HorizontalAlignment.Stretch,
            Child = new Border
            {
                CornerRadius = new CornerRadius(3),
                HorizontalAlignment = HorizontalAlignment.Left,
                Width = 0,
                Background = new SolidColorBrush(SettingsChrome.Hex(0x0A84FF)),
            },
        };
        modelProgress.SizeChanged += (_, e) =>
        {
            if (modelProgress.Child is Border fill) fill.Width = e.NewSize.Width * modelProgressFrac;
        };

        modelInstallBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Install"), () => _ = InstallModelAsync());
        modelCancelBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Cancel"), () => _ = CancelModelAsync());
        modelResumeBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Resume"), () => _ = ResumeModelAsync());
        modelRemoveBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Remove"), OnModelRemoveClick);

        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        buttons.Children.Add(modelInstallBtn);
        buttons.Children.Add(modelCancelBtn);
        buttons.Children.Add(modelResumeBtn);
        buttons.Children.Add(modelRemoveBtn);

        modelCard = SettingsChrome.MakeGroupedCard([head, modelDetail, facts, modelProgress, buttons]);
        return modelCard;
    }

    Border BuildRuntimeRow()
    {
        runtimeStatus = new TextBlock { FontSize = 12, VerticalAlignment = VerticalAlignment.Center };
        runtimeInstallBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_RuntimeInstall"), () => _ = InstallRuntimeAsync());
        runtimeCancelBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Cancel"), () => _ = CancelRuntimeAsync());
        runtimeRemoveBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_RuntimeRemove"), OnRuntimeRemoveClick);
        releaseBtn = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_ReleaseNow"), () => _ = ReleaseAsync());

        var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        actions.Children.Add(runtimeInstallBtn);
        actions.Children.Add(runtimeCancelBtn);
        actions.Children.Add(runtimeRemoveBtn);
        actions.Children.Add(releaseBtn);

        var rows = new List<UIElement>
        {
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_RuntimeName"), runtimeStatus, LocalAiStrings.T("LocalAi_RuntimeHint")),
            actions,
        };
        return SettingsChrome.MakeGroupedCard(rows);
    }

    Border BuildStorageNetworkCard()
    {
        var modeLabels = new[]
        {
            LocalAiStrings.T("LocalAi_ModeHybrid"), LocalAiStrings.T("LocalAi_ModeCloudPerceive"), LocalAiStrings.T("LocalAi_ModeLocalOnly"),
        };
        modePopupBtn = MakePopup(modeLabels, 0, i =>
        {
            if (!hydrated) return;
            _ = SaveSettingsAsync(new Dictionary<string, object?> { ["mode"] = ModeIds[i] });
        }, out modePopupLabel);

        var mirrorLabels = new[]
        {
            LocalAiStrings.T("LocalAi_MirrorAuto"), LocalAiStrings.T("LocalAi_MirrorChina"), LocalAiStrings.T("LocalAi_MirrorOfficial"),
        };
        mirrorPopupBtn = MakePopup(mirrorLabels, 0, i =>
        {
            if (!hydrated) return;
            _ = SaveSettingsAsync(new Dictionary<string, object?> { ["mirrorMode"] = MirrorIds[i] });
        }, out mirrorPopupLabel);

        var idleLabels = new[]
        {
            LocalAiStrings.T("LocalAi_Idle10"), LocalAiStrings.T("LocalAi_Idle5"), LocalAiStrings.T("LocalAi_Idle30"), LocalAiStrings.T("LocalAi_IdleNever"),
        };
        idlePopupBtn = MakePopup(idleLabels, 0, i =>
        {
            if (!hydrated) return;
            _ = SaveSettingsAsync(new Dictionary<string, object?> { ["idleMinutes"] = int.Parse(IdleIds[i]) });
        }, out idlePopupLabel);

        storageBox = SettingsChrome.MakeMacTextField("", LocalAiStrings.T("LocalAi_StorageDirPlaceholder"), 320);
        var storageSave = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Save"), () =>
            _ = SaveSettingsAsync(new Dictionary<string, object?> { ["storageDir"] = storageBox.Text.Trim() }));
        var storageRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        storageRow.Children.Add(storageBox);
        storageRow.Children.Add(storageSave);

        groundingSwitch = SettingsChrome.MakeMacSwitch(true, on =>
        {
            if (hydrated) _ = SaveSettingsAsync(new Dictionary<string, object?> { ["enableLocalGrounding"] = on });
        });
        monitorSwitch = SettingsChrome.MakeMacSwitch(true, on =>
        {
            if (hydrated) _ = SaveSettingsAsync(new Dictionary<string, object?> { ["enableLocalMonitor"] = on });
        });
        replaySwitch = SettingsChrome.MakeMacSwitch(false, on =>
        {
            if (hydrated) _ = SaveSettingsAsync(new Dictionary<string, object?> { ["replayCacheEnabled"] = on });
        });

        statusText = new TextBlock { FontSize = 11, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(SettingsChrome.StatusRed) };

        var rows = new List<UIElement>
        {
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_ModeSection"), modePopupBtn, LocalAiStrings.T("LocalAi_ModeHybridDesc")),
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_MirrorMode"), mirrorPopupBtn),
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_IdleRelease"), idlePopupBtn, LocalAiStrings.T("LocalAi_IdleReleaseNote")),
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_StorageDir"), storageRow),
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_GroundingToggle"), groundingSwitch),
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_MonitorToggle"), monitorSwitch),
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_ReplayToggle"), replaySwitch),
            statusText,
        };
        return SettingsChrome.MakeGroupedCard(rows);
    }

    static Button MakePopup(string[] labels, int idx, Action<int> onPick, out TextBlock label)
    {
        var popup = SettingsChrome.MakeMacPopup(labels, idx, onPick);
        var row = (StackPanel)popup.Content;
        label = (TextBlock)row.Children[0];
        return popup;
    }

    Border BuildAdvancedCard()
    {
        endpointBox = SettingsChrome.MakeMacTextField("", LocalAiStrings.T("LocalAi_CustomEndpoint"), 320);
        var save = SettingsChrome.MakeMacButton(LocalAiStrings.T("LocalAi_Save"), () =>
            _ = SaveSettingsAsync(new Dictionary<string, object?> { ["customLocalBaseUrl"] = endpointBox.Text.Trim() }));
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        row.Children.Add(endpointBox);
        row.Children.Add(save);
        return SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(LocalAiStrings.T("LocalAi_CustomEndpoint"), row, LocalAiStrings.T("LocalAi_CustomEndpointHint")),
        ]);
    }
}
