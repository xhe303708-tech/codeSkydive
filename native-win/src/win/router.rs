//! Op dispatch, mirroring native/Sources/OSDNative/Router.swift. Input ops are in router_input.rs.

use super::apps::{self, ResolvedApp};
use super::args::{int_of, str_of, Req};
use super::capture::{self, Captured, Gpu};
use super::frame;
use super::launch;
use super::ocr::Ocr;
use super::resolve;
use super::uia::{self, Uia};
use super::shared;
use super::{display, geom, quit, session};
use crate::error::{OpError, OpResult};
use serde_json::{json, Map, Value};
use std::time::Duration;
use windows::Win32::Foundation::HWND;

pub struct Router {
    pub(super) uia: Option<Uia>,
    pub(crate) gpu: Option<Gpu>,
    pub(crate) ocr: Ocr,
}

fn ok(pairs: Value) -> OpResult {
    match pairs {
        Value::Object(m) => Ok(m),
        _ => Ok(Map::new()),
    }
}

/// Health reply shared by the worker path and the pipe reader's control fast path.
/// `uia` is capability metadata only; the live UIA probe remains a separate op.
pub fn health_map(uia: bool) -> OpResult {
    let own = session::own_integrity();
    ok(json!({
        "pid": std::process::id(),
        "platform": "win32",
        "interactive": session::interactive(),
        "session": session::session_id(),
        "integrity": session::integrity_name(own),
        "elevated": own > 0x2000,
        "uia": uia,
        "display": display::state(),
        "version": env!("CARGO_PKG_VERSION"),
        "concurrent": true,
        "pipe": super::pipe::current_pipe(),
    }))
}

impl Router {
    pub fn new() -> Router {
        Router { uia: Uia::new().map_err(|e| session::log(&format!("UIA: {e}"))).ok(), gpu: None, ocr: Ocr::new() }
    }

    pub fn handle(&mut self, req: &Req) -> OpResult {
        crate::win::cancel::checkpoint()?;
        let op = str_of(req, "op").ok_or_else(|| OpError::InvalidArgs("missing op".into()))?;
        match op {
            "ping" | "health" => return self.health(),
            "reset" => return self.reset(req),
            _ => {}
        }
        if !session::interactive() {
            return Err(OpError::Permission("no-desktop".into()));
        }
        // Ops that do not resolve an existing app through the generic launch path.
        match op {
            "focus_session" => return self.focus_session(req),
            "resolve" => return resolve::resolve_reply(str_of(req, "app").unwrap_or("")),
        "idle_state" => return Ok(crate::input::brief_focus::idle_state_map()),
            "release_inputs" => return Ok(crate::input::release_inputs_map()),
            "raise" => return self.raise_op(req),
            "open" => return self.open_op(req),
            "hit_test" => return self.hit_test(req),
            "helper_exit" => return self.helper_exit(),
            _ => {}
        }
        // Never launch the app for these two (no apps::resolve).
        match op {
            "pid" => return quit::pid(str_of(req, "app").unwrap_or("")),
            "quit" => {
                let raw = str_of(req, "app").unwrap_or("");
                let pid = apps::find_running(raw).ok().flatten().map(|a| a.pid);
                let out = quit::quit(raw, int_of(req, "timeout_ms").unwrap_or(5000))?;
                if out.get("state").and_then(Value::as_str) == Some("quit") {
                    if let Some(p) = pid {
                        shared::forget_frames(Some(p));
                    }
                }
                return Ok(out);
            }
            _ => {}
        }
        let mut app = apps::resolve(str_of(req, "app").unwrap_or(""))?;
        resolve::bind_window(req, &mut app);
        crate::win::cancel::checkpoint()?;
        let mut out = match op {
            "ax" => {
                self.check_integrity(&app)?;
                let text = self.uia()?.dump(&app)?;
                ok(json!({ "text": text }))
            }
            "frame" => frame::frame_op(self, &mut app, req),
            "hash" => {
                let cap = self.capture(&mut app)?;
                ok(json!({ "hash": cap.image.hash() }))
            }
            "window" => {
                let h = crate::win::restore::unminimize(&mut app)?;
                let r = geom::frame_rect(h);
                ok(json!({ "x": r.left, "y": r.top, "width": r.right - r.left, "height": r.bottom - r.top, "windowId": geom::hwnd_id(h), "title": geom::title(h) }))
            }
            "element" => self.element(&app, req),
            // Where typed text would go: the service refuses to type into a password box (src/secrets/field.js).
            "typetarget" => {
                let (found, secure, role) = self.uia()?.focus(&app)?;
                ok(json!({ "found": found, "secure": secure, "role": role }))
            }
            "click" | "drag" | "scroll" | "type" | "key" => {
                self.check_integrity(&app)?;
                self.input(op, &app, req)
            }
            _ => Err(OpError::InvalidArgs(format!("unknown op: {op}"))),
        }?;
        if app.focus_taken {
            out.insert("focusTaken".into(), Value::Bool(true));
        }
        Ok(out)
    }

