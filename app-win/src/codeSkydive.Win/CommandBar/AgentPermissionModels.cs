namespace codeSkydive.CommandBar;

/// <summary>One pending approval surfaced by <c>GET /agent/permission/pending</c> (src/agent/permission-broker.js).</summary>
public sealed record AgentPermissionPreview(
    string ApprovalId,
    string? App,
    string? Action,
    string? Label,
    string? Description,
    string? Risk,
    string? Reason,
    double? ScreenX,
    double? ScreenY,
    long? ExpiresAt,
    string? Mode)
{
    /// <summary>Seconds left before the local countdown expires; null when the broker gives no deadline.</summary>
    public int? SecondsLeft => ExpiresAt is { } t ? Math.Max(0, (int)TimeSpan.FromMilliseconds(t - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()).TotalSeconds) : null;
}

/// <summary>Current permission policy plus the admin-control flag, as reported by <c>GET /agent/permission</c>.</summary>
public sealed record AgentPermissionState(string Mode, bool Admin, List<AgentPermissionPreview> Pending);
