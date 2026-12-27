using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using codeSkydive.CommandBar;
using codeSkydive.Win.Shell;
using codeSkydive.Win.Strings;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Snapshot polling, state application and install/cancel/remove/release/settings actions for the Local AI
/// pane. The 1 s timer only runs while the pane is loaded and a download is active; it stops on Unloaded.
/// Every action catches its own errors so a loopback hiccup never crashes the UI thread.
/// </summary>
internal sealed partial class LocalAIPane
{
    static readonly string[] ModeIds = ["dcc-hybrid", "cloud-plan-local-perceive", "local-only"];
    static readonly string[] MirrorIds = ["auto", "china", "official"];
    static readonly string[] IdleIds = ["10", "5", "30", "0"];

    bool modelArmed;
    DateTime modelArmedAt = DateTime.MinValue;
    bool runtimeArmed;
    DateTime runtimeArmedAt = DateTime.MinValue;

    async Task RefreshAsync()
    {
        if (busy || disposed) return;
        busy = true;
        LocalPacksSnapshot? snap = null;
        try { snap = await client.GetLocalPacksAsync(); } catch { snap = null; }
        if (disposed) return;
        lastSnapshot = snap;
        ApplySnapshot(snap);
        if (snap is not null && (IsActive(snap.Model) || IsActive(snap.Runtime))) StartPolling();
        else StopPolling();
        busy = false;
    }

    static bool IsActive(LocalPackItem? p) => p is not null && p.State == "downloading";

    void StartPolling()
    {
        if (disposed || pollTimer is not null) return;
        pollTimer = root.DispatcherQueue.CreateTimer();
        pollTimer.Interval = TimeSpan.FromSeconds(1);
        pollTimer.Tick += async (_, _) => await RefreshAsync();
        pollTimer.Start();
    }

    void StopPolling()
    {
        pollTimer?.Stop();
        pollTimer = null;
    }

    void ApplySnapshot(LocalPacksSnapshot? snap)
    {
        if (statusText is not null)
            statusText.Text = snap is null ? LocalAiStrings.T("LocalAi_ServiceOffline") : "";

        if (snap is null)
        {
            SetBadge(modelBadgeText, LocalAiStrings.T("LocalAi_ServiceOffline"), SettingsChrome.StatusAmber);
            SetButtons(modelInstallBtn, modelCancelBtn, modelResumeBtn, modelRemoveBtn, offline: true);
            SetButtons(runtimeInstallBtn, runtimeCancelBtn, runtimeRemoveBtn, releaseBtn, offline: true);
            return;
        }

        if (!hydrated)
        {
            hydrated = true;
            var s = snap.Settings;
            if (modePopupLabel is not null) modePopupLabel.Text = ModeLabel(ModeIndex(s.Mode));
            if (mirrorPopupLabel is not null) mirrorPopupLabel.Text = MirrorLabel(MirrorIndex(s.MirrorMode));
            if (idlePopupLabel is not null) idlePopupLabel.Text = IdleLabel(IdleIndex(s.IdleMinutes));
            groundingSwitch?.SetOn(s.EnableLocalGrounding);
            monitorSwitch?.SetOn(s.EnableLocalMonitor);
            replaySwitch?.SetOn(s.ReplayCacheEnabled);
            if (storageBox is not null) storageBox.Text = s.StorageDir ?? "";
            if (endpointBox is not null) endpointBox.Text = s.CustomLocalBaseUrl ?? "";
        }

        ApplyPack(snap.Model, modelBadgeText, modelDetail, modelProgress,
            modelInstallBtn, modelCancelBtn, modelResumeBtn, modelRemoveBtn);
        ApplyRuntime(snap.Runtime, runtimeStatus, runtimeInstallBtn, runtimeCancelBtn, runtimeRemoveBtn, releaseBtn);
    }

