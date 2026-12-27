using System.Globalization;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Trilingual strings for the light-glass command bar, its quick settings card and overlays. Lives outside the
/// protected <c>.resw</c> tables; resolves through <see cref="Loc.ResolveLanguage"/> so <see cref="AppPrefs.Language"/>
/// and the interface language always agree (Taiwan wording for zh-Hant).
/// </summary>
public static class HudStrings
{
    static readonly Dictionary<string, string> En = new()
    {
        ["Bar_IdlePlaceholder"] = "Talk or type to your computer",
        ["Bar_Listening"] = "Listening…",
        ["Bar_SendTip"] = "Send instruction",
        ["Bar_StopTip"] = "Stop",
        ["Bar_CancelListenTip"] = "Cancel this take",
        ["Bar_MicTip"] = "Start voice input",
        ["Bar_MicFinishTip"] = "Finish and send",
        ["Bar_VoiceModeTip"] = "End voice mode",
        ["Bar_QuickTip"] = "Model, voice & permissions",
        ["Menu_Model"] = "Model",
        ["Menu_Voice"] = "Voice",
        ["Menu_Permission"] = "Permissions",
        ["Menu_ResetPosition"] = "Top center",
        ["Menu_SpeakerOn"] = "Voice on",
        ["Menu_SpeakerOff"] = "Muted",
        ["Menu_AllSettings"] = "Settings…",
        ["Menu_ModelSettings"] = "Model & provider settings…",
        ["Menu_VoiceSettings"] = "Voice settings…",
        ["Menu_ServiceOffline"] = "Offline",
        ["Elevated_Body"] = "The target app is running as administrator. Enable admin control to click inside it.",
    };

    static readonly Dictionary<string, string> ZhHans = new()
    {
        ["Bar_IdlePlaceholder"] = "和电脑说句话，或直接输入…",
        ["Bar_Listening"] = "正在聆听…",
        ["Bar_SendTip"] = "发送指令",
        ["Bar_StopTip"] = "停止",
        ["Bar_CancelListenTip"] = "取消本次语音",
        ["Bar_MicTip"] = "开始说话",
        ["Bar_MicFinishTip"] = "说完并发送",
        ["Bar_VoiceModeTip"] = "结束语音模式",
        ["Bar_QuickTip"] = "模型、语音与权限",
        ["Menu_Model"] = "模型",
        ["Menu_Voice"] = "语音",
        ["Menu_Permission"] = "权限",
        ["Menu_ResetPosition"] = "回到顶部居中",
        ["Menu_SpeakerOn"] = "播报已开",
        ["Menu_SpeakerOff"] = "播报已关",
        ["Menu_AllSettings"] = "全部设置…",
        ["Menu_ModelSettings"] = "模型与渠道设置…",
        ["Menu_VoiceSettings"] = "语音设置…",
        ["Menu_ServiceOffline"] = "服务未连接",
        ["Elevated_Body"] = "目标应用正以管理员权限运行，开启管理员控制后才能点击它。",
    };

    static readonly Dictionary<string, string> ZhHant = new()
    {
        ["Bar_IdlePlaceholder"] = "和電腦說句話，或直接輸入…",
        ["Bar_Listening"] = "正在聆聽…",
        ["Bar_SendTip"] = "傳送指令",
        ["Bar_StopTip"] = "停止",
        ["Bar_CancelListenTip"] = "取消本次語音",
        ["Bar_MicTip"] = "開始說話",
        ["Bar_MicFinishTip"] = "說完並傳送",
        ["Bar_VoiceModeTip"] = "結束語音模式",
        ["Bar_QuickTip"] = "模型、語音與權限",
        ["Menu_Model"] = "模型",
        ["Menu_Voice"] = "語音",
        ["Menu_Permission"] = "權限",
        ["Menu_ResetPosition"] = "回到頂部置中",
        ["Menu_SpeakerOn"] = "播報已開",
        ["Menu_SpeakerOff"] = "播報已關",
        ["Menu_AllSettings"] = "所有設定…",
        ["Menu_ModelSettings"] = "模型與管道設定…",
        ["Menu_VoiceSettings"] = "語音設定…",
        ["Menu_ServiceOffline"] = "服務未連線",
        ["Elevated_Body"] = "目標應用程式正以系統管理員權限執行，開啟系統管理員控制後才能點擊它。",
    };

    static string Current
    {
        get
        {
            var lang = Loc.ResolveLanguage(null);
            if (lang == "zh-Hans" || lang == "zh-Hant") return lang;
            return CultureInfo.CurrentUICulture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase) ? "zh-Hans" : "en-US";
        }
    }

    public static string T(string key)
    {
        var table = Current switch { "zh-Hans" => ZhHans, "zh-Hant" => ZhHant, _ => En };
        if (table.TryGetValue(key, out var value)) return value;
        return En.TryGetValue(key, out var fallback) ? fallback : key;
    }
}
