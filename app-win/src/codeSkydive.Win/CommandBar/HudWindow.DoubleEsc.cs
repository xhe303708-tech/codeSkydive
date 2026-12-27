using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Hosts <see cref="DoubleEscMonitor"/> on the command bar's dispatcher thread: stops a running task or
/// active voice take on double Esc, suspended automatically in Quiet mode and foreground games (and on
/// game exit re-enabled via ShellApp.QuietStateChanged).
/// </summary>
public sealed partial class HudWindow
{
    DoubleEscMonitor? doubleEscMonitor;
    Action? doubleEscQuietHandler, doubleEscPrefsHandler;

    void StartDoubleEscWatcher()
    {
        doubleEscMonitor = new DoubleEscMonitor(window.DispatcherQueue, ShouldDoubleEscStop, () =>
        {
            if (Model.Phase == HudPhase.Running || Model.IsListening) Model.Stop();
        });
        SyncDoubleEscMonitor();
        doubleEscQuietHandler = () => window.DispatcherQueue.TryEnqueue(SyncDoubleEscMonitor);
        doubleEscPrefsHandler = () => window.DispatcherQueue.TryEnqueue(SyncDoubleEscMonitor);
        global::codeSkydive.Win.Shell.ShellApp.QuietStateChanged += doubleEscQuietHandler;
        AppPrefs.Shared.Changed += doubleEscPrefsHandler;
    }

    bool ShouldDoubleEscStop()
    {
        var q = global::codeSkydive.Win.Shell.ShellApp.QuietMode || (global::codeSkydive.Win.Shell.ShellApp.GameFocusActive || global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw);
        var taskActive = Model.Phase == HudPhase.Running || Model.IsListening;
        return DoubleEscMonitor.ShouldTriggerDoubleEsc(
            AppPrefs.Shared.DoubleEscStop, q, ActiveHotkeys.Suspended, DoubleEscMonitor.OwnProcessForeground(), taskActive);
    }

    void SyncDoubleEscMonitor()
    {
        if (doubleEscMonitor is null) return;
        var q = global::codeSkydive.Win.Shell.ShellApp.QuietMode || (global::codeSkydive.Win.Shell.ShellApp.GameFocusActive || global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw);
        if (AppPrefs.Shared.DoubleEscStop && !q) doubleEscMonitor.Start();
        else doubleEscMonitor.Stop();
    }

    void DisposeDoubleEsc()
    {
        if (doubleEscQuietHandler is not null) global::codeSkydive.Win.Shell.ShellApp.QuietStateChanged -= doubleEscQuietHandler;
        if (doubleEscPrefsHandler is not null) AppPrefs.Shared.Changed -= doubleEscPrefsHandler;
        doubleEscQuietHandler = doubleEscPrefsHandler = null;
        doubleEscMonitor?.Dispose();
        doubleEscMonitor = null;
    }
}
