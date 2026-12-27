using System.Text.Json;

namespace codeSkydive.CommandBar;

/// <summary>
/// Persists the command bar appearance: material (<c>acrylic</c> | <c>mica</c> | <c>liquid</c> | <c>flat</c>) and
/// theme (<c>dark</c> | <c>light</c>), stored at <c>%LOCALAPPDATA%\codeSkydive\hud-appearance.json</c>. Reads are
/// tolerant: a missing or malformed file falls back to the defaults (<c>acrylic</c>, <c>dark</c>); writes are atomic
/// (<c>&lt;file&gt;.tmp.&lt;pid&gt;</c> then a move over the destination).
/// </summary>
public static class HudMaterialSettings
{
    public static readonly string[] Materials = ["acrylic", "mica", "liquid", "flat"];
    public static readonly string[] Themes = ["dark", "light"];

    static readonly string FilePath = Path.Combine(global::codeSkydive.Win.Shell.BrandPaths.LocalStateDir(), "hud-appearance.json");

    sealed record Saved(string? Material, string? Theme);

    static Saved? cache;

    public static string Material => NormalizeMaterial(Read().Material);

    public static string Theme => NormalizeTheme(Read().Theme);

    static Saved Read()
    {
        if (cache is not null) return cache;
        try
        {
            if (File.Exists(FilePath)) cache = JsonSerializer.Deserialize<Saved>(File.ReadAllText(FilePath));
        }
        catch { cache = new Saved(null, null); }
        return cache ??= new Saved(null, null);
    }

    public static bool IsValidMaterial(string? material) =>
        Materials.Contains(material, StringComparer.OrdinalIgnoreCase);

    public static bool IsValidTheme(string? theme) =>
        Themes.Contains(theme, StringComparer.OrdinalIgnoreCase);

    static string NormalizeMaterial(string? material) =>
        IsValidMaterial(material) ? material!.ToLowerInvariant() : "acrylic";

    static string NormalizeTheme(string? theme) =>
        IsValidTheme(theme) ? theme!.ToLowerInvariant() : "light";

    /// <summary>Validates and atomically persists the chosen material and theme.</summary>
    public static void Save(string material, string theme)
    {
        var m = NormalizeMaterial(material);
        var t = NormalizeTheme(theme);
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            var tmp = $"{FilePath}.tmp.{Environment.ProcessId}";
            File.WriteAllText(tmp, JsonSerializer.Serialize(new Saved(m, t)));
            File.Move(tmp, FilePath, overwrite: true);
            cache = new Saved(m, t);
        }
        catch { /* appearance preferences are best-effort */ }
    }
}
