using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.CommandBar;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Settings &gt; Local AI: model pack + llama.cpp runtime cards, collaboration mode, storage/network and
/// the local endpoint. Talks to <c>/local-packs</c> (src/modelpacks/routes.js) through <see cref="AgentClient"/>.
/// UI controls are built once; snapshot arrival only refreshes state, badges and button enablement.
/// </summary>
internal sealed partial class LocalAIPane
{
    readonly Window owner;
    readonly AgentClient client;
    readonly StackPanel root = new() { Spacing = 16, Padding = new Thickness(0, 8, 0, 24) };
    LocalPacksSnapshot? lastSnapshot;
    bool hydrated;
    DispatcherQueueTimer? pollTimer;
    bool busy;
    bool disposed;

    // Model card refs (filled by Cards.cs).
    Border? modelCard;
    TextBlock? modelBadgeText;
    TextBlock? modelDetail;
    Border? modelProgress;
    double modelProgressFrac;
    Button? modelInstallBtn;
    Button? modelCancelBtn;
    Button? modelResumeBtn;
    Button? modelRemoveBtn;

    // Runtime row refs.
    TextBlock? runtimeStatus;
    Button? runtimeInstallBtn;
    Button? runtimeCancelBtn;
    Button? runtimeRemoveBtn;
    Button? releaseBtn;

    // Settings refs.
    Button? modePopupBtn;
    Button? mirrorPopupBtn;
    Button? idlePopupBtn;
    TextBlock? modePopupLabel;
    TextBlock? mirrorPopupLabel;
    TextBlock? idlePopupLabel;
    MacSwitch? groundingSwitch;
    MacSwitch? monitorSwitch;
    MacSwitch? replaySwitch;
    TextBox? storageBox;
    TextBox? endpointBox;
    TextBlock? statusText;

    LocalAIPane(Window owner)
    {
        this.owner = owner;
        client = new AgentClient($"http://127.0.0.1:{AppPrefs.Shared.ServicePort}/");
    }

    /// <summary>Entry expected by <c>SettingsWindow.Nav.cs</c>: a pane owned by the settings window.</summary>
    public static UIElement Build(Window owner) => new LocalAIPane(owner).Compose();

    UIElement Compose()
    {
        var header = new StackPanel { Spacing = 4, Margin = new Thickness(4, 6, 4, 0) };
        header.Children.Add(new TextBlock { Text = LocalAiStrings.T("LocalAi_SectionTitle"), FontSize = 17, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold, Foreground = new SolidColorBrush(SettingsChrome.TextPrimary) });
        header.Children.Add(new TextBlock { Text = LocalAiStrings.T("LocalAi_Subtitle"), FontSize = 13, TextWrapping = TextWrapping.Wrap, Foreground = new SolidColorBrush(SettingsChrome.TextSecondary) });
        root.Children.Add(header);
        root.Children.Add(SettingsChrome.MakeSectionLabel(LocalAiStrings.T("LocalAi_ModelSection")));
        root.Children.Add(BuildModelCard());
        root.Children.Add(BuildRuntimeRow());
        root.Children.Add(BuildStorageNetworkCard());
        root.Children.Add(BuildAdvancedCard());
        root.Children.Add(SettingsChrome.MakeGroupFooter(LocalAiStrings.T("LocalAi_PrivacyNote")));

        root.Loaded += OnLoaded;
        root.Unloaded += OnUnloaded;
        return root;
    }

    void OnLoaded(object sender, RoutedEventArgs e)
    {
        if (disposed) return;
        _ = RefreshAsync();
    }

    void OnUnloaded(object sender, RoutedEventArgs e)
    {
        disposed = true;
        StopPolling();
    }
}
