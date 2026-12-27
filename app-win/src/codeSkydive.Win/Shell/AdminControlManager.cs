using System.Diagnostics;
using System.Security.Principal;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Snapshot of <c>admin-control.json</c> (plan §4): whether the elevated native helper is enabled, its pipe,
/// recorded pid, health and integrity. Lane 3 (Node) refreshes <c>healthy</c>/<c>integrity</c>; this manager
/// owns the <c>enabled</c> flag and the elevated helper lifecycle (manual UAC toggle only — never auto-elevates).
/// </summary>
public sealed record AdminControlStatus(bool Enabled, string Pipe, int Pid, long StartedAt, bool Healthy, string Integrity, long UpdatedAt)
{
    public static AdminControlStatus Default(string pipe) => new(false, pipe, 0, 0, false, "medium", 0);
}

public sealed record AdminControlResult(bool Ok, string Reason, bool Elevated, int Pid);

/// <summary>
/// Starts/stops the elevated native input helper behind the Settings &gt; Permission "admin control" toggle.
/// The user personally approves the Windows UAC prompt; this code never clicks UAC. The helper is started with
/// <c>--pipe "&lt;pipe&gt;" --admin-elevated</c>; pipe name is stable per Windows user.
/// </summary>
public static class AdminControlManager
{
    public static string DefaultPipe => $@"\\.\pipe\codeskydive-native-admin-{Environment.UserName}";

    public static string StateFilePath => Path.Combine(AppPrefs.StateDir, "admin-control.json");

    const string HelperName = "codeskydive-native.exe";

    public static AdminControlStatus GetStatus()
    {
        var pipe = DefaultPipe;
        try
        {
            if (!File.Exists(StateFilePath)) return AdminControlStatus.Default(pipe);
            using var doc = JsonDocument.Parse(File.ReadAllText(StateFilePath));
            var r = doc.RootElement;
            string Str(string key) => r.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
            int Int(string key) => r.TryGetProperty(key, out var v) && v.TryGetInt32(out var n) ? n : 0;
            long Long(string key) => r.TryGetProperty(key, out var v) && v.TryGetInt64(out var n) ? n : 0;
            bool Bool(string key) => r.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.True;
            return new AdminControlStatus(
                Bool("enabled"), Str("pipe").Length > 0 ? Str("pipe") : pipe, Int("pid"), Long("startedAt"),
                Bool("healthy"), Str("integrity").Length > 0 ? Str("integrity") : "medium", Long("updatedAt"));
        }
        catch { return AdminControlStatus.Default(pipe); }
    }

    /// <summary>True when the current codeSkydive.exe process itself runs as administrator.</summary>
    public static bool IsAppElevated()
    {
        try
        {
            using var identity = WindowsIdentity.GetCurrent();
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
        catch { return false; }
    }

    /// <summary>Resolves the native helper executable using the same candidate order as <c>src/platform/win32.js</c>.</summary>
    public static string? FindHelper()
    {
        var candidates = new List<string>();
        var env = global::codeSkydive.Win.Shell.EnvCompat.Get("CODESKYDIVE_NATIVE_APP");
        if (!string.IsNullOrWhiteSpace(env)) candidates.Add(env);

        // Prefer the installed helper outside any sandbox-marked checkout so it runs at session integrity.
        var baseDir = AppContext.BaseDirectory;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        candidates.Add(Path.Combine(local, "Programs", "codeSkydive", HelperName));
        candidates.Add(Path.Combine(baseDir, HelperName));
        candidates.Add(Path.Combine(local, "codeSkydive", "native", HelperName));
        candidates.Add(Path.Combine(baseDir, "native", HelperName));

        var serviceScript = ServiceSupervisor.FindServiceScript();
        if (!string.IsNullOrEmpty(serviceScript))
        {
            var repoRoot = Path.GetDirectoryName(Path.GetDirectoryName(serviceScript));
            if (!string.IsNullOrEmpty(repoRoot))
                candidates.Add(Path.Combine(repoRoot, "native-win", "target", "release", HelperName));
        }

        var dir = new DirectoryInfo(baseDir);
        for (var i = 0; i < 8 && dir is not null; i++)
        {
            if (Directory.Exists(Path.Combine(dir.FullName, "native-win")))
            {
                candidates.Add(Path.Combine(dir.FullName, "native-win", "target", "release", HelperName));
                break;
            }
            dir = dir.Parent;
        }
        candidates.Add(Path.Combine(local, "Programs", "OpenSkydive", "openskydive-native.exe"));
        candidates.Add(Path.Combine(local, "OpenSkydive", "native", "openskydive-native.exe"));
        candidates.Add(Path.Combine(baseDir, "openskydive-native.exe"));

        return candidates.Distinct().FirstOrDefault(File.Exists);
    }

    /// <summary>
    /// Launches the elevated helper via ShellExecute <c>runas</c> (user approves UAC personally), polls its health,
    /// then records it in <c>admin-control.json</c>. Never throws; cancelled/missing/failed states return a result.
    /// </summary>
    public static async Task<AdminControlResult> EnableAsync(CancellationToken ct = default)
    {
        var status = GetStatus();
        if (status.Enabled)
        {
            var healthy = await NativePipeProbe.HealthAsync(status.Pipe, 600, ct).ConfigureAwait(false);
            if (healthy is { Ok: true, Elevated: true }) return new AdminControlResult(true, "", true, healthy.Pid ?? status.Pid);
        }

        var helper = FindHelper();
        if (string.IsNullOrEmpty(helper)) return new AdminControlResult(false, "helper-missing", false, 0);

        var psi = new ProcessStartInfo
        {
            FileName = helper,
            Arguments = $"--pipe \"{status.Pipe}\" --admin-elevated",
            UseShellExecute = true,
            Verb = "runas",
            WorkingDirectory = Path.GetDirectoryName(helper) ?? "",
        };
        try
        {
            var started = Process.Start(psi);
            if (started is null) return new AdminControlResult(false, "launch-failed", false, 0);
        }
        catch (System.ComponentModel.Win32Exception ex) when (ex.NativeErrorCode == 1223)
        {
            return new AdminControlResult(false, "uac-cancelled", false, 0);
        }
        catch (Exception ex)
        {
            return new AdminControlResult(false, ex.Message, false, 0);
        }

        // Poll the elevated pipe until healthy + high integrity, up to ~12 s.
        var deadline = DateTime.UtcNow.AddSeconds(12);
        NativePipeHealth? health = null;
        while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            await Task.Delay(300, ct).ConfigureAwait(false);
            health = await NativePipeProbe.HealthAsync(status.Pipe, 600, ct).ConfigureAwait(false);
            if (health is { Ok: true, Elevated: true }) break;
        }

        if (health is not { Ok: true, Elevated: true })
            return new AdminControlResult(false, "helper-not-elevated", false, 0);

        WriteState(enabled: true, status.Pipe, health.Pid ?? 0, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            true, health.Integrity ?? "high");
        return new AdminControlResult(true, "", true, health.Pid ?? 0);
    }

