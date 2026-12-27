using codeSkydive.Win.Shell;
namespace codeSkydive.CommandBar;

/// <summary>SSE event handling and display-label formatting for <see cref="HudModel"/>.</summary>
public sealed partial class HudModel
{
    public event Action<AgentEvent.Annotation>? AnnotationReceived;
    public bool LastStepApproach { get; private set; }
    public string? LastStepApp { get; private set; }
    public string? LastStepAction { get; private set; }
    public long? LastStepWindow { get; private set; }
    public ScreenRect? LastStepWindowFrame { get; private set; }
    public ScreenPoint? LastStepTo { get; private set; }
    public int? LastStepCount { get; private set; }
    public int? LastStepHoldMs { get; private set; }
    public string? LastStepCursorId { get; private set; }

    /// <summary>Tell the running agent's cursor gate that this HUD has reached the target (or cannot animate).</summary>
    public Task AckCursorAsync(string id) => client.CursorReadyAsync(id);

    async Task FollowEventsAsync(CancellationToken ct)
    {
        await foreach (var ev in client.EventsAsync(ct))
            dispatcher.TryEnqueue(() => HandleEvent(ev));
    }

    void HandleEvent(AgentEvent ev)
    {
        if (ev is AgentEvent.Annotation an) { AnnotationReceived?.Invoke(an); return; }
        // A ring the planner drew (mark_screen) shows whoever's run it is: this bar's, a decider's or an MCP agent's.
        if (ev is AgentEvent.Mark mk) { pointMarks.Circle((int)Math.Round(mk.At.X), (int)Math.Round(mk.At.Y), mk.Label, mk.Seconds, mk.Strokes); return; }
        if (Phase == HudPhase.Running && IsMine(ev.RunId)) NoteRunEvent();
        if (ev is AgentEvent.Step step)
        {
            var line = DescribeStep(step.Action, step.App, step.Label);
            var name = DisplayAgent(step.Agent);
            var key = step.AgentId ?? name;
            if (step.Approach)
            {
                LastStepApproach = true;
                LastStepApp = step.App;
                LastStepAction = step.Action;
                LastStepWindow = step.Window;
                LastStepWindowFrame = step.WindowFrame;
                LastStepTo = step.To;
                LastStepCount = step.Count;
                LastStepHoldMs = step.HoldMs;
                LastStepCursorId = step.CursorId;
                StepReceived?.Invoke(key, name, step.Point, line);
                return;
            }
            if (step.RunId is not null && Phase != HudPhase.Running && step.RunId != runId && step.RunId != LastRunId && !endedRuns.Contains(step.RunId))
            {
                foreignRuns.Add(step.RunId);
                if (foreignRuns.Count > 200) foreignRuns.Clear();
            }
            else if (step.RunId is not null && IsMine(step.RunId) && Phase == HudPhase.Running)
            {
                activeAgentId = key;
                Activity = line;
                // Local fast-open/web runs only add this click step so the virtual cursor can ripple on the
                // opened window; keep their expanded transcript to the final answer instead of "Click …" noise.
                if (!(step.AgentId ?? "").StartsWith("local-", StringComparison.Ordinal)) Note(line);
                Notify();
            }
            LastStepApproach = step.Approach;
            LastStepApp = step.App;
            LastStepAction = step.Action;
            LastStepWindow = step.Window;
            LastStepWindowFrame = step.WindowFrame;
            LastStepTo = step.To;
            LastStepCount = step.Count;
            LastStepHoldMs = step.HoldMs;
            LastStepCursorId = step.CursorId;
            StepReceived?.Invoke(key, name, step.Point, line);
            return;
        }

        if (Phase != HudPhase.Running && ev.RunId is not null && ev.RunId != runId && ev.RunId != LastRunId && !endedRuns.Contains(ev.RunId))
        {
            foreignRuns.Add(ev.RunId);
            return;
        }

        switch (ev)
        {
            case AgentEvent.Status st when IsMine(st.RunId) && Phase == HudPhase.Running:
                if (st.State is "stopped" or "error" or "done") { Finish(st.RunId, st.State == "done", st.Message ?? st.State); return; }
                if (st.Message == "steered" && Activity.StartsWith(Loc.Format("Bar_Steering", ""), StringComparison.Ordinal)) return;
                var state = Loc.Word(st.State.Length == 0 ? st.State : char.ToUpperInvariant(st.State[0]) + st.State[1..]);
                Activity = string.IsNullOrEmpty(st.Message) ? state : $"{state} · {st.Message}";
                // Bare lifecycle words ("规划中", "思考中", "执行中") stay in the capsule only: the expanded output
                // keeps steps, status details and answers instead of piling up duplicate planning rows.
                if (!string.IsNullOrEmpty(st.Message) || st.State is not ("planning" or "thinking" or "acting")) Note(Activity);
                Notify();
                break;
            case AgentEvent.Text tx when IsMine(tx.RunId) && Phase == HudPhase.Running:
                var combined = Activity + tx.Delta;
                Activity = combined.Length > 120 ? combined[^120..] : combined;
                if (streaming && transcript.Count > 0) transcript[^1] += tx.Delta;
                else { transcript.Add(tx.Delta); streaming = true; }
                Notify();
                break;
            case AgentEvent.Final fin when IsMine(fin.RunId):
                OffersSignIn = fin.Code is "no_model" or "no_plan" or "free_used"; // all fixed under Settings > Account
                OffersSetup = fin.Code is "not_ready" or "permission"; // fixed in Onboarding Setup
                OffersBrowser = fin.Code is { } c && c.StartsWith("browser_off:", StringComparison.Ordinal) ? c["browser_off:".Length..] : null;
                if (fin.Code is "ELEVATED_TARGET" or "elevated_required" ||
                    (fin.Code is { } code && code.Contains("elevated", StringComparison.OrdinalIgnoreCase)) ||
                    fin.Result?.Contains("permission: elevated", StringComparison.OrdinalIgnoreCase) == true)
                    MarkElevatedBlocked();
                Finish(fin.RunId, fin.Ok, fin.Result);
                break;
            case AgentEvent.Voice v:
                OnVoice(v);
                break;
        }
    }