    void ApplyPack(LocalPackItem? pack, TextBlock? badge, TextBlock? detail, Border? bar,
        Button? install, Button? cancel, Button? resume, Button? remove)
    {
        var state = pack?.State ?? "not-installed";
        var progress = pack is null ? 0 : pack.Progress <= 1.0 ? pack.Progress * 100 : pack.Progress;
        if (bar is not null)
        {
            bar.Visibility = state == "downloading" || state == "paused" ? Visibility.Visible : Visibility.Collapsed;
            modelProgressFrac = Math.Clamp(progress / 100.0, 0.0, 1.0);
            if (bar.Child is Border fill && bar.ActualWidth > 0) fill.Width = bar.ActualWidth * modelProgressFrac;
        }
        switch (state)
        {
            case "installed":
                SetBadge(badge, LocalAiStrings.T("LocalAi_Installed"), SettingsChrome.StatusGreen);
                break;
            case "downloading":
                SetBadge(badge, $"{LocalAiStrings.T("LocalAi_Downloading")} {progress:0.#}%", SettingsChrome.StatusAmber);
                break;
            case "paused":
                SetBadge(badge, LocalAiStrings.T("LocalAi_Paused"), SettingsChrome.StatusAmber);
                break;
            case "error":
                SetBadge(badge, LocalAiStrings.T("LocalAi_Error"), SettingsChrome.StatusRed);
                break;
            default:
                SetBadge(badge, LocalAiStrings.T("LocalAi_NotInstalled"), SettingsChrome.TextSecondary);
                break;
        }
        if (detail is not null && pack is not null && !string.IsNullOrEmpty(pack.Error))
            detail.Text = pack.Error;

        bool canInstall = state is "not-installed" or "error";
        bool canCancel = state is "downloading" or "paused";
        bool canResume = state == "paused";
        bool canRemove = state == "installed";
        SetButtons(install, cancel, resume, remove, offline: false, canInstall, canCancel, canResume, canRemove);
    }

    void ApplyRuntime(LocalPackItem rt, TextBlock? status, Button? install, Button? cancel, Button? remove, Button? release)
    {
        var state = rt.State;
        if (status is not null)
        {
            status.Text = state == "installed"
                ? string.IsNullOrWhiteSpace(rt.Version) ? LocalAiStrings.T("LocalAi_RuntimeOnline") : $"{LocalAiStrings.T("LocalAi_RuntimeOnline")} {rt.Version}"
                : state == "downloading" ? LocalAiStrings.T("LocalAi_Downloading")
                : state == "paused" ? LocalAiStrings.T("LocalAi_Paused")
                : LocalAiStrings.T("LocalAi_RuntimeNotInstalled");
        }
        install?.SetValue(Control.IsEnabledProperty, state is "not-installed" or "error");
        cancel?.SetValue(Control.IsEnabledProperty, state is "downloading" or "paused");
        remove?.SetValue(Control.IsEnabledProperty, state == "installed");
        release?.SetValue(Control.IsEnabledProperty, state == "installed");
    }

    static void SetBadge(TextBlock? badge, string text, Windows.UI.Color color)
    {
        if (badge is null) return;
        badge.Text = text;
        badge.Foreground = new SolidColorBrush(color);
    }

    static void SetButtons(Button? b1, Button? b2, Button? b3, Button? b4, bool offline,
        bool on1 = false, bool on2 = false, bool on3 = false, bool on4 = false)
    {
        b1?.SetValue(Control.IsEnabledProperty, !offline && on1);
        b2?.SetValue(Control.IsEnabledProperty, !offline && on2);
        b3?.SetValue(Control.IsEnabledProperty, !offline && on3);
        b4?.SetValue(Control.IsEnabledProperty, !offline && on4);
    }

    // ---- Actions -----------------------------------------------------------

    Task PostPackAsync(string route, Dictionary<string, object?> body) => RunActionAsync(async () =>
    {
        var (ok, error) = await client.PostLocalPackAsync(route, body);
        if (!ok) throw new InvalidOperationException(error ?? LocalAiStrings.T("LocalAi_ActionFailed"));
    });

