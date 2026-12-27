using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using codeSkydive.Win.Settings;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.CommandBar;

/// <summary>Option rows for the Model, Voice and Permissions sections of <see cref="HudQuickMenu"/>.</summary>
internal sealed partial class HudQuickMenu
{
    static Button SubItem(Button b) { b.Margin = new Thickness(14, 0, 0, 0); return b; }

    void FillModel(StackPanel host)
    {
        var d = model.Health?.Decider;
        var mode = d?.Decider ?? "auto";
        var delegating = d?.Delegating ?? false;
        var liveOn = (d?.Realtime ?? false) && !delegating;
        var provider = d?.Provider ?? "";
        var planners = (d?.Providers ?? []).Where(p => p.Kind != "streaming").ToList();
        var localModelListed = !liveOn && !delegating && mode == "local" && planners.Any(p => p.Name == provider);

        host.Children.Add(HudQuickRows.Option(Loc.T("Agent_Auto"), mode == "auto" && !delegating && !liveOn,
            clicked => PickModel(clicked, Loc.T("Agent_Auto"), new() { ["decider"] = "auto", ["realtime"] = false })));
        host.Children.Add(HudQuickRows.Option(Loc.T("Agent_McpOnly"), mode == "mcp" && !delegating && !liveOn,
            clicked => PickModel(clicked, Loc.T("Agent_McpOnly"), new() { ["decider"] = "mcp", ["realtime"] = false })));
        host.Children.Add(HudQuickRows.Option(Loc.T("Agent_OpenCode"), mode == "opencode",
            clicked => PickModel(clicked, Loc.T("Agent_OpenCode"), new() { ["decider"] = "opencode", ["realtime"] = false })));
        host.Children.Add(HudQuickRows.Option(Loc.T("Agent_BuiltIn"), mode == "local" && !delegating && !liveOn && !localModelListed,
            clicked => PickModel(clicked, Loc.T("Agent_BuiltIn"), new() { ["decider"] = "local", ["realtime"] = false })));

        if (d?.Bridges is { Count: > 0 } bridges)
        {
            host.Children.Add(HudQuickRows.Label(Loc.T("Agent_Attached"), ""));
            foreach (var b in bridges)
            {
                var captured = b;
                var label = captured.Label;
                host.Children.Add(SubItem(HudQuickRows.Option(label, delegating && captured.Active,
                    clicked => PickModel(clicked, label, new() { ["decider"] = "auto", ["bridge_id"] = captured.Id, ["realtime"] = false }), null)));
            }
        }

        if (planners.Count > 0)
        {
            host.Children.Add(HudQuickRows.Label(Loc.T("Agent_BuiltInModel"), ""));
            foreach (var p in planners)
            {
                var captured = p;
                var selected = !liveOn && !delegating && mode == "local" && provider == captured.Name;
                host.Children.Add(SubItem(HudQuickRows.Option(captured.Model, selected,
                    clicked => PickModel(clicked, captured.Model, new() { ["decider"] = "local", ["provider"] = captured.Name }),
                    null, SourceWord(captured))));
            }
        }

        var lives = (d?.Providers ?? []).Where(p => p.Kind == "streaming").ToList();
        if (lives.Count > 0)
        {
            host.Children.Add(HudQuickRows.Label(Loc.T("Agent_LiveVideo"), ""));
            host.Children.Add(SubItem(HudQuickRows.Option(Loc.T("Key_Off"), !liveOn,
                clicked => PickModel(clicked, null, new() { ["realtime"] = false }), null)));
            foreach (var p in lives)
            {
                var captured = p;
                var label = captured.Label ?? captured.Model;
                host.Children.Add(SubItem(HudQuickRows.Option(label, liveOn && provider == captured.Name,
                    clicked => PickModel(clicked, label, new() { ["realtime"] = true, ["provider"] = captured.Name }), null)));
            }
        }

        host.Children.Add(HudQuickRows.Separator());
        host.Children.Add(HudQuickRows.NavRow(HudStrings.T("Menu_ModelSettings"), "\uE713", () =>
        {
            onCloseCard();
            SettingsPanes.Request(SettingsPaneId.Model);
            onOpenSettings();
        }));
    }