    fn health(&self) -> OpResult { health_map(self.uia.is_some()) }

    /// End of a request: drops the window bindings of `app` only when it names one (requests on
    /// other apps may still run), else of every app. Never launches the app. Element indices stay
    /// valid until the next `ax` of that app; those of apps that quit go.
    fn reset(&mut self, req: &Req) -> OpResult {
        crate::input::reset();
        match str_of(req, "app").filter(|a| !a.is_empty()) {
            Some(a) => {
                let mut pid = None;
                if let Ok(Some(app)) = apps::find_running(a) {
                    pid = Some(app.pid);
                    shared::forget_frames(Some(app.pid));
                }
                // An auto-started foreground session (ensure_for_click) ends with its request and
                // gives the user's previous window back; explicit focus_session sessions stay.
                crate::input::foreground::end_auto(pid);
            }
            None => {
                shared::forget_frames(None);
                crate::input::foreground::end_auto(None);
            }
        }
        let alive: std::collections::HashSet<u32> = apps::processes().into_iter().map(|(p, _)| p).collect();
        Uia::prune(|pid| alive.contains(&pid));
        Ok(Map::new())
    }

    pub(super) fn uia(&mut self) -> Result<&mut Uia, OpError> {
        if self.uia.is_none() {
            self.uia = Some(Uia::new()?);
        }
        Ok(self.uia.as_mut().unwrap())
    }

    /// UIPI: a medium-integrity helper cannot drive an elevated window.
    fn check_integrity(&self, app: &ResolvedApp) -> Result<(), OpError> {
        match session::integrity_of(app.pid) {
            Some(r) if r <= session::own_integrity() => Ok(()),
            _ => Err(OpError::Permission(format!("elevated ({})", app.image))),
        }
    }

    fn capture(&mut self, app: &mut ResolvedApp) -> Result<Captured, OpError> {
        let h = crate::win::restore::unminimize(app)?;
        if self.gpu.is_none() {
            self.gpu = Gpu::new().map_err(|e| session::log(&format!("GPU: {e}"))).ok();
        }
        capture::capture(self.gpu.as_ref(), h)
    }

    /// `focus_session`: foreground session lifecycle, delegated to the input layer (Lane 1).
    fn focus_session(&mut self, req: &Req) -> OpResult {
        // Focus changes may run alone: no other input or focus restore interleaves.
        let _alone = shared::GATE.exclusive();
        crate::win::cancel::checkpoint()?;
        let v = crate::input::foreground::focus_session_op(req);
        Ok(match v {
            Value::Object(m) => m,
            other => { let mut m = Map::new(); m.insert("result".into(), other); m }
        })
    }