    async Task RunActionAsync(Func<Task> action)
    {
        try { await action(); await RefreshAsync(); }
        catch (Exception ex)
        {
            if (statusText is not null) statusText.Text = $"{LocalAiStrings.T("LocalAi_ActionFailed")}: {ex.Message}";
        }
    }

    Task InstallModelAsync() => PostPackAsync("install", new Dictionary<string, object?> { ["id"] = "local-maiui-2b" });
    Task CancelModelAsync() => PostPackAsync("cancel", new Dictionary<string, object?> { ["id"] = "local-maiui-2b" });
    Task ResumeModelAsync() => PostPackAsync("install", new Dictionary<string, object?> { ["id"] = "local-maiui-2b" });

    void OnModelRemoveClick()
    {
        if (modelRemoveBtn is null) return;
        if (!modelArmed || DateTime.UtcNow - modelArmedAt > TimeSpan.FromSeconds(5))
        {
            modelArmed = true;
            modelArmedAt = DateTime.UtcNow;
            modelRemoveBtn.Content = LocalAiStrings.T("LocalAi_RemoveConfirm");
            return;
        }
        modelArmed = false;
        modelRemoveBtn.Content = LocalAiStrings.T("LocalAi_Remove");
        _ = PostPackAsync("remove", new Dictionary<string, object?> { ["id"] = "local-maiui-2b", ["includeRuntime"] = false });
    }

    Task InstallRuntimeAsync() => PostPackAsync("install", new Dictionary<string, object?> { ["id"] = "runtime-llama" });
    Task CancelRuntimeAsync() => PostPackAsync("cancel", new Dictionary<string, object?> { ["id"] = "runtime-llama" });

    void OnRuntimeRemoveClick()
    {
        if (runtimeRemoveBtn is null) return;
        if (!runtimeArmed || DateTime.UtcNow - runtimeArmedAt > TimeSpan.FromSeconds(5))
        {
            runtimeArmed = true;
            runtimeArmedAt = DateTime.UtcNow;
            runtimeRemoveBtn.Content = LocalAiStrings.T("LocalAi_RemoveConfirm");
            return;
        }
        runtimeArmed = false;
        runtimeRemoveBtn.Content = LocalAiStrings.T("LocalAi_RuntimeRemove");
        _ = PostPackAsync("remove", new Dictionary<string, object?> { ["id"] = "runtime-llama", ["includeRuntime"] = true });
    }

    Task ReleaseAsync() => PostPackAsync("release", new());

    Task SaveSettingsAsync(Dictionary<string, object?> body) => RunActionAsync(async () =>
    {
        var (ok, error) = await client.PostLocalPackAsync("settings", body);
        if (!ok) throw new InvalidOperationException(error ?? LocalAiStrings.T("LocalAi_ActionFailed"));
    });

    // ---- Popup label mapping ----------------------------------------------

    static int ModeIndex(string? mode) => Array.IndexOf(ModeIds, mode ?? "dcc-hybrid");
    static int MirrorIndex(string? mode) => Array.IndexOf(MirrorIds, mode ?? "auto");
    static int IdleIndex(int minutes) => minutes switch { 5 => 1, 30 => 2, 0 => 3, _ => 0 };

    static string ModeLabel(int i) => LocalAiStrings.T(i switch
    {
        1 => "LocalAi_ModeCloudPerceive",
        2 => "LocalAi_ModeLocalOnly",
        _ => "LocalAi_ModeHybrid",
    });

    static string MirrorLabel(int i) => LocalAiStrings.T(i switch
    {
        1 => "LocalAi_MirrorChina",
        2 => "LocalAi_MirrorOfficial",
        _ => "LocalAi_MirrorAuto",
    });

    static string IdleLabel(int i) => LocalAiStrings.T(i switch
    {
        1 => "LocalAi_Idle5",
        2 => "LocalAi_Idle30",
        3 => "LocalAi_IdleNever",
        _ => "LocalAi_Idle10",
    });
}
