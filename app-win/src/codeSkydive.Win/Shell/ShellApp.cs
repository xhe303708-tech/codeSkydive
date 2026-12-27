using System.Diagnostics;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using codeSkydive.Win.Onboarding;
using codeSkydive.Win.Settings;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Coordinates tray icon, single-instance activation, codeskydive:// protocol,
/// service supervision, and shell windows (Onboarding, Settings, Support).
/// </summary>
public sealed partial class ShellApp : IDisposable
{
    private readonly DispatcherQueue _dispatcher = DispatcherQueue.GetForCurrentThread();
    private SingleInstanceBridge? _instance;
    private TrayIcon? _tray;
    private OnboardingWindow? _onboarding;
    private SettingsWindow? _settings;
    private SupportWindow? _supportWindow;
    private UpdateBanner? _updateBanner;
    private LaunchIntroWindow? _launchIntro;
    private bool _quitting;
    private readonly UpdateCheck _updates = new();

    private ICommandBarHost? _commandBar;

    /// <summary>Tray-only background mode: no global hotkeys, no voice-key hook, no auto popups (safe for fullscreen games).</summary>
    public static bool QuietMode { get; private set; }

    /// <summary>Set while a game owns the foreground and AutoMuteInGames is on: hotkeys, voice hook and auto popups are suspended.</summary>
    public static bool GameFocusActive { get; internal set; }
    public static bool GameFocusRaw { get; internal set; }

    public static event Action? QuietStateChanged;
    internal static void RaiseQuietStateChanged() => QuietStateChanged?.Invoke();

    /// <summary>An explicit tray click leaves tray-only mode; game focus still keeps global hotkeys suspended.</summary>
    public static void LeaveQuietMode()
    {
        if (!QuietMode) return;
        QuietMode = false;
        AppPrefs.Shared.Save();
        RaiseQuietStateChanged();
    }

    public ServiceSupervisor Supervisor { get; } = new();
    public ICommandBarHost CommandBar
    {
        get
        {
            if (_commandBar == null)
            {
                _commandBar = new codeSkydive.CommandBar.CommandBarHost(
                    Supervisor.BaseUri.ToString().TrimEnd('/'),
                    onOpenSettings: () => _dispatcher.TryEnqueue(() => ShowSettings(SettingsPanes.TakeRequest() ?? SettingsPaneId.General)),
                    onOpenSetup: () => _dispatcher.TryEnqueue(() => ShowOnboarding(page: OnboardingWindow.PageSetup)));
                _commandBar.ApplyScale(AppPrefs.Shared.HudScale);
            }
            return _commandBar;
        }
        set => _commandBar = value;
    }

