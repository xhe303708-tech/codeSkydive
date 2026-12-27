using Microsoft.UI.Dispatching;
using codeSkydive.Win.Shell;

namespace codeSkydive.CommandBar;

/// <summary>
/// Permission-policy state for the command bar: the three-tier mode, pending approvals, and the elevated-target
/// banner. Polling runs once a second only while a run is active, a pending card is showing, or the menu is open;
/// the SSE event stream is a bonus path, the poll is the required fallback (plan §6.6).
/// </summary>
public sealed partial class HudModel
{
    DispatcherQueueTimer? permTimer;
    List<AgentPermissionPreview> pending = [];

    /// <summary>Current operation confirmation policy (file-backed; <c>ask-risky</c> default).</summary>
    public string PermissionMode { get; private set; } = ExecutionPolicy.ReadMode();
    public bool AdminControlEnabled { get; private set; }
    public IReadOnlyList<AgentPermissionPreview> Pending => pending;
    /// <summary>A run hit an elevated target the medium-integrity helper cannot touch; the banner shows.</summary>
    public bool ElevatedBlocked { get; private set; }

    public event Action? PermissionChanged;
    public event Action? PendingChanged;
    public event Action? ElevatedChanged;

    /// <summary>Set by the view while the permission dropdown is open, so polling keeps running.</summary>
    public bool PermissionMenuOpen { get; set; }

    void StartPermissionPolling()
    {
        permTimer = dispatcher.CreateTimer();
        permTimer.Interval = TimeSpan.FromSeconds(1);
        permTimer.Tick += async (_, _) => await RefreshPendingAsync();
        permTimer.Start();
    }

    /// <summary>Optimistic local update + atomic file write, then best-effort sync to the broker (never throws).</summary>
    public void SetPermissionMode(string mode)
    {
        var clean = ExecutionPolicy.Normalize(mode);
        PermissionMode = clean;
        ExecutionPolicy.WriteMode(clean);
        PermissionChanged?.Invoke();
        _ = client.SetPermissionModeAsync(clean);
    }

    /// <summary>Re-reads policy mode, admin flag and open approvals from the service; falls back to local file.</summary>
    public async Task RefreshPermissionStateAsync()
    {
        AgentPermissionState? state;
        try { state = await client.GetPermissionStateAsync(cts.Token); }
        catch { state = null; }
        dispatcher.TryEnqueue(() =>
        {
            if (state is null)
            {
                PermissionMode = ExecutionPolicy.ReadMode();
                PermissionChanged?.Invoke();
                return;
            }
            PermissionMode = ExecutionPolicy.Normalize(state.Mode);
            AdminControlEnabled = state.Admin;
            ApplyPending(state.Pending);
            PermissionChanged?.Invoke();
        });
    }

    internal bool SuppressPendingPolling;

    /// <summary>Preview-only approval card injection (UI harness screenshots); never used by the live loop.</summary>
    public void PreviewApproval(AgentPermissionPreview item)
    {
        SuppressPendingPolling = true;
        ApplyPending([item]);
    }

    async Task RefreshPendingAsync()
    {
        if (SuppressPendingPolling) return;
        if (!IsBusy && pending.Count == 0 && !PermissionMenuOpen) return;
        List<AgentPermissionPreview> list;
        try { list = await client.GetPendingPermissionsAsync(cts.Token); }
        catch { return; }
        dispatcher.TryEnqueue(() => ApplyPending(list));
    }

    void ApplyPending(List<AgentPermissionPreview> list)
    {
        var priorIds = pending.Select(p => p.ApprovalId).ToHashSet(StringComparer.Ordinal);
        var freshIds = list.Select(p => p.ApprovalId).ToHashSet(StringComparer.Ordinal);
        pending = list;
        var changed = priorIds.Count != freshIds.Count || freshIds.Except(priorIds).Any();
        if (changed) PendingChanged?.Invoke();
        foreach (var item in list)
            if (!priorIds.Contains(item.ApprovalId))
                SpeakApprovalPrompt(item.ApprovalId, item.Label ?? item.Description ?? item.App);
    }

    /// <summary>Decides an open approval: removes the local card, calls the broker, refreshes.</summary>
    public async Task DecidePermissionAsync(AgentPermissionPreview preview, bool allow, string scope = "once")
    {
        pending.Remove(preview);
        PendingChanged?.Invoke();
        await client.DecidePermissionAsync(preview.ApprovalId, allow, scope, cts.Token);
        await RefreshPendingAsync();
    }

    /// <summary>Flags the elevated-target banner when a run error carries an elevated/elevated-target signal.</summary>
    public void MarkElevatedBlocked()
    {
        if (ElevatedBlocked) return;
        ElevatedBlocked = true;
        ElevatedChanged?.Invoke();
    }

    /// <summary>Marks the elevated helper enabled after a successful UAC approval from the HUD banner.</summary>
    public void MarkAdminEnabled() => AdminControlEnabled = true;

    /// <summary>Run start / reset: hide the elevated banner and drop stale approvals.</summary>
    void ResetPermissionState()
    {
        ElevatedBlocked = false;
        if (pending.Count > 0) { pending = []; PendingChanged?.Invoke(); }
        ElevatedChanged?.Invoke();
    }
}
