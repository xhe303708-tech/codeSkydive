namespace codeSkydive.CommandBar;

/// <summary>Wiring helpers split out of the HudWindow constructor to keep the main partial under the line limit.</summary>
public sealed partial class HudWindow
{
    /// <summary>Subscribes to the model's step / run lifecycle events that move companions and follow floats.</summary>
    void WireModelEvents()
    {
        // Warm the feedback process when listening or a run starts: the first click then finds the
        // animator ready instead of paying ~200 ms of startup inside its gesture.
        var wasListening = Model.IsListening;
        Model.StateChanged += () =>
        {
            var listening = Model.IsListening;
            if (listening && !wasListening) companion.Prewarm();
            wasListening = listening;
        };
        Model.StepReceived += (id, agent, pt, line) =>
        {
            var approach = Model.LastStepApproach;
            var app = Model.LastStepApp;
            var action = Model.LastStepAction;
            var window = Model.LastStepWindow;
            var frame = Model.LastStepWindowFrame;
            var to = Model.LastStepTo;
            var count = Model.LastStepCount;
            var holdMs = Model.LastStepHoldMs;
            var cursorId = Model.LastStepCursorId;
            companion.Follow(id, agent, pt, line, idleTimeoutSec: Model.IsBusy ? 10.0 : 5.0, approach: approach,
                action: action, window: window, frame: frame, to: to, count: count, holdMs: holdMs,
                onReady: cursorId is null ? null : () => _ = Model.AckCursorAsync(cursorId), app: app);
            if (global::codeSkydive.Win.Shell.ShellApp.GameFocusRaw || global::codeSkydive.Win.Shell.ShellApp.GameFocusActive || global::codeSkydive.Win.Shell.ShellApp.QuietMode) return; // never pop/dodge HUD while gaming
            // Any agent's step, the bar's own or another client's: the result card must not cover where it acts.
            // Dodge on the approach hint too: the native click follows shortly, and a card that moves only after the
            // step event arrives makes the helper wait/refuse the click.
            if (pt is { } at) outputFloat.Dodge(at);
            if (approach) return; // pre-glide only moves the cursor, never writes board rows or follows the tip
            if (Model.Phase == HudPhase.Running && !id.StartsWith("mcp:", StringComparison.Ordinal))
            {
                board.Remove(id);
                if (pt is { } p) outputFloat.Follow(p);
            }
            else board.Step(id, agent, line);
        };
        Model.RunStarted += () =>
        {
            companion.Prewarm();
            if (!Model.IsListening && !Model.IsVoiceMode)
            {
                collapsedForRun = true;
                HideForRun();
                runBadge.Sync(running: true);
            }
        };
        Model.RunEnded += id =>
        {
            // Match DSH's visible trail: the last pointer stays long enough to be seen after the task.
            if (id is not null) companion.Dismiss(id, 30.0);
            // A finished task must leave the bar available for the next instruction: the user continues the
            // conversation right after "open the browser". Show it without taking focus from the opened app.
            if (collapsedForRun && !visible && Model.Phase is HudPhase.Finished or HudPhase.Failed)
            {
                collapsedForRun = false;
                Show(takeKey: false);
            }
        };
        Model.AnnotationReceived += ev => guideOverlay.ApplyEvent(ev);
    }

    /// <summary>Applies a <c>-hudScale</c> command-line override (clamped to the locked 1.0…1.6 range).</summary>
    void ApplyCliScale()
    {
        var cli = Environment.GetCommandLineArgs();
        for (var i = 0; i < cli.Length - 1; i++)
            if (cli[i].Equals("-hudScale", StringComparison.OrdinalIgnoreCase) && double.TryParse(cli[i + 1], out var s))
            {
                scale = HudScale.Clamp(s);
                scaleTransform.ScaleX = scaleTransform.ScaleY = scale;
                runBadge.SetScale(scale);
                outputFloat.SetScale(scale);
                hasCliScale = true;
            }
    }
}