    public void Launch(string[] args)
    {
        EnsureSystemPath();
        Loc.Initialize(ReadOption(args, "--lang"));

        if (UpdateInProgress.ShouldYield(args, out var installing))
        {
            CrashLog.Note($"update {installing} is installing; Setup relaunches the app");
            Application.Current.Exit();
            return;
        }

        var allowMultiple = args.Contains("--allow-multiple", StringComparer.OrdinalIgnoreCase);
        if (!allowMultiple)
        {
            _instance = new SingleInstanceBridge();
            if (!_instance.IsPrimary)
            {
                _instance.TryForwardToPrimary(args);
                CrashLog.Note("forwarded to the running instance");
                Application.Current.Exit();
                return;
            }
            _instance.StartListening(forwarded => _dispatcher.TryEnqueue(() => HandleActivation(forwarded)));
        }

        var scripted = args.Any(a => a is "--show" or "--run" or "--voice");
        var background = args.Contains("--background", StringComparer.OrdinalIgnoreCase); // --background: tray + service + cursors only, never pop a window
        QuietMode = background;
        GameFocusGuard.Start();
        if (!scripted)
        {
            ProtocolRegistrar.EnsureRegistered();
            StartupRegistrar.Apply(AppPrefs.Shared.StartAtLogin);
        }

        InstallTray();

        Supervisor.StateChanged += () => _dispatcher.TryEnqueue(() => _tray?.UpdateTooltip(Supervisor.Summary));
        // Another program held the service port and the supervisor picked a free one: reopen on the new port.
        Supervisor.PortMoved += () => _dispatcher.TryEnqueue(() =>
        {
            try { ServiceSupervisor.ScheduleRelaunch(); } catch (Exception ex) { CrashLog.Note($"relaunch failed: {ex.Message}"); }
            Quit();
        });
        Supervisor.Start();
        codeSkydive.CommandBar.CreditsWatch.OpenPlans = () => _dispatcher.TryEnqueue(() => ShowSurface("plans", []));
        if (!scripted) codeSkydive.CommandBar.CreditsWatch.Start(_dispatcher);
        if (!scripted && !background) NoticeWindow.StartPolling(_dispatcher, ShowSupport);
        _updates.OnPrepareQuit = () =>
        {
            // The single-instance lock stays held until the process exits (Quit), so a launch while the service
            // stops forwards here instead of starting a second instance that offers the same update again.
            if (_commandBar is IDisposable disp) disp.Dispose();
            _commandBar = null;
            Supervisor.StopOwnedService();
        };
        _updates.OnRequestExit = () => _dispatcher.TryEnqueue(Quit);
        if (!background) _updates.NotificationRequested += () => _dispatcher.TryEnqueue(ShowUpdateBanner);
        _updates.Start(ReadOption(args, "--update-result"));

        // Create the command bar now: it owns the global shortcuts, which must work before the bar is first
        // opened, and onboarding page 3 shows the key it registered.
        _ = CommandBar;
        if (!background) HandleActivation(args, isStartup: true);
    }