    /// `raise`: resolve a running app, unminimize it, bring it forward via the focus session.
    fn raise_op(&mut self, req: &Req) -> OpResult {
        let raw = str_of(req, "app").unwrap_or("");
        let mut app = apps::find_running(raw)?.ok_or_else(|| OpError::NotFound(format!("no running app named {raw}")))?;
        let _alone = shared::GATE.exclusive();
        crate::win::cancel::checkpoint()?;
        let h = crate::win::restore::unminimize_locked(&mut app)?;
        let mut sr = Req::new();
        sr.insert("action".into(), Value::String("begin".into()));
        sr.insert("window".into(), json!(geom::hwnd_id(h)));
        let v = crate::input::foreground::focus_session_op(&sr);
        let mut out = resolve::app_reply(&app, true);
        if let Value::Object(s) = v { for (k, val) in s { if k != "ok" { out.insert(k, val); } } }
        Ok(out)
    }

    /// `open`: start target natively, wait 3 s for a main window, resolve real pid, optional foreground.
    fn open_op(&mut self, req: &Req) -> OpResult {
        let raw = str_of(req, "app").unwrap_or("");
        let front = req.get("front").and_then(Value::as_bool).unwrap_or(false);
        crate::win::cancel::checkpoint()?;
        let opened = launch::open_app(raw, 3_000)?;
        crate::win::cancel::checkpoint()?;
        let mut out = Map::new();
        out.insert("ok".into(), Value::Bool(true));
        out.insert("app".into(), Value::String(opened.app.clone()));
        out.insert("name".into(), Value::String(opened.name.clone()));
        out.insert("pid".into(), json!(opened.pid));
        out.insert("window".into(), json!(opened.window.map(geom::hwnd_id)));
        out.insert("front".into(), Value::Bool(front));
        if front {
            let _alone = shared::GATE.exclusive();
            let mut sr = Req::new();
            sr.insert("action".into(), Value::String("begin".into()));
            if let Some(w) = opened.window { sr.insert("window".into(), json!(geom::hwnd_id(w))); }
            let _ = crate::input::foreground::focus_session_op(&sr);
        }
        Ok(out)
    }

    /// `helper_exit`: shut down this elevated helper; admin pipe only (SID/IL already checked).
    /// Reply flushes first, then a short thread exits the process.
    fn helper_exit(&mut self) -> OpResult {
        if !super::pipe::admin_mode() {
            return Err(OpError::Permission("helper_exit only on the admin pipe".into()));
        }
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(150));
            std::process::exit(0);
        });
        Ok(Map::new())
    }

    /// `hit_test`: UIA element at a screen point; name/value are omitted for password elements.
    fn hit_test(&mut self, req: &Req) -> OpResult {
        let x = req.get("x").and_then(Value::as_i64).ok_or_else(|| OpError::InvalidArgs("hit_test needs x".into()))? as i32;
        let y = req.get("y").and_then(Value::as_i64).ok_or_else(|| OpError::InvalidArgs("hit_test needs y".into()))? as i32;
        let info = self.uia()?.describe_at(x, y)?;
        let window = apps::processes().into_iter().find(|(p, _)| *p == info.pid).and_then(|(p, _)| geom::main_window(p));
        ok(json!({
            "window": window.map(geom::hwnd_id),
            "name": info.name,
            "control_type": info.control_type,
            "bbox": info.bbox,
            "password": info.password,
        }))
    }

    fn element(&mut self, app: &ResolvedApp, req: &Req) -> OpResult {
        let uia = self.uia()?;
        let hw = app.hwnd.map(|h| h.0 as isize);
        let el = if let Some(i) = int_of(req, "index") {
            uia.element_for(app.pid, hw, i)?
        } else if let Some(w) = req.get("want").and_then(Value::as_object) {
            uia.find_for(app.pid, hw, w.get("id").and_then(Value::as_str), w.get("text").and_then(Value::as_str))?
        } else {
            return Err(OpError::InvalidArgs("element requires index or want".into()));
        };
        let (x, y, label) = uia::centre(&el)?;
        ok(json!({ "x": x, "y": y, "label": label }))
    }
}

pub(super) fn main(app: &ResolvedApp) -> Result<HWND, OpError> {
    app.hwnd.ok_or_else(|| OpError::NotFound(format!("no window for {}", app.image)))
}
