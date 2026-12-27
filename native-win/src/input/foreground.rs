//! Persistent foreground focus session (docs/windows-overhaul-plan.md 5.1).
//!
//! Unlike `brief_focus`, the session keeps the target window in the foreground across the
//! physical click/type sequence and restores the previous foreground only on `end`. The session
//! state lives in one `OnceLock<Mutex<...>>`; nothing here spawns a shell or calls the old
//! brief-focus post-action restore.

use crate::win::args::{int_of, str_of, Req};
use crate::win::{apps, focus, geom};
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::SetActiveWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindowVisible,
    SetForegroundWindow, ShowWindow, SwitchToThisWindow, SW_RESTORE,
};

#[derive(Debug, Clone, Default)]
struct Session {
    active: bool,
    hwnd: isize,
    prev_foreground: isize,
    app: String,
    /// True only for an explicit `focus_session begin`: reset() ends auto-started sessions and
    /// gives the previous foreground back, while an explicit session lives until `end`.
    explicit: bool,
}

fn session() -> &'static Mutex<Session> {
    static S: OnceLock<Mutex<Session>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(Session::default()))
}

fn handle(raw: isize) -> HWND {
    HWND(raw as *mut core::ffi::c_void)
}

/// Pure restore predicate: the recorded previous foreground is restored only when it is a
/// real, visible window and is not the target itself.
pub fn should_restore(prev: isize, target: isize, visible: bool) -> bool {
    prev != 0 && prev != target && visible
}

fn attach(me: u32, tid: u32) -> bool {
    tid != 0 && tid != me && unsafe { AttachThreadInput(me, tid, true).as_bool() }
}