    /// <summary>
    /// Relaunches from the per-user install outside the repository when started from a repo build folder:
    /// a sandbox-marked checkout (Codex/Cowork workspace ACL) forces its executables to medium integrity,
    /// which blocks global hotkeys and clicks on high-integrity desktop apps. Pass --no-handoff to opt out.
    /// </summary>
    public static bool TryHandoffToInstalledCopy(string[] args)
    {
        try
        {
            if (args.Contains("--no-handoff", StringComparer.OrdinalIgnoreCase)) return false;
            var cur = Environment.ProcessPath;
            var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var installed = Path.Combine(local, "Programs", "codeSkydive", "codeSkydive.exe");
            if (string.IsNullOrEmpty(cur) || !File.Exists(installed)) return false;
            if (cur.IndexOf(@"\OpenSkydive-main\", StringComparison.OrdinalIgnoreCase) < 0) return false;
            if (string.Equals(Path.GetFullPath(cur), installed, StringComparison.OrdinalIgnoreCase)) return false;

            var psi = new ProcessStartInfo { FileName = installed, UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(installed)! };
            foreach (var a in args.Skip(1))
                if (!string.Equals(a, "--no-handoff", StringComparison.OrdinalIgnoreCase)) psi.ArgumentList.Add(a);
            Process.Start(psi);
            CrashLog.Note($"handed off to installed copy: {installed}");
            return true;
        }
        catch (Exception ex) { CrashLog.Note($"handoff failed: {ex.Message}"); return false; }
    }

    private void InstallTray()
    {
        _tray = new TrayIcon();
        _tray.IconClicked += anchor => _dispatcher.TryEnqueue(() => CommandBar.ToggleFromIcon(anchor));
        _tray.MenuRequested += anchor => _dispatcher.TryEnqueue(() => ToggleTrayMenu(anchor));
    }

    private void HandleActivation(string[] args, bool isStartup = false)
    {
        // An explicit normal launch (double-click / shortcut / protocol) exits quiet mode and restores hotkeys.
        if (!args.Contains("--background", StringComparer.OrdinalIgnoreCase)) LeaveQuietMode();
        if (ProtocolRegistrar.FindProtocolUri(args) is { } uri)
        {
            HandleProtocol(uri);
            return;
        }

        // Scripted end-to-end check, as on macOS (AppDelegate --run): type an instruction into the bar and send it.
        if (ReadOption(args, "--run") is { Length: > 0 } instruction)
        {
            CommandBar.Run(instruction);
            RunLater(args);
            return;
        }

        var surface = ReadOption(args, "--show");
        if (!string.IsNullOrEmpty(surface))
        {
            ShowSurface(surface, args);
            RunLater(args);
            return;
        }

        if (isStartup && args.Contains("--voice", StringComparer.OrdinalIgnoreCase))
        {
            StartScriptedVoice();
            return;
        }

        if (!isStartup)
        {
            // A plain second launch (shortcut/protocol root) replays the brand opening, then brings up the capsule.
            PlayLaunchIntro(() => CommandBar.ShowLaunch());
            return;
        }

        if (!AppPrefs.Shared.OnboardingDone)
            PlayLaunchIntro(() => ShowOnboarding(page: 0));
        else
            PlayLaunchIntro(() => CommandBar.ShowLaunch());
    }

    private void PlayLaunchIntro(Action after)
    {
        if (_launchIntro is not null)
        {
            _launchIntro.BringToFront();
            return;
        }
        var intro = new LaunchIntroWindow(() =>
        {
            _launchIntro = null;
            if (!_quitting) after();
        });
        _launchIntro = intro;
        CrashLog.Note("launch intro shown");
        intro.Begin();
    }

    public void Quit()
    {
        if (_quitting) return;
        _quitting = true;
        CrashLog.Write($"quit stack:\n{Environment.StackTrace}", null);
        CrashLog.Note("quit requested");
        Dispose();
        _updates.ApplyOnQuit();
        Application.Current.Exit();
    }

    public void Dispose()
    {
        if (_commandBar is IDisposable disp) disp.Dispose();
        _commandBar = null;
        _launchIntro?.Dispose();
        _launchIntro = null;
        _trayMenu?.Dispose();
        _trayMenu = null;
        _tray?.Dispose();
        _tray = null;
        _instance?.Dispose();
        _instance = null;
        Supervisor.Dispose();
        _updates.Dispose();
    }

    /// <summary>`--then "20:刚才说什么|50:来不及看"` after --run or --show: more instructions later, delays in seconds.</summary>
    private void RunLater(string[] args)
    {
        foreach (var item in (ReadOption(args, "--then") ?? "").Split('|', StringSplitOptions.RemoveEmptyEntries))
            if (item.Split(':', 2) is [var s, var next] && double.TryParse(s, out var delay))
                _ = Task.Delay(TimeSpan.FromSeconds(delay)).ContinueWith(_ => _dispatcher.TryEnqueue(() => CommandBar.Run(next)));
    }

    /// <summary>Guarantees System32 and the Windows directory are on PATH for this process and every child (Node service, tools).</summary>
    private static void EnsureSystemPath()
    {
        var winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
        if (string.IsNullOrEmpty(winDir)) return;
        var sys32 = Path.Combine(winDir, "System32");
        var cur = Environment.GetEnvironmentVariable("PATH") ?? "";
        var parts = cur.Split(';', StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim().TrimEnd('\\')).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var add = new List<string>();
        if (!parts.Contains(sys32.TrimEnd('\\'))) add.Add(sys32);
        if (!parts.Contains(winDir.TrimEnd('\\'))) add.Add(winDir);
        if (add.Count > 0) Environment.SetEnvironmentVariable("PATH", string.Join(';', add) + ";" + cur);
    }

    private static string? ReadOption(string[] args, string name)
    {
        for (var i = 0; i < args.Length - 1; i++)
            if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase))
                return args[i + 1];
        return null;
    }
}
