//! Minimized-window restore that does not permanently steal focus. Split out of `router.rs` to
//! keep that dispatcher under the line limit.

use super::apps::ResolvedApp;
use super::shared::GATE;
use super::{focus, geom, session};
use crate::error::OpError;
use std::thread::sleep;
use std::time::Duration;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    PostMessageW, ShowWindow, SC_RESTORE, SW_SHOWNOACTIVATE, WM_SYSCOMMAND,
};

/// Apps that need a real restore (`SC_RESTORE`, which activates): Windows 11 Notepad started
/// minimized shows an empty editor after `SW_SHOWNOACTIVATE` until it is restored for real.
const RESTORE_FOR_REAL: &[&str] = &["notepad.exe"];

/// A minimized window has no frame on screen: restore it without activating it, give the focus
/// back and report `focusTaken`.
pub fn unminimize(app: &mut ResolvedApp) -> Result<HWND, OpError> {
    let _alone = GATE.exclusive();
    unminimize_locked(app)
}

/// `unminimize` for a caller that already holds `GATE` alone (`raise`). Taking the gate again on
/// the same thread would deadlock the write lock.
pub fn unminimize_locked(app: &mut ResolvedApp) -> Result<HWND, OpError> {
    let h = super::router::main(app)?;
    if !geom::minimized(h) {
        return Ok(h);
    }
    if !geom::minimized(h) {
        return Ok(h);
    }
    let before = focus::snapshot();
    let real = RESTORE_FOR_REAL.contains(&app.image.as_str());
    unsafe {
        if real {
            let _ = PostMessageW(Some(h), WM_SYSCOMMAND, WPARAM(SC_RESTORE as usize), LPARAM(0));
        } else {
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
        }
    }
    sleep(Duration::from_millis(if real { 800 } else { 250 }));
    // The app may take the foreground late, after its first restore was undone: try a few times.
    // An elevated previous foreground cannot be given back from normal integrity (measured).
    for _ in 0..4 {
        if focus::snapshot().foreground == before.foreground {
            return Ok(h);
        }
        app.focus_taken = true;
        focus::restore(&before);
        sleep(Duration::from_millis(150));
    }
    if focus::snapshot().foreground != before.foreground {
        session::log(&format!("unminimize {}: foreground {} not given back", app.image, before.foreground));
    }
    Ok(h)
}
