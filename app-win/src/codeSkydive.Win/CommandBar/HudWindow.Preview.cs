namespace codeSkydive.CommandBar;

/// <summary>
/// Preview-only surfaces split off from <see cref="HudWindow"/> to keep the main partial under the line limit:
/// companion glyph previews and the scripted state switchers used by CLI screenshots and the BarHarness project.
/// </summary>
public sealed partial class HudWindow
{
    /// <summary>Shows the companion glyph preview used by <c>--show companion</c> and the BarHarness.</summary>
    public void PreviewCompanions() => companion.Preview();

    /// <summary>Preview states used by CLI screenshots and the BarHarness project (also <c>quick-*</c> and <c>approval</c>).</summary>
    public void ApplyPreviewState(string state)
    {
        switch (state)
        {
            case "quick" or "quick-model" or "menu":
                Model.ApplyPreview("idle", board);
                view.SetAgentMenuOpen(true);
                break;
            case "quick-voice":
                Model.ApplyPreview("idle", board);
                view.SetVoiceMenuOpen(true);
                break;
            case "quick-permission":
                Model.ApplyPreview("idle", board);
                view.SetPermissionMenuOpen(true);
                break;
            case "approval":
                Model.ApplyPreview("idle", board);
                Model.PreviewApproval(new AgentPermissionPreview("preview-approval-1", "PowerShell", "send_keys",
                    "在终端中执行一条命令并回车", "Send keys to Windows PowerShell", "high",
                    "该操作会在目标终端中运行脚本，执行后可能修改文件。", null, null,
                    DateTimeOffset.UtcNow.AddSeconds(42).ToUnixTimeMilliseconds(), "ask-risky"));
                break;
            default:
                view.SetQuickOpen(false);
                Model.ApplyPreview(state, board);
                break;
        }
        view.Refresh();
        if (visible) PositionAndResize();
    }
}
