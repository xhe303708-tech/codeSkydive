using System.Globalization;

namespace codeSkydive.Win.Strings;

/// <summary>
/// Trilingual strings for the Local AI section (local model packs, planning mode, privacy guard).
/// New strings own this dictionary instead of the protected <c>.resw</c> tables; fallback to English
/// when the key is missing. Culture follows <see cref="CultureInfo.CurrentUICulture"/> (zh-Hant
/// Taiwan wording, zh-Hans, en-US).
/// </summary>
public static class LocalAiStrings
{
    static readonly Dictionary<string, string> Hans = new(StringComparer.Ordinal)
    {
        ["LocalAi_SectionTitle"] = "本地 AI（离线模型与协作模式）",
        ["LocalAi_Subtitle"] = "在本机运行的视觉理解与规划模型，以及遇到敏感内容时如何与云端协作。",
        ["LocalAi_ModelSection"] = "本地模型包",
        ["LocalAi_ModelSubtitle"] = "按需下载；下载完成后在本机运行，不上传屏幕内容到云端。",
        ["LocalAi_MaiuiName"] = "MAI-UI-2B 本地大脑",
        ["LocalAi_MaiuiDetail"] = "用于本地元素定位、界面检查与本地规划；中英混合，约 2.5–3.5 GB 显存。细小图标由本地缩放梯配合 UIA/OCR 对齐。",
        ["LocalAi_RuntimeName"] = "本地推理运行时（llama.cpp）",
        ["LocalAi_NotInstalled"] = "未安装",
        ["LocalAi_Installed"] = "已安装",
        ["LocalAi_Downloading"] = "下载中",
        ["LocalAi_Paused"] = "已暂停",
        ["LocalAi_Error"] = "出错",
        ["LocalAi_Download"] = "下载",
        ["LocalAi_Pause"] = "暂停",
        ["LocalAi_Resume"] = "继续",
        ["LocalAi_Cancel"] = "取消",
        ["LocalAi_Remove"] = "移除",
        ["LocalAi_StorageDir"] = "模型存储位置",
        ["LocalAi_StorageDirPlaceholder"] = "留空使用默认位置",
        ["LocalAi_IdleRelease"] = "空闲后释放显存",
        ["LocalAi_IdleReleaseNote"] = "一段时间没有推理后自动停止本地模型，释放显存；下次请求时再按需启动。",
        ["LocalAi_ReleaseNow"] = "立即释放",
        ["LocalAi_ModeSection"] = "设备-云端协作模式",
        ["LocalAi_ModeHybrid"] = "混合协作（推荐）",
        ["LocalAi_ModeHybridDesc"] = "云端规划 + 本地感知与定位对齐 + 本地自检恢复；仅在本地梯用尽且隐私检查通过后才升级到云端。",
        ["LocalAi_ModeCloudPerceive"] = "云端规划，本地感知",
        ["LocalAi_ModeCloudPerceiveDesc"] = "云端给出计划，本机负责感知、定位与结果校验。",
        ["LocalAi_ModeLocalOnly"] = "仅本机",
        ["LocalAi_ModeLocalOnlyDesc"] = "不调用云端规划；本地两次策略仍未解决时询问你。",
        ["LocalAi_GroundingToggle"] = "启用本地定位",
        ["LocalAi_MonitorToggle"] = "启用本地自检",
        ["LocalAi_ReplayToggle"] = "缓存可复用的本地操作",
        ["LocalAi_PrivacySection"] = "隐私保护",
        ["LocalAi_PrivacyNote"] = "检测到密码框、密码管理器或登录/验证窗口时，云端请求会被阻止（不确定时按阻止处理）。屏幕文本进入本地模型前会标记为不可信内容。",
        ["LocalAi_OfflineNote"] = "本地模型在本机运行；未下载前，相关功能回退到当前可用的云端服务。",
        ["LocalAi_MirrorMode"] = "下载镜像",
        ["LocalAi_MirrorAuto"] = "自动测速（推荐）",
        ["LocalAi_MirrorChina"] = "国内镜像优先",
        ["LocalAi_MirrorOfficial"] = "GitHub 官方源",
        ["LocalAi_CustomEndpoint"] = "自定义本地端点",
        ["LocalAi_CustomEndpointHint"] = "仅限本机回环地址（如 http://127.0.0.1:8080/v1），非本机地址不会收到截图。",
        ["LocalAi_ServiceOffline"] = "本地服务未连接（请确认服务已启动）",
        ["LocalAi_RuntimeHint"] = "本地视觉模型通过 llama.cpp 在本机运行；下载模型时会自动准备运行时，也可单独安装。",
        ["LocalAi_Install"] = "安装",
        ["LocalAi_RuntimeInstall"] = "安装运行时",
        ["LocalAi_RuntimeRemove"] = "移除运行时",
        ["LocalAi_RuntimeOnline"] = "运行中",
        ["LocalAi_RuntimeNotInstalled"] = "未安装",
        ["LocalAi_RemoveConfirm"] = "再次点击确认移除",
        ["LocalAi_Refresh"] = "刷新",
        ["LocalAi_Save"] = "保存",
        ["LocalAi_BadgeRecommended"] = "推荐",
        ["LocalAi_BadgeLanguage"] = "中/英",
        ["LocalAi_BadgeLightweight"] = "轻量 2B",
        ["LocalAi_ModelSizeLabel"] = "大小约 1.48 GB",
        ["LocalAi_VramLabel"] = "显存约 2.5–3.5 GB",
        ["LocalAi_LicenseLabel"] = "Apache-2.0（上游）；GGUF 量化由社区 mradermacher 提供",
        ["LocalAi_Idle10"] = "10 分钟",
        ["LocalAi_Idle5"] = "5 分钟",
        ["LocalAi_Idle30"] = "30 分钟",
        ["LocalAi_IdleNever"] = "永不释放",
        ["LocalAi_ActionFailed"] = "操作失败",
    };

