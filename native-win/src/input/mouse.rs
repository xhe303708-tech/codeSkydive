//! Physical mouse clicks through `SendInput` on the foreground session (plan 5.1/5.3).
//!
//! The cursor is placed with `SetCursorPos` and verified by `GetCursorPos`; an absolute
//! `SendInput` virtual-desktop move is the fallback. Modifiers are held with a Drop guard so a
//! pressed key is always released, even on error.

use super::keyname::Mod;
use super::{send, Reply, Win};
use serde_json::{Map, Value};
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetCursorPos, GetForegroundWindow, SetCursorPos, WindowFromPoint, GA_ROOT,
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

fn mouse_event(x: i32, y: i32, flags: MOUSE_EVENT_FLAGS, data: i32) -> INPUT {
    let (vx, vy, vw, vh) = unsafe {
        (
            windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
                windows::Win32::UI::WindowsAndMessaging::SM_XVIRTUALSCREEN,
            ),
            windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
                windows::Win32::UI::WindowsAndMessaging::SM_YVIRTUALSCREEN,
            ),
            windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
                windows::Win32::UI::WindowsAndMessaging::SM_CXVIRTUALSCREEN,
            ),
            windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
                windows::Win32::UI::WindowsAndMessaging::SM_CYVIRTUALSCREEN,
            ),
        )
    };
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: send::abs_coord(x, vx, vw),
                dy: send::abs_coord(y, vy, vh),
                mouseData: data as u32,
                dwFlags: flags | MOUSEEVENTF_MOVE | MOUSEEVENTF_VIRTUALDESK | windows::Win32::UI::Input::KeyboardAndMouse::MOUSEEVENTF_ABSOLUTE,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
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

/// Pure event plan for `count` clicks: alternating down/up pairs, one per click, at one point.
fn click_sequence(count: u32) -> Vec<(bool, u32)> {
    let n = count.max(1);
    (0..n).flat_map(|i| [(true, i), (false, i)]).collect()
}

/// Move the real cursor to screen `(x, y)`; `SetCursorPos` first, `SendInput` absolute fallback.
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
        emit(&[mouse_event(x, y, MOUSE_EVENT_FLAGS(0), 0)])?;
    }
    Ok(())
}

/// Re-checks the invariants right before a physical button-down: the cursor still sits on the
/// intended point, the foreground window belongs to the target app (when required), and the
/// window the mouse would hit at that point is the target app's. Anything else aborts BEFORE
/// any button event is sent, so input can never land on the wrong window.
pub fn press_ready(win: &Win, sx: i32, sy: i32) -> Result<(), String> {
    press_ready_impl(win, sx, sy, true)
}

fn press_ready_impl(win: &Win, sx: i32, sy: i32, require_foreground: bool) -> Result<(), String> {
    let mut p = POINT::default();
    let got = unsafe { GetCursorPos(&mut p) }.is_ok() && p.x == sx && p.y == sy;
    if !got {
        return Err(format!(
            "cursor-verify: cursor did not land on [{sx}, {sy}] (at [{}, {}]); nothing was clicked",
            p.x, p.y
        ));
    }
    if require_foreground {
        let fg = unsafe { GetForegroundWindow() };
        if fg.0.is_null() || crate::win::geom::owner_pid(fg) != win.pid {
            return Err("focus-changed: another window took the foreground before the click; nothing was clicked".into());
        }
    }
    // One of codeSkydive's own cards/badges over the point gets a short bounded wait to dodge;
    // another app's window over the point is never clicked through.
    let deadline = Instant::now() + Duration::from_millis(320);
    loop {
        if crate::win::cancel::is_cancelled() { return Err("cancelled: request cancelled".into()); }
        let under = unsafe { WindowFromPoint(POINT { x: sx, y: sy }) };
        if under.0.is_null() {
            return Ok(());
        }
        let root = unsafe { GetAncestor(under, GA_ROOT) };
        let root = if root.0.is_null() { under } else { root };
        let pid = crate::win::geom::owner_pid(root);
        if pid == win.pid {
            return Ok(());
        }
        let image = crate::win::geom::image_path(pid).unwrap_or_default();
        if crate::cover::is_own_image(&image) {
            if Instant::now() < deadline {
                sleep(Duration::from_millis(20));
                continue;
            }
            return Err(format!(
                "covered: codeSkydive's own window {} still lies over [{sx}, {sy}] after 320 ms; nothing was clicked",
                image.rsplit(['\\', '/']).next().unwrap_or(&image)
            ));
        }
        let name = image.rsplit(['\\', '/']).next().unwrap_or(&image).to_string();
        return Err(format!("covered: [{sx}, {sy}] is under {name} (pid {pid}), not {}; nothing was clicked", win.image));
    }
}

