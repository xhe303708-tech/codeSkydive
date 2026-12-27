using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;

namespace codeSkydive.Companion;

/// <summary>
/// Hosts the vendored DSH CUA animator. Unlike the older cursor companion, this process draws the complete
/// computer-use feedback UI: the travelling virtual pointer, press and ripple, drag tether, target-window
/// cobalt border and hint pill. Commands are JSON lines; replies/events are drained continuously.
/// </summary>
internal sealed class DshCuaAnimatorClient : IDisposable
{
    const string FolderName = "cua-animator";
    const string ExecutableName = "codeskydive-cua-animator.exe";
    const int PointerTimeoutMs = 10_000;

    readonly object gate = new();
    readonly HashSet<string> owners = new(StringComparer.Ordinal);
    readonly Dictionary<string, int> generations = new(StringComparer.Ordinal);
    readonly Dictionary<long, Action> replies = new();
    readonly CancellationTokenSource lifetime = new();
    Process? process;
    StreamWriter? input;
    long sequence;
    volatile bool active;
    volatile bool disposed;

    public bool Active => active && !disposed;

    public static string ExecutablePath => Path.Combine(AppContext.BaseDirectory, FolderName, ExecutableName);

    /// <summary>Starts the overlay process and sends the first DSH "configure" instruction.</summary>
    public bool TryStart(bool reducedMotion, string hint, string shortHint)
    {
        lock (gate)
        {
            if (disposed) return false;
            if (active && process is { HasExited: false }) return true;
            CleanupLocked();
            if (!File.Exists(ExecutablePath)) return false;
            try
            {
                var startInfo = new ProcessStartInfo
                {
                    FileName = ExecutablePath,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WorkingDirectory = Path.GetDirectoryName(ExecutablePath)!,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                };
                var child = new Process { StartInfo = startInfo, EnableRaisingEvents = true };
                child.Exited += (_, _) =>
                {
                    Action[] left;
                    lock (gate)
                    {
                        if (ReferenceEquals(process, child)) active = false;
                        left = replies.Values.ToArray();
                        replies.Clear();
                    }
                    foreach (var callback in left) { try { callback(); } catch { } }
                };
                child.OutputDataReceived += (_, e) => { if (!string.IsNullOrEmpty(e.Data)) Answered(e.Data); };
                child.ErrorDataReceived += (_, _) => { };
                if (!child.Start()) { child.Dispose(); return false; }
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
                process = child;
                input = new StreamWriter(child.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
                active = true;
                if (!WriteLocked(writer =>
                    {
                        writer.WriteString("method", "configure");
                        writer.WriteBoolean("reducedMotion", reducedMotion);
                        writer.WriteString("defaultHint", hint);
                        writer.WriteString("defaultShortHint", shortHint);
                    }))
                {
                    CleanupLocked();
                    return false;
                }
                return true;
            }
            catch
            {
                CleanupLocked();
                return false;
            }
        }
    }

    /// <summary>
    /// Plays one CUA pointer gesture (<c>click</c>, <c>move</c> or <c>drag</c>) on <paramref name="window"/>.
    /// The animator receives window-relative physical pixels. The input is reported ready as soon as the
    /// instruction is written (motion is feedback only); its reply at the dispatch point sends the settle
    /// that starts the DSH hold/fade lifecycle and lights the cobalt border with the hint pill.
    /// </summary>
    public bool PlayAndSettle(string owner, string window, double x, double y, string gesture,
        int count = 1, double? toX = null, double? toY = null, int durationMs = 0, int holdMs = 0, Action? onReady = null)
    {
        if (string.IsNullOrEmpty(owner) || string.IsNullOrEmpty(window) || !double.IsFinite(x) || !double.IsFinite(y)) return false;
        Touch(owner);
        var ok = WriteLocked(writer =>
        {
            writer.WriteString("method", "point");
            writer.WriteString("owner", owner);
            writer.WriteString("window", window);
            writer.WriteNumber("timeoutMs", PointerTimeoutMs);
            writer.WritePropertyName("pointer");
            writer.WriteStartObject();
            writer.WriteNumber("x", Math.Round(x, 2));
            writer.WriteNumber("y", Math.Round(y, 2));
            writer.WritePropertyName("gesture");
            writer.WriteStartObject();
            writer.WriteString("kind", gesture);
            if (gesture == "click")
            {
                writer.WriteNumber("count", Math.Max(1, count));
                writer.WriteNumber("holdMs", Math.Max(0, holdMs));
            }
            else if (gesture == "drag" && toX is { } dx && toY is { } dy)
            {
                writer.WriteNumber("toX", Math.Round(dx, 2));
                writer.WriteNumber("toY", Math.Round(dy, 2));
                writer.WriteNumber("durationMs", Math.Max(0, durationMs));
            }
            writer.WriteEndObject();
            writer.WriteEndObject();
        }, () => Settle(owner, window));
        if (!ok) { lock (gate) owners.Remove(owner); return false; }
        // Feedback never holds the input: report ready as soon as the point is written; the animator
        // answers at the gesture's dispatch point and only then settles (30 s pointer, 60 s border).
        try { onReady?.Invoke(); } catch { }
        return true;
    }

    public bool Settle(string owner, string window)
    {
        if (string.IsNullOrEmpty(owner) || string.IsNullOrEmpty(window)) return false;
        Touch(owner);
        return WriteLocked(writer =>
        {
            writer.WriteString("method", "settle");
            writer.WriteString("owner", owner);
            writer.WriteString("window", window);
        });
    }

    public bool Clear(string owner)
    {
        if (string.IsNullOrEmpty(owner)) return false;
        lock (gate) owners.Remove(owner);
        return WriteLocked(writer =>
        {
            writer.WriteString("method", "clear");
            writer.WriteString("owner", owner);
        });
    }

    public void ClearAll()
    {
        string[] current;
        lock (gate) current = owners.ToArray();
        foreach (var owner in current) Clear(owner);
    }

    /// <summary>Schedules an owner's border/pointer fade after the same idle delay the HUD uses.</summary>
    public void Dismiss(string owner, double afterSeconds)
    {
        if (string.IsNullOrEmpty(owner)) return;
        var seconds = double.IsFinite(afterSeconds) ? Math.Clamp(afterSeconds, 0.0, 86_400.0) : 2.0;
        if (seconds <= 0) { Clear(owner); return; }
        int generation;
        lock (gate) generation = generations.GetValueOrDefault(owner);
        var token = lifetime.Token;
        _ = Task.Delay(TimeSpan.FromSeconds(seconds), token).ContinueWith(task =>
        {
            if (task.IsCanceled) return;
            lock (gate)
            {
                if (disposed || generations.GetValueOrDefault(owner) != generation) return;
            }
            Clear(owner);
        }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
    }

    void Touch(string owner)
    {
        lock (gate)
        {
            generations[owner] = generations.GetValueOrDefault(owner) + 1;
            owners.Add(owner);
        }
    }

    bool WriteLocked(Action<Utf8JsonWriter> writeFields)
    {
        return WriteLocked(writeFields, null);
    }

    bool WriteLocked(Action<Utf8JsonWriter> writeFields, Action? onReply)
    {
        lock (gate)
        {
            if (disposed || !active || input is null || process is null) return false;
            long commandId = 0;
            try
            {
                if (process.HasExited) { active = false; return false; }
                using var buffer = new MemoryStream();
                using (var writer = new Utf8JsonWriter(buffer))
                {
                    writer.WriteStartObject();
                    commandId = ++sequence;
                    if (onReply is not null) replies[commandId] = onReply;
                    writer.WriteNumber("id", commandId);
                    writeFields(writer);
                    writer.WriteEndObject();
                }
                input.WriteLine(Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length));
                return true;
            }
            catch
            {
                if (commandId != 0) replies.Remove(commandId);
                active = false;
                return false;
            }
        }
    }

    void Answered(string line)
    {
        long id;
        try
        {
            using var doc = JsonDocument.Parse(line);
            if (doc.RootElement.ValueKind != JsonValueKind.Object
                || !doc.RootElement.TryGetProperty("id", out var value)
                || !value.TryGetInt64(out id)) return;
        }
        catch { return; }
        Action? callback;
        lock (gate) { if (!replies.Remove(id, out callback)) return; }
        try { callback?.Invoke(); } catch { }
    }

    void CleanupLocked()
    {
        active = false;
        owners.Clear();
        generations.Clear();
        replies.Clear();
        var oldInput = input;
        input = null;
        try { oldInput?.Dispose(); } catch { }
        var old = process;
        process = null;
        if (old is null) return;
        try { if (!old.HasExited) old.Kill(); } catch { }
        try { old.Dispose(); } catch { }
    }

    public void Dispose()
    {
        Process? child;
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            active = false;
            lifetime.Cancel();
            var stream = input;
            input = null;
            child = process;
            process = null;
            owners.Clear();
            generations.Clear();
            replies.Clear();
            try { stream?.Dispose(); } catch { }
        }
        if (child is null) return;
        try
        {
            if (!child.HasExited && !child.WaitForExit(500)) child.Kill();
            if (!child.HasExited) child.WaitForExit(100);
        }
        catch { }
        try { child.Dispose(); } catch { }
    }
}
