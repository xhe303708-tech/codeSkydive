using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Locates the OpenCode CLI (npm package opencode-ai) and installs it on demand for the command-bar
/// decider (src/channel/opencode.js). The executable lookup mirrors opencodeBin() there.
/// </summary>
internal static class OpenCodeCli
{
    /// <summary>One model OpenCode reports, with the cost and capabilities needed to label the free picker.</summary>
    public sealed record OpenCodeModel(string Id, string Name, string Provider, bool Free, bool Tools, bool Vision);

    /// <summary>The installed executable, or null when OpenCode CLI is not available.</summary>
    public static string? FindBinary()
    {
        var custom = EnvCompat.Get("CODESKYDIVE_OPENCODE_BIN");
        if (!string.IsNullOrWhiteSpace(custom) && File.Exists(custom)) return custom;

        var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        if (OperatingSystem.IsWindows() && !string.IsNullOrEmpty(appData))
        {
            var exe = Path.Combine(appData, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe");
            if (File.Exists(exe)) return exe;
            var cmd = Path.Combine(appData, "npm", "opencode.cmd");
            if (File.Exists(cmd)) return cmd;
        }
        return Which(OperatingSystem.IsWindows() ? "opencode.exe" : "opencode")
               ?? (!OperatingSystem.IsWindows() ? null : Which("opencode.cmd"))
               ?? Which("opencode");
    }

    /// <summary>Runs `opencode --version`; returns the trimmed version, or null when it is missing or fails.</summary>
    public static async Task<string?> VersionAsync()
    {
        var bin = FindBinary();
        if (bin is null) return null;
        try
        {
            var psi = new ProcessStartInfo(bin, "--version")
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                CreateNoWindow = true,
            };
            using var p = Process.Start(psi);
            if (p is null) return null;
            var output = (await p.StandardOutput.ReadToEndAsync()).Trim();
            await p.WaitForExitAsync();
            return p.ExitCode == 0 && output.Length > 0 ? output.Split('\n')[0].Trim() : null;
        }
        catch { return null; }
    }

    /// <summary>`npm install -g opencode-ai`; returns whether it succeeded and the combined output tail.</summary>
    public static async Task<(bool Ok, string Output)> InstallAsync()
    {
        var npm = FindNpm();
        if (npm is null) return (false, "npm was not found on PATH");
        try
        {
            ProcessStartInfo psi;
            if (OperatingSystem.IsWindows())
            {
                psi = new ProcessStartInfo(Environment.GetEnvironmentVariable("ComSpec") ?? "cmd.exe")
                {
                    UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
                };
                psi.ArgumentList.Add("/d");
                psi.ArgumentList.Add("/s");
                psi.ArgumentList.Add("/c");
                psi.ArgumentList.Add($"\"{npm}\" install -g opencode-ai");
            }
            else
            {
                psi = new ProcessStartInfo(npm) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
                psi.ArgumentList.Add("install");
                psi.ArgumentList.Add("-g");
                psi.ArgumentList.Add("opencode-ai");
            }
            using var p = Process.Start(psi);
            if (p is null) return (false, "could not start npm");
            var output = new StringBuilder();
            p.OutputDataReceived += (_, e) => { if (e.Data is not null) lock (output) output.AppendLine(e.Data); };
            p.ErrorDataReceived += (_, e) => { if (e.Data is not null) lock (output) output.AppendLine(e.Data); };
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            await p.WaitForExitAsync();
            string text;
            lock (output) text = output.ToString();
            return (p.ExitCode == 0, Tail(text));
        }
        catch (Exception ex) { return (false, ex.Message); }
    }

