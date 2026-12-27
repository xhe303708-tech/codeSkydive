using Microsoft.UI.Xaml;
using codeSkydive.Win.Shell;

namespace codeSkydive.Win.Settings;

/// <summary>
/// Test buttons of the in-app relay editor page (<see cref="RelayDialog"/>): a text ping that reports protocol and
/// latency, and a real-image grounding test on a drawn red square that tells text-only, wrong-format and
/// working vision models apart. Neither saves anything.
/// </summary>
internal sealed partial class RelayDialog
{
    async Task TestConnectionAsync()
    {
        if (isBusy || urlBox.Text.Trim().Length == 0) return;
        CommitManualBox();
        SetBusy(true);
        resultPanel.Children.Clear();
        var r = await RelayClient.Test(service, Body(false));
        SetBusy(false);
        if (r is null) { ShowError(Loc.T("Relay_NoAnswer")); return; }
        ShowTest(r);
        if (r.Ok == true)
        {
            ApplyDetectedFormat(r.Format, r.Auth);
            RefreshCatalog();
        }
    }

    void ShowTest(RelayTest t)
    {
        var lines = new List<string>();
        if (t.Ok == true)
        {
            lines.Add(Loc.Format("Relay_TestOkLine", FormatFullLabel(t.Format), t.Ms ?? 0, DefaultModel()));
            if (t.Models is { Count: > 0 } found && !catalog.Contains(DefaultModel()))
                lines.Add(Loc.Format("Relay_ModelsFoundHint", found.Count));
        }
        else lines.Add($"{Loc.T("Relay_TestFailed")} ({t.Status}): {t.Error}");
        if (!string.IsNullOrWhiteSpace(t.Hint)) lines.Add(t.Hint!);
        AppendResult(string.Join("\n", lines), t.Ok == true ? SettingsChrome.StatusGreen : SettingsChrome.StatusRed);
    }

    async Task VisionTestAsync()
    {
        if (isBusy || urlBox.Text.Trim().Length == 0) return;
        CommitManualBox();
        var testModel = visionModel.Length > 0 ? visionModel : DefaultModel();
        if (testModel.Length == 0) { ShowError(Loc.T("Relay_NeedModel")); return; }
        SetBusy(true);
        resultPanel.Children.Clear();
        var b = Body(false);
        b["model"] = testModel;
        var r = await RelayClient.VisionTest(service, b);
        SetBusy(false);
        if (r is null) { ShowError(Loc.T("Relay_NoAnswer")); return; }
        if (r.Ok == true) ApplyDetectedFormat(r.Format, null);

        string text;
        Windows.UI.Color color;
        if (r.Ok == true && r.Vision == true)
        {
            var pt = r.Point is { Count: >= 2 } p ? $"({p[0]}, {p[1]})" : "";
            text = Loc.Format("Relay_VisionOk", testModel, pt, r.Distance ?? 0, r.Ms ?? 0);
            color = SettingsChrome.StatusGreen;
        }
        else if (r.Ok == true)
        {
            var pt = r.Point is { Count: >= 2 } p ? $"({p[0]}, {p[1]})" : "—";
            text = Loc.Format("Relay_VisionOffTarget", testModel, pt, r.Distance ?? 0, convention);
            color = SettingsChrome.StatusAmber;
        }
        else
        {
            text = $"{Loc.T("Relay_VisionFailed")}: {r.Error}\n{Loc.T("Relay_VisionFailAdvice")}";
            if (!string.IsNullOrWhiteSpace(r.Reply)) text += $"\n{Loc.T("Relay_ReplyLabel")} {r.Reply}";
            color = SettingsChrome.StatusRed;
        }
        if (!string.IsNullOrWhiteSpace(r.Hint)) text += $"\n{r.Hint}";
        AppendResult(text, color);
        RefreshCatalog(refreshRolesOnly: true);
    }
}
