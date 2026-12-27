//! Physical keyboard entry on the foreground session (plan 5.1/5.3).
//!
//! Unicode text goes through `SendInput` `KEYEVENTF_UNICODE`; CJK/non-ASCII or long text goes
//! through the clipboard (`CF_UNICODETEXT` -> Ctrl+V -> restore previous clipboard text). The
//! previous clipboard content is restored after the paste has landed (>= 180 ms).

use super::send;
use super::{Reply, Win};
use serde_json::{Map, Value};
use std::time::Duration;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL};
use windows::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};
use windows::Win32::System::Ole::CF_UNICODETEXT;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP, VIRTUAL_KEY,
};

/// `true` when auto routing should paste via the clipboard: any non-ASCII char or 12+ chars.
pub fn prefers_clipboard(text: &str) -> bool {
    let mut chars = text.chars();
    chars.clone().count() >= 12 || chars.any(|c| (c as u32) > 0x7F)
}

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

fn vk(vk: u16, up: bool) -> INPUT {
    let flags = if up { KEYBD_EVENT_FLAGS(KEYEVENTF_KEYUP.0) } else { KEYBD_EVENT_FLAGS(0) };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

fn read_clipboard() -> Option<String> {
    unsafe {
        if OpenClipboard(None).is_err() {
            return None;
        }
        let h = GetClipboardData(CF_UNICODETEXT.0 as u32).ok();
        let s = h.and_then(|h| {
            if h.is_invalid() {
                return None;
            }
            let g = HGLOBAL(h.0);
            let p = GlobalLock(g) as *const u16;
            if p.is_null() {
                return None;
            }
            let len = (0..).take_while(|i| *p.add(*i) != 0).count();
            let v = String::from_utf16_lossy(std::slice::from_raw_parts(p, len));
            let _ = GlobalUnlock(g);
            Some(v)
        });
        let _ = CloseClipboard();
        s
    }
}

fn set_clipboard(text: &str) -> Result<(), String> {
    unsafe {
        OpenClipboard(None).map_err(|e| format!("OpenClipboard: {e}"))?;
        let wide: Vec<u16> = text.encode_utf16().chain([0u16]).collect();
        let h = GlobalAlloc(GMEM_MOVEABLE, wide.len() * 2).map_err(|e| format!("GlobalAlloc: {e}"))?;
        let p = GlobalLock(h) as *mut u16;
        std::ptr::copy_nonoverlapping(wide.as_ptr(), p, wide.len());
        let _ = GlobalUnlock(h);
        let _ = EmptyClipboard();
        let owned = SetClipboardData(CF_UNICODETEXT.0 as u32, Some(HANDLE(h.0)));
        let _ = CloseClipboard();
        if let Err(e) = owned {
            let _ = GlobalFree(Some(h));
            return Err(format!("SetClipboardData: {e}"));
        }
    }
    Ok(())
}

fn paste_via_clipboard(text: &str) -> Result<(), String> {
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    let prev = read_clipboard();
    set_clipboard(text)?;
    // Ctrl+V: hold Ctrl, press V, release V, release Ctrl.
    emit(&[vk(0x11, false), vk(b'V' as u16, false), vk(b'V' as u16, true), vk(0x11, true)])?;
    let _ = crate::win::cancel::sleep(Duration::from_millis(200));
    if let Some(prev) = prev {
        let _ = set_clipboard(&prev);
    }
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    Ok(())
}

/// Type `text` on the foreground window. `method` is `auto` | `clipboard` | `unicode`.
/// Reply always carries `via:"send-input"`; the concrete mechanism is in `method`.
pub fn physical_type(_win: &Win, text: &str, method: &str) -> Reply {
    crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
    let want_clipboard = match method {
        "unicode" => false,
        "clipboard" => true,
        _ => prefers_clipboard(text),
    };
    let mut used: &str = if want_clipboard { "clipboard" } else { "unicode" };
    let mut note: Option<String> = None;
    if want_clipboard {
        match paste_via_clipboard(text) {
            Ok(()) => {}
            Err(e) => {
                note = Some(format!("clipboard paste failed ({e}); fell back to unicode SendInput"));
                send::text(text)?;
                used = "unicode";
            }
        }
    } else {
        send::text(text)?;
    }
    let mut out = Map::new();
    out.insert("via".into(), Value::String("send-input".into()));
    out.insert("method".into(), Value::String(used.into()));
    out.insert("verified".into(), Value::Bool(false));
    if let Some(n) = note {
        out.insert("note".into(), Value::String(n));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_choice_rules() {
        assert!(prefers_clipboard("你好，世界"));
        assert!(prefers_clipboard("abcdefghijkl")); // 12 chars
        assert!(!prefers_clipboard("hello"));
        assert!(!prefers_clipboard("abcdefghijk")); // 11 ascii
    }
}
