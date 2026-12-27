using System.Runtime.InteropServices;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Settings could not be built (issue #108: a config.json the app could not read ended the process on the gear
/// click). The exception goes to crash.log and the user gets a plain message, so the app keeps running.
/// </summary>
public static class SettingsOpenFailure
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBoxW(nint hWnd, string text, string caption, uint type);

    public static void Report(Exception ex)
    {
        // Never pop a blocking modal dialog here: an unacknowledged MessageBox on a user's screen is worse than a logged error.
        CrashLog.Write("settings-open failed", ex);
    }
}
