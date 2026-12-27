using System.Text;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Reads CODESKYDIVE_* environment variables with transparent fallback to legacy OPENSKYDIVE_*.
/// Also migrates or falls back to legacy OpenSkydive state/config locations after the rename.
/// </summary>
public static class EnvCompat
{
    public static string? Get(string name)
    {
        var v = Environment.GetEnvironmentVariable(name);
        if (v != null) return v;
        if (name.StartsWith("CODESKYDIVE_", StringComparison.Ordinal)) return Environment.GetEnvironmentVariable("OPENSKYDIVE_" + name[12..]);
        return null;
    }
}

public static class BrandPaths
{
    public static string LocalStateDir()
    {
        var env = EnvCompat.Get("CODESKYDIVE_LOG_DIR");
        if (!string.IsNullOrWhiteSpace(env)) return env;
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        return EnsureDir(Path.Combine(local, "codeSkydive"), Path.Combine(local, "OpenSkydive"));
    }

    public static string ConfigFile()
    {
        var env = EnvCompat.Get("CODESKYDIVE_CONFIG");
        if (!string.IsNullOrWhiteSpace(env)) return env;
        var roaming = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        var next = Path.Combine(roaming, "codeSkydive", "config.json");
        var legacy = Path.Combine(roaming, "OpenSkydive", "config.json");
        if (File.Exists(next) || !File.Exists(legacy)) return next;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(next)!);
            File.Copy(legacy, next);
            return next;
        }
        catch { return legacy; }
    }

    static string EnsureDir(string next, string legacy)
    {
        if (Directory.Exists(next) || !Directory.Exists(legacy)) return next;
        try
        {
            Directory.Move(legacy, next);
            return next;
        }
        catch { return legacy; } // held by a live process: share the legacy folder this run
    }
}
