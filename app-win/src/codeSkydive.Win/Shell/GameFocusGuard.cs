using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.UI.Dispatching;

namespace codeSkydive.Win.Shell;

/// <summary>
/// Read-only game foreground watcher for normal (double-clicked) launches too: while a known game window is in
/// front and <see cref="AppPrefs.AutoMuteInGames"/> is enabled, sets <see cref="ShellApp.GameFocusActive"/> so
/// global hotkeys, the LeftCtrl voice keyboard hook, RunBadge and automatic HUD popups stay completely off.
/// Polls window PID/process name only (never moves focus, sends keys, or touches the mouse); leaves the game
/// automatically re-arms everything within ~1.2 s. Extra exe names via CODESKYDIVE_GAME_PROCESSES.
/// </summary>
internal static class GameFocusGuard
{
    [DllImport("user32.dll")] static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(nint hWnd, out uint processId);

    static readonly HashSet<string> GameNames = new(StringComparer.OrdinalIgnoreCase)
    {
        "cs2", "csgo", "valorant-win64-shipping", "valorant", "r5apex", "r5apex_dx12",
        "tslgame", "tslgame_z", "pubg", "dota2", "overwatch", "league of legends",
        "fortniteclient-win64-shipping", "gta5", "gta5_enhanced", "eldenring", "cyberpunk2077",
        "genshinimpact", "yuanshen", "starrail", "zenlesszonezero", "deltaforceclient-win64-shipping",
        "crossfire", "bf2042", "battlefield2042",
    };

    static DispatcherQueueTimer? timer;
    static bool lastGame, lastRawGame;

    public static void Start()
    {
        if (timer is not null) return;
        foreach (var item in (global::codeSkydive.Win.Shell.EnvCompat.Get("CODESKYDIVE_GAME_PROCESSES") ?? "").Split(',', ';'))
        {
            var n = item.Trim();
            if (n.Length == 0) continue;
            if (n.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) n = n[..^4];
            GameNames.Add(n);
        }
        var dq = DispatcherQueue.GetForCurrentThread();
        if (dq is null) return;
        timer = dq.CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(1200);
        timer.Tick += (_, _) => Tick();
        timer.Start();
        Tick();
    }

    static void Tick()
    {
        try
        {
            var inGame = IsGameForeground();
            ShellApp.GameFocusRaw = inGame;
            var game = AppPrefs.Shared.AutoMuteInGames && inGame;
            if (game != lastGame || game != ShellApp.GameFocusActive || inGame != lastRawGame)
            {
                lastGame = game; lastRawGame = inGame;
                ShellApp.GameFocusActive = game;
                ShellApp.RaiseQuietStateChanged();
            }
        }
        catch { /* read-only watcher never disturbs foreground */ }
    }

    static bool IsGameForeground()
    {
        var fg = GetForegroundWindow();
        if (fg == 0) return false;
        GetWindowThreadProcessId(fg, out var pid);
        if (pid == 0) return false;
        try
        {
            using var p = Process.GetProcessById((int)pid);
            return GameNames.Contains(p.ProcessName);
        }
        catch { return false; }
    }
}
