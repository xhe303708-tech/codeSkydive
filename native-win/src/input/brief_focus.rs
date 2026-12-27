//! Brief-focus input for non-high-risk Electron and Chromium apps on Windows
//! (docs/windows-executor.md, docs/windows-input-spike.md).
//! Mirrors the macOS ElectronFocus exception: briefly focus the target window, send real input,
//! restore cursor and previous foreground/focus, and reply `focusTaken: true`, `focusMs`, and
//! `focusRestored` (`false` when the previous foreground is elevated and cannot be given back
//! from medium integrity). High-risk apps (terminals, password managers, consent and remote UI)
//! are always refused. Browsers are not high-risk (issue #65): the service enforces each browser's
//! switch (src/executor/browsers.js) before a request reaches the helper.

use super::keyname::{Mod, Spec};
use super::{send, surface, Reply, Win};
use crate::win::{focus, geom};
use serde_json::{Map, Value};
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetCursorPos, GetForegroundWindow, GetWindowThreadProcessId, IsHungAppWindow, IsIconic,
    SetCursorPos, SetForegroundWindow, ShowWindow, SW_RESTORE,
};

/// High-risk Windows apps that must never be driven (Internet Explorer, terminals, password managers,
/// consent/logon UI, remote desktop). Mirrors `HIGH_RISK` in `src/executor/approvals.js`.
const HIGH_RISK: &[&str] = &[
    "iexplore.exe", "1password.exe", "bitwarden.exe", "keepass.exe", "keepassxc.exe", "dashlane.exe",
    "cmd.exe", "powershell.exe", "pwsh.exe", "windowsterminal.exe", "wt.exe", "conhost.exe",
    "openconsole.exe", "mintty.exe", "wsl.exe", "bash.exe", "termius.exe", "consent.exe", "logonui.exe",
    "credentialuibroker.exe", "lockapp.exe", "mstsc.exe", "msrdc.exe", "anydesk.exe", "teamviewer.exe",
];

pub fn is_high_risk(image: &str) -> bool {
    let lower = image.trim().to_ascii_lowercase();
    let name = lower.rsplit(['\\', '/']).next().unwrap_or(&lower);
    HIGH_RISK.contains(&name)
}

/// Physical keyboard/mouse idle milliseconds since the last real hardware input. Prefers the
/// low-level hook monitor (which ignores synthetic SendInput) and falls back to GetLastInputInfo.
pub fn idle_ms() -> u32 {
    if let Some(ms) = super::idle::idle_ms() { return ms; }
    let mut lii = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    if unsafe { GetLastInputInfo(&mut lii) }.as_bool() { return unsafe { GetTickCount() }.wrapping_sub(lii.dwTime); }
    0
}

fn cursor_pos() -> (i32, i32) {
    let mut p = windows::Win32::Foundation::POINT::default(); let _ = unsafe { GetCursorPos(&mut p) };
    (p.x, p.y)
}

pub fn foreground_exe_name() -> String {
    let fg = unsafe { GetForegroundWindow() };
    if fg.0.is_null() { return String::new(); }
    let pid = geom::raw_pid(fg);
    if pid == 0 { return String::new(); }
    geom::image_path(pid).and_then(|p| p.rsplit(['\\', '/']).next().map(|s| s.to_ascii_lowercase())).unwrap_or_default()
}

/// Known fullscreen/desktop game executables; extended by CODESKYDIVE_GAME_PROCESSES (comma/semicolon separated).
pub fn is_game_image(name: &str) -> bool {
    let n = name.trim().to_ascii_lowercase();
    const GAMES: [&str; 27] = [
        "cs2.exe", "csgo.exe", "valorant-win64-shipping.exe", "valorant.exe", "r5apex.exe", "r5apex_dx12.exe",
        "tslgame.exe", "tslgame_z.exe", "pubg.exe", "dota2.exe", "overwatch.exe", "league of legends.exe",
        "fortniteclient-win64-shipping.exe", "gta5.exe", "gta5_enhanced.exe", "eldenring.exe", "cyberpunk2077.exe",
        "genshinimpact.exe", "yuanshen.exe", "starrail.exe", "star_rail.exe", "zenlesszonezero.exe",
        "deltaforceclient-win64-shipping.exe", "delta_force.exe", "crossfire.exe", "bf2042.exe", "battlefield2042.exe",
    ];
    if GAMES.contains(&n.as_str()) { return true; }
    if let Ok(extra) = crate::env_compat::var("CODESKYDIVE_GAME_PROCESSES") {
        for item in extra.split([',', ';']) {
            let e = item.trim().trim_end_matches(".exe").to_ascii_lowercase();
            if !e.is_empty() && format!("{e}.exe") == n {
                return true;
            }
        }
    }
    false
}

