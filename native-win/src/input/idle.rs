//! Physical-only input activity from low-level hooks. `GetLastInputInfo` is refreshed by every
//! process's `SendInput` — including this helper's own physical clicks/typing and other automation
//! tools on the machine — which made the busy guard think the user was typing and refuse input
//! (`user-busy` self-lock). Low-level hooks see the `INJECTED` flag bits, so we ignore all injected
//! events and only record real hardware key presses, mouse button presses and wheel scrolls.
//! Pure mouse movement is deliberately ignored so cursor hover/drift never blocks actions.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Once;
use std::thread;
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, SetWindowsHookExW, KBDLLHOOKSTRUCT, LLKHF_INJECTED, LLKHF_LOWER_IL_INJECTED,
    LLMHF_INJECTED, LLMHF_LOWER_IL_INJECTED, MSG, MSLLHOOKSTRUCT, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WM_KEYDOWN, WM_LBUTTONDOWN, WM_MBUTTONDOWN, WM_MOUSEWHEEL, WM_RBUTTONDOWN, WM_SYSKEYDOWN, WM_XBUTTONDOWN,
};

static LAST_TICK: AtomicU32 = AtomicU32::new(0);
static READY: AtomicBool = AtomicBool::new(false);

fn touch() {
    LAST_TICK.store(unsafe { GetTickCount() }, Ordering::Relaxed);
}

unsafe extern "system" fn kb_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && lparam.0 != 0 {
        let info = &*(lparam.0 as *const KBDLLHOOKSTRUCT);
        let injected = info.flags.0 & (LLKHF_INJECTED.0 | LLKHF_LOWER_IL_INJECTED.0) != 0;
        let msg = wparam.0 as u32;
        if !injected && (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) {
            touch();
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

unsafe extern "system" fn ms_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && lparam.0 != 0 {
        let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
        let injected = info.flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED) != 0;
        let msg = wparam.0 as u32;
        let active = msg == WM_LBUTTONDOWN
            || msg == WM_RBUTTONDOWN
            || msg == WM_MBUTTONDOWN
            || msg == WM_XBUTTONDOWN
            || msg == WM_MOUSEWHEEL;
        if !injected && active {
            touch();
        }
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

/// Start the dedicated hook pump thread once. Harmless to call more than once.
pub fn start() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let spawned = thread::Builder::new().name("codeskydive-idle".to_string()).spawn(|| unsafe {
            let kb = SetWindowsHookExW(WH_KEYBOARD_LL, Some(kb_proc), None, 0);
            let ms = SetWindowsHookExW(WH_MOUSE_LL, Some(ms_proc), None, 0);
            if let (Ok(k), Ok(m)) = (kb, ms) {
                // Backdate slightly so start-up itself does not count as fresh user input.
                LAST_TICK.store(GetTickCount().wrapping_sub(1500), Ordering::Relaxed);
                READY.store(true, Ordering::Relaxed);
                crate::win::session::log("idle: physical-only low-level input hooks active");
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, None, 0, 0).0 > 0 {}
                let _ = (k, m);
                READY.store(false, Ordering::Relaxed);
            } else {
                crate::win::session::log("idle: low-level input hooks unavailable; using GetLastInputInfo fallback");
            }
        });
        if let Err(e) = spawned {
            crate::win::session::log(&format!("idle: hook thread spawn failed: {e}"));
        }
    });
}

/// Idle milliseconds since the last real (non-injected) key press, click or wheel turn; `None` if
/// the hook pump has not started so callers can fall back to `GetLastInputInfo`.
pub fn idle_ms() -> Option<u32> {
    if READY.load(Ordering::Relaxed) {
        Some(unsafe { GetTickCount().wrapping_sub(LAST_TICK.load(Ordering::Relaxed)) })
    } else {
        None
    }
}