    static readonly Dictionary<string, string> Hant = new(StringComparer.Ordinal)
    {
        ["LocalAi_SectionTitle"] = "本地 AI（離線模型與協作模式）",
        ["LocalAi_Subtitle"] = "在本機執行的視覺理解與規劃模型，以及遇到敏感內容時如何與雲端協作。",
        ["LocalAi_ModelSection"] = "本地模型包",
        ["LocalAi_ModelSubtitle"] = "按需下載；下載完成後在本機執行，不上傳螢幕內容到雲端。",
        ["LocalAi_MaiuiName"] = "MAI-UI-2B 本地大腦",
        ["LocalAi_MaiuiDetail"] = "用於本地元素定位、介面檢查與本地規劃；中英混合，約 2.5–3.5 GB 顯示卡記憶體。細小圖示由本地縮放梯配合 UIA/OCR 對齊。",
        ["LocalAi_RuntimeName"] = "本地推理執行階段（llama.cpp）",
        ["LocalAi_NotInstalled"] = "未安裝",
        ["LocalAi_Installed"] = "已安裝",
        ["LocalAi_Downloading"] = "下載中",
        ["LocalAi_Paused"] = "已暫停",
        ["LocalAi_Error"] = "出錯",
        ["LocalAi_Download"] = "下載",
        ["LocalAi_Pause"] = "暫停",
        ["LocalAi_Resume"] = "繼續",
        ["LocalAi_Cancel"] = "取消",
        ["LocalAi_Remove"] = "移除",
        ["LocalAi_StorageDir"] = "模型儲存位置",
        ["LocalAi_StorageDirPlaceholder"] = "留空使用預設位置",
        ["LocalAi_IdleRelease"] = "閒置後釋放顯存",
        ["LocalAi_IdleReleaseNote"] = "一段時間沒有推理後自動停止本地模型，釋放顯存；下次請求時再按需啟動。",
        ["LocalAi_ReleaseNow"] = "立即釋放",
        ["LocalAi_ModeSection"] = "裝置-雲端協作模式",
        ["LocalAi_ModeHybrid"] = "混合協作（推薦）",
        ["LocalAi_ModeHybridDesc"] = "雲端規劃 + 本地感知與定位對齊 + 本地自檢恢復；僅在本地梯用盡且隱私檢查通過後才升級到雲端。",
        ["LocalAi_ModeCloudPerceive"] = "雲端規劃，本地感知",
        ["LocalAi_ModeCloudPerceiveDesc"] = "雲端給出計畫，本機負責感知、定位與結果校驗。",
        ["LocalAi_ModeLocalOnly"] = "僅本機",
        ["LocalAi_ModeLocalOnlyDesc"] = "不呼叫雲端規劃；本地兩次策略仍未解決時詢問你。",
        ["LocalAi_GroundingToggle"] = "啟用本地定位",
        ["LocalAi_MonitorToggle"] = "啟用本地自檢",
        ["LocalAi_ReplayToggle"] = "快取可複用的本地操作",
        ["LocalAi_PrivacySection"] = "隱私保護",
        ["LocalAi_PrivacyNote"] = "偵測到密碼框、密碼管理器或登入/驗證視窗時，雲端請求會被阻止（不確定時按阻止處理）。螢幕文字進入本地模型前會標記為不可信內容。",
        ["LocalAi_OfflineNote"] = "本地模型在本機執行；未下載前，相關功能退回目前可用的雲端服務。",
        ["LocalAi_MirrorMode"] = "下載鏡像",
        ["LocalAi_MirrorAuto"] = "自動測速（推薦）",
        ["LocalAi_MirrorChina"] = "國內鏡像優先",
        ["LocalAi_MirrorOfficial"] = "GitHub 官方源",
        ["LocalAi_CustomEndpoint"] = "自訂本機端點",
        ["LocalAi_CustomEndpointHint"] = "僅限本機迴環位址（如 http://127.0.0.1:8080/v1），非本機位址不會收到截圖。",
        ["LocalAi_ServiceOffline"] = "本地服務未連線（請確認服務已啟動）",
        ["LocalAi_RuntimeHint"] = "本地視覺模型透過 llama.cpp 在本機執行；下載模型時會自動準備執行階段，也可單獨安裝。",
        ["LocalAi_Install"] = "安裝",
        ["LocalAi_RuntimeInstall"] = "安裝執行階段",
        ["LocalAi_RuntimeRemove"] = "移除執行階段",
        ["LocalAi_RuntimeOnline"] = "執行中",
        ["LocalAi_RuntimeNotInstalled"] = "未安裝",
        ["LocalAi_RemoveConfirm"] = "再次點擊確認移除",
        ["LocalAi_Refresh"] = "重新整理",
        ["LocalAi_Save"] = "儲存",
        ["LocalAi_BadgeRecommended"] = "推薦",
        ["LocalAi_BadgeLanguage"] = "中/英",
        ["LocalAi_BadgeLightweight"] = "輕量 2B",
        ["LocalAi_ModelSizeLabel"] = "大小約 1.48 GB",
        ["LocalAi_VramLabel"] = "顯存約 2.5–3.5 GB",
        ["LocalAi_LicenseLabel"] = "Apache-2.0（上游）；GGUF 量化由社群 mradermacher 提供",
        ["LocalAi_Idle10"] = "10 分鐘",
        ["LocalAi_Idle5"] = "5 分鐘",
        ["LocalAi_Idle30"] = "30 分鐘",
        ["LocalAi_IdleNever"] = "永不釋放",
        ["LocalAi_ActionFailed"] = "操作失敗",
    };

