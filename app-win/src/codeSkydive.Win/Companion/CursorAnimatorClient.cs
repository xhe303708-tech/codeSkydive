using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;

namespace codeSkydive.Companion;

/// <summary>
/// Owns the separate <c>codeskydive-native.exe --animator</c> child process and writes
/// JSON-lines cursor commands to its stdin. Commands are serialised under one lock; the
/// child draws every cursor on its own UI thread, so the app never blocks on animation.
/// </summary>
internal sealed class CursorAnimatorClient : IDisposable
{
    const string HelperName = "codeskydive-native.exe";

    readonly object gate = new();
    Process? process;
    StreamWriter? input;
    volatile bool active;
    volatile bool disposed;

    /// <summary>True while the child process is running and accepting commands.</summary>
    public bool Active => active && !disposed;

    /// <summary>The helper lives next to the app executable in both repo and installed layouts.</summary>
    public static string HelperPath => Path.Combine(AppContext.BaseDirectory, HelperName);

    /// <summary>Starts the animator lazily. Returns false when the helper is missing or fails to launch.</summary>
    public bool TryStart()
    {
        lock (gate)
        {
            if (disposed) return false;
            if (active && process is { HasExited: false }) return true;
            CleanupLocked();
            var exe = HelperPath;
            if (!File.Exists(exe)) return false;
            try
            {
                var startInfo = new ProcessStartInfo
                {
                    FileName = exe,
                    Arguments = "--animator",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardError = true,
                    WorkingDirectory = AppContext.BaseDirectory,
                };
                var child = new Process { StartInfo = startInfo, EnableRaisingEvents = true };
                child.Exited += (_, _) =>
                {
                    if (ReferenceEquals(process, child)) active = false;
                };
                child.ErrorDataReceived += (_, _) => { /* drain stderr so the child can never block on logging */ };
                if (!child.Start())
                {
                    child.Dispose();
                    return false;
                }
                child.BeginErrorReadLine();
                process = child;
                input = new StreamWriter(child.StandardInput.BaseStream, new UTF8Encoding(false))
                {
                    AutoFlush = true,
                    NewLine = "\n",
                };
                active = true;
                if (child.HasExited) active = false;
                return active;
            }
            catch
            {
                CleanupLocked();
                return false;
            }
        }
    }

    /// <summary>Forwards a cursor follow/glide command. Returns false if the animator is unavailable.</summary>
    public bool Follow(
        string id, string agent, double x, double y, string? caption, bool approach, string? speed, bool dark)
    {
        if (string.IsNullOrEmpty(id) || !double.IsFinite(x) || !double.IsFinite(y)) return false;
        var normalizedSpeed = speed is "deliberate" or "fast" ? speed : "balanced";
        return Send(writer =>
        {
            writer.WriteString("cmd", "follow");
            writer.WriteString("id", id);
            writer.WriteString("agent", agent ?? "");
            if (caption is null) writer.WriteNull("caption");
            else writer.WriteString("caption", caption);
            writer.WriteNumber("x", Math.Round(x, 2));
            writer.WriteNumber("y", Math.Round(y, 2));
            writer.WriteBoolean("approach", approach);
            writer.WriteString("speed", normalizedSpeed);
            writer.WriteBoolean("dark", dark);
        });
    }

    /// <summary>Overrides the cursor's idle deadline (used for the 3.5 s default and 30 s preview).</summary>
    public bool Dismiss(string id, double afterSeconds)
    {
        if (string.IsNullOrEmpty(id)) return false;
        var after = double.IsFinite(afterSeconds) ? Math.Clamp(afterSeconds, 0.0, 86_400.0) : 2.0;
        return Send(writer =>
        {
            writer.WriteString("cmd", "dismiss");
            writer.WriteString("id", id);
            writer.WriteNumber("afterSeconds", Math.Round(after, 3));
        });
    }

    /// <summary>Removes every animator cursor immediately (used for quiet mode, game focus and preview resets).</summary>
    public bool Clear() => Send(writer => writer.WriteString("cmd", "clear"));

    bool Send(Action<Utf8JsonWriter> writeFields)
    {
        lock (gate)
        {
            if (disposed || !active || input is null || process is null) return false;
            try
            {
                if (process.HasExited)
                {
                    active = false;
                    return false;
                }
                using var buffer = new MemoryStream();
                using (var writer = new Utf8JsonWriter(buffer))
                {
                    writer.WriteStartObject();
                    writeFields(writer);
                    writer.WriteEndObject();
                }
                input.WriteLine(Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length));
                return true;
            }
            catch
            {
                active = false;
                return false;
            }
        }
    }

    /// <summary>Disposes stale process state without waiting; caller holds <see cref="gate"/>.</summary>
    void CleanupLocked()
    {
        active = false;
        var oldInput = input;
        input = null;
        try { oldInput?.Dispose(); } catch { }
        var old = process;
        process = null;
        if (old is null) return;
        try
        {
            if (!old.HasExited) old.Kill();
        }
        catch { }
        try { old.Dispose(); } catch { }
    }

    /// <summary>Sends shutdown, waits briefly for the animator to exit, then kills only that child if needed.</summary>
    public void Dispose()
    {
        Process? child;
        lock (gate)
        {
            if (disposed) return;
            disposed = true;
            active = false;
            var stream = input;
            input = null;
            child = process;
            process = null;
            if (stream is not null && child is not null)
            {
                try
                {
                    if (!child.HasExited)
                    {
                        stream.WriteLine("{\"cmd\":\"shutdown\"}");
                        stream.Flush();
                    }
                }
                catch { }
            }
            try { stream?.Dispose(); } catch { }
        }
        if (child is null) return;
        try
        {
            if (!child.HasExited && !child.WaitForExit(350)) child.Kill();
            if (!child.HasExited) child.WaitForExit(100);
        }
        catch { }
        try { child.Dispose(); } catch { }
    }
}