    /// <summary>
    /// Immediately marks admin control disabled in the state file (Node stops routing to the elevated pipe at
    /// once), asks the helper to exit over the <c>helper_exit</c> pipe op, then waits up to ~3 s for the recorded
    /// pid to leave. A medium-IL caller generally cannot <c>Kill</c> a high-IL helper (UIPI), so the pipe op is the
    /// primary path; <c>Kill</c> is only a best-effort fallback, and only after verifying the process name. The
    /// medium default helper is never touched.
    /// </summary>
    public static async Task<AdminControlResult> DisableAsync(CancellationToken ct = default)
    {
        var status = GetStatus();
        WriteState(enabled: false, status.Pipe, status.Pid, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), false, status.Integrity);

        if (status.Pid > 0)
        {
            // Best-effort graceful exit: Lane 2's helper handles "helper_exit" only on the admin-elevated pipe.
            await NativePipeProbe.HelperExitAsync(status.Pipe, 600, ct).ConfigureAwait(false);

            await WaitForExit(status.Pid, TimeSpan.FromSeconds(3), ct).ConfigureAwait(false);

            try
            {
                using var proc = Process.GetProcessById(status.Pid);
                if (proc.ProcessName.Equals(Path.GetFileNameWithoutExtension(HelperName), StringComparison.OrdinalIgnoreCase))
                {
                    proc.Kill();
                    await Task.Run(() => proc.WaitForExit(3000), ct).ConfigureAwait(false);
                }
            }
            catch { /* Process already gone or pid reused by an unrelated process: leave it alone. */ }
        }
        return new AdminControlResult(true, "", false, 0);
    }

    /// <summary>Polls a pid until the process is gone or <paramref name="timeout"/> elapses; never throws.</summary>
    static async Task WaitForExit(int pid, TimeSpan timeout, CancellationToken ct)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline && !ct.IsCancellationRequested)
        {
            try
            {
                using var proc = Process.GetProcessById(pid);
                if (proc.HasExited) return;
                await Task.Delay(150, ct).ConfigureAwait(false);
            }
            catch { return; /* No such process: already exited. */ }
        }
    }

    /// <summary>Coordinator smoke test: status + latest health probe without elevating.</summary>
    public static async Task<string> SelfTestAsync(CancellationToken ct = default)
    {
        var s = GetStatus();
        var health = s.Enabled ? await NativePipeProbe.HealthAsync(s.Pipe, 600, ct).ConfigureAwait(false) : null;
        return $"enabled={s.Enabled} pipe={s.Pipe} pid={s.Pid} healthy={s.Healthy} integrity={s.Integrity} " +
               $"appElevated={IsAppElevated()} probe={(health is null ? "none" : $"ok={health.Ok} elevated={health.Elevated} integrity={health.Integrity}")}";
    }

    static void WriteState(bool enabled, string pipe, int pid, long startedAt, bool healthy, string integrity)
    {
        try
        {
            Directory.CreateDirectory(AppPrefs.StateDir);
            var json = JsonNode.Parse("{}")!;
            var obj = json.AsObject();
            obj["enabled"] = enabled;
            obj["pipe"] = pipe;
            obj["pid"] = pid;
            obj["startedAt"] = startedAt;
            obj["healthy"] = healthy;
            obj["integrity"] = integrity;
            obj["updatedAt"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var tmp = StateFilePath + $".tmp.{Environment.ProcessId}";
            File.WriteAllText(tmp, json.ToJsonString());
            File.Move(tmp, StateFilePath, overwrite: true);
        }
        catch { /* State write is advisory; the UI falls back to the in-memory snapshot. */ }
    }
}
