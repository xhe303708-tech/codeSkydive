//! Starting an app that is not running, without activating it where Windows allows.

use super::{apps, geom};
use crate::appname::{self, AppQuery};
use crate::error::OpError;
use std::time::{Duration, Instant};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_LOCAL_SERVER};
use windows::Win32::System::Threading::GetProcessId;
use windows::Win32::UI::Shell::{
    ApplicationActivationManager, IApplicationActivationManager, ShellExecuteExW, AO_NOERRORUI, SEE_MASK_FLAG_NO_UI,
    SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE;

/// Result of `open_app`: resolved app identity and its main window, if one appeared.
pub struct OpenedApp {
    pub app: String,
    pub name: String,
    pub pid: Option<u32>,
    pub window: Option<HWND>,
}

fn looks_like_url(q: &str) -> bool {
    ["http://", "https://", "mailto:", "file:", "ws://", "wss://"].iter().any(|p| q.starts_with(p))
}

/// Starts the target natively (`ShellExecuteExW` / `ActivateApplication`) and waits up to
/// `wait_ms` for a main window. Resolves the real app pid (not just a launcher stub); the
/// caller brings it to the foreground when `front` was requested.
pub fn open_app(raw: &str, wait_ms: u64) -> Result<OpenedApp, OpError> {
    let q = raw.trim();
    let parsed = appname::parse(q);
    let started_pid: Option<u32> = if looks_like_url(q) {
        shell_execute(q)?
    } else {
        match &parsed {
            Some(AppQuery::Aumid(a)) => Some(activate_aumid(a)?),
            Some(AppQuery::ExePath(p)) => shell_execute(p)?,
            _ => shell_execute(q)?,
        }
    };

    let deadline = Instant::now() + Duration::from_millis(wait_ms.max(200));
    let mut found: Option<apps::ResolvedApp> = None;
    while Instant::now() < deadline {
        if let Some(pid) = started_pid {
            if let Some(w) = geom::main_window(pid) {
                found = Some(apps::make(pid, geom::class_name(w)));
                break;
            }
        }
        let btarget = super::resolve::browser_target(q);
        if btarget.is_some() || looks_like_url(q) {
            let exe_s = btarget.map(|(_, e)| e)
                .or_else(|| super::resolve::browser_target("browser").map(|(_, e)| e));
            if let Some(es) = exe_s {
                if let Some(a) = super::resolve::running_by_exe(&es) {
                    found = Some(a);
                    break;
                }
            }
        }
        if let Some(key) = super::resolve::common_app_exe(q) {
            if let Ok(Some(a)) = apps::find_running(key) {
                found = Some(a);
                break;
            }
        }
        if let Ok(Some(a)) = apps::find_running(q) {
            found = Some(a);
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }

    match found {
        Some(a) => {
            let app = a.image.trim_end_matches(".exe").to_lowercase();
            let name = geom::image_path(a.pid)
                .and_then(|p| geom::file_description(&p))
                .filter(|d| !d.is_empty())
                .unwrap_or_else(|| a.image.clone());
            Ok(OpenedApp { app, name, pid: Some(a.pid), window: a.hwnd })
        }
        None => {
            let canon = super::resolve::common_app_exe(q)
                .map(|e| e.trim_end_matches(".exe").to_string())
                .unwrap_or_else(|| q.to_lowercase());
            Ok(OpenedApp {
                app: if looks_like_url(q) { "browser".into() } else { canon },
                name: q.to_string(),
                pid: started_pid,
                window: None,
            })
        }
    }
}

/// Runs an exe path or an image name the shell can find (App Paths, PATH). Returns the started
/// pid when the shell reports one (a stub such as Windows 11 `notepad.exe` may exit at once).
pub fn shell_execute(file: &str) -> Result<Option<u32>, OpError> {
    let wfile = HSTRING::from(file);
    let verb = HSTRING::from("open");
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(wfile.as_ptr()),
        nShow: SW_SHOWNOACTIVATE.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| OpError::NotFound(format!("cannot start {file}: {}", e.message())))?;
    if info.hProcess.is_invalid() {
        return Ok(None);
    }
    let pid = unsafe { GetProcessId(info.hProcess) };
    let _ = unsafe { CloseHandle(info.hProcess) };
    Ok((pid != 0).then_some(pid))
}

/// Starts a packaged app by AppUserModelID. Windows activates it; the caller restores the
/// previous foreground window and reports `focusTaken`.
pub fn activate_aumid(aumid: &str) -> Result<u32, OpError> {
    let mgr: IApplicationActivationManager =
        unsafe { CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER) }?;
    let id = HSTRING::from(aumid);
    unsafe { mgr.ActivateApplication(PCWSTR(id.as_ptr()), PCWSTR::null(), AO_NOERRORUI) }
        .map_err(|e| OpError::NotFound(format!("cannot start {aumid}: {}", e.message())))
}
