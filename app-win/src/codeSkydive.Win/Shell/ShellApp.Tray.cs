using codeSkydive.Win.Onboarding;

namespace codeSkydive.Win.Shell;

/// <summary>The custom tray menu lives for the shell lifetime and reads fresh status each time it opens.</summary>
public sealed partial class ShellApp
{
    private TrayMenuWindow? _trayMenu;

    private void ToggleTrayMenu((int X, int Y)? anchor)
    {
        // A right click always opens/keeps the menu; duplicate WM_RBUTTONUP/WM_CONTEXTMENU events must not
        // toggle the just-shown card away again.
        if (_trayMenu is { IsVisible: true }) return;
        try
        {
            _trayMenu ??= new TrayMenuWindow(
                openBar: () => CommandBar.ToggleFromIcon(null),
                stop: () => CommandBar.StopRun(),
                requirements: () => ShowOnboarding(page: OnboardingWindow.PageSetup),
                settings: () => ShowSettings(),
                updates: () => _ = _updates.MenuActionAsync(),
                quit: Quit,
                status: () => Supervisor.Summary,
                updateTitle: () => _updates.MenuTitle,
                version: () => UpdateCheck.Current,
                mode: () => Supervisor.Mode);
            _trayMenu.Show(anchor);
        }
        catch (Exception ex)
        {
            // A broken menu must never take the whole tray app down.
            CrashLog.Write("tray-menu", ex);
            _trayMenu?.Dispose();
            _trayMenu = null;
        }
    }
}
