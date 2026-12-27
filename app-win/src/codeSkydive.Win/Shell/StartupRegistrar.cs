using Microsoft.Win32;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Manages the opt-in Start at Login entry under HKCU\Software\Microsoft\Windows\CurrentVersion\Run.
/// </summary>
public static class StartupRegistrar
{
    private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string ValueName = "codeSkydive";
    private const string LegacyValueName = "OpenSkydive";

    public static bool IsEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, writable: false);
            return (key?.GetValue(ValueName) is string s && !string.IsNullOrWhiteSpace(s)) || (key?.GetValue(LegacyValueName) is string ls && !string.IsNullOrWhiteSpace(ls));
        }
        catch
        {
            return false;
        }
    }

    public static void Apply(bool enabled)
    {
        var exe = Environment.ProcessPath;
        if (string.IsNullOrWhiteSpace(exe)) return;
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, writable: true);
            if (key == null) return;
            if (enabled)
                key.SetValue(ValueName, $"\"{exe}\" --background");
            else
                key.DeleteValue(ValueName, throwOnMissingValue: false);
                key.DeleteValue(LegacyValueName, throwOnMissingValue: false);
        }
        catch { }
    }
}
