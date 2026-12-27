// Preview-only stubs for codeSkydive.BarHarness (never linked into the main codeSkydive.Win app).
// In-memory only: never write execution-permission.json and never spawn elevated processes or dialogs.
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Shell
{
    public static class ExecutionPolicy
    {
        public const string AlwaysAsk = "always-ask";
        public const string AskRisky = "ask-risky";
        public const string AllowAll = "allow-all";
        public static readonly string[] Modes = [AlwaysAsk, AskRisky, AllowAll];
        static string current = AskRisky;
        public static string Normalize(string? mode) => Modes.Contains(mode, StringComparer.Ordinal) ? mode! : AskRisky;
        public static string ReadMode() => current;
        public static void WriteMode(string mode) => current = Normalize(mode);
    }

    public static class BrowserControl
    {
        public static event Action<string, bool>? Changed;
        public static readonly Dictionary<string, string> Names = new()
        {
            ["chrome"] = "Google Chrome", ["msedge"] = "Microsoft Edge", ["edge"] = "Microsoft Edge", ["firefox"] = "Firefox",
        };
        public static void RequestConfirm(string id) => Changed?.Invoke(id, true);
    }

    public sealed record AdminControlResult(bool Ok, string Reason, bool Elevated, int Pid);

    public static class AdminControlManager
    {
        public static Task<AdminControlResult> EnableAsync() =>
            Task.FromResult(new AdminControlResult(false, "preview", false, 0));
    }

    public static class StartupRegistrar
    {
        public static bool IsEnabled() => false;
        public static void Apply(bool on) { }
    }

    public static class RequirementsChecker
    {
        public static bool IsMicrophonePrivacyAllowed() => true;
        public static bool MicrophonePresent() => true;
    }

    public static class ShellApp
    {
        public static bool QuietMode { get; set; }
        public static bool GameFocusActive { get; set; }
    public static bool GameFocusRaw { get; set; }
        public static event Action? QuietStateChanged { add { } remove { } }
    }
}

namespace codeSkydive.Win.Settings
{
    public enum SettingsPaneId
    {
        Account, General, Shortcuts, Voice, Model, Agents, Service, Requirements, Browsers, Support, Permissions
    }

    public static class SettingsPanes
    {
        public static SettingsPaneId? LastRequested;
        public static void Request(SettingsPaneId id) => LastRequested = id;
    }

    internal static class AccountDialogs
    {
        internal static string Currency => "CNY";
        internal static string Price(AccountPlan p) => p.Cny is { } c ? "¥" + c : "$" + p.Usd;
        internal static string Credits(double v) => ((long)Math.Floor(v)).ToString("N0", System.Globalization.CultureInfo.InvariantCulture);
    }

    public static class AccountPane
    {
        public static void Open(string url) { }
    }
}