    /// <summary>`opencode models --verbose`: every model OpenCode can currently run, marked free when its input and
    /// output costs are both zero, and whether it accepts tools/images.</summary>
    public static async Task<IReadOnlyList<OpenCodeModel>> ListModelsAsync()
    {
        var bin = FindBinary();
        if (bin is null) return [];
        try
        {
            var psi = new ProcessStartInfo(bin)
            {
                UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true,
            };
            psi.ArgumentList.Add("models");
            psi.ArgumentList.Add("--verbose");
            using var p = Process.Start(psi);
            if (p is null) return [];
            var output = await p.StandardOutput.ReadToEndAsync();
            await p.WaitForExitAsync();
            return p.ExitCode == 0 ? ParseModels(output) : [];
        }
        catch { return []; }
    }

    public static IReadOnlyList<OpenCodeModel> ParseModels(string output)
    {
        var list = new List<OpenCodeModel>();
        var lines = output.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        for (var i = 0; i < lines.Length; i++)
        {
            var line = lines[i];
            if (line.Length == 0 || char.IsWhiteSpace(line[0]) || line[0] == '{' || line[0] == '}' || !line.Contains('/') || line.Contains(' ')) continue;
            var id = line.Trim();
            var j = i + 1;
            while (j < lines.Length && lines[j].Trim().Length == 0) j++;
            if (j >= lines.Length || lines[j].Trim() != "{") continue;
            var json = new StringBuilder();
            for (; j < lines.Length; j++)
            {
                json.AppendLine(lines[j]);
                if (lines[j] == "}") { j++; break; }
            }
            try
            {
                using var doc = JsonDocument.Parse(json.ToString());
                var root = doc.RootElement;
                var tools = root.TryGetProperty("capabilities", out var caps) && caps.TryGetProperty("toolcall", out var tc) && tc.ValueKind == JsonValueKind.True;
                var vision = root.TryGetProperty("capabilities", out var caps2) && caps2.TryGetProperty("input", out var input) && input.TryGetProperty("image", out var image) && image.ValueKind == JsonValueKind.True;
                var inputCost = root.TryGetProperty("cost", out var cost) && cost.TryGetProperty("input", out var ic) && ic.TryGetDouble(out var icv) ? icv : 1;
                var outputCost = root.TryGetProperty("cost", out var cost2) && cost2.TryGetProperty("output", out var oc) && oc.TryGetDouble(out var ocv) ? ocv : 1;
                var name = root.TryGetProperty("name", out var nm) && nm.ValueKind == JsonValueKind.String ? nm.GetString() ?? id : id;
                var provider = root.TryGetProperty("providerID", out var pid) && pid.ValueKind == JsonValueKind.String ? pid.GetString() ?? "" : "";
                list.Add(new OpenCodeModel(id, name, provider, inputCost == 0 && outputCost == 0, tools, vision));
            }
            catch { /* keep the models that did parse */ }
            i = j - 1;
        }
        return list;
    }

    /// <summary>`opencode auth login` in its own console window; resolves when the login flow ends.</summary>
    public static async Task<bool> LoginAsync()
    {
        var bin = FindBinary();
        if (bin is null) return false;
        try
        {
            var psi = new ProcessStartInfo(bin, "auth login") { UseShellExecute = true };
            using var p = Process.Start(psi);
            if (p is null) return false;
            await p.WaitForExitAsync();
            return p.ExitCode == 0;
        }
        catch { return false; }
    }

    static string? FindNpm()
    {
        if (OperatingSystem.IsWindows())
            return Which("npm.cmd") ?? Which("npm.exe") ?? Which("npm");
        return Which("npm");
    }

    static string? Which(string name)
    {
        var path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var raw in path.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                var dir = raw.Trim().Trim('"');
                if (dir.Length == 0) continue;
                var candidate = Path.Combine(dir, name);
                if (File.Exists(candidate)) return candidate;
            }
            catch { /* an invalid PATH entry must not stop the lookup */ }
        }
        return null;
    }

    static string Tail(string text)
    {
        var lines = text.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries);
        return lines.Length == 0 ? "" : string.Join(" | ", lines.TakeLast(3)).Trim();
    }
}
