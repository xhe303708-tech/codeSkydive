using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.CommandBar;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Settings &gt; Model, as the macOS ModelSettings.swift: the providers in config.json, a pasted API key per provider
/// (Credential Manager, <see cref="ModelKeys"/>; the key environment variable stays as the advanced option), and the
/// agent settings. Adding or removing a provider redraws the pane so "Active provider" names the one being edited.
/// </summary>
internal static class ModelPane
{
    /// <summary>The user picked or added a provider since the last save: Save then makes that pick take effect (#45).</summary>
    static bool picked;

    public static UIElement Build(ConfigStore config, ServiceSupervisor supervisor)
    {
        var host = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
        void Fill(string? note = null) => host.Content = Content(config, supervisor, Fill, note, OpenEditor);
        void OpenEditor(RelayProvider? p, List<string> names, string? visionModel, string? plannerModel)
        {
            // Swap the whole Model settings pane to the in-app relay page; back/save returns here.
            host.Content = RelayDialog.BuildPage(supervisor.BaseUri, p, names, visionModel, plannerModel, saved =>
            {
                if (saved) config.Load();
                Fill(null);
            });
        }
        Fill();
        return host;
    }

    static UIElement Content(ConfigStore config, ServiceSupervisor supervisor, Action<string?> redraw, string? note,
        Action<RelayProvider?, List<string>, string?, string?>? openEditor = null)
    {
        var root = new StackPanel { Spacing = 4 };
        // Relays and custom APIs first (RelayPane): a switch there reloads config.json and redraws this pane.
        root.Children.Add(RelayPane.Build(config, supervisor, () => redraw(null), openEditor));
        root.Children.Add(RelayParts.GeekSectionLabel(Loc.T("Model_ProviderSection")));

        var active = config.GetActive();
        var providerNames = config.Providers.Select(p => p.Name).ToArray();
        var nameBox = SettingsChrome.MakeMacTextField(active?.Name ?? "", "", 220);
        var urlBox = SettingsChrome.MakeMacTextField(active?.BaseUrl ?? "", "", 250);
        var modelBox = SettingsChrome.MakeMacTextField(active?.Model ?? "", "", 220);
        var convIdx = Math.Max(0, Array.IndexOf(ConfigStore.Conventions, active?.Convention ?? "norm1000"));
        var convPopup = SettingsChrome.MakeMacPopup(ConfigStore.Conventions, convIdx, i => convIdx = i);
        var streamVal = active?.Stream ?? true;
        var streamSwitch = SettingsChrome.MakeMacSwitch(streamVal, on => streamVal = on);
        var envBox = SettingsChrome.MakeMacTextField(active?.ApiKeyEnv ?? "", Loc.T("Model_ApiKeyPlaceholder"), 220);
        var keyRow = KeyRow(active?.Name ?? "", out var keyBox, () => redraw(Loc.T("Model_KeyRemoved")));

        // Edits so far go into the provider being shown (not yet to disk), so a redraw keeps them.
        void CommitProvider()
        {
            if (config.GetActive() is not { } cur) return;
            var oldName = cur.Name;
            var modelChanged = cur.Model.Trim() != modelBox.Text.Trim();
            cur.Name = nameBox.Text.Trim();
            cur.BaseUrl = urlBox.Text.Trim();
            cur.Model = modelBox.Text.Trim();
            // Only a model edit typed into this box overrides the role bindings; untouched edits keep
            // the separate vision/planner model picks made in the model catalog dialog above.
            if (modelChanged)
            {
                if (cur.Name == config.ActiveProvider || config.ActiveProvider == oldName) config.VisionModel = cur.Model;
                if (cur.Name == config.AgentProvider || config.AgentProvider == oldName) config.AgentModel = cur.Model;
            }
            cur.Convention = ConfigStore.Conventions[Math.Max(0, convIdx)];
            cur.Stream = streamVal;
            cur.ApiKeyEnv = envBox.Text.Trim();
            if (cur.Name.Length > 0) ModelKeys.Rename(oldName, cur.Name);
            if (keyBox.Password.Trim().Length > 0) ModelKeys.Save(cur.Name.Length > 0 ? cur.Name : oldName, keyBox.Password);
            config.ActiveProvider = cur.Name;
        }

        var providerPopup = SettingsChrome.MakeMacPopup(providerNames, Math.Max(0, Array.IndexOf(providerNames, config.ActiveProvider)), i =>
        {
            if (i < 0 || i >= config.Providers.Count) return;
            CommitProvider();
            config.ActiveProvider = config.Providers[i].Name;
            config.AgentModel = ""; // never carry a previous provider's model override into the new one
            picked = true;
            redraw(null);
        });
        var providerBtns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        providerBtns.Children.Add(SettingsChrome.MakeMacButton(Loc.T("Model_AddProvider"), () => { CommitProvider(); config.AddProvider(); picked = true; redraw(null); }));
        providerBtns.Children.Add(SettingsChrome.MakeMacButton(Loc.T("Model_RemoveProvider"), () =>
        {
            if (config.GetActive() is { } cur) ModelKeys.Forget(cur.Name);
            config.RemoveActive();
            redraw(null);
        }, config.Providers.Count > 1));

        root.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(Loc.T("Model_ActiveProvider"), providerPopup),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_Name"), nameBox),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_BaseUrl"), urlBox),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_ModelName"), modelBox),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_Coordinates"), convPopup),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_Stream"), streamSwitch),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_ApiKey"), keyRow),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_ApiKeyEnv"), envBox),
            providerBtns
        ]));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Model_ApiKeyNote")));
        var commitLive = LiveVideoPane.Add(root, config);

        var agentHeader = SettingsChrome.MakeSectionLabel(Loc.T("Model_AgentSection"));
        agentHeader.Margin = new Thickness(14, 19, 0, 4);
        root.Children.Add(agentHeader);
        var deciderIdx = Math.Max(0, Array.IndexOf(ConfigStore.Deciders, config.Decider));
        var deciderPopup = SettingsChrome.MakeMacPopup([Loc.T("Agent_Auto"), Loc.T("Agent_McpOnly"), Loc.T("Agent_OpenCode"), Loc.T("Agent_BuiltIn")], deciderIdx, i => deciderIdx = i);
        var agyModelBox = SettingsChrome.MakeMacTextField(config.AntigravityModel, Loc.T("Model_AgyDefault"), 220);
        var speedIdx = Math.Max(0, Array.IndexOf(ConfigStore.Speeds, config.Speed));
        var speedPopup = SettingsChrome.MakeMacPopup([Loc.T("Model_SpeedFast"), Loc.T("Model_SpeedBalanced"), Loc.T("Model_SpeedThorough")], speedIdx, i => speedIdx = i);

        var instrStack = new StackPanel { Spacing = 6 };
        instrStack.Children.Add(new TextBlock { Text = Loc.T("Model_Instructions"), FontSize = 13, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary) });
        var instrBox = SettingsChrome.MakeMacTextField(config.Instructions, "", 300);
        instrBox.Width = double.NaN;
        instrBox.HorizontalAlignment = HorizontalAlignment.Stretch;
        instrBox.AcceptsReturn = true;
        instrBox.TextWrapping = TextWrapping.Wrap;
        instrBox.Height = 72;
        instrStack.Children.Add(instrBox);

        var statusNote = SettingsChrome.MakeGroupFooter(note ?? Loc.Format("Model_ConfigPath", config.ConfigPath));
        void CommitAll()
        {
            CommitProvider();
            // The planner prefers agent.provider (src/agent/runs.js plannerName): a model picked earlier in the
            // Agent menu would otherwise keep running after the user set up another one here.
            if (config.GetActive() is { } cur)
            {
                config.AgentProvider = cur.Name;
                // The model name shown in the Model box is the model that runs; clear stale agent.model overrides.
                var chosen = modelBox.Text.Trim();
                config.AgentModel = chosen;
                if (chosen.Length > 0) config.VisionModel = chosen;
            }
            config.Decider = ConfigStore.Deciders[Math.Max(0, deciderIdx)];
            config.AntigravityModel = agyModelBox.Text.Trim();
            config.Speed = ConfigStore.Speeds[Math.Max(0, speedIdx)];
            config.Instructions = instrBox.Text;
            commitLive();
        }
        var btnRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        btnRow.Children.Add(SettingsChrome.MakeMacButton(Loc.T("Common_Save"), async () =>
        {
            var newKey = keyBox.Password.Trim().Length > 0;
            CommitAll();
            if (!config.Save()) { statusNote.Text = config.Error ?? Loc.T("Common_Error"); return; }
            var hostedOff = await HostedOffForPick();
            if (supervisor.OwnsService) supervisor.RestartOwnedService(); // plain Save must apply model changes to the running service too
            redraw(hostedOff ? Loc.T("Model_HostedOff") : Loc.T(supervisor.OwnsService ? "Model_KeySavedRestart" : "Model_KeySavedExternal"));
        }));
        btnRow.Children.Add(SettingsChrome.MakeMacButton(Loc.T("Model_SaveRestart"), async () =>
        {
            CommitAll();
            if (!config.Save()) { statusNote.Text = config.Error ?? Loc.T("Common_Error"); return; }
            var hostedOff = await HostedOffForPick();
            supervisor.RestartOwnedService();
            redraw(Loc.T(hostedOff ? "Model_HostedOff" : "Common_Saved"));
        }, supervisor.OwnsService));

        root.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow(Loc.T("Model_Decider"), deciderPopup),
            SettingsChrome.MakeLabeledRow(OverhaulStrings.T("Model_AgyLabel"), agyModelBox),
            SettingsChrome.MakeLabeledRow(Loc.T("Model_Speed"), speedPopup),
            instrStack,
            btnRow
        ]));
        root.Children.Add(SettingsChrome.MakeGroupFooter(OverhaulStrings.T("Model_PriorityHint")));
        root.Children.Add(statusNote);
        root.Children.Insert(0, OpenCodeSection(config, supervisor, redraw, CommitAll));
        return root;
    }

    /// <summary>
    /// OpenCode CLI as the command-bar decider: install it when missing, then save agent.decider=opencode.
    /// The service starts the managed launcher (src/channel/opencode.js) on restart or through the decider API.
    /// </summary>
    static UIElement OpenCodeSection(ConfigStore config, ServiceSupervisor supervisor, Action<string?> redraw, Action commitAll)
    {
        var status = SettingsChrome.MakeCaption(Loc.T("Model_OpenCodeChecking"));
        var install = SettingsChrome.MakeMacButton(Loc.T("Model_OpenCodeInstall"), () => { }, enabled: false);
        var use = SettingsChrome.MakeMacButton(Loc.T("Model_OpenCodeUse"), () => { }, enabled: false);
        var login = SettingsChrome.MakeMacButton(Loc.T("Model_OpenCodeLogin"), () => { }, enabled: false);
        use.Visibility = Visibility.Collapsed;
        login.Visibility = Visibility.Collapsed;
        var actions = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, VerticalAlignment = VerticalAlignment.Center };
        actions.Children.Add(install);
        actions.Children.Add(use);
        actions.Children.Add(login);

        var ready = false;
        var installing = false;
        var loggingIn = false;
        var version = "";
        var models = new List<OpenCodeCli.OpenCodeModel>();
        OpenCodeModelPicker? picker = null;
        void Style()
        {
            install.Visibility = ready ? Visibility.Collapsed : Visibility.Visible;
            install.IsEnabled = !ready && !installing;
            use.Visibility = ready ? Visibility.Visible : Visibility.Collapsed;
            use.IsEnabled = ready;
            login.Visibility = ready ? Visibility.Visible : Visibility.Collapsed;
            login.IsEnabled = ready && !loggingIn;
            SetButtonText(use, config.Decider == "opencode" ? Loc.T("Model_OpenCodeUnuse") : Loc.T("Model_OpenCodeUse"));
            status.Text = !ready ? Loc.T("Model_OpenCodeNotInstalled")
                : config.Decider == "opencode" ? Loc.Format("Model_OpenCodeInUseVersion", version)
                : Loc.Format("Model_OpenCodeInstalled", version);
        }
        async Task PickModelAsync(string? id)
        {
            if (config.Decider == "opencode" && string.Equals(config.OpencodeModel, id ?? "", StringComparison.OrdinalIgnoreCase)) return;
            commitAll();
            config.OpencodeModel = id ?? "";
            config.Decider = "opencode";
            if (!config.Save()) { status.Text = config.Error ?? Loc.T("Common_Error"); return; }
            var hostedOff = await HostedOffForPick();
            await ApplyDeciderAsync("opencode");
            var chosen = id is { Length: > 0 } ? (models.FirstOrDefault(m => m.Id == id)?.Name ?? id) : Loc.T("Model_OpenCodeDefault");
            redraw(Loc.Format("Model_OpenCodeSwitched", chosen));
        }
        async Task DetectAsync()
        {
            version = await OpenCodeCli.VersionAsync() ?? "";
            ready = version.Length > 0;
            Style();
            models = ready ? (await OpenCodeCli.ListModelsAsync()).ToList() : [];
            picker?.SetModels(models, config.OpencodeModel);
        }
        async Task ApplyDeciderAsync(string next)
        {
            if (supervisor.OwnsService) supervisor.RestartOwnedService();
            else
            {
                try { await new AgentClient(supervisor.BaseUri.ToString().TrimEnd('/')).SetDeciderAsync(new Dictionary<string, object?> { ["decider"] = next }); }
                catch { /* the saved config still applies when the service re-reads it */ }
            }
        }
        picker = new OpenCodeModelPicker(id => _ = PickModelAsync(id));

        install.Click += async (_, _) =>
        {
            installing = true;
            Style();
            status.Text = Loc.T("Model_OpenCodeInstalling");
            var (ok, output) = await OpenCodeCli.InstallAsync();
            installing = false;
            if (!ok)
            {
                Style();
                status.Text = Loc.Format("Model_OpenCodeInstallFailed", output.Length > 0 ? output : Loc.T("Model_OpenCodeNoNpm"));
                return;
            }
            await DetectAsync();
            if (ready && config.Decider == "opencode") await ApplyDeciderAsync("opencode");
        };
        use.Click += async (_, _) =>
        {
            commitAll();
            var next = config.Decider == "opencode" ? "auto" : "opencode";
            config.Decider = next;
            if (!config.Save()) { status.Text = config.Error ?? Loc.T("Common_Error"); return; }
            var hostedOff = await HostedOffForPick();
            await ApplyDeciderAsync(next);
            redraw(hostedOff ? Loc.T("Model_HostedOff") : null);
        };
        login.Click += async (_, _) =>
        {
            loggingIn = true;
            Style();
            status.Text = Loc.T("Model_OpenCodeLoggingIn");
            var ok = await OpenCodeCli.LoginAsync();
            loggingIn = false;
            await DetectAsync();
            status.Text = ok ? Loc.T("Model_OpenCodeLoginDone") : Loc.T("Model_OpenCodeLoginFailed");
        };

        var section = new StackPanel { Spacing = 4 };
        section.Children.Add(SettingsChrome.MakeSectionLabel(Loc.T("Model_OpenCodeSection")));
        section.Children.Add(status);
        section.Children.Add(SettingsChrome.MakeGroupedCard([
            SettingsChrome.MakeLabeledRow("OpenCode CLI", actions, Loc.T("Model_OpenCodeHint")),
            picker.Element
        ]));
        section.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Model_OpenCodeNote")));
        section.Loaded += async (_, _) => await DetectAsync();
        return section;
    }

    static void SetButtonText(Button button, string text)
    {
        if (button.Content is TextBlock label) label.Text = text;
        Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(button, text);
    }

    /// <summary>
    /// The hosted model plans over any saved pick while "Use the hosted model for the agent" is on (docs/account.md), so a
    /// provider the user picked would silently not run. Saving that pick turns the switch off (Settings &gt; Account turns it
    /// back on), as the macOS model cards' Use does (ModelCards.swift). True when it was turned off.
    /// </summary>
    static async Task<bool> HostedOffForPick()
    {
        if (!picked) return false;
        picked = false;
        try
        {
            var s = await AccountClient.Status();
            if (!s.SignedIn || s.HostedModel is null || !s.UseHosted) return false;
            return !(await AccountClient.UseHosted(false)).UseHosted;
        }
        catch { return false; }
    }

    /// <summary>A password box for a new key; with one saved it says so (the key is never shown) and offers Remove.</summary>
    internal static FrameworkElement KeyRow(string provider, out PasswordBox box, Action removed)
    {
        var saved = ModelKeys.Has(provider);
        box = codeSkydive.Design.Controls.MacField.Apply(new PasswordBox
        {
            Width = 180, FontSize = 13, MinHeight = 22, UseSystemFocusVisuals = false, HorizontalContentAlignment = HorizontalAlignment.Right,
            PlaceholderText = Loc.T(saved ? "Model_ApiKeySaved" : "Model_ApiKeyPaste")
        }, SettingsChrome.TextPrimary);
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
        row.Children.Add(box);
        if (saved) row.Children.Add(SettingsChrome.MakeMacButton(Loc.T("Model_RemoveProvider"), () => { ModelKeys.Forget(provider); removed(); }));
        return row;
    }
}
