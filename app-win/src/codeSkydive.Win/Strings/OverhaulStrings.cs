using System.Globalization;

namespace codeSkydive.Win.Strings;

/// <summary>
/// Trilingual UI strings for the overhaul (permission menu, approval card, admin control toggle, HUD skins).
/// Owned by Lane 8; new keys live here rather than the protected <c>.resw</c> tables. Resolution follows
/// <c>Loc.ResolveLanguage</c>: <c>zh-Hant</c> Taiwan wording (滑鼠/鍵盤/視窗/螢幕/應用程式), <c>zh-Hans</c>, en-US.
/// </summary>
public static class OverhaulStrings
{
    static readonly Dictionary<string, string> ZhHans = new()
    {
        ["Permission_ShortAlways"] = "始终询问",
        ["Permission_ShortRisky"] = "按需确认",
        ["Permission_ShortAllow"] = "全部允许",
        ["Permission_BarTitle"] = "权限开放",
        ["Permission_ConfirmTitle"] = "需要你的确认",
        ["Permission_RiskBadge"] = "高风险操作",
        ["Permission_AllowOnce"] = "允许一次",
        ["Permission_AllowSession"] = "本次任务同类允许",
        ["Permission_Deny"] = "拒绝",
        ["Permission_ElevatedBannerTitle"] = "目标应用需要管理员权限",
        ["Permission_ElevatedBannerBody"] = "目标应用正以管理员权限运行，当前助手权限不足",
        ["Permission_ElevatedButton"] = "授权管理员控制（需确认 UAC）",
        ["Settings_PermissionSection"] = "操作权限（允许 codeSkydive 做什么）",
        ["Settings_OpPolicyHeader"] = "操作确认策略",
        ["Settings_OpPolicyDesc"] = "选择 codeSkydive 在控制鼠标键盘或打开应用前何时询问你。",
        ["Settings_AdminSection"] = "Windows 系统权限（控制管理员窗口）",
        ["Settings_AdminDesc"] = "日常普通软件用标准模式即可；当要点击以“管理员身份运行”的浏览器或软件时，可开启管理员控制（会弹出一次 Windows UAC 由你亲自确认，随时可以关闭）。",
        ["Settings_AdminEnable"] = "开启管理员控制",
        ["Settings_AdminDisable"] = "关闭管理员控制",
        ["Settings_AdminStatusStandard"] = "标准模式（普通权限）",
        ["Settings_AdminStatusElevated"] = "管理员控制已开启",
        ["Settings_AdminBusy"] = "正在等待 UAC 授权…",
        ["Settings_AdminCancelled"] = "UAC 已取消",
        ["Settings_AdminMissing"] = "未找到原生助手程序",
        ["Settings_AdminFailed"] = "管理员控制未能开启",
        ["Settings_IntegrityStandard"] = "标准权限（非管理员）",
        ["Settings_IntegrityElevated"] = "管理员权限（可控制管理员应用）",
        ["Settings_AppElevated"] = "本应用以管理员身份运行",
        ["Settings_AdminHelperLine"] = "助手完整性：{0}",
        ["Hud_ResetPlacement"] = "重置窗口位置",
        ["Hud_ResetDefaults"] = "恢复默认 HUD 样式与位置",
        ["Hud_ResetDefaultsHint"] = "把命令栏恢复为默认位置和浅蓝白毛玻璃配色。",
        ["Settings_RequirementsNav"] = "系统权限",
        ["Settings_PermissionsNav"] = "操作权限",
        ["Req_IntegrityMediumNote"] = "默认助手以中等完整性（0x2000）运行；以管理员身份运行的高完整性（0x3000）应用受 UIPI 保护，普通模式无法向其发送输入。若需控制管理员应用，请到“权限”页开启管理员控制（由你亲自确认 Windows UAC 提示）。",
        ["Req_IntegrityHighNote"] = "助手以高完整性（0x3000）运行，可以控制管理员应用。",
        ["Req_IntegrityTitle"] = "完整性级别",
        ["Req_IntegrityOtherNote"] = "完整性级别偏低或无法识别；助手可能无法控制桌面。请确认助手在当前已登录的桌面会话中运行。",
        ["Onb_ReqSubtitle"] = "无需系统隐私授权弹窗。codeSkydive 会自动验证原生助手、交互式桌面会话和完整性级别。",
        ["Requirements_NoTccNote"] = "Windows 无需逐个应用授予辅助功能或录屏权限。请在已登录的桌面会话中保持 codeSkydive 运行。",
        ["Hud_MaterialMenu"] = "外观主题",
        ["Hud_MaterialAcrylic"] = "亚克力（默认）",
        ["Hud_MaterialMica"] = "Mica 云母",
        ["Hud_MaterialLiquid"] = "液态玻璃",
        ["Hud_MaterialFlat"] = "纯色",
        ["Game_AutoMuteLabel"] = "游戏免打扰（游戏在前台自动安静）",
        ["Game_AutoMuteHint"] = "前台是 CS2 等游戏时自动注销全局热键与语音监听键、隐藏所有弹窗；切出游戏后自动恢复。",
        ["Voice_AsrExplain"] = "上方语音识别（ASR，听你说话）：决定它听懂你语音的引擎；下方语音播报（TTS，它说话）才是回答你的朗读音色。",
        ["Model_AgyLabel"] = "Antigravity 决策模型",
        ["Model_PriorityHint"] = "「模型名称」是你当前供应商的默认模型（保存即重启服务生效）。若决策方式选了「自动」走 Antigravity 链路，且下方填写了 Antigravity 决策模型，则优先使用它；留空则用 Antigravity 自身默认模型。",
    };

