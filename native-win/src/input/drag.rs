//! Physical smooth drag through `SendInput` on the foreground session (SOTA §2.2 `drag` action).
//!
//! The left button goes down at the start point, the cursor travels along the requested path
//! (or a 32-step linear interpolation) with ~10 ms between moves, and the button releases at
//! the destination. A Drop guard releases the button and any modifier if an early return occurs.

use super::foreground;
use super::keyname::Mod;
use super::verify;
use super::{send, Reply, Win};
use serde_json::{Map, Value};
use std::thread::sleep;
use std::time::Duration;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE,
    MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SetCursorPos, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

fn emit(inputs: &[INPUT]) -> Result<(), String> {
    if inputs.is_empty() {
        return Ok(());
    }
    let sent = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent == 0 {
        return Err("SendInput was blocked (target may be elevated)".into());
    }
    Ok(())
}

fn vk_input(vk: u16, ext: bool, up: bool) -> INPUT {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if ext {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

/// Button transition at the current cursor position (no MOVE/ABSOLUTE: never jumps to (0,0)).
fn button_event(flags: MOUSE_EVENT_FLAGS) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn mouse_event(x: i32, y: i32, flags: MOUSE_EVENT_FLAGS) -> INPUT {
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    let dx = send::abs_coord(x, vx, vw);
    let dy = send::abs_coord(y, vy, vh);
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: 0,
                dwFlags: flags | MOUSEEVENTF_MOVE | MOUSEEVENTF_VIRTUALDESK | windows::Win32::UI::Input::KeyboardAndMouse::MOUSEEVENTF_ABSOLUTE,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn position_cursor(x: i32, y: i32) -> Result<(), String> {
    let mut verified = false;
    unsafe {
        if SetCursorPos(x, y).is_ok() {
            let mut p = POINT::default();
            if GetCursorPos(&mut p).is_ok() && p.x == x && p.y == y {
                verified = true;
            }
        }
    }
    if !verified {
        emit(&[mouse_event(x, y, MOUSE_EVENT_FLAGS(0))])?;
    }
    Ok(())
}

/// Pure linear interpolation between two screen points; `steps` segments, endpoints inclusive.
fn drag_steps(a: (i32, i32), b: (i32, i32), steps: usize) -> Vec<(i32, i32)> {
    let n = steps.max(1);
    (0..=n)
        .map(|i| {
            let t = i as f64 / n as f64;
            (
                (a.0 as f64 + (b.0 - a.0) as f64 * t).round() as i32,
                (a.1 as f64 + (b.1 - a.1) as f64 * t).round() as i32,
            )
        })
        .collect()
}

/// Releases the left button and modifiers on early return so nothing sticks down.
struct DragGuard {
    held: bool,
    mods: Vec<Mod>,
}

impl Drop for DragGuard {
    fn drop(&mut self) {
        if self.held {
            let _ = emit(&[button_event(MOUSEEVENTF_LEFTUP)]);
        }
        let ups: Vec<INPUT> = self.mods.iter().rev().map(|m| vk_input(m.vk(), *m == Mod::Win, true)).collect();
        let _ = emit(&ups);
        let _ = send::modifiers_up();
    }
}

/// Physical drag on the focus-session window. `from`/`to` (and any `path` points) are window-local
/// frame points scaled to screen pixels against the live DWM rect. Returns `via:"send-input"`.
pub fn physical_drag(
    win: &Win,
    from: (f64, f64),
    to: (f64, f64),
    path: Option<&[(f64, f64)]>,
    size: Option<(f64, f64)>,
    modifiers: &[String],
) -> Reply {
    let mods: Vec<Mod> = modifiers
        .iter()
        .map(|m| super::keyname::modifier(m).ok_or_else(|| format!("invalid-args: unknown modifier: {m}")))
        .collect::<Result<_, _>>()?;
    if mods.contains(&Mod::Win) {
        return Err("needs-focus: the Windows key acts only through real input".into());
    }
    foreground::ensure_for_click(win.hwnd)?;
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;

    let start = verify::scale_point(win, size, from)?;
    let end = verify::scale_point(win, size, to)?;
    let middle: Vec<(i32, i32)> = path
        .unwrap_or(&[])
        .iter()
        .map(|p| verify::scale_point(win, size, *p))
        .collect::<Result<_, _>>()?;

    // Full route: start, explicit path points, end. No explicit path -> 32-step straight line.
    let route: Vec<(i32, i32)> = if middle.is_empty() {
        drag_steps(start, end, 32)
    } else {
        let mut r = Vec::with_capacity(middle.len() + 2);
        r.push(start);
        r.extend(middle);
        if r.last() != Some(&end) {
            r.push(end);
        }
        r
    };

    let mut guard = DragGuard { held: true, mods: mods.clone() };
    if !mods.is_empty() {
        let downs: Vec<INPUT> = mods.iter().map(|m| vk_input(m.vk(), *m == Mod::Win, false)).collect();
        emit(&downs)?;
    }

    position_cursor(start.0, start.1)?;
    sleep(Duration::from_millis(60));
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    // Abort before button-down when the cursor, foreground or window under the start point drifted.
    super::mouse::press_ready(win, start.0, start.1)?;
    emit(&[button_event(MOUSEEVENTF_LEFTDOWN)])?;
    // XAML title bars (Calculator) need the button-down to settle and pass the system drag threshold
    // before the interpolated path, and a beat before release to hit-test the drop target.
    sleep(Duration::from_millis(70));
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;

    for &(x, y) in route.iter().skip(1) {
        crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
        emit(&[mouse_event(x, y, MOUSEEVENTF_MOVE)])?;
        sleep(Duration::from_millis(14));
    }
    position_cursor(end.0, end.1)?;
    sleep(Duration::from_millis(100));
    emit(&[button_event(MOUSEEVENTF_LEFTUP)])?;
    guard.held = false;

    let mut out = Map::new();
    out.insert("via".into(), Value::String("send-input".into()));
    out.insert("method".into(), Value::String("mouse".into()));
    out.insert("from".into(), Value::Array(vec![Value::from(start.0), Value::from(start.1)]));
    out.insert("to".into(), Value::Array(vec![Value::from(end.0), Value::from(end.1)]));
    out.insert("points".into(), Value::from(route.len() as i64));
    out.insert("verified".into(), Value::Bool(false));
    out.insert("effect".into(), Value::String("unknown".into()));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drag_steps_cover_endpoints_with_at_least_sixteen_moves() {
        let pts = drag_steps((0, 0), (100, 40), 32);
        assert_eq!(pts.len(), 33);
        assert_eq!(pts.first(), Some(&(0, 0)));
        assert_eq!(pts.last(), Some(&(100, 40)));
        assert!(pts.len() - 2 >= 16, "need at least 16 intermediate moves");
        let short = drag_steps((0, 0), (10, 10), 0);
        assert_eq!(short.len(), 2);
    }
}
