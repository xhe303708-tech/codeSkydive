using System.Globalization;

namespace codeSkydive.Win.Strings;

/// <summary>
/// Trilingual strings for the TTS voice-output section (docs/windows-overhaul-plan.md section 6.4). New
/// strings own this dictionary instead of the protected .resw tables; fallback to English when the key
/// is missing. Culture follows <see cref="CultureInfo.CurrentUICulture"/> (zh-Hant Taiwan wording,
/// zh-Hans, en-US).
/// </summary>
public static class TtsStrings
{
    static readonly Dictionary<string, string> Hans = new(StringComparer.Ordinal)
    {
        ["Tts_SectionOutput"] = "语音播报（它说话）",
        ["Tts_OutputSubtitle"] = "朗读音色（TTS，决定它用什么声音回答你；与上方听你说话的语音识别互不影响）。",
        ["Tts_Engine"] = "引擎",
        ["Tts_EngineAuto"] = "自动（推荐）",
        ["Tts_EngineSystem"] = "本机系统音色",
        ["Tts_EngineLocal"] = "本地自然语音（sherpa-onnx）",
        ["Tts_EngineCloud"] = "API 云端语音",
        ["Tts_CloudProbe"] = "检测云端可用性",
        ["Tts_CloudOk"] = "云端可用",
        ["Tts_CloudBad"] = "云端不可用",
        ["Tts_CloudCost"] = "云端按次计费",
        ["Tts_CloudModel"] = "云端模型",
        ["Tts_Rate"] = "语速",
        ["Tts_TryListen"] = "试听",
        ["Tts_ModeLabel"] = "播报频率",
        ["Tts_ModeFinal"] = "只播回复与提醒（推荐）",
        ["Tts_ModeSteps"] = "播报操作过程",
        ["Tts_ModeOff"] = "关闭播报",
        ["Tts_SectionInput"] = "语音识别（听你说）",
        ["Tts_InputNote"] = "这里下载的是“听懂你说话”的识别模型，不负责发声；发声请用上方“语音播报”。",
        ["Tts_TestPhrase"] = "语音播报已开启",
        ["Tts_MenuTest"] = "试听语音",
        ["Tts_MenuSettings"] = "语音播报设置…",
        ["Tts_Local"] = "本地语音",
        ["Tts_Cloud"] = "云端语音",
        ["Tts_System"] = "系统音色",
        ["Tts_ModelDownload"] = "下载",
        ["Tts_ModelCancel"] = "取消",
        ["Tts_ModelUse"] = "使用",
        ["Tts_ModelUnuse"] = "取消使用",
        ["Tts_ModelInstalled"] = "已安装",
        ["Tts_Probing"] = "检测中…",
        ["Tts_StepPrefix"] = "正在",
        ["Tts_SpeakApprovals"] = "播报操作确认提醒",
        ["Tts_ApprovalPrompt"] = "需要确认，是否允许继续？",
    };

    static readonly Dictionary<string, string> Hant = new(StringComparer.Ordinal)
    {
        ["Tts_SectionOutput"] = "語音播報（它說話）",
        ["Tts_OutputSubtitle"] = "朗讀音色（TTS，決定它用什麼聲音回答你；與上方聽你說話的語音識別互不影響）。",
        ["Tts_Engine"] = "引擎",
        ["Tts_EngineAuto"] = "自動（推薦）",
        ["Tts_EngineSystem"] = "本機系統音色",
        ["Tts_EngineLocal"] = "本地自然語音（sherpa-onnx）",
        ["Tts_EngineCloud"] = "API 雲端語音",
        ["Tts_CloudProbe"] = "檢測雲端可用性",
        ["Tts_CloudOk"] = "雲端可用",
        ["Tts_CloudBad"] = "雲端不可用",
        ["Tts_CloudCost"] = "雲端按次計費",
        ["Tts_CloudModel"] = "雲端模型",
        ["Tts_Rate"] = "語速",
        ["Tts_TryListen"] = "試聽",
        ["Tts_ModeLabel"] = "播報頻率",
        ["Tts_ModeFinal"] = "只播回覆與提醒（推薦）",
        ["Tts_ModeSteps"] = "播報操作過程",
        ["Tts_ModeOff"] = "關閉播報",
        ["Tts_SectionInput"] = "語音辨識（聽你說）",
        ["Tts_InputNote"] = "這裡下載的是「聽懂你說話」的辨識模型，不負責發聲；發聲請用上方「語音播報」。",
        ["Tts_TestPhrase"] = "語音播報已開啟",
        ["Tts_MenuTest"] = "試聽語音",
        ["Tts_MenuSettings"] = "語音播報設定…",
        ["Tts_Local"] = "本地語音",
        ["Tts_Cloud"] = "雲端語音",
        ["Tts_System"] = "系統音色",
        ["Tts_ModelDownload"] = "下載",
        ["Tts_ModelCancel"] = "取消",
        ["Tts_ModelUse"] = "使用",
        ["Tts_ModelUnuse"] = "取消使用",
        ["Tts_ModelInstalled"] = "已安裝",
        ["Tts_Probing"] = "檢測中…",
        ["Tts_StepPrefix"] = "正在",
        ["Tts_SpeakApprovals"] = "播報操作確認提醒",
        ["Tts_ApprovalPrompt"] = "需要確認，是否允許繼續？",
    };

