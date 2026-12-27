using codeSkydive.Win.Onboarding;
using codeSkydive.Win.Settings;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Surface/window and codeskydive:// protocol handlers, split from <see cref="ShellApp"/> to keep the file under 300 lines.
/// </summary>
public sealed partial class ShellApp
{
    public void HandleProtocol(Uri uri)
    {
        var route = (!string.IsNullOrEmpty(uri.Host) ? uri.Host : uri.AbsolutePath.Trim('/')).ToLowerInvariant();
        if (SettingsLink.TryHandle(route, uri, Supervisor)) return;
        switch (route)
        {
            case "settings":
                ShowSettings();
                break;
            case "permissions":
            case "requirements":
                ShowOnboarding(page: OnboardingWindow.PageSetup);
                break;
            case "onboarding":
        if (_onboarding != null) WindowChrome.Activate(_onboarding);
                else ShowOnboarding(page: OnboardingWindow.PageWelcome);
                break;
            case "support":
                ShowSupport();
                break;
            case "plans":
                ShowSurface("plans", []);
                break;
            case "bar":
            case "hud":
                if (!CommandBar.IsVisible) CommandBar.Show(takeFocus: false);
                break;
            case "scale":
                if (ProtocolRegistrar.ParseScaleTarget(uri, AppPrefs.Shared.HudScale) is { } target)
                {
                    AppPrefs.Shared.HudScale = target;
                    AppPrefs.Shared.Save();
                    CommandBar.ApplyScale(target);
                }
                break;
        }
    }

    private void ShowSurface(string surface, string[] args)
    {
        switch (surface.ToLowerInvariant())
        {
            case "onboarding":
                var page = int.TryParse(ReadOption(args, "--onboarding-page"), out var p) ? p : 0;
                ShowOnboarding(page);
                break;
            case "settings":
                var tab = SettingsPanes.Parse(ReadOption(args, "--settings-tab"));
                var query = ReadOption(args, "--settings-search") ?? "";
                ShowSettings(tab, query);
                break;
            case "support":
                ShowSupport();
                break;
            case "account":
                ShowSettings(SettingsPanes.Parse("account"), "");
                break;
            case "plans":
                codeSkydive.Win.Settings.AccountPane.OpenPlansOnLoad = true;
                ShowSettings(SettingsPanes.Parse("account"), "");
                break;
            case "credits":
                CommandBar.Show(takeFocus: false);
                codeSkydive.CommandBar.CreditsWatch.Preview();
                break;
            case "credits-live":
                codeSkydive.CommandBar.CreditsWatch.Start(_dispatcher);
                CommandBar.Show(takeFocus: false);
                break;
            case "notice":
                _ = NoticeWindow.CheckOnce(ShowSupport);
                break;
            case "update":
                _updates.PreviewBanner();
                break;
            case "hud":
                CommandBar.Show(takeFocus: false);
                break;
            case "voice":
                CommandBar.ShowVoiceTake();
                break;
            case "voice-mode":
                CommandBar.ShowVoiceTake(continuous: true);
                break;
            default:
                CommandBar.ShowPreview(surface);
                break;
        }
    }

    public void ShowOnboarding(int page = 0)
    {
        if (_onboarding != null)
        {
            _onboarding.GoToPage(page);
            WindowChrome.Activate(_onboarding);
            return;
        }
        _onboarding = new OnboardingWindow(
            page,
            onFinish: () =>
            {
                AppPrefs.Shared.OnboardingDone = true;
                AppPrefs.Shared.Save();
                _onboarding?.Close();
                CommandBar.Show(takeFocus: true);
            },
            onOpenAgents: () => ShowSettings(SettingsPaneId.Agents),
            onOpenAccount: () => ShowSettings(SettingsPaneId.Model),
            onOpenModel: () => ShowSettings(SettingsPaneId.Model));
        _onboarding.Closed += (_, _) => _onboarding = null;
            WindowChrome.Activate(_onboarding);
    }

    public void ShowSettings(SettingsPaneId pane = SettingsPaneId.General, string query = "")
    {
        if (_settings != null)
        {
            _settings.SelectPane(pane);
            WindowChrome.Activate(_settings);
            return;
        }
        // A Settings window that cannot be built is logged and reported, never left to end the app (issue #108).
        try
        {
            _settings = new SettingsWindow(
                Supervisor,
                _updates,
                openOnboarding: () => ShowOnboarding(page: OnboardingWindow.PageSetup),
                openSupport: ShowSupport,
                applyScale: scale => CommandBar.ApplyScale(scale),
                resetHud: () => CommandBar.ResetHudDefaults(),
                initialPane: pane,
                initialQuery: query);
            _settings.Closed += (_, _) => _settings = null;
            WindowChrome.Activate(_settings);
        }
        catch (Exception ex)
        {
            try { _settings?.Close(); } catch { }
            _settings = null;
            SettingsOpenFailure.Report(ex);
        }
    }

    public void ShowSupport()
    {
        if (_supportWindow != null)
        {
            WindowChrome.Activate(_supportWindow);
            return;
        }
        _supportWindow = new SupportWindow(Supervisor.Port);
        _supportWindow.Closed += (_, _) => _supportWindow = null;
        WindowChrome.Activate(_supportWindow);
    }

    public void ShowUpdateBanner()
    {
        if (_updateBanner == null)
        {
            _updateBanner = new UpdateBanner(_updates);
            _updateBanner.Closed += (_, _) => _updateBanner = null;
        }
        _updateBanner.ShowNoActivate();
    }
}
