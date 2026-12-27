//! `resolve` op: generic aliases (browser zh/en) and the shared reply shape for resolved apps.

use super::apps::{self, ResolvedApp};
use super::geom;
use crate::error::OpError;
use serde_json::{json, Map, Value};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY, KEY_READ, RegCloseKey, RegOpenKeyExW, RegQueryValueExW};

/// Bind an explicit `window` HWND (+ optional asserted owner `pid`) onto the resolved app so
/// `frame`/`ax`/`element`/input target that exact window (e.g. Progman desktop owned by shell explorer).
pub fn bind_window(req: &Map<String, Value>, app: &mut ResolvedApp) {
    let Some(wid) = req.get("window").and_then(Value::as_i64) else { return };
    let h = geom::hwnd_from(wid);
    if !geom::is_window(h) { return; }
    let owner = geom::owner_pid(h);
    let asserted = req.get("pid").and_then(Value::as_u64).map(|p| p as u32);
    if owner == app.pid || asserted == Some(owner) {
        app.hwnd = Some(h);
        app.pid = owner;
    }
}

/// Canonical app id: lower-case image name without `.exe`.
fn canonical(app: &ResolvedApp) -> String {
    app.image.trim_end_matches(".exe").to_lowercase()
}

/// Human-readable name: FileDescription, else the image name.
pub fn display_name(app: &ResolvedApp) -> String {
    if app.image == "taskbar.exe" {
        return "Taskbar".into();
    }
    geom::image_path(app.pid)
        .and_then(|p| geom::file_description(&p))
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| app.image.clone())
}

/// Shared `resolve`/`raise` reply shape for a resolved app.
pub fn app_reply(app: &ResolvedApp, running: bool) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("ok".into(), Value::Bool(true));
    m.insert("app".into(), Value::String(canonical(app)));
    m.insert("name".into(), Value::String(display_name(app)));
    m.insert("pid".into(), json!(app.pid));
    m.insert("window".into(), json!(app.hwnd.map(geom::hwnd_id)));
    m.insert("running".into(), Value::Bool(running));
    m
}

/// Generic browser aliases, case-insensitive, zh/en.
const BROWSER_ALIASES: &[&str] = &[
    "browser", "浏览器", "瀏覽器", "默认浏览器", "預設瀏覽器", "web browser", "web-browser", "web_browser",
];

/// Reads the default `https` handler ProgId from `UserChoice` (best effort).
fn reg_progid() -> Option<String> {
    unsafe {
        let mut hk = HKEY::default();
        let path = HSTRING::from(r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice");
        if !RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(path.as_ptr()), None, KEY_READ, &mut hk).is_ok() {
            return None;
        }
        let mut len = 0u32;
        let _ = RegQueryValueExW(hk, PCWSTR::null(), None, None, None, Some(&mut len));
        let mut buf = vec![0u16; (len as usize / 2) + 1];
        let ok = RegQueryValueExW(
            hk,
            PCWSTR::null(),
            None,
            None,
            Some(buf.as_mut_ptr() as *mut u8),
            Some(&mut len),
        )
        .is_ok();
        let _ = RegCloseKey(hk);
        if !ok {
            return None;
        }
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..n]))
    }
}

/// ProgId -> (canonical id, executable image name).
fn browser_for(progid: &str) -> (String, String) {
    match progid.to_ascii_lowercase().as_str() {
        "msedgehtm" => ("msedge".into(), "msedge.exe".into()),
        "chromehtml" => ("chrome".into(), "chrome.exe".into()),
        "firefoxurl" | "firefoxhtml" => ("firefox".into(), "firefox.exe".into()),
        "bravehtml" => ("brave".into(), "brave.exe".into()),
        "operastable" => ("opera".into(), "opera.exe".into()),
        other => (other.to_string(), format!("{other}.exe")),
    }
}

/// Resolves a generic browser alias to the default browser's (canonical, exe) pair.
pub(crate) fn browser_target(raw: &str) -> Option<(String, String)> {
    let q = raw.trim().to_lowercase();
    if !BROWSER_ALIASES.contains(&q.as_str()) {
        return None;
    }
    reg_progid().map(|p| browser_for(&p))
}

pub(crate) fn running_by_exe(exe: &str) -> Option<ResolvedApp> {
    // Delegate to find_running so `pick` prefers windowed, drivable processes over background ones.
    apps::find_running(&exe.to_lowercase()).ok().flatten()
}

/// Common shell aliases whose short name is neither the image name nor an exact window title.
pub(crate) fn common_app_exe(raw: &str) -> Option<&'static str> {
    match raw.trim().to_lowercase().as_str() {
        "calc" | "calculator" | "calculatorapp" | "计算器" | "計算機" => Some("calculatorapp.exe"),
        "notepad" | "记事本" | "記事本" => Some("notepad.exe"),
        _ => None,
    }
}

fn offline_reply(app: &str, name: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("ok".into(), Value::Bool(true));
    m.insert("app".into(), Value::String(app.to_string()));
    m.insert("name".into(), Value::String(name.to_string()));
    m.insert("pid".into(), Value::Null);
    m.insert("window".into(), Value::Null);
    m.insert("running".into(), Value::Bool(false));
    m
}

/// `resolve`: locate a running app without launching it. Browser aliases resolve through the
/// default `https` handler; other names go through the existing running-process lookup.
pub fn resolve_reply(raw: &str) -> Result<Map<String, Value>, OpError> {
    let trimmed = raw.trim();
    if apps::is_taskbar_query(trimmed) {
        return Ok(app_reply(&apps::taskbar_app()?, true));
    }
    if let Some((canon, exe)) = browser_target(trimmed) {
        if let Some(app) = running_by_exe(&exe) {
            let mut m = app_reply(&app, true);
            m.insert("app".into(), Value::String(canon));
            return Ok(m);
        }
        let mut m = Map::new();
        m.insert("ok".into(), Value::Bool(true));
        m.insert("app".into(), Value::String(canon));
        m.insert("name".into(), Value::String(exe));
        m.insert("pid".into(), Value::Null);
        m.insert("window".into(), Value::Null);
        m.insert("running".into(), Value::Bool(false));
        return Ok(m);
    }
    if let Some(exe) = common_app_exe(trimmed) {
        return Ok(match running_by_exe(exe) {
            Some(app) => app_reply(&app, true),
            None => offline_reply(&exe.trim_end_matches(".exe"), exe),
        });
    }
    match apps::find_running(trimmed)? {
        Some(app) => Ok(app_reply(&app, true)),
        None => Ok(offline_reply(&trimmed.to_lowercase(), trimmed)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn common_aliases_map_to_images() {
        assert_eq!(common_app_exe("calc"), Some("calculatorapp.exe"));
        assert_eq!(common_app_exe("计算器"), Some("calculatorapp.exe"));
        assert_eq!(common_app_exe("Notepad"), Some("notepad.exe"));
        assert_eq!(common_app_exe("browser"), None);
    }
}