    static readonly Dictionary<string, string> En = new(StringComparer.Ordinal)
    {
        ["Tts_SectionOutput"] = "Voice output (it speaks)",
        ["Tts_OutputSubtitle"] = "Voice output (TTS, how it speaks to you — independent from speech recognition above, which hears you).",
        ["Tts_Engine"] = "Engine",
        ["Tts_EngineAuto"] = "Automatic (recommended)",
        ["Tts_EngineSystem"] = "System voice on this PC",
        ["Tts_EngineLocal"] = "Local neural voice (sherpa-onnx)",
        ["Tts_EngineCloud"] = "API cloud voice",
        ["Tts_CloudProbe"] = "Check cloud availability",
        ["Tts_CloudOk"] = "Cloud available",
        ["Tts_CloudBad"] = "Cloud unavailable",
        ["Tts_CloudCost"] = "Cloud voice is billed per request",
        ["Tts_CloudModel"] = "Cloud model",
        ["Tts_Rate"] = "Speed",
        ["Tts_TryListen"] = "Preview",
        ["Tts_ModeLabel"] = "Broadcast frequency",
        ["Tts_ModeFinal"] = "Replies and alerts only (recommended)",
        ["Tts_ModeSteps"] = "Narrate each step",
        ["Tts_ModeOff"] = "Voice off",
        ["Tts_SectionInput"] = "Speech recognition (you speak)",
        ["Tts_InputNote"] = "Models downloaded here understand what you say; they do not speak. For voice output, use “Voice output” above.",
        ["Tts_TestPhrase"] = "Voice output is on",
        ["Tts_MenuTest"] = "Test voice",
        ["Tts_MenuSettings"] = "Voice output settings…",
        ["Tts_Local"] = "Local voice",
        ["Tts_Cloud"] = "Cloud voice",
        ["Tts_System"] = "System voice",
        ["Tts_ModelDownload"] = "Download",
        ["Tts_ModelCancel"] = "Cancel",
        ["Tts_ModelUse"] = "Use",
        ["Tts_ModelUnuse"] = "Stop using",
        ["Tts_ModelInstalled"] = "Installed",
        ["Tts_Probing"] = "Checking…",
        ["Tts_StepPrefix"] = "Now",
        ["Tts_SpeakApprovals"] = "Speak approval prompts",
        ["Tts_ApprovalPrompt"] = "Confirmation needed. Allow to continue?",
    };

    static string Lang()
    {
        var raw = CultureInfo.CurrentUICulture.Name;
        if (raw.StartsWith("zh-Hant", StringComparison.OrdinalIgnoreCase) || raw.StartsWith("zh-TW", StringComparison.OrdinalIgnoreCase)
            || raw.StartsWith("zh-HK", StringComparison.OrdinalIgnoreCase) || raw.StartsWith("zh-MO", StringComparison.OrdinalIgnoreCase))
            return "hant";
        if (raw.StartsWith("zh", StringComparison.OrdinalIgnoreCase)) return "hans";
        return "en";
    }

    /// <summary>Localized string for <paramref name="key"/>; unknown keys return the key itself.</summary>
    public static string T(string key) => T(key, null);

    /// <summary>Localized string with an explicit language override ("en", "zh-Hans", "zh-Hant").</summary>
    public static string T(string key, string? lang)
    {
        var which = (lang ?? Lang()).ToLowerInvariant() switch
        {
            "hant" => Hant,
            "zh-hant" => Hant,
            "zh" or "zh-hans" => Hans,
            "en" => En,
            _ => Lang() switch { "hant" => Hant, "hans" => Hans, _ => En },
        };
        if (which.TryGetValue(key, out var value)) return value;
        return En.TryGetValue(key, out var en) ? en : key;
    }
}
