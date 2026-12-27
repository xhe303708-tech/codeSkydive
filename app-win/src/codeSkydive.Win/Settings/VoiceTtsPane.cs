using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.CommandBar;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>
/// "Voice output (it speaks)" section of Settings > Voice. Popups hydrate once; polls refresh the model
/// rows only when their state signature actually changes and never while the pointer is inside them.
/// </summary>
internal sealed partial class VoicePane
{
    static readonly string[] EngineIds = ["auto", "local", "system", "cloud"];
    static readonly string[] ModeIds = ["final", "steps", "off"];

    readonly SpeechSynthesisClient ttsClient = new();
    TtsStatus? ttsStatus;
    DispatcherTimer? ttsPoll;
    bool hydrated;
    bool busy;
    string lastModelsSig = "";
    string activeModelId = "";

    TextBlock? engineLabel;
    TextBlock? modeLabel;
    MacSwitch? approvalsSwitch;
    UIElement? cloudRow;
    TextBox? cloudModelBox;
    TextBlock? cloudCaption;
    StackPanel? modelsHost;

    UIElement BuildTtsSection()
    {
        var section = new StackPanel { Spacing = 10 };
        section.Children.Add(SettingsChrome.MakeSectionLabel(TtsStrings.T("Tts_SectionOutput")));
        section.Children.Add(SettingsChrome.MakeCaption(TtsStrings.T("Tts_OutputSubtitle")));

        cloudRow = CloudRow();
        section.Children.Add(SettingsChrome.MakeGroupedCard([EngineRow(), ModeRow(), ApprovalsRow(), cloudRow]));

        modelsHost = new StackPanel { Spacing = 10, Margin = new Thickness(0, 4, 0, 0) };
        SettingsRefreshGuard.Track(modelsHost);
        section.Children.Add(modelsHost);

        ttsPoll = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        ttsPoll.Tick += async (_, _) => await RefreshTtsAsync();
        section.Loaded += OnTtsSectionLoaded;
        section.Unloaded += (_, _) => ttsPoll.Stop();
        return section;
    }

    void OnTtsSectionLoaded(object sender, RoutedEventArgs e)
    {
        _ = RefreshTtsAsync();
        ttsPoll?.Start();
    }

    static int IndexOf(string[] ids, string value) => Math.Max(0, Array.IndexOf(ids, value));

    UIElement EngineRow()
    {
        var labels = EngineIds.Select(TtsEngineLabel).ToArray();
        var popup = MakeTtsPopup(labels, IndexOf(EngineIds, ttsStatus?.Engine ?? "auto"), i =>
        {
            _ = PostConfig(new Dictionary<string, object?> { ["engine"] = EngineIds[i] });
        }, out engineLabel);
        return SettingsChrome.MakeLabeledRow(TtsStrings.T("Tts_Engine"), popup);
    }

    static string TtsEngineLabel(string id) => id switch
    {
        "system" => TtsStrings.T("Tts_EngineSystem"),
        "local" => TtsStrings.T("Tts_EngineLocal"),
        "cloud" => TtsStrings.T("Tts_EngineCloud"),
        _ => TtsStrings.T("Tts_EngineAuto"),
    };

    UIElement ModeRow()
    {
        var labels = ModeIds.Select(ModeLabel).ToArray();
        var popup = MakeTtsPopup(labels, IndexOf(ModeIds, ttsStatus?.SpeakMode ?? "final"), i =>
        {
            _ = PostConfig(new Dictionary<string, object?> { ["speakMode"] = ModeIds[i] });
        }, out modeLabel);
        return SettingsChrome.MakeLabeledRow(TtsStrings.T("Tts_ModeLabel"), popup);
    }

    static string ModeLabel(string id) => id switch
    {
        "steps" => TtsStrings.T("Tts_ModeSteps"),
        "off" => TtsStrings.T("Tts_ModeOff"),
        _ => TtsStrings.T("Tts_ModeFinal"),
    };

    UIElement ApprovalsRow()
    {
        approvalsSwitch = SettingsChrome.MakeMacSwitch(ttsStatus?.SpeakApprovals ?? true, on =>
        {
            if (hydrated) _ = PostConfig(new Dictionary<string, object?> { ["speakApprovals"] = on });
        });
        return SettingsChrome.MakeLabeledRow(TtsStrings.T("Tts_SpeakApprovals"), approvalsSwitch);
    }