pub fn game_foreground() -> Option<String> {
    let n = foreground_exe_name();
    if !n.is_empty() && is_game_image(&n) {
        Some(n)
    } else {
        None
    }
}

pub fn idle_threshold_ms() -> u32 {
    crate::env_compat::var("CODESKYDIVE_IDLE_GUARD_MS").ok().and_then(|s| s.trim().parse().ok()).unwrap_or(300)
}

pub fn idle_state_map() -> Map<String, Value> {
    let idle = idle_ms();
    let fg = foreground_exe_name();
    let game = game_foreground();
    let threshold = idle_threshold_ms();
    let mut m = Map::new();
    m.insert("idle_ms".into(), Value::from(idle));
    m.insert("foreground_image".into(), Value::String(fg));
    m.insert("game_foreground".into(), game.map(Value::String).unwrap_or(Value::Null));
    m.insert("busy".into(), Value::Bool(threshold > 0 && idle < threshold));
    m
}

/// Refuse to move the physical cursor or take foreground when a game owns the foreground (unless target is
/// already front) or while the user is actively on the keyboard/mouse (up to 1.5 s short deferral).
/// Escape hatch: CODESKYDIVE_ALLOW_STEAL_WHEN_BUSY=1. Set CODESKYDIVE_IDLE_GUARD_MS=0 to disable idle wait only.
pub fn guard_user_busy(target_hwnd: isize) -> Result<(), String> {
    if crate::env_compat::var("CODESKYDIVE_ALLOW_STEAL_WHEN_BUSY").as_deref() == Ok("1") {
        return Ok(());
    }
    let top = surface::hwnd(target_hwnd);
    let already_front = unsafe { GetForegroundWindow() } == top;
    let threshold = idle_threshold_ms();
    if already_front && threshold == 0 {
        return Ok(());
    }
    let start = Instant::now();
    loop {
        if crate::win::cancel::is_cancelled() { return Err("cancelled: request cancelled".into()); }
        if !already_front {
            if let Some(g) = game_foreground() {
                return Err(format!("user-busy: {g} is in the foreground; refusing to take focus from the game"));
            }
        }
        if threshold == 0 {
            return Ok(());
        }
        let idle = idle_ms();
        if idle >= threshold {
            return Ok(());
        }
        if start.elapsed() >= Duration::from_millis(900) {
            return Err(format!("user-busy: user keyboard/mouse input {idle} ms ago (<{threshold} ms quiet needed); deferred so the user keeps control"));
        }
        sleep(Duration::from_millis(50));
    }
}

fn focus_window(target: HWND) -> bool {
    unsafe {
        if IsIconic(target).as_bool() {
            let _ = ShowWindow(target, SW_RESTORE);
        }
        let me = GetCurrentThreadId();
        for attempt in 0..4 {
            if GetForegroundWindow() == target {
                return true;
            }
            let cur_tid = GetWindowThreadProcessId(GetForegroundWindow(), None);
            let tgt_tid = GetWindowThreadProcessId(target, None);
            let a1 = cur_tid != 0 && cur_tid != me && AttachThreadInput(me, cur_tid, true).as_bool();
            let a2 = tgt_tid != 0 && tgt_tid != me && tgt_tid != cur_tid && AttachThreadInput(me, tgt_tid, true).as_bool();
            if attempt > 0 {
                // Zero-distance mouse move satisfies Windows foreground lock without pressing Alt.
                send::zero_move();
            }
            let _ = SetForegroundWindow(target);
            let _ = BringWindowToTop(target);
            if a2 {
                let _ = AttachThreadInput(me, tgt_tid, false);
            }
            if a1 {
                let _ = AttachThreadInput(me, cur_tid, false);
            }
            if GetForegroundWindow() == target {
                return true;
            }
            sleep(Duration::from_millis(30));
        }
        GetForegroundWindow() == target
    }
}

