using System.IO.Pipes;
using System.Text;
using System.Text.Json;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Result of a <c>health</c> probe against the native helper's named pipe. Framing verified against
/// <c>native-win/src/proto.rs</c> and <c>win/pipe.rs</c>: newline-delimited JSON, one request object per
/// line in, one reply object per line out, <c>id</c> echoed, <c>ok</c> set at the reply root. The reply body
/// fields live at the root (e.g. <c>{"id":1,"ok":true,"pid":1234,"integrity":"high"}</c>); an error reply is
/// <c>{"id":1,"ok":false,"error":"..."}</c>.
/// </summary>
public sealed record NativePipeHealth(bool Ok, bool Elevated, string? Integrity, int? Pid, string? Version, bool Interactive);

/// <summary>Best-effort JSON-lines client for the native helper named pipe (health probes and the admin helper_exit op).</summary>
public static class NativePipeProbe
{
    /// <summary>High/system integrity counts as elevated; matches <c>session::integrity_name</c> in the helper.</summary>
    static readonly string[] ElevatedIntegrity = ["high", "system"];

    /// <summary>Connects, sends <c>{"id":1,"op":"health"}</c>, reads one reply line, parses it defensively.</summary>
    public static async Task<NativePipeHealth?> HealthAsync(string pipePath, int timeoutMs = 600, CancellationToken ct = default)
    {
        var reply = await CallAsync(pipePath, "health", null, timeoutMs, ct).ConfigureAwait(false);
        if (reply is null) return null;
        try
        {
            using var doc = JsonDocument.Parse(reply);
            var root = doc.RootElement;
            // Defensive: accept health fields at root or nested under result/data (future envelope shapes).
            var body = root;
            if (!root.TryGetProperty("integrity", out _) && root.TryGetProperty("result", out var res) && res.ValueKind == JsonValueKind.Object) body = res;
            else if (!root.TryGetProperty("integrity", out _) && root.TryGetProperty("data", out var dat) && dat.ValueKind == JsonValueKind.Object) body = dat;

            var ok = root.TryGetProperty("ok", out var okEl) && okEl.ValueKind == JsonValueKind.True;
            var elevated = body.TryGetProperty("elevated", out var el) && el.ValueKind == JsonValueKind.True;
            var integrity = body.TryGetProperty("integrity", out var ig) && ig.ValueKind == JsonValueKind.String ? ig.GetString() : null;
            var pid = body.TryGetProperty("pid", out var pidEl) && pidEl.TryGetInt32(out var pidVal) ? pidVal : (int?)null;
            var version = body.TryGetProperty("version", out var vEl) && vEl.ValueKind == JsonValueKind.String ? vEl.GetString() : null;
            var interactive = body.TryGetProperty("interactive", out var ia) && ia.ValueKind == JsonValueKind.True;
            var isElevated = elevated || ElevatedIntegrity.Contains(integrity, StringComparer.OrdinalIgnoreCase);
            return new NativePipeHealth(ok, isElevated, integrity, pid, version, interactive);
        }
        catch { return null; }
    }

    /// <summary>
    /// Asks the elevated helper to exit over the admin-elevated pipe (<c>helper_exit</c> op, added by Lane 2:
    /// allowed only on the admin-elevated pipe after SID/IL client check, replies <c>{"id":1,"ok":true}</c> and
    /// exits ~150 ms later). Graceful path; the manager falls back to a recorded-pid kill only if it is still alive.
    /// </summary>
    public static async Task<bool> HelperExitAsync(string pipePath, int timeoutMs = 600, CancellationToken ct = default)
    {
        var reply = await CallAsync(pipePath, "helper_exit", null, timeoutMs, ct).ConfigureAwait(false);
        if (string.IsNullOrWhiteSpace(reply)) return false;
        try
        {
            using var doc = JsonDocument.Parse(reply);
            return doc.RootElement.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True;
        }
        catch { return false; }
    }

    static async Task<string?> CallAsync(string pipePath, string op, Dictionary<string, object?>? args, int timeoutMs, CancellationToken ct)
    {
        var pipeName = StripPrefix(pipePath);
        if (string.IsNullOrEmpty(pipeName)) return null;
        try
        {
            using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
            using var connectCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            connectCts.CancelAfter(timeoutMs);
            await pipe.ConnectAsync(timeoutMs, connectCts.Token).ConfigureAwait(false);

            var payload = new Dictionary<string, object?> { ["id"] = 1, ["op"] = op };
            if (args is not null) foreach (var (k, v) in args) payload[k] = v;
            var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload) + "\n");

            using var writeCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            writeCts.CancelAfter(timeoutMs);
            await pipe.WriteAsync(bytes, 0, bytes.Length, writeCts.Token).ConfigureAwait(false);
            await pipe.FlushAsync(writeCts.Token).ConfigureAwait(false);

            using var readCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            readCts.CancelAfter(timeoutMs);
            using var reader = new StreamReader(pipe, Encoding.UTF8, leaveOpen: true);
            var line = await reader.ReadLineAsync(readCts.Token).ConfigureAwait(false);
            return string.IsNullOrWhiteSpace(line) ? null : line;
        }
        catch { return null; }
    }

    static string StripPrefix(string pipePath)
    {
        var p = (pipePath ?? "").Trim();
        const string prefix = @"\\.\pipe\";
        if (p.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) p = p[prefix.Length..];
        return p;
    }
}