    static readonly Dictionary<string, string> ZhHant = new()
    {
        ["Permission_ShortAlways"] = "一律詢問",
        ["Permission_ShortRisky"] = "按需確認",
        ["Permission_ShortAllow"] = "全部允許",
        ["Permission_BarTitle"] = "權限開放",
        ["Permission_ConfirmTitle"] = "需要你確認",
        ["Permission_RiskBadge"] = "高風險操作",
        ["Permission_AllowOnce"] = "允許一次",
        ["Permission_AllowSession"] = "本次工作階段同類允許",
        ["Permission_Deny"] = "拒絕",
        ["Permission_ElevatedBannerTitle"] = "目標應用需要管理員權限",
        ["Permission_ElevatedBannerBody"] = "目標應用正以管理員權限執行，目前助手權限不足",
        ["Permission_ElevatedButton"] = "授權管理員控制（需確認 UAC）",
        ["Settings_PermissionSection"] = "操作權限（允許 codeSkydive 做什麼）",
        ["Settings_OpPolicyHeader"] = "操作確認策略",
        ["Settings_OpPolicyDesc"] = "選擇 codeSkydive 在控制滑鼠鍵盤或開啟應用程式前何時詢問你。",
        ["Settings_AdminSection"] = "Windows 系統權限（控制管理員視窗）",
        ["Settings_AdminDesc"] = "日常一般軟體用標準模式即可；當要點擊以「系統管理員身分執行」的瀏覽器或軟體時，可開啟管理員控制（會彈出一次 Windows UAC 由你親自確認，隨時可以關閉）。",
        ["Settings_AdminEnable"] = "開啟管理員控制",
        ["Settings_AdminDisable"] = "關閉管理員控制",
        ["Settings_AdminStatusStandard"] = "標準模式（一般權限）",
        ["Settings_AdminStatusElevated"] = "管理員控制已開啟",
        ["Settings_AdminBusy"] = "正在等候 UAC 授權…",
        ["Settings_AdminCancelled"] = "UAC 已取消",
        ["Settings_AdminMissing"] = "找不到原生助手程式",
        ["Settings_AdminFailed"] = "管理員控制無法開啟",
        ["Settings_IntegrityStandard"] = "標準權限（非管理員）",
        ["Settings_IntegrityElevated"] = "管理員權限（可控制管理員應用）",
        ["Settings_AppElevated"] = "本應用以管理員身分執行",
        ["Settings_AdminHelperLine"] = "助手完整性：{0}",
        ["Hud_ResetPlacement"] = "重置視窗位置",
        ["Hud_ResetDefaults"] = "恢復預設 HUD 樣式與位置",
        ["Hud_ResetDefaultsHint"] = "將命令欄恢復為預設位置和淺藍白毛玻璃配色。",
        ["Settings_RequirementsNav"] = "系統權限",
        ["Settings_PermissionsNav"] = "操作權限",
        ["Req_IntegrityMediumNote"] = "預設助手以中等完整性（0x2000）執行；以系統管理員身分執行的高完整性（0x3000）應用受 UIPI 保護，標準模式無法向其傳送輸入。若需控制系統管理員應用，請到「權限」頁開啟管理員控制（由你親自確認 Windows UAC 提示）。",
        ["Req_IntegrityHighNote"] = "助手以高完整性（0x3000）執行，可以控制系統管理員應用。",
        ["Req_IntegrityTitle"] = "完整性層級",
        ["Req_IntegrityOtherNote"] = "完整性層級偏低或無法辨識；助手可能無法控制桌面。請確認助手在目前已登入的桌面工作階段中執行。",
        ["Onb_ReqSubtitle"] = "不需系統隱私授權視窗。codeSkydive 會自動驗證原生助手、互動式桌面工作階段與完整性層級。",
        ["Requirements_NoTccNote"] = "Windows 不需要逐一授予輔助使用或螢幕錄製權限。請在已登入的桌面工作階段中保持 codeSkydive 執行。",
        ["Hud_MaterialMenu"] = "外觀主題",
        ["Hud_MaterialAcrylic"] = "壓克力（預設）",
        ["Hud_MaterialMica"] = "Mica 雲母",
        ["Hud_MaterialLiquid"] = "液態玻璃",
        ["Hud_MaterialFlat"] = "純色",
        ["Game_AutoMuteLabel"] = "遊戲免打擾（遊戲在前台自動安靜）",
        ["Game_AutoMuteHint"] = "前台是 CS2 等遊戲時自動註銷全域熱鍵與語音監聽鍵、隱藏所有彈窗；切出遊戲後自動恢復。",
        ["Voice_AsrExplain"] = "上方語音識別（ASR，聽你說話）：決定它聽懂你語音的引擎；下方語音播報（TTS，它說話）才是回答你的朗讀音色。",
        ["Model_AgyLabel"] = "Antigravity 決策模型",
        ["Model_PriorityHint"] = "「模型名稱」是你目前供應商的預設模型（儲存即重啟服務生效）。若決策方式選了「自動」走 Antigravity 鏈路，且下方填寫了 Antigravity 決策模型，則優先使用它；留空則用 Antigravity 自身預設模型。",
    };

