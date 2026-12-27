using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// In-app relay editor page shown directly inside Settings &gt; Model's content host (never a ContentDialog or any
/// Windows 11 modal). Every row, dropdown, switch and model picker uses the app's own drawn controls and grouped
/// cards, with long hints placed below cards as macOS footers so labels never squeeze controls. Saves through the
/// service; "Save and use" keeps the service's refuse-to-switch-on-failed-test guardrail.
/// </summary>
internal sealed partial class RelayDialog
{
    static readonly string[] FormatKeys = ["auto", "openai", "responses", "anthropic", "gemini"];
    static readonly string[] UseForKeys = ["both", "vision", "planner"];

    readonly Uri service;
    readonly RelayProvider? existing;
    readonly Action<bool> onClose;
    bool savedAny;
    bool isBusy;

    List<string> catalog = [];
    string defaultModel = "";
    string visionModel = "";
    string plannerModel = "";
    string format;
    string? detectedAuth;
    string convention;
    string fallback = "";
    string useFor = "both";
    List<string> fallbacks = [""];
    bool streamVal;

    TextBox nameBox = null!, urlBox = null!, manualBox = null!;
    PasswordBox keyBox = null!;
    Border nameShell = null!, urlShell = null!, keyShell = null!;
    MacInlinePicker formatPicker = null!, visionPicker = null!, plannerPicker = null!, useForPicker = null!, convPicker = null!, fbPicker = null!;
    StackPanel catalogPanel = null!, pickerHost = null!, resultPanel = null!;
    TextBlock visionWarn = null!;
    Button fetchButton = null!, testButton = null!, visionTestButton = null!, saveButton = null!, saveUseButton = null!;

    RelayDialog(Uri service, RelayProvider? existing, List<string> names, string? currentVisionModel, string? currentPlannerModel, Action<bool> onClose)
    {
        this.service = service;
        this.existing = existing;
        this.onClose = onClose;
        nameBox = AppFormControls.TextInput(existing?.Name ?? "", "my-relay", 280, out nameShell);
        nameBox.IsEnabled = existing is null;
        urlBox = AppFormControls.TextInput(existing?.BaseUrl ?? "", "https://api.example.com/v1", 300, out urlShell);
        urlBox.TextChanged += (_, _) => fetchButton.IsEnabled = !isBusy && urlBox.Text.Trim().Length > 0;
        keyBox = AppFormControls.KeyInput(Loc.T(existing is not null ? "Model_ApiKeySaved" : "Model_ApiKeyPaste"), 280, out keyShell);
        catalog = existing?.Catalog.ToList() ?? [];
        defaultModel = existing?.Model ?? "";
        visionModel = !string.IsNullOrWhiteSpace(currentVisionModel) ? currentVisionModel! : defaultModel;
        plannerModel = !string.IsNullOrWhiteSpace(currentPlannerModel) ? currentPlannerModel! : defaultModel;
        format = existing?.Format switch { "responses" => "responses", "anthropic" => "anthropic", "gemini" => "gemini", _ => "openai" };
        convention = existing?.Convention ?? "norm1000";
        streamVal = existing?.Stream ?? true;
        fallbacks = new[] { "" }.Concat(names.Where(n => n != existing?.Name)).ToList();
        fallback = existing?.Fallbacks is [var first, ..] ? first : "";
    }

    public static UIElement BuildPage(Uri service, RelayProvider? existing, List<string> names, string? currentVisionModel, string? currentPlannerModel, Action<bool> onClose) =>
        new RelayDialog(service, existing, names, currentVisionModel, currentPlannerModel, onClose).BuildContent();

    UIElement BuildContent()
    {
        var root = new StackPanel { Spacing = 10, HorizontalAlignment = HorizontalAlignment.Stretch };

        saveButton = AppFormControls.MakeButton(Loc.T("Relay_Save"), () => _ = SaveAsync(false), minWidth: 96);
        saveUseButton = AppFormControls.MakeButton(Loc.T("Relay_SaveUse"), () => _ = SaveAsync(true), primary: true, minWidth: 112);
        var topBtns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right };
        topBtns.Children.Add(saveButton);
        topBtns.Children.Add(saveUseButton);
        var nav = new Grid { ColumnSpacing = 10, MinHeight = 32, VerticalAlignment = VerticalAlignment.Center };
        nav.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        nav.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var backBtn = AppFormControls.MakeButton(Loc.T("Relay_Cancel"), () => onClose(savedAny), minWidth: 86, glyph: "\uE72B");
        backBtn.HorizontalAlignment = HorizontalAlignment.Left;
        Grid.SetColumn(backBtn, 0); Grid.SetColumn(topBtns, 1);
        nav.Children.Add(backBtn); nav.Children.Add(topBtns);
        root.Children.Add(nav);