    async void PickModel(Button clicked, string? modeLabel, Dictionary<string, object?> body)
    {
        PreviewPick(clicked);
        if (!string.IsNullOrEmpty(modeLabel))
            foreach (var s in sections) if (s.Key == "model") s.Header.ValueText.Text = modeLabel!;
        await model.SetDeciderAsync(body);
        dispatcher.TryEnqueue(RefreshOpenSection);
    }

    static string SourceWord(DeciderStatus.ProviderInfo p) => (p.Source ?? (p.Kind == "hosted" ? "key" : p.Kind)) switch
    {
        "cloud" => Loc.T("Agent_SourceCloud"),
        "local" => Loc.T("Agent_SourceLocal"),
        _ => Loc.T("Agent_SourceKey"),
    };

    void FillVoice(StackPanel host)
    {
        LocalVoiceModels.Shared.Refresh();
        var prefs = AppPrefs.Shared;
        var engine = prefs.SpeechEngine;
        var doubaoReady = DoubaoToken.IsReady(prefs.DoubaoAppId);

        host.Children.Add(PickEngine(Loc.T("VoiceMenu_Windows"), "windows", engine == "windows"));
        host.Children.Add(HudQuickRows.Option(Loc.T("VoiceMenu_Doubao"), engine == "doubao",
            _ =>
            {
                AppPrefs.Shared.SpeechEngine = "doubao"; AppPrefs.Shared.Save();
                if (!doubaoReady) CloseAndOpenVoiceSettings();
            }, null, doubaoReady ? null : Loc.T("VoiceMenu_SetUp")));
        foreach (var m in LocalVoiceModels.Shared.Installed)
        {
            var id = LocalVoiceModels.Prefix + m.Id;
            host.Children.Add(PickEngine(m.DisplayName, id, engine == id, Loc.T("Voice_Local")));
        }
        host.Children.Add(HudQuickRows.NavRow(HudStrings.T("VoiceMenu_Download"), "\uE896", CloseAndOpenVoiceSettings));

        if (engine != "doubao" && LocalVoiceModels.ModelId(engine) is null)
        {
            host.Children.Add(HudQuickRows.Label(Loc.T("VoiceMenu_Language"), ""));
            host.Children.Add(SubItem(PickLanguage(Loc.T("Voice_Automatic"), SpeechLanguages.Automatic)));
            var ids = new List<string> { "zh-CN", "en-US" };
            if (prefs.SpeechLanguage.Length > 0 && !ids.Contains(prefs.SpeechLanguage)) ids.Add(prefs.SpeechLanguage);
            foreach (var id in ids) host.Children.Add(SubItem(PickLanguage(SpeechLanguages.Name(id), id)));
        }
        host.Children.Add(HudQuickRows.Separator());
        host.Children.Add(HudQuickRows.NavRow(HudStrings.T("Menu_VoiceSettings"), "\uE713", CloseAndOpenVoiceSettings));
    }

    Button PickEngine(string title, string engine, bool selected, string? detail = null) =>
        HudQuickRows.Option(title, selected, clicked =>
        {
            AppPrefs.Shared.SpeechEngine = engine;
            AppPrefs.Shared.Save();
            PreviewPick(clicked);
            RefreshOpenSection();
        }, null, detail);

    Button PickLanguage(string title, string id) =>
        HudQuickRows.Option(title, AppPrefs.Shared.SpeechLanguage == id, clicked =>
        {
            AppPrefs.Shared.SpeechLanguage = id;
            AppPrefs.Shared.Save();
            PreviewPick(clicked);
            RefreshOpenSection();
        }, null);

    void FillPermission(StackPanel host)
    {
        foreach (var mode in ExecutionPolicy.Modes)
        {
            var captured = mode;
            host.Children.Add(HudQuickRows.Option(
                OverhaulStrings.PermissionTitle(captured),
                model.PermissionMode == captured,
                clicked =>
                {
                    model.SetPermissionMode(captured);
                    PreviewPick(clicked);
                    RefreshOpenSection();
                },
                OverhaulStrings.PermissionSubtitle(captured)));
        }
    }
}