    static readonly Dictionary<string, string> EnUs = new()
    {
        ["Permission_ShortAlways"] = "Always ask",
        ["Permission_ShortRisky"] = "Confirm as needed",
        ["Permission_ShortAllow"] = "Allow all",
        ["Permission_BarTitle"] = "Permissions",
        ["Permission_ConfirmTitle"] = "Needs your confirmation",
        ["Permission_RiskBadge"] = "High-risk action",
        ["Permission_AllowOnce"] = "Allow once",
        ["Permission_AllowSession"] = "Allow this category for this task",
        ["Permission_Deny"] = "Deny",
        ["Permission_ElevatedBannerTitle"] = "Target app needs administrator access",
        ["Permission_ElevatedBannerBody"] = "The target app runs as administrator; the helper currently lacks permission.",
        ["Permission_ElevatedButton"] = "Grant admin control (confirm UAC)",
        ["Settings_PermissionSection"] = "Operation permissions (what codeSkydive may do)",
        ["Settings_OpPolicyHeader"] = "Operation confirmation policy",
        ["Settings_OpPolicyDesc"] = "Choose when codeSkydive asks before controlling the mouse, keyboard, or opening apps.",
        ["Settings_AdminSection"] = "Windows integrity level (controlling administrator windows)",
        ["Settings_AdminDesc"] = "Standard mode is enough for everyday apps. To click browsers or apps running as administrator, enable admin control (a Windows UAC prompt appears once for you to confirm; you can turn it off anytime).",
        ["Settings_AdminEnable"] = "Enable admin control",
        ["Settings_AdminDisable"] = "Disable admin control",
        ["Settings_AdminStatusStandard"] = "Standard mode (standard privileges)",
        ["Settings_AdminStatusElevated"] = "Admin control enabled",
        ["Settings_AdminBusy"] = "Waiting for UAC approval…",
        ["Settings_AdminCancelled"] = "UAC prompt dismissed",
        ["Settings_AdminMissing"] = "Native helper not found",
        ["Settings_AdminFailed"] = "Admin control could not be enabled",
        ["Settings_IntegrityStandard"] = "Standard privileges (not administrator)",
        ["Settings_IntegrityElevated"] = "Administrator privileges (can control elevated apps)",
        ["Settings_AppElevated"] = "This app runs as administrator",
        ["Settings_AdminHelperLine"] = "Helper integrity: {0}",
        ["Hud_ResetPlacement"] = "Reset window position",
        ["Hud_ResetDefaults"] = "Reset default HUD appearance and position",
        ["Hud_ResetDefaultsHint"] = "Restores the command bar to its default position and light ice-blue frosted glass look.",
        ["Settings_RequirementsNav"] = "System permissions",
        ["Settings_PermissionsNav"] = "Action permissions",
        ["Req_IntegrityMediumNote"] = "The default helper runs at medium integrity (0x2000). High-integrity (0x3000) apps running as administrator are protected by UIPI, so standard mode cannot send them input. To control administrator apps, enable Admin Control on the Permissions page (you confirm the Windows UAC prompt).",
        ["Req_IntegrityHighNote"] = "The helper runs at high integrity (0x3000) and can control administrator apps.",
        ["Req_IntegrityTitle"] = "Integrity level",
        ["Req_IntegrityOtherNote"] = "Integrity level is low or unrecognized; the helper may be unable to control the desktop. Check that the helper runs in your signed-in desktop session.",
        ["Onb_ReqSubtitle"] = "No privacy prompts needed. codeSkydive verifies its native helper, interactive desktop session, and integrity level.",
        ["Requirements_NoTccNote"] = "Windows needs no per-app accessibility or screen-recording grants. Keep codeSkydive running in your signed-in desktop session.",
        ["Hud_MaterialMenu"] = "Appearance",
        ["Hud_MaterialAcrylic"] = "Acrylic (default)",
        ["Hud_MaterialMica"] = "Mica",
        ["Hud_MaterialLiquid"] = "Liquid glass",
        ["Hud_MaterialFlat"] = "Flat",
        ["Game_AutoMuteLabel"] = "Game Do Not Disturb (auto-silence in foreground games)",
        ["Game_AutoMuteHint"] = "While CS2 or another known game is in front, unregisters global hotkeys and the voice key hook and hides all popups; restores them automatically after leaving the game.",
        ["Voice_AsrExplain"] = "Speech recognition above (ASR, hears you): how it understands your voice. Voice output below (TTS, it speaks) is the reply voice.",
        ["Model_AgyLabel"] = "Antigravity decision model",
        ["Model_PriorityHint"] = "Model Name is the default model for the selected provider (Save restarts the local service so changes take effect). When Decider is Auto via Antigravity and an Antigravity decision model is filled below, that model is preferred; leave it empty to use Antigravity's own default.",
    };

