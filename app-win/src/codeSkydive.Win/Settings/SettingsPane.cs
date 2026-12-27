using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;
using Windows.UI;

namespace codeSkydive.Win.Settings;

public enum SettingsPaneId
{
    Account,
    General,
    Shortcuts,
    Voice,
    Model,
    Agents,
    Service,
    Requirements,
    /// <summary>Per-browser control switches (issue #65; macOS SettingsPane.browsers).</summary>
    Browsers,
    /// <summary>An action row, not a page: it opens the support window at once (macOS SettingsPane.support).</summary>
    Support,
    /// <summary>Operation confirmation policy + Windows integrity-level / admin control (Lane 8 overhaul).</summary>
    Permissions
}

public sealed record SettingsPaneMeta(
    SettingsPaneId Id,
    string TitleKey,
    string SummaryKey,
    Color TopColor,
    Color BottomColor,
    string[] Keywords,
    string? TitleOverride = null,
    string? SummaryOverride = null)
{
    public string Title => TitleOverride ?? Loc.T(TitleKey);
    public string Summary => SummaryOverride ?? Loc.T(SummaryKey);
    public string NavTitle => Id switch
    {
        SettingsPaneId.Requirements => OverhaulStrings.T("Settings_RequirementsNav"),
        SettingsPaneId.Permissions => OverhaulStrings.T("Settings_PermissionsNav"),
        _ => Title,
    };
    public bool IsAction => Id == SettingsPaneId.Support;

    public bool Matches(string query)
    {
        var q = query.Trim();
        if (q.Length == 0) return true;
        if (Title.Contains(q, StringComparison.OrdinalIgnoreCase)) return true;
        if (NavTitle.Contains(q, StringComparison.OrdinalIgnoreCase)) return true;
        return Keywords.Any(k => k.Contains(q, StringComparison.OrdinalIgnoreCase));
    }
}

public static class SettingsPanes
{
    /// <summary>Tiles wear the tone of what the pane means (macOS SettingsPane.tone, Mars CRM settings roles): account and
    /// requirements blue, preferences gray, AI capabilities purple, connections and help green.</summary>
    public static readonly SettingsPaneMeta[] All =
    [
        new(SettingsPaneId.General, "Pane_General", "Pane_General_Summary",
            SettingsChrome.Hex(0x5EA8FF), SettingsChrome.Hex(0x2E6BFF),
            ["language", "startup", "login", "focus", "scale", "support", "语言", "开机", "缩放"]),
        new(SettingsPaneId.Shortcuts, "Pane_Shortcuts", "Pane_Shortcuts_Summary",
            SettingsChrome.Hex(0x86A4DC), SettingsChrome.Hex(0x5F80BF),
            ["hotkey", "keyboard", "ctrl", "space", "stop", "esc", "快捷键"]),
        new(SettingsPaneId.Voice, "Pane_Voice", "Pane_Voice_Summary",
            SettingsChrome.Hex(0x4CC3FF), SettingsChrome.Hex(0x1899EB),
            ["speech", "microphone", "dictation", "doubao", "vocabulary", "rewrite", "语音"]),
        new(SettingsPaneId.Model, "Pane_Model", "Pane_Model_Summary",
            SettingsChrome.Hex(0x6E85FF), SettingsChrome.Hex(0x435CFF),
            ["provider", "vision", "planner", "decider", "antigravity", "api", "speed", "memory", "模型"]),
        new(SettingsPaneId.Agents, "Pane_Agents", "Pane_Agents_Summary",
            SettingsChrome.Hex(0x8582FF), SettingsChrome.Hex(0x5A4FF2),
            ["mcp", "antigravity", "agy", "client", "calls", "connected", "智能体"]),
        new(SettingsPaneId.Service, "Pane_Service", "Pane_Service_Summary",
            SettingsChrome.Hex(0x4E96FF), SettingsChrome.Hex(0x2468E8),
            ["status", "endpoint", "port", "version", "log", "restart", "health", "服务"]),
        new(SettingsPaneId.Requirements, "Pane_Requirements", "Pane_Requirements_Summary",
            SettingsChrome.Hex(0x4BB8F5), SettingsChrome.Hex(0x1D8FE0),
            ["permissions", "requirements", "helper", "interactive", "integrity", "doctor", "权限", "环境"]),
        new(SettingsPaneId.Browsers, "Pane_Browsers", "Pane_Browsers_Summary",
            SettingsChrome.Hex(0x46B4FF), SettingsChrome.Hex(0x1E8CF0),
            ["browser", "chrome", "edge", "firefox", "web", "浏览器", "瀏覽器", "网页"]),
        new(SettingsPaneId.Permissions, "Settings_PermissionSection", "Settings_OpPolicyDesc",
            SettingsChrome.Hex(0x5C7CFF), SettingsChrome.Hex(0x3554EB),
            ["permission", "admin", "uac", "integrity", "elevation", "权限", "管理员", "确认"],
            OverhaulStrings.T("Settings_PermissionSection"), OverhaulStrings.T("Settings_OpPolicyDesc"))
    ];

    public static readonly SettingsPaneId[][] Groups =
    [
        [SettingsPaneId.General, SettingsPaneId.Shortcuts],
        [SettingsPaneId.Voice, SettingsPaneId.Model],
        [SettingsPaneId.Agents, SettingsPaneId.Service],
        [SettingsPaneId.Requirements, SettingsPaneId.Browsers, SettingsPaneId.Permissions]
    ];

    public static SettingsPaneMeta Get(SettingsPaneId id) => All.First(p => p.Id == id);

    static SettingsPaneId? requested;
    /// <summary>Asks the next Settings window opening to show this page (the command bar's Voice card), as the macOS SettingsView.request.</summary>
    public static void Request(SettingsPaneId id) => requested = id;
    public static SettingsPaneId? TakeRequest() { var r = requested; requested = null; return r; }

    public static SettingsPaneId Parse(string? raw) => (raw ?? "").ToLowerInvariant() switch
    {
        "shortcuts" => SettingsPaneId.Shortcuts,
        "voice" => SettingsPaneId.Voice,
        "model" => SettingsPaneId.Model,
        "agents" => SettingsPaneId.Agents,
        "service" => SettingsPaneId.Service,
        "permissions" or "requirements" => SettingsPaneId.Requirements,
        "permission" => SettingsPaneId.Permissions,
        "browsers" => SettingsPaneId.Browsers,
        _ => SettingsPaneId.General
    };
}