    static readonly Dictionary<string, string> En = new(StringComparer.Ordinal)
    {
        ["LocalAi_SectionTitle"] = "Local AI (offline models and collaboration mode)",
        ["LocalAi_Subtitle"] = "On-device vision and planning models, and how requests are shared with the cloud when screen content is sensitive.",
        ["LocalAi_ModelSection"] = "Local model packs",
        ["LocalAi_ModelSubtitle"] = "Download on demand; once installed they run on this PC and screen content is not uploaded to the cloud.",
        ["LocalAi_MaiuiName"] = "MAI-UI-2B local brain",
        ["LocalAi_MaiuiDetail"] = "Local element grounding, on-screen checks and the local planner. Mixed Chinese/English, about 2.5–3.5 GB VRAM. Tiny icons are aligned with the local zoom ladder plus UIA/OCR snap.",
        ["LocalAi_RuntimeName"] = "Local inference runtime (llama.cpp)",
        ["LocalAi_NotInstalled"] = "Not installed",
        ["LocalAi_Installed"] = "Installed",
        ["LocalAi_Downloading"] = "Downloading",
        ["LocalAi_Paused"] = "Paused",
        ["LocalAi_Error"] = "Error",
        ["LocalAi_Download"] = "Download",
        ["LocalAi_Pause"] = "Pause",
        ["LocalAi_Resume"] = "Resume",
        ["LocalAi_Cancel"] = "Cancel",
        ["LocalAi_Remove"] = "Remove",
        ["LocalAi_StorageDir"] = "Model storage folder",
        ["LocalAi_StorageDirPlaceholder"] = "Leave empty for the default folder",
        ["LocalAi_IdleRelease"] = "Release VRAM when idle",
        ["LocalAi_IdleReleaseNote"] = "Stop the local model after a quiet interval so VRAM frees; it restarts lazily on the next request.",
        ["LocalAi_ReleaseNow"] = "Release now",
        ["LocalAi_ModeSection"] = "Device–cloud collaboration mode",
        ["LocalAi_ModeHybrid"] = "Hybrid (recommended)",
        ["LocalAi_ModeHybridDesc"] = "Cloud planner plus local perception and grounding snap, with local self-recovery. Escalates to the cloud only after the local ladder is exhausted and the privacy guard clears.",
        ["LocalAi_ModeCloudPerceive"] = "Cloud plan, local perceive",
        ["LocalAi_ModeCloudPerceiveDesc"] = "The cloud plans; this PC perceives, grounds and verifies the outcome.",
        ["LocalAi_ModeLocalOnly"] = "Local only",
        ["LocalAi_ModeLocalOnlyDesc"] = "Never call the cloud planner; ask the user after two local strategies still miss.",
        ["LocalAi_GroundingToggle"] = "Enable local grounding",
        ["LocalAi_MonitorToggle"] = "Enable local self-check",
        ["LocalAi_ReplayToggle"] = "Cache reusable local actions",
        ["LocalAi_PrivacySection"] = "Privacy guard",
        ["LocalAi_PrivacyNote"] = "Cloud requests are blocked when a password field, password manager or sign-in/verification window is detected; uncertain contexts fail closed. Screen text is tagged as untrusted before it reaches the local model.",
        ["LocalAi_OfflineNote"] = "The local model runs on this PC; until it is downloaded these features fall back to the available cloud service.",
        ["LocalAi_MirrorMode"] = "Download mirror",
        ["LocalAi_MirrorAuto"] = "Automatic speed test (recommended)",
        ["LocalAi_MirrorChina"] = "China mirrors first",
        ["LocalAi_MirrorOfficial"] = "GitHub official",
        ["LocalAi_CustomEndpoint"] = "Custom local endpoint",
        ["LocalAi_CustomEndpointHint"] = "Loopback only (e.g. http://127.0.0.1:8080/v1); non-loopback URLs never receive screenshots.",
        ["LocalAi_ServiceOffline"] = "Local service offline (make sure the service is running)",
        ["LocalAi_RuntimeHint"] = "Local vision runs on llama.cpp on this PC; the runtime is installed alongside the model or on its own.",
        ["LocalAi_Install"] = "Install",
        ["LocalAi_RuntimeInstall"] = "Install runtime",
        ["LocalAi_RuntimeRemove"] = "Remove runtime",
        ["LocalAi_RuntimeOnline"] = "Running",
        ["LocalAi_RuntimeNotInstalled"] = "Not installed",
        ["LocalAi_RemoveConfirm"] = "Click again to confirm removal",
        ["LocalAi_Refresh"] = "Refresh",
        ["LocalAi_Save"] = "Save",
        ["LocalAi_BadgeRecommended"] = "Recommended",
        ["LocalAi_BadgeLanguage"] = "ZH/EN",
        ["LocalAi_BadgeLightweight"] = "Lightweight 2B",
        ["LocalAi_ModelSizeLabel"] = "Size about 1.48 GB",
        ["LocalAi_VramLabel"] = "VRAM about 2.5–3.5 GB",
        ["LocalAi_LicenseLabel"] = "Apache-2.0 (upstream); GGUF quantization by mradermacher (community)",
        ["LocalAi_Idle10"] = "10 minutes",
        ["LocalAi_Idle5"] = "5 minutes",
        ["LocalAi_Idle30"] = "30 minutes",
        ["LocalAi_IdleNever"] = "Never",
        ["LocalAi_ActionFailed"] = "Action failed",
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