fn run_brief<F: FnOnce() -> Result<(), String>>(win: &Win, f: F) -> Reply {
    if is_high_risk(&win.image) {
        return Err(format!("needs-focus: {} is high risk (terminal or password manager); refusing to drive it", win.image));
    }
    if unsafe { IsHungAppWindow(surface::hwnd(win.hwnd)) }.as_bool() {
        return Err("target-not-responding: the target window is not responding; no foreground input was sent".into());
    }
    guard_user_busy(win.hwnd)?;
    // Real input in the foreground: no other request's input or focus check may run meanwhile.
    // The caller holds the gate shared (router_input.rs); this takes it alone, then shares again.
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    let _alone = crate::win::shared::GATE.exclusive();
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    let top = surface::hwnd(win.hwnd);
    let before = focus::snapshot();
    let already_front = before.foreground == win.hwnd;
    let t0 = Instant::now();

    if !already_front {
        if !focus_window(top) {
            let _ = unsafe { SetCursorPos(before.cursor.0, before.cursor.1) };
            let _ = focus::restore(&before);
            return Err("needs-focus: could not briefly focus Chromium/Electron window".into());
        }
        // Poll every 5 ms (up to 120 ms) for activation instead of a blind 60 ms sleep.
        let deadline = Instant::now() + Duration::from_millis(120);
        while unsafe { GetForegroundWindow() } != top && Instant::now() < deadline {
            sleep(Duration::from_millis(5));
        }
    }

    let op_res = match crate::win::cancel::checkpoint().map_err(|e| e.to_string()) {
        Ok(()) => f(),
        Err(e) => Err(e),
    };
    let c_end1 = cursor_pos();
    sleep(Duration::from_millis(16));
    let c_end2 = cursor_pos();
    // Never yank the cursor back or re-take foreground if the user moved the mouse or switched
    // windows while brief focus was running: they own both immediately.
    let user_moved = c_end1 != c_end2;
    let still_ours = unsafe { GetForegroundWindow() } == top;
    if still_ours {
        if !user_moved {
            let _ = unsafe { SetCursorPos(before.cursor.0, before.cursor.1) };
        }
        if !already_front {
            let _ = focus::restore(&before);
        }
    }

    let restored = if already_front || !still_ours {
        true
    } else {
        let want = HWND(before.foreground as *mut core::ffi::c_void);
        let deadline = Instant::now() + Duration::from_millis(40);
        while unsafe { GetForegroundWindow() } != want && Instant::now() < deadline {
            sleep(Duration::from_millis(5));
        }
        (unsafe { GetForegroundWindow() }) == want
    };

    let ms = t0.elapsed().as_millis() as u64;
    op_res?;

    let mut out = Map::new();
    out.insert("via".into(), Value::String("brief-focus".into()));
    out.insert("focusTaken".into(), Value::Bool(true));
    out.insert("focusMs".into(), Value::Number(ms.into()));
    out.insert("focusRestored".into(), Value::Bool(restored));
    out.insert("movedPhysicalCursor".into(), Value::Bool(true));
    if !restored {
        out.insert("note".into(), Value::String("previous foreground could not be restored (elevated or closed)".into()));
    } else if user_moved {
        out.insert("note".into(), Value::String("user moved the physical cursor during the action; left it where the user placed it".into()));
    }
    Ok(out)
}

pub fn click(win: &Win, (x, y): (i32, i32), button: &str, count: u32, hold_ms: u32, mods: &[Mod]) -> Reply {
    run_brief(win, || send::click(x, y, button, count, hold_ms, mods))
}

pub fn drag(win: &Win, from: (i32, i32), to: (i32, i32), mods: &[Mod]) -> Reply {
    run_brief(win, || send::drag(from, to, mods))
}

pub fn scroll(win: &Win, (x, y): (i32, i32), direction: &str, notches: u32) -> Reply {
    run_brief(win, || send::scroll(x, y, direction, notches))
}

pub fn type_text(win: &Win, text: &str) -> Reply {
    run_brief(win, || send::text(text))
}

pub fn key(win: &Win, spec: &Spec) -> Reply {
    run_brief(win, || send::key(spec))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_list_blocks_games_not_everyday_apps() {
        assert!(is_game_image("cs2.exe"));
        assert!(is_game_image("CS2.EXE"));
        assert!(is_game_image("r5apex.exe"));
        assert!(!is_game_image("notepad.exe"));
        assert!(!is_game_image("chrome.exe"));
        assert!(!is_game_image("doubao.exe"));
    }

    #[test]
    fn high_risk_blocks_terminals_and_password_managers_not_browsers() {
        for blocked in ["iexplore.exe", "windowsterminal.exe", "termius.exe", "1password.exe", "keepassxc.exe"] {
            assert!(is_high_risk(blocked), "{blocked} must be blocked");
        }
        for allowed in ["code.exe", "cursor.exe", "comfyui.exe", "obsidian.exe", "notion.exe", "chrome.exe", "MSEdge.exe", "C:\\Program Files\\Brave\\brave.exe"] {
            assert!(!is_high_risk(allowed), "{allowed} should be allowed");
        }
    }
}
