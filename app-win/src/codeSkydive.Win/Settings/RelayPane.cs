using Microsoft.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;
using Windows.UI;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Settings &gt; Model, above Provider: "Relays and custom APIs", one card per provider a user added with what it
/// serves now (vision model / planner model can differ on one card), its API protocol, stream mode, key and
/// fallback, Test, Edit, Use (per-role menu) and Remove. Everything goes through the service
/// (<see cref="RelayClient"/>), the same code agents call over MCP.
/// </summary>
internal static class RelayPane
{
    /// <summary>Presets and the built-in default have their own rows; the same names as macOS RelayCardsSection.presetNames.</summary>
    static readonly HashSet<string> Presets = ["local-qwen4", "ollama", "openrouter"];
    /// <summary>The list last shown, across redraws, so a change (not the first read) reloads config.json once.</summary>
    static string? lastSeen;
    static readonly Dictionary<string, RelayTest> Tests = [];
    static bool sheetHookConsumed;

    public static UIElement Build(ConfigStore config, ServiceSupervisor supervisor, Action reload,
        Action<RelayProvider?, List<string>, string?, string?>? openEditor = null)
    {
        var root = new StackPanel { Spacing = 8, Margin = new Thickness(0, 0, 0, 14) };
        root.Children.Add(RelayParts.GeekSectionLabel(Loc.T("Relay_Title")));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Relay_Intro")));
        var state = SettingsChrome.MakeGroupFooter("");
        var failure = SettingsChrome.MakeCaption("", 11);
        failure.Foreground = new SolidColorBrush(SettingsChrome.StatusRed);
        var cards = new StackPanel { Spacing = 8 };
        var note = SettingsChrome.MakeCaption("", 11);
        note.Foreground = new SolidColorBrush(SettingsChrome.StatusAmber);
        var agentBox = AgentPrompt(supervisor.Port);
        agentBox.Visibility = Visibility.Collapsed;
        RelayList? list = null;
        List<string> Names() => (list?.Providers ?? []).Select(p => p.Name).ToList();

        static string SignatureOf(RelayList? l) => l?.Providers is { } ps
            ? string.Join(";", ps.Select(p => p.Signature)) + $"|{l.VisionModel}|{l.PlannerModel}"
            : "";

        async Task Refresh(bool fromPoll)
        {
            var fresh = await RelayClient.List(supervisor.BaseUri);
            var seen = fresh is null ? null : SignatureOf(fresh);
            if (lastSeen is not null && seen is not null && seen != lastSeen)
            {
                // The service changed config.json (here or by an agent): show the same state below.
                lastSeen = seen;
                config.Load();
                reload();
                return;
            }
            lastSeen = seen ?? lastSeen;
            if (fromPoll && fresh is not null && list is not null && seen == SignatureOf(list)) return;
            list = fresh;
            Render();
        }

        void Render()
        {
            var relays = (list?.Providers ?? []).Where(p => !Presets.Contains(p.Name)).ToList();
            state.Text = list is null ? Loc.T("Relay_NoService") : relays.Count == 0 ? Loc.T("Relay_Empty") : "";
            state.Visibility = state.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
            note.Text = list?.PlannerNote ?? "";
            note.Visibility = note.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
            cards.Children.Clear();
            foreach (var p in relays) cards.Children.Add(Card(p));
        }

        Task Edit(RelayProvider? p)
        {
            // Navigate to the in-app editor page inside Model settings; no Windows 11 dialog is opened.
            try { openEditor?.Invoke(p, Names(), list?.VisionModel, list?.PlannerModel); }
            catch (Exception e) { CrashLog.Write("relay editor", e); failure.Text = e.Message; }
            return Task.CompletedTask;
        }

        async Task DoUse(string name, string forUse)
        {
            var r = await RelayClient.Use(supervisor.BaseUri, name, forUse);
            failure.Text = r?.Error ?? (r is null ? Loc.T("Relay_NoAnswer") : "");
            await Refresh(false);
        }

        Button UseMenuButton(RelayProvider p, StackPanel inlineTarget)
        {
            var bar = new WrapPanel { Spacing = 6, Visibility = Visibility.Collapsed, Margin = new Thickness(0, 4, 0, 0) };
            void AddChoice(string labelKey, string forUse)
            {
                bar.Children.Add(AppFormControls.MakeButton(Loc.T(labelKey), async () =>
                {
                    bar.Visibility = Visibility.Collapsed;
                    await DoUse(p.Name, forUse);
                }, minWidth: 84));
            }
            AddChoice("Relay_UseForBoth", "both");
            AddChoice("Relay_UseForVision", "vision");
            AddChoice("Relay_UseForPlanner", "planner");
            inlineTarget.Children.Add(bar);

            var btn = AppFormControls.MakeButton(Loc.T("Relay_Use"), () =>
                bar.Visibility = bar.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible, minWidth: 52);
            btn.Height = 24; btn.MinHeight = 24;
            Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(btn, $"{Loc.T("Relay_Use")} {p.Name}");
            return btn;
        }

        UIElement Card(RelayProvider p)
        {
            var chips = new List<Border>();
            var vision = p.InUse.Contains("vision");
            var planner = p.InUse.Contains("planner");
            if (vision || planner) chips.Add(Pill(Loc.T(vision && planner ? "Relay_InUse" : vision ? "Relay_InUseClicks" : "Relay_InUsePlanning"), VoiceParts.Accent));
            chips.Add(VoiceParts.Chip("\uE753", RelayParts.FormatChipLabel(p.Format)));
            if (p.Stream == false) chips.Add(VoiceParts.Chip("\uE7C4", Loc.T("Relay_NonStream")));
            if (p.Fallbacks is [var fb, ..]) chips.Add(VoiceParts.Chip("\uE72C", Loc.Format("Relay_FallsBack", fb)));
            chips.Add(p.Key == "none" ? Pill(Loc.T("Relay_NoKey"), SettingsChrome.StatusAmber) : VoiceParts.Chip("\uE8D7", Loc.T("Relay_KeySaved")));
            if (Tests.TryGetValue(p.Name, out var t))
                chips.Add(t.Ok == true ? Pill(Loc.Format("Relay_Connected", t.Ms ?? 0), SettingsChrome.StatusGreen)
                    : Pill(t.Status is { } s ? Loc.Format("Relay_Http", s) : Loc.T("Relay_Unreachable"), SettingsChrome.StatusRed));

            var extraNotes = new StackPanel { Spacing = 4 };
            var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Bottom };
            buttons.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_Test"), async () =>
            {
                Tests[p.Name] = await RelayClient.Test(supervisor.BaseUri, new() { ["name"] = p.Name }) ?? new RelayTest { Ok = false, Error = Loc.T("Relay_NoAnswer") };
                Render();
            }, minWidth: 48));
            buttons.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_Edit"), () => { _ = Edit(p); }, minWidth: 48));
            if (!(vision && planner)) buttons.Children.Add(UseMenuButton(p, extraNotes));
            buttons.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_Remove"), async () =>
            {
                var r = await RelayClient.Remove(supervisor.BaseUri, p.Name);
                failure.Text = r?.Error ?? (r is null ? Loc.T("Relay_NoAnswer") : "");
                if (r?.Error is null) ModelKeys.Delete(p.Name);
                Tests.Remove(p.Name);
                await Refresh(false);
            }, minWidth: 48));
            foreach (var b in buttons.Children.OfType<Button>())
            {
                b.Height = 24;
                if (b.Content is TextBlock tb) Microsoft.UI.Xaml.Automation.AutomationProperties.SetName(b, $"{tb.Text} {p.Name}");
            }

            var modelSummary = p.Catalog.Count > 1 ? Loc.Format("Relay_CatalogCountShort", p.Catalog.Count) : (p.Model ?? "");
            var detail = string.Join(" · ", new[] { p.Host, modelSummary }.Where(s => !string.IsNullOrEmpty(s)));
            var noteStack = new StackPanel { Spacing = 3 };
            if (vision || planner)
            {
                var active = new List<string>();
                if (vision && !string.IsNullOrEmpty(list?.VisionModel)) active.Add($"{Loc.T("Relay_VisionModel")}: {list!.VisionModel}");
                if (planner && !string.IsNullOrEmpty(list?.PlannerModel)) active.Add($"{Loc.T("Relay_PlannerModel")}: {list!.PlannerModel}");
                if (active.Count > 0)
                    noteStack.Children.Add(new TextBlock { Text = string.Join("  ·  ", active), FontSize = 11, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary), TextWrapping = TextWrapping.Wrap });
            }
            if (Tests.TryGetValue(p.Name, out var tt) && tt.Ok != true) noteStack.Children.Add(RelayParts.TestNote(tt, p.Model ?? ""));
            if (extraNotes.Children.Count > 0) noteStack.Children.Add(extraNotes);
            return RelayParts.Card(p.Name, detail, chips, buttons, vision || planner, noteStack.Children.Count > 0 ? noteStack : null);
        }

        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        row.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_Add"), async () => await Edit(null), minWidth: 96));
        row.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_AgentSetup"), () =>
            agentBox.Visibility = agentBox.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible, minWidth: 110));
        row.Children.Add(failure);
        root.Children.Add(state);
        root.Children.Add(row);
        root.Children.Add(agentBox);
        root.Children.Add(cards);
        root.Children.Add(note);

        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(3) };
        timer.Tick += async (_, _) => await Refresh(true);
        root.Loaded += async (_, _) =>
        {
            timer.Start();
            await Refresh(false);
            if (!sheetHookConsumed && global::codeSkydive.Win.Shell.EnvCompat.Get("CODESKYDIVE_SETTINGS_SHEET") == "relay")
            {
                sheetHookConsumed = true;
                await Edit(null);
            }
        };
        root.Unloaded += (_, _) => timer.Stop();
        Render();
        return root;
    }

    static Border Pill(string text, Color tint) => SettingsChrome.MakePillBadge(text, tint);

    static UIElement AgentPrompt(int port)
    {
        var prompt = RelayClient.AgentPrompt(port);
        var box = new StackPanel { Spacing = 6 };
        box.Children.Add(SettingsChrome.MakeCaption(Loc.T("Relay_AgentIntro"), 12));
        box.Children.Add(new TextBox { Text = prompt, IsReadOnly = true, TextWrapping = TextWrapping.Wrap, MaxHeight = 110, FontSize = 12 });
        Button? copy = null;
        copy = SettingsChrome.MakeMacButton(Loc.T("Relay_CopyPrompt"), () =>
        {
            var data = new Windows.ApplicationModel.DataTransfer.DataPackage();
            data.SetText(prompt);
            Windows.ApplicationModel.DataTransfer.Clipboard.SetContent(data);
            if (copy?.Content is TextBlock tb) tb.Text = Loc.T("Relay_Copied"); else if (copy is not null) copy.Content = Loc.T("Relay_Copied");
        });
        box.Children.Add(copy);
        return box;
    }
}