    static string CurrentLang => Resolve(CultureInfo.CurrentUICulture.Name);

    static string Resolve(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "en-US";
        if (raw.StartsWith("zh-Hant", StringComparison.OrdinalIgnoreCase) ||
            raw.StartsWith("zh-TW", StringComparison.OrdinalIgnoreCase) ||
            raw.StartsWith("zh-HK", StringComparison.OrdinalIgnoreCase) ||
            raw.StartsWith("zh-MO", StringComparison.OrdinalIgnoreCase)) return "zh-Hant";
        if (raw.StartsWith("zh", StringComparison.OrdinalIgnoreCase)) return "zh-Hans";
        return "en-US";
    }

    /// <summary>Plain localized string; falls back to en-US, then the key itself.</summary>
    public static string T(string key)
    {
        var table = CurrentLang switch { "zh-Hans" => ZhHans, "zh-Hant" => ZhHant, _ => EnUs };
        if (table.TryGetValue(key, out var value)) return value;
        if (EnUs.TryGetValue(key, out var fallback)) return fallback;
        return key;
    }

    /// <summary>Section 1 table title, verbatim per locale; invalid mode maps to the <c>ask-risky</c> default.</summary>
    public static string PermissionTitle(string? mode) => (mode ?? "").Trim() switch
    {
        "always-ask" => CurrentLang switch
        {
            "zh-Hans" => "始终询问", "zh-Hant" => "一律詢問", _ => "Always ask",
        },
        "allow-all" => CurrentLang switch
        {
            "zh-Hans" => "全部允许", "zh-Hant" => "全部允許", _ => "Allow all",
        },
        _ => CurrentLang switch
        {
            "zh-Hans" => "按需确认", "zh-Hant" => "按需確認", _ => "Confirm as needed",
        },
    };

    /// <summary>Section 1 table subtitle, verbatim per locale; invalid mode maps to the <c>ask-risky</c> default.</summary>
    public static string PermissionSubtitle(string? mode) => (mode ?? "").Trim() switch
    {
        "always-ask" => CurrentLang switch
        {
            "zh-Hans" => "在电脑上操作鼠标键盘或打开应用前询问",
            "zh-Hant" => "在電腦上操作滑鼠鍵盤或開啟應用程式前詢問",
            _ => "Ask before controlling the mouse, keyboard, or opening apps",
        },
        "allow-all" => CurrentLang switch
        {
            "zh-Hans" => "允许模型自主完成桌面操作",
            "zh-Hant" => "允許模型自主完成桌面操作",
            _ => "Let the model complete desktop tasks autonomously",
        },
        _ => CurrentLang switch
        {
            "zh-Hans" => "只针对有风险的操作进行询问",
            "zh-Hant" => "僅針對有風險的操作進行詢問",
            _ => "Only ask for actions with elevated risk",
        },
    };

    /// <summary>Short label for the permission button pill (one line, menu label).</summary>
    public static string PermissionShort(string? mode) => (mode ?? "").Trim() switch
    {
        "always-ask" => T("Permission_ShortAlways"),
        "allow-all" => T("Permission_ShortAllow"),
        _ => T("Permission_ShortRisky"),
    };
}