        root.Children.Add(new TextBlock
        {
            Text = existing is not null ? Loc.Format("Relay_EditTitle", existing.Name) : Loc.T("Relay_Add"),
            FontSize = 20, FontWeight = VoiceParts.Semibold, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary), TextWrapping = TextWrapping.Wrap,
        });
        root.Children.Add(SettingsChrome.MakeCaption(Loc.T("Relay_SheetIntro"), 12));

        formatPicker = new MacInlinePicker(Loc.T("Relay_Format"), FormatKeys.Select(FormatFullLabel).ToArray(), Math.Max(0, Array.IndexOf(FormatKeys, format)), i =>
        {
            format = FormatKeys[i];
            if (format != "anthropic") detectedAuth = null;
        });
        convPicker = new MacInlinePicker(Loc.T("Relay_Coordinates"), ConfigStore.Conventions.ToArray(), Math.Max(0, Array.IndexOf(ConfigStore.Conventions, convention)), i =>
            convention = ConfigStore.Conventions[i]);
        useForPicker = new MacInlinePicker(Loc.T("Relay_UseFor"), [Loc.T("Relay_UseForBoth"), Loc.T("Relay_UseForVision"), Loc.T("Relay_UseForPlanner")], Math.Max(0, Array.IndexOf(UseForKeys, useFor)), i =>
            useFor = UseForKeys[i]);
        fbPicker = new MacInlinePicker(Loc.T("Relay_Fallback"), fallbacks.Select(f => f.Length == 0 ? Loc.T("Relay_FallbackNone") : f).ToArray(), Math.Max(0, fallbacks.IndexOf(fallback)), i =>
            fallback = fallbacks[i]);

        var streamSwitch = SettingsChrome.MakeMacSwitch(streamVal, on => streamVal = on);
        root.Children.Add(SettingsChrome.MakeGroupedCard(
        [
            SettingsChrome.MakeLabeledRow(Loc.T("Relay_Name"), nameShell),
            SettingsChrome.MakeLabeledRow(Loc.T("Relay_BaseUrl"), urlShell),
            formatPicker.Element,
            SettingsChrome.MakeLabeledRow(Loc.T("Relay_ApiKey"), keyShell),
            SettingsChrome.MakeLabeledRow(Loc.T("Relay_Stream"), streamSwitch),
        ], 36));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Relay_BaseUrlHint") + " " + Loc.T("Relay_FormatHint")));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Relay_KeyRowHint") + " " + Loc.T("Relay_StreamHint")));

        root.Children.Add(BuildCatalogSections());

        root.Children.Add(SettingsChrome.MakeGroupedCard([useForPicker.Element, convPicker.Element, fbPicker.Element], 36));
        root.Children.Add(SettingsChrome.MakeGroupFooter(Loc.T("Relay_UseForHint") + " " + Loc.T("Relay_CoordinatesHint") + " " + Loc.T("Relay_FallbacksHint")));

        testButton = AppFormControls.MakeButton(Loc.T("Relay_TestConnection"), () => _ = TestConnectionAsync(), minWidth: 104);
        visionTestButton = AppFormControls.MakeButton(Loc.T("Relay_VisionTest"), () => _ = VisionTestAsync(), minWidth: 104);
        var testRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 10, Margin = new Thickness(0, 4, 0, 0) };
        testRow.Children.Add(testButton);
        testRow.Children.Add(visionTestButton);
        root.Children.Add(testRow);

        resultPanel = new StackPanel { Spacing = 8 };
        root.Children.Add(resultPanel);

        var bottomBtns = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, 4, 0, 8) };
        bottomBtns.Children.Add(AppFormControls.MakeButton(Loc.T("Relay_Cancel"), () => onClose(savedAny), minWidth: 88));
        bottomBtns.Children.Add(saveButtonClone(false));
        bottomBtns.Children.Add(saveButtonClone(true));
        root.Children.Add(bottomBtns);

        RefreshCatalog();
        return root;

        Button saveButtonClone(bool use) => AppFormControls.MakeButton(Loc.T(use ? "Relay_SaveUse" : "Relay_Save"), () => _ = SaveAsync(use), primary: use, minWidth: use ? 112 : 96);
    }

    JsonObject Body(bool includeUse)
    {
        CommitManualBox();
        var models = new JsonArray();
        foreach (var m in catalog) models.Add(m);
        var chain = new JsonArray();
        if (fallback.Length > 0) chain.Add(fallback); // Only the single picked fallback goes into the chain.

        var b = new JsonObject
        {
            ["name"] = nameBox.Text.Trim(), ["base_url"] = urlBox.Text.Trim(),
            ["model"] = DefaultModel(), ["models"] = models,
            ["format"] = format, ["stream"] = streamVal, ["convention"] = convention, ["fallbacks"] = chain,
        };
        if (keyBox.Password.Trim().Length > 0) b["api_key"] = keyBox.Password.Trim();
        if (format == "anthropic" && detectedAuth == "bearer") b["auth"] = "bearer";
        if (visionModel.Length > 0) b["vision_model"] = visionModel;
        if (plannerModel.Length > 0) b["planner_model"] = plannerModel;
        if (includeUse) { b["use"] = true; b["for"] = useFor; }
        return b;
    }

    async Task SaveAsync(bool use)
    {
        if (isBusy) return;
        CommitManualBox();
        if (nameBox.Text.Trim().Length == 0 || urlBox.Text.Trim().Length == 0) { ShowError(Loc.T("Relay_NeedNameUrl")); return; }
        if (catalog.Count == 0 && DefaultModel().Length == 0) { ShowError(Loc.T("Relay_NeedModel")); return; }

        SetBusy(true);
        resultPanel.Children.Clear();
        var r = await RelayClient.Set(service, Body(use));
        SetBusy(false);
        if (r is null || r.Error is not null)
        {
            ShowError(r?.Error ?? Loc.T("Relay_NoAnswer"));
            return;
        }
        savedAny = true;
        if (use && r.Test is { Ok: false } t)
        {
            ShowTest(t);
            AppendResult(Loc.T("Relay_SavedButNotUsed"), SettingsChrome.StatusAmber);
            return;
        }
        if (use && r.Switched is null)
        {
            AppendResult(Loc.T("Relay_SavedButNotUsed"), SettingsChrome.StatusAmber);
            return;
        }
        onClose(true);
    }

    void SetBusy(bool busy)
    {
        isBusy = busy;
        foreach (var b in new[] { fetchButton, testButton, visionTestButton, saveButton, saveUseButton })
            if (b is not null) AppFormControls.SetBusy(b, busy);
        fetchButton.IsEnabled = !busy && urlBox.Text.Trim().Length > 0;
    }

    void ApplyDetectedFormat(string? detected, string? auth)
    {
        if (format == "auto" && FormatKeys.Contains(detected) && detected != "auto")
        {
            format = detected!;
            formatPicker.SetItems(FormatKeys.Select(FormatFullLabel).ToArray(), Math.Max(0, Array.IndexOf(FormatKeys, format)));
        }
        if (format == "anthropic" && auth == "bearer") detectedAuth = "bearer";
    }

    static string FormatFullLabel(string? f) => f switch
    {
        "openai" => Loc.T("Relay_FormatOpenAIFull"),
        "responses" => Loc.T("Relay_FormatResponsesFull"),
        "anthropic" => Loc.T("Relay_FormatAnthropicFull"),
        "gemini" => Loc.T("Relay_FormatGeminiFull"),
        _ => Loc.T("Relay_FormatAuto"),
    };

    void AppendResult(string text, Windows.UI.Color color) => AppendResultElement(TextBlockOf(text, color), color);
    void AppendResultElement(UIElement child, Windows.UI.Color tint) => resultPanel.Children.Add(new Border
    {
        Child = child, Padding = new Thickness(12, 8, 12, 8), CornerRadius = new CornerRadius(8),
        Background = new SolidColorBrush(Windows.UI.Color.FromArgb(22, tint.R, tint.G, tint.B)),
        BorderBrush = new SolidColorBrush(Windows.UI.Color.FromArgb(80, tint.R, tint.G, tint.B)), BorderThickness = new Thickness(1),
    });
    void ShowError(string message) => AppendResult(message, SettingsChrome.StatusRed);

    static TextBlock TextBlockOf(string text, Windows.UI.Color color) => new()
    {
        Text = text, FontSize = 12, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(color),
    };
}
