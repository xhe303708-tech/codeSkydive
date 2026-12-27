//! Windows side of the helper: session checks, pipe server, worker thread and the ops.

pub mod annotate;
pub mod apps;
pub mod args;
pub mod cancel;
pub mod capture;
pub mod capture_pool;
pub mod display;
pub mod focus;
pub mod frame;
pub mod geom;
pub mod launch;
pub mod marks;
pub mod ocr;
pub mod pipe;
pub mod printwin;
pub mod quit;
pub mod resolve;
pub mod restore;
pub mod router;
pub mod router_input;
mod router_uia;
pub mod session;
pub mod shared;
pub mod som;
pub mod uia;
pub mod uia_live;
pub mod worker;

/// Parses CLI args: `--pipe <path>` overrides the env/default pipe; `--admin-elevated` enables
/// the admin pipe hardening (client SID + integrity check) before serving connections.
fn cli_args() -> (Option<String>, bool) {
    let mut it = std::env::args().skip(1);
    let mut pipe: Option<String> = None;
    let mut admin = false;
    while let Some(a) = it.next() {
        match a.as_str() {
            "--pipe" => pipe = it.next(),
            "--admin-elevated" => admin = true,
            _ => {}
        }
    }
    (pipe, admin)
}

pub fn run() -> i32 {
    unsafe {
        let _ = windows::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(windows::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let (cli_pipe, admin) = cli_args();
    if admin {
        pipe::set_admin_mode(true);
    }
    let user = session::user_name();
    let path = cli_pipe
        .or_else(|| crate::env_compat::var("CODESKYDIVE_NATIVE_SOCK").ok())
        .unwrap_or_else(|| pipe::default_path(&user));
    pipe::set_pipe_path(&path);
    let Some(_instance) = session::single_instance(&path) else {
        return 0; // Another helper serves this pipe.
    };
    display::watch();
    crate::input::idle::start();
    let Some(sid) = session::user_sid() else {
        session::log("cannot read the user SID");
        return 1;
    };
    session::log(&format!(
        "listening on {path} (session {}, interactive {}, integrity {}{})",
        session::session_id(),
        session::interactive(),
        session::integrity_name(session::own_integrity()),
        if admin { ", admin-elevated" } else { "" }
    ));
    let worker = worker::start();
    match pipe::serve(&path, &sid, worker) {
        Ok(()) => 0,
        Err(e) => {
            session::log(&e);
            // A second server on the same pipe means another helper already answers.
            0
        }
    }
}