struct ModGuard {
    mods: Vec<Mod>,
}

impl ModGuard {
    fn press(mods: &[Mod]) -> Result<Self, String> {
        let downs: Vec<INPUT> = mods.iter().map(|m| vk_input(m.vk(), *m == Mod::Win, false)).collect();
        emit(&downs)?;
        Ok(Self { mods: mods.to_vec() })
    }
}

impl Drop for ModGuard {
    fn drop(&mut self) {
        let ups: Vec<INPUT> = self.mods.iter().rev().map(|m| vk_input(m.vk(), *m == Mod::Win, true)).collect();
        let _ = emit(&ups);
    }
}

/// Physical click at screen coordinates. Returns `via: "send-input"` and the screen point.
/// `hold_ms` is how long the button stays pressed between down and up: WinUI/XAML/Chromium
/// controls drop a click whose press lasts under a couple of milliseconds, so the router's
/// default (22 ms) must reach this path instead of collapsing to ~0 ms.
fn physical_click_impl(
    win: &Win,
    sx: i32,
    sy: i32,
    button: &str,
    count: u32,
    hold_ms: u32,
    modifiers: &[String],
    taskbar: bool,
) -> Reply {
    let mods: Vec<Mod> = modifiers
        .iter()
        .map(|m| super::keyname::modifier(m).ok_or_else(|| format!("invalid-args: unknown modifier: {m}")))
        .collect::<Result<_, _>>()?;
    if mods.contains(&Mod::Win) {
        return Err("needs-focus: the Windows key acts only through real input".into());
    }
    let (down, up) = match button {
        "left" => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        b => return Err(format!("invalid-args: unknown button: {b}")),
    };
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    position_cursor(sx, sy)?;
    sleep(Duration::from_millis(12));
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    // Re-validate cursor, foreground and hit target right before pressing: a focus steal or a
    // cover between focus setup and SendInput must abort instead of clicking the wrong window.
    press_ready_impl(win, sx, sy, !taskbar)?;

    let _guard = ModGuard::press(&mods)?;
    let total = count.max(1);
    let hold = Duration::from_millis((hold_ms.min(5000)) as u64);
    for (is_down, i) in click_sequence(total) {
        crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
        let flag = if is_down { down } else { up };
        emit(&[mouse_event(sx, sy, flag, 0)])?;
        if is_down && hold_ms > 0 {
            // Keep the button pressed so the target control sees a real down/up pair.
            if let Err(e) = crate::win::cancel::sleep(hold) {
                let _ = emit(&[mouse_event(sx, sy, up, 0)]);
                return Err(e.to_string());
            }
        }
        if !is_down && i + 1 < total {
            // 90 ms inter-click: above the 50 ms anti-bounce floor, well under the 500 ms
            // Windows default double-click threshold, so apps register a genuine double click.
            sleep(Duration::from_millis(90));
        }
    }

    let mut out = Map::new();
    out.insert("via".into(), Value::String("send-input".into()));
    out.insert("method".into(), Value::String("mouse".into()));
    out.insert("point".into(), Value::Array(vec![Value::from(sx), Value::from(sy)]));
    out.insert("button".into(), Value::String(button.into()));
    out.insert("count".into(), Value::from(total));
    Ok(out)
}

pub fn physical_click(
    win: &Win,
    sx: i32,
    sy: i32,
    button: &str,
    count: u32,
    hold_ms: u32,
    modifiers: &[String],
) -> Reply {
    physical_click_impl(win, sx, sy, button, count, hold_ms, modifiers, false)
}

/// A real click on the taskbar. The shell may be behind another app, but the click's point and hit
/// target are still verified against the taskbar window; the shell itself performs the app activation,
/// so no temporary focus session or post-click foreground restore is involved.
pub fn physical_click_taskbar(
    win: &Win,
    sx: i32,
    sy: i32,
    button: &str,
    count: u32,
    hold_ms: u32,
    modifiers: &[String],
) -> Reply {
    physical_click_impl(win, sx, sy, button, count, hold_ms, modifiers, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_sequence_pairs_down_up_per_click() {
        // A double-click (count 2) sends two down/up pairs at the same point.
        assert_eq!(
            click_sequence(2),
            vec![(true, 0), (false, 0), (true, 1), (false, 1)]
        );
        assert_eq!(click_sequence(0).len(), 2);
        assert_eq!(click_sequence(3).len(), 6);
    }
}