    UIElement CloudRow()
    {
        cloudCaption = SettingsChrome.MakeCaption(ttsStatus?.CloudSupported == true ? TtsStrings.T("Tts_CloudOk") : TtsStrings.T("Tts_CloudBad"));
        var probe = SettingsChrome.MakeMacButton(TtsStrings.T("Tts_CloudProbe"), async () =>
        {
            try
            {
                cloudCaption.Text = TtsStrings.T("Tts_Probing");
                var (supported, reason) = await ttsClient.CloudProbeAsync();
                cloudCaption.Text = supported ? TtsStrings.T("Tts_CloudOk") : TtsStrings.T("Tts_CloudBad");
                if (!string.IsNullOrEmpty(reason)) cloudCaption.Text += $" · {reason}";
            }
            catch (Exception ex) { cloudCaption.Text = $"{TtsStrings.T("Tts_CloudBad")} · {ex.Message}"; }
            await RefreshTtsAsync();
        });
        var right = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        right.Children.Add(probe);
        right.Children.Add(cloudCaption);

        cloudModelBox = SettingsChrome.MakeMacTextField(ttsStatus?.CloudModel ?? "tts-1", "tts-1", 160);
        cloudModelBox.LosingFocus += (_, _) =>
        {
            var model = cloudModelBox.Text.Trim();
            if (!string.IsNullOrEmpty(model)) _ = PostConfig(new Dictionary<string, object?> { ["cloudModel"] = model });
        };

        var stack = new StackPanel { Spacing = 2 };
        stack.Children.Add(SettingsChrome.MakeLabeledRow(TtsStrings.T("Tts_EngineCloud"), right));
        stack.Children.Add(SettingsChrome.MakeLabeledRow(TtsStrings.T("Tts_CloudModel"), cloudModelBox));
        stack.Children.Add(SettingsChrome.MakeGroupFooter(TtsStrings.T("Tts_CloudCost")));
        return stack;
    }

    static Button MakeTtsPopup(string[] labels, int idx, Action<int> onPick, out TextBlock label)
    {
        var popup = SettingsChrome.MakeMacPopup(labels, idx, onPick);
        var row = (StackPanel)popup.Content;
        label = (TextBlock)row.Children[0];
        return popup;
    }

    async Task PostConfig(Dictionary<string, object?> body)
    {
        try { await ttsClient.PostConfigAsync(body); } catch { }
        await RefreshTtsAsync();
    }

    async Task RefreshTtsAsync()
    {
        if (busy) return;
        busy = true;
        try
        {
            try { ttsStatus = await ttsClient.GetStatusAsync(); } catch { ttsStatus = null; }
            ApplyStatus();
        }
        catch { }
        finally { busy = false; }
    }

    void ApplyStatus()
    {
        var status = ttsStatus;
        if (!hydrated && status is not null)
        {
            hydrated = true;
            if (engineLabel is not null) engineLabel.Text = TtsEngineLabel(EngineIds[IndexOf(EngineIds, status.Engine)]);
            if (modeLabel is not null) modeLabel.Text = ModeLabel(ModeIds[IndexOf(ModeIds, status.SpeakMode)]);
            approvalsSwitch?.SetOn(status.SpeakApprovals);
            if (cloudModelBox is not null && string.IsNullOrEmpty(cloudModelBox.Text)) cloudModelBox.Text = status.CloudModel;
        }
        if (status is not null)
        {
            if (engineLabel is not null)
            {
                var et = TtsEngineLabel(EngineIds[IndexOf(EngineIds, status.Engine)]);
                if (engineLabel.Text != et) engineLabel.Text = et;
            }
            if (modeLabel is not null)
            {
                var mt = ModeLabel(ModeIds[IndexOf(ModeIds, status.SpeakMode)]);
                if (modeLabel.Text != mt) modeLabel.Text = mt;
            }
        }
        if (cloudRow is not null)
            cloudRow.Visibility = status?.CloudSupported == true ? Visibility.Visible : Visibility.Collapsed;
        if (modelsHost is null) return;

        var sig = status is null ? "none" : string.Join("|", status.Models.Select(m =>
            $"{m.Id}:{m.Installed}:{m.Downloading}:{m.Progress:0.00}:{m.Error}")) + $"|active:{ActiveTtsId(status)}";
        if (sig == lastModelsSig) return;
        lastModelsSig = sig;
        SettingsRefreshGuard.RunOrDefer(modelsHost, () => RenderModels(status));
    }

