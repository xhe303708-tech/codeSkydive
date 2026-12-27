using System.Runtime.InteropServices;
using System.Text.Json;

namespace codeSkydive.CommandBar;

/// <summary>
/// Persists the command bar's physical-pixel window position and the placement-lock flag
/// (<c>%LOCALAPPDATA%\codeSkydive\hud-placement.json</c>). Schema: <c>{ "x": int?, "y": int?, "locked": bool }</c>.
/// A missing or malformed file returns the defaults: no saved position, unlocked. Writes are atomic
/// (<c>&lt;file&gt;.tmp.&lt;pid&gt;</c> then move over the file).
/// </summary>
public static class HudPlacement
{
    static readonly string FilePath = Path.Combine(global::codeSkydive.Win.Shell.BrandPaths.LocalStateDir(), "hud-placement.json");

    sealed record Saved(int? X, int? Y, bool Locked);

    public static (int X, int Y)? LoadSaved()
    {
        var s = Read();
        return s?.X is { } x && s.Y is { } y ? (x, y) : null;
    }

    public static bool LoadLocked() => Read()?.Locked ?? false;

    static Saved? Read()
    {
        try
        {
            if (!File.Exists(FilePath)) return null;
            return JsonSerializer.Deserialize<Saved>(File.ReadAllText(FilePath));
        }
        catch { return null; }
    }

    public static void Save(int? x, int? y, bool locked)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
            var tmp = $"{FilePath}.tmp.{Environment.ProcessId}";
            File.WriteAllText(tmp, JsonSerializer.Serialize(new Saved(x, y, locked)));
            File.Move(tmp, FilePath, overwrite: true);
        }
        catch { /* placement is best-effort */ }
    }

    /// <summary>Persists only the lock flag, keeping any saved position.</summary>
    public static void SaveLocked(bool locked)
    {
        var saved = LoadSaved();
        Save(saved?.X, saved?.Y, locked);
    }

    /// <summary>Clears the saved position override; the lock flag stays.</summary>
    public static void ClearPosition() => Save(null, null, LoadLocked());

    public static (int X, int Y, uint Dpi) ComputePosition(int widthPx, int heightPx)
    {
        var saved = LoadSaved();
        if (saved is { } s)
        {
            var mon = HudWin32.MonitorFromPoint(new HudWin32.POINT { X = s.X + widthPx / 2, Y = s.Y + heightPx / 2 }, HudWin32.MONITOR_DEFAULTTONEAREST);
            var work = WorkArea(mon);
            var x = Math.Clamp(s.X, work.Left, Math.Max(work.Left, work.Right - widthPx));
            var y = Math.Clamp(s.Y, work.Top, Math.Max(work.Top, work.Bottom - heightPx));
            return (x, y, HudWin32.MonitorDpiAt(x + widthPx / 2, y));
        }

        HudWin32.GetCursorPos(out var cursor);
        var curMon = HudWin32.MonitorFromPoint(cursor, HudWin32.MONITOR_DEFAULTTONEAREST);
        var wa = WorkArea(curMon);
        var dpi = HudWin32.MonitorDpiAt(cursor.X, cursor.Y);
        var topGap = (int)Math.Round(24 * dpi / 96.0);
        var cx = wa.Left + (wa.Right - wa.Left - widthPx) / 2;
        var cy = wa.Top + topGap;
        return (cx, cy, dpi);
    }

    internal static HudWin32.RECT WorkAreaAt(int x, int y)
    {
        var mon = HudWin32.MonitorFromPoint(new HudWin32.POINT { X = x, Y = y }, HudWin32.MONITOR_DEFAULTTONEAREST);
        return WorkArea(mon);
    }

    static HudWin32.RECT WorkArea(nint monitor)
    {
        var info = new HudWin32.MONITORINFO { cbSize = Marshal.SizeOf<HudWin32.MONITORINFO>() };
        if (monitor != 0 && HudWin32.GetMonitorInfo(monitor, ref info)) return info.rcWork;
        return new HudWin32.RECT { Left = 0, Top = 0, Right = 1920, Bottom = 1080 };
    }
}