    // Once the run id is bound, an unkeyed event can only be a stale leftover: never let it settle the current run.
    bool IsMine(string? run) => run is not null
        ? (runId is not null ? run == runId : !endedRuns.Contains(run) && !foreignRuns.Contains(run) && run != LastRunId)
        : runId is null;

    void Finish(string? run, bool ok, string result)
    {
        if (Phase != HudPhase.Running) return;
        MarkEnded(runId ?? run);
        Phase = ok ? HudPhase.Finished : HudPhase.Failed;
        Activity = string.IsNullOrEmpty(result) ? (ok ? Loc.T("Bar_Done") : Loc.T("Bar_Failed")) : result;
        Note(Activity);
        Recall.Record(Activity, ok);
        // Voice mode keeps its microphone open: Windows AEC removes the reply from what it hears, so the user can
        // interrupt or continue at once. A one-shot hold-to-talk take still closes before any spoken reply.
        if (!voiceContinuous && IsListening) StopListeningSession();
        if (voiceContinuous && IsListening) ListeningStatus = Loc.T("Voice_Listening");
        RunEnded?.Invoke(activeAgentId);
        activeAgentId = null;
        Notify();
        if (pendingSteers.Count > 0)
        {
            var rest = string.Join("\n", pendingSteers);
            pendingSteers.Clear();
            Submit(rest);
        }
    }

    public static string DisplayAgent(string? raw)
    {
        var s = (raw ?? "").Trim();
        if (s.Length == 0 || s == "unknown") return "MCP Agent";
        var baseName = s.Split('/')[0].ToLowerInvariant();
        return baseName switch
        {
            "claude-code" or "claude" => "Claude Code",
            "codex" or "codex-cli" => "Codex",
            "grok" or "grok-cli" => "Grok",
            "antigravity" or "agy" => "Antigravity",
            "opencode" => "OpenCode",
            _ => s,
        };
    }

    public static string DescribeStep(string? action, string? app, string? label)
    {
        var verb = Loc.Word(string.IsNullOrWhiteSpace(action) ? "Step" : TitleCase(action.Replace('_', ' ')));
        var shown = string.IsNullOrWhiteSpace(label) || label.StartsWith("element ", StringComparison.Ordinal) ? null : label;
        return (shown, app) switch
        {
            (null, null) => verb,
            (null, not null) => Loc.Format("Step_VerbInApp", verb, app),
            (not null, null) when action == "type" => Loc.Format("Step_Typing", shown),
            (not null, not null) when action == "type" => Loc.Format("Step_TypingInApp", shown, app),
            (not null, null) => Loc.Format("Step_VerbLabel", verb, shown),
            (not null, not null) => Loc.Format("Step_VerbLabelInApp", verb, shown, app),
        };
    }

    /// <summary>"double_click" -> "Double Click", the form the runtime word table is keyed by (as on macOS).</summary>
    static string TitleCase(string s) =>
        string.Join(' ', s.Split(' ', StringSplitOptions.RemoveEmptyEntries).Select(w => char.ToUpperInvariant(w[0]) + w[1..].ToLowerInvariant()));
}