/// Reliable Win32 bring-up: restore if iconic, attach input queues, foreground/activate, and
/// fall back to `SwitchToThisWindow` if the foreground lock holds.
fn bring_to_front(h: HWND) -> bool {
    unsafe {
        // A hung UI thread can hold the cross-thread focus calls below for ever. Calling off the
        // foreground work is better than taking the input gate down with a stuck target.
        if IsHungAppWindow(h).as_bool() {
            return false;
        }
        if IsIconic(h).as_bool() {
            let _ = ShowWindow(h, SW_RESTORE);
            std::thread::sleep(Duration::from_millis(120));
        }
        let me = GetCurrentThreadId();
        for attempt in 0..3 {
            if GetForegroundWindow() == h {
                return true;
            }
            let cur = GetWindowThreadProcessId(GetForegroundWindow(), None);
            let tgt = GetWindowThreadProcessId(h, None);
            let a1 = attach(me, cur);
            let a2 = attach(me, tgt);
            if attempt > 0 {
                crate::input::send::zero_move();
            }
            let _ = SetForegroundWindow(h);
            let _ = BringWindowToTop(h);
            let _ = SetActiveWindow(h);
            if a2 {
                let _ = AttachThreadInput(me, tgt, false);
            }
            if a1 {
                let _ = AttachThreadInput(me, cur, false);
            }
            if GetForegroundWindow() == h {
                return true;
            }
            let _ = SwitchToThisWindow(h, true);
            if GetForegroundWindow() == h {
                return true;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
        false
    }
}

fn pid_of(h: HWND) -> u32 {
    let mut pid = 0u32;
    unsafe {
        GetWindowThreadProcessId(h, Some(&mut pid));
    }
    pid
}

fn fail(code: &str, error: String) -> Value {
    json!({ "ok": false, "error": error, "code": code })
}

fn resolve_target(req: &Req) -> Result<HWND, Value> {
    let raw = int_of(req, "window")
        .or_else(|| int_of(req, "id"))
        .map(|id| geom::hwnd_from(id));
    match raw {
        Some(h) if geom::is_window(h) => Ok(h),
        Some(_) => Err(fail("not-found", "target window is gone".into())),
        None => {
            let app = str_of(req, "app").unwrap_or("");
            let resolved = apps::resolve(app).map_err(|e| fail("not-found", e.to_string()))?;
            resolved.hwnd.ok_or_else(|| fail("not-found", format!("no window for {app}")))
        }
    }
}

/// Begin a session on `h`: bring it to the foreground and record the previous foreground.
/// The previous foreground is recorded even when it equals `h`; `end` filters that case.
fn begin(h: HWND, app: &str, explicit: bool) -> Result<Session, String> {
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    let prev = unsafe { GetForegroundWindow() }.0 as isize;
    if !bring_to_front(h) {
        return Err("could not bring the window to the foreground".into());
    }
    Ok(Session { active: true, hwnd: h.0 as isize, prev_foreground: prev, app: app.into(), explicit })
}

/// Re-assert foreground to the session hwnd without touching `prev_foreground`.
fn touch(h: HWND) -> Result<(), String> {
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    if !bring_to_front(h) {
        return Err("could not re-assert the session window to the foreground".into());
    }
    Ok(())
}

/// Restore the previous foreground when the rules allow, then clear the session.
fn end_session(s: &mut Session, restore: bool) {
    if restore && should_restore(s.prev_foreground, s.hwnd, unsafe { IsWindowVisible(handle(s.prev_foreground)).as_bool() }) {
        let snap = focus::Snapshot { foreground: s.prev_foreground, focus: 0, cursor: (0, 0) };
        focus::restore(&snap);
    }
    *s = Session::default();
}

/// Click-path helper: ensure the target hwnd is in the foreground under the session. A matching
/// active session is touched; a different active session is ended first; a missing session begins
/// a new one. Never restores the old foreground here.
pub fn ensure_for_click(hwnd_raw: isize) -> Result<bool, String> {
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    let h = handle(hwnd_raw);
    if !geom::is_window(h) {
        return Err("not-found: click target window is gone".into());
    }
    if unsafe { IsHungAppWindow(h) }.as_bool() {
        return Err("target-not-responding: the target window is not responding; nothing was clicked".into());
    }
    let was_front = unsafe { GetForegroundWindow() } == h;
    if s.active && s.hwnd == hwnd_raw {
        touch(h)?;
        return Ok(!was_front);
    }
    if s.active {
        end_session(&mut s, true);
    }
    let fresh = begin(h, "", false)?;
    *s = fresh;
    Ok(!was_front)
}

/// End an auto-started foreground session (one created by `ensure_for_click`, not by an explicit
/// `focus_session begin`) and restore the previous foreground. `pid` limits it to that app's
/// session so reset(app) never ends another app's in-flight gesture. Returns true if ended.
pub fn end_auto(pid: Option<u32>) -> bool {
    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    if !s.active || s.explicit {
        return false;
    }
    if let Some(p) = pid {
        if geom::owner_pid(handle(s.hwnd)) != p {
            return false;
        }
    }
    end_session(&mut s, true);
    true
}

/// `focus_session` op: `action` = `begin` | `touch` | `end`.
pub fn focus_session_op(req: &Req) -> Value {
    if crate::win::cancel::is_cancelled() { return fail("cancelled", "cancelled: request cancelled".into()); }
    let action = str_of(req, "action").unwrap_or("begin");
    let restore = req.get("restore").and_then(Value::as_bool).unwrap_or(true);
    let app = str_of(req, "app").unwrap_or("").to_string();

    let h = if action == "end" {
        HWND(std::ptr::null_mut())
    } else {
        match resolve_target(req) {
            Ok(h) => h,
            Err(v) => return v,
        }
    };
    if action != "end" && !unsafe { IsWindowVisible(h) }.as_bool() {
        return fail("not-found", "target window is not visible".into());
    }

    if action != "end" && crate::env_compat::var("CODESKYDIVE_LEGACY_FOCUS").as_deref() != Ok("1") {
        let fg_now = unsafe { GetForegroundWindow() };
        if fg_now != h && super::brief_focus::game_foreground().is_some() {
            return fail("user-busy", "focus_session deferred: a game is in the foreground".into());
        }
    }

    let mut s = session().lock().unwrap_or_else(|e| e.into_inner());
    match action {
        "begin" => {
            if s.active && s.hwnd == h.0 as isize {
                if let Err(e) = touch(h) {
                    return fail("permission", e);
                }
                // An explicit begin upgrades an auto-started session so reset() keeps it alive.
                s.explicit = true;
            } else {
                if s.active {
                    end_session(&mut s, true);
                }
                let fresh = match begin(h, &app, true) {
                    Ok(s) => s,
                    Err(e) => return fail("permission", e),
                };
                *s = fresh;
            }
            json!({
                "ok": true,
                "window": s.hwnd,
                "app": s.app,
                "pid": pid_of(h),
                "foreground": unsafe { GetForegroundWindow() }.0 as isize,
                "previous_foreground": null_when_zero(s.prev_foreground),
            })
        }
        "touch" => {
            if !s.active {
                return fail("invalid-args", "no active focus session to touch".into());
            }
            let target = handle(s.hwnd);
            if crate::env_compat::var("CODESKYDIVE_LEGACY_FOCUS").as_deref() != Ok("1")
                && unsafe { GetForegroundWindow() } != target
                && super::brief_focus::game_foreground().is_some()
            {
                return fail("user-busy", "focus_session touch deferred: a game is in the foreground".into());
            }
            if let Err(e) = touch(target) {
                return fail("permission", e);
            }
            json!({
                "ok": true,
                "window": s.hwnd,
                "app": s.app,
                "pid": pid_of(target),
                "foreground": unsafe { GetForegroundWindow() }.0 as isize,
                "previous_foreground": null_when_zero(s.prev_foreground),
            })
        }
        "end" => {
            if s.active {
                end_session(&mut s, restore);
            }
            // Defensive: release any modifier a chord may have left held.
            let _ = super::send::modifiers_up();
            json!({ "ok": true, "window": 0, "foreground": unsafe { GetForegroundWindow() }.0 as isize, "previous_foreground": null })
        }
        other => fail("invalid-args", format!("unknown focus_session action: {other}")),
    }
}

fn null_when_zero(v: isize) -> Value {
    if v == 0 { Value::Null } else { Value::from(v) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_predicate_rules() {
        assert!(!should_restore(0, 10, true));
        assert!(!should_restore(20, 20, true));
        assert!(!should_restore(20, 10, false));
        assert!(should_restore(20, 10, true));
    }
}