    /// <summary>The local model the service is actually using: the configured one when installed, else the
    /// first installed one (src/voice/tts-routes.js installedModel). No local model is in use on system/cloud.</summary>
    static string ActiveTtsId(TtsStatus? status)
    {
        if (status is null || (status.Engine != "auto" && status.Engine != "local")) return "";
        var installed = status.Models.Where(m => m.Installed).ToList();
        return installed.FirstOrDefault(m => m.Id == status.ModelId)?.Id ?? installed.FirstOrDefault()?.Id ?? "";
    }

    void RenderModels(TtsStatus? status)
    {
        if (modelsHost is null) return;
        modelsHost.Children.Clear();
        if (status is null) return;
        activeModelId = ActiveTtsId(status);
        foreach (var m in status.Models) modelsHost.Children.Add(ModelRow(m));
    }

    async Task ToggleModelUseAsync(string id, bool inUse)
    {
        // "Use" pins this local model; "Stop using" returns playback to the system voice without deleting it.
        await PostConfig(inUse
            ? new Dictionary<string, object?> { ["engine"] = "system" }
            : new Dictionary<string, object?> { ["modelId"] = id, ["engine"] = "local" });
        // PostConfig's guarded refresh is deferred while the pointer sits over the cards; an explicit click
        // should flip 使用/取消使用 immediately.
        RenderModels(ttsStatus);
    }

    Border ModelRow(TtsModelInfo m)
    {
        var title = new TextBlock { Text = m.Name, FontSize = 14, FontWeight = VoiceParts.Semibold, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary) };
        var detail = new TextBlock
        {
            Text = m.SizeMb > 0 ? VoiceParts.Megabytes((long)(m.SizeMb * 1_000_000)) : "",
            FontSize = 12, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary), TextWrapping = TextWrapping.Wrap
        };
        if (!string.IsNullOrEmpty(m.Error)) detail.Text += $" · {m.Error}";
        var body = new StackPanel { Spacing = 3, VerticalAlignment = VerticalAlignment.Center };
        body.Children.Add(title);
        body.Children.Add(detail);

        var trailing = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        if (m.Downloading)
        {
            trailing.Children.Add(VoiceParts.Progress(m.Progress, 90));
            trailing.Children.Add(SettingsChrome.MakeMacButton(TtsStrings.T("Tts_ModelCancel"), () => _ = ttsClient.CancelModelAsync(m.Id).ContinueWith(_ => RefreshTtsAsync())));
        }
        else if (!m.Installed)
        {
            trailing.Children.Add(SettingsChrome.MakeMacButton(TtsStrings.T("Tts_ModelDownload"), () => _ = ttsClient.InstallModelAsync(m.Id).ContinueWith(_ => RefreshTtsAsync())));
        }
        else
        {
            var inUse = m.Id == activeModelId;
            trailing.Children.Add(SettingsChrome.MakeMacButton(
                TtsStrings.T(inUse ? "Tts_ModelUnuse" : "Tts_ModelUse"),
                () => _ = ToggleModelUseAsync(m.Id, inUse)));
            trailing.Children.Add(SettingsChrome.MakeMacButton(TtsStrings.T("Tts_TryListen"), async () =>
            {
                try { await SpeechOutput.Shared.SpeakTextAsync(TtsStrings.T("Tts_TestPhrase")); } catch { }
            }));
        }

        var top = new Grid { ColumnSpacing = 12 };
        top.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        top.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(body, 0);
        Grid.SetColumn(trailing, 1);
        top.Children.Add(body);
        top.Children.Add(trailing);
        return new Border
        {
            Padding = new Thickness(16, 12, 16, 12),
            CornerRadius = new CornerRadius(12),
            Background = new SolidColorBrush(SettingsChrome.BgCard),
            BorderBrush = new SolidColorBrush(SettingsChrome.BorderSubtle),
            BorderThickness = new Thickness(1),
            Child = top,
        };
    }
}
