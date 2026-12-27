//! Input ops: resolve the target window, element and frame size, route click/type to physical,
//! UIA or background paths, and enforce the focus invariant around it.
//!
//! Locking (DSH P5): user-activity waits and post-action visual feedback run OUTSIDE the
//! per-process gesture lock and the desktop GATE. Inside the locks only the gesture itself runs;
//! physical/focus routes hold the gate alone so no other request's input or focus restore can
//! interleave between foreground setup and SendInput. LateVerify samples after the locks drop.

use super::apps::ResolvedApp;
use super::args::{int_of, mods_of, num_of, point, point_of, size_of, str_of, text_of, Req};
use super::router::{main, Router};
use super::router_uia::{uia_invoke, uia_reply};
use super::shared::{shared, GATE};
use super::{capture, focus, geom};
use crate::error::{OpError, OpResult};
use crate::input::foreground;
use crate::input::verify::LateVerify;
use crate::input::{self, Win};
use serde_json::{Map, Value};
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Accessibility::IUIAutomationElement;

type InputReply = Result<(Map<String, Value>, Option<LateVerify>), String>;
type HeldReply = Result<(Map<String, Value>, Option<LateVerify>), OpError>;

impl Router {
    /// The window the request's pixels were measured on: `window` (an HWND of this app) when
    /// given, else the app's main window; its frame size from `size`, else the last frame.
    fn target(&self, app: &ResolvedApp, req: &Req) -> Result<(Win, Option<(f64, f64)>), OpError> {
        let h = match int_of(req, "window") {
            Some(id) => {
                let h = geom::hwnd_from(id);
                if !geom::is_window(h) || geom::owner_pid(h) != app.pid {
                    return Err(OpError::NotFound(format!("window {id} is gone")));
                }
                h
            }
            None => main(app)?,
        };
        let r = geom::frame_rect(h);
        let win = Win { hwnd: h.0 as isize, pid: app.pid, rect: (r.left, r.top, r.right - r.left, r.bottom - r.top), image: app.image.clone() };
        let size = size_of(req).or_else(|| {
            super::shared::lock(&shared().frames).get(&win.hwnd).map(|f| f.size)
        });
        Ok((win, size))
    }

    /// Input entry. User-busy admission waits before any lock; the gesture lock is taken before
    /// the gate (lanes.rs); physical routes hold the gate alone; sampling happens after unlock.
    pub(super) fn input(&mut self, op: &str, app: &ResolvedApp, req: &Req) -> OpResult {
        crate::win::cancel::checkpoint()?;
        let mut route = str_of(req, "route").unwrap_or("auto").to_string();
        let taskbar_click = op == "click" && app.hwnd.is_some_and(geom::is_taskbar_window)
            && str_of(req, "button").unwrap_or("left") == "left"
            && int_of(req, "count").unwrap_or(1) == 1;
        if taskbar_click {
            route = "taskbar".into();
        }
        let foreground = foreground_gesture(op, &route);
        // brief_focus (Chromium/Electron background input) briefly takes the foreground too, so
        // its user-activity wait is also done here, outside the gate it later takes alone.
        let brief = route == "background"
            && matches!(op, "click" | "drag" | "type" | "key" | "scroll")
            && app.hwnd.is_some_and(|h| input::needs_brief_focus(h.0 as isize));
        if foreground || brief {
            let (win, _) = self.target(app, req)?;
            input::brief_focus::guard_user_busy(win.hwnd).map_err(OpError::Failed)?;
            crate::win::cancel::checkpoint()?;
        }
        let (mut out, pending) = shared().gestures.with(&app.pid, || {
            let _gate = GATE.shared();
            if foreground {
                let _alone = GATE.exclusive();
                crate::win::cancel::checkpoint()?;
                self.input_held(op, app, req, &route)
            } else {
                crate::win::cancel::checkpoint()?;
                self.input_held(op, app, req, &route)
            }
        })?;
        if let Some(v) = pending {
            v.finish(&mut out);
        }
        crate::win::cancel::checkpoint()?;
        Ok(out)
    }

    fn input_held(&mut self, op: &str, app: &ResolvedApp, req: &Req, route: &str) -> HeldReply {
        crate::win::cancel::checkpoint()?;
        let (win, size) = self.target(app, req)?;
        // Persistent routes own the foreground through the focus session; the wrapper must not
        // restore the previous window after every physical gesture.
        let persistent = matches!(route, "auto" | "physical" | "taskbar");
        let before = focus::snapshot();
        let (mut out, pending) = self.run_input(op, app, req, &win, size, route).map_err(OpError::Failed)?;
        let after = focus::snapshot();
        let changed = before.diff(&after);
        if !persistent && changed.contains(&"foreground") && !out.contains_key("focusTaken") {
            focus::restore(&before);
            out.insert("focusTaken".into(), Value::Bool(true));
        }
        if !changed.is_empty() {
            super::session::log(&format!("{op}: {} changed", changed.join(", ")));
        }
        Ok((out, pending))
    }

    fn run_input(&mut self, op: &str, app: &ResolvedApp, req: &Req, win: &Win, size: Option<(f64, f64)>, route: &str) -> InputReply {
        crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
        let mods = mods_of(req);
        match op {
            "click" => self.click(app, req, win, size, &mods, route),
            "drag" => {
                let from = point_of(req, "from").map_err(|e| e.to_string())?;
                let to = point_of(req, "to").map_err(|e| e.to_string())?;
                if str_of(req, "route").unwrap_or("auto") == "background" {
                    input::drag(win, size, from, to, &mods).map(|m| (m, None))
                } else {
                    // `auto` and `physical` use real SendInput: XAML title bars and custom canvases
                    // ignore posted WM_MOUSE* drags (Calculator drag/resize).
                    let path = path_of(req);
                    let path = if path.is_empty() { None } else { Some(path.as_slice()) };
                    input::physical_drag(win, from, to, path, size, &mods).map(|m| (m, None))
                }
            }
            "scroll" => {
                let dir = str_of(req, "direction").unwrap_or("down").to_string();
                let pages = num_of(req, "pages").unwrap_or(1.0);
                if let Some(i) = int_of(req, "target").filter(|_| req.get("target").is_some_and(Value::is_number)) {
                    let el = self.uia().and_then(|u| u.element_for(app.pid, app.hwnd.map(|h| h.0 as isize), i)).map_err(|e| e.to_string())?;
                    return input::scroll_element(&el, win, &dir, pages).map(|m| (m, None));
                }
                let pt = point(req.get("target")).ok_or("invalid-args: scroll target must be an element index or [x, y]")?;
                input::scroll_point(win, size, pt, &dir, pages).map(|m| (m, None))
            }
            "type" => {
                let text = text_of(req, "text").map_err(|e| e.to_string())?;
                if str_of(req, "route").unwrap_or("auto") == "background" {
                    return input::type_text(win, &text).map(|m| (m, None));
                }
                let method = str_of(req, "method").unwrap_or("auto");
                foreground::ensure_for_click(win.hwnd)?;
                input::physical_type(win, &text, method).map(|m| (m, None))
            }
            "key" => {
                let spec = text_of(req, "key").map_err(|e| e.to_string())?;
                if str_of(req, "route").unwrap_or("auto") == "background" {
                    input::key(win, &spec).map(|m| (m, None))
                } else {
                    input::physical_key(win, &spec).map(|m| (m, None))
                }
            }
            _ => Err(format!("invalid-args: unknown op: {op}")),
        }
    }

    fn click(&mut self, app: &ResolvedApp, req: &Req, win: &Win, size: Option<(f64, f64)>, mods: &[String], route: &str) -> InputReply {
        let button = str_of(req, "button").unwrap_or("left").to_string();
        let count = int_of(req, "count").unwrap_or(1).clamp(1, 3) as u32;
        let hold = int_of(req, "hold_ms").unwrap_or(22).clamp(0, 5000) as u32;
        let verify = req.get("verify").and_then(Value::as_bool).unwrap_or(true);
        let strict = req.get("strict").and_then(Value::as_bool).unwrap_or(false);

        // Legacy UIA element index target.
        if let Some(i) = int_of(req, "target").filter(|_| req.get("target").is_some_and(Value::is_number)) {
            let el = self.uia().and_then(|u| u.element_for(app.pid, app.hwnd.map(|h| h.0 as isize), i)).map_err(|e| e.to_string())?;
            return match route {
                "uia" => self.uia_click_element(&el, win, strict),
                "taskbar" => {
                    let (cx, cy, _) = crate::win::uia::centre(&el).map_err(|e| e.to_string())?;
                    self.taskbar_click(win, cx.round() as i32, cy.round() as i32, &button, count)
                }
                _ => input::click_element(&el, win, &button, count).map(|m| (m, None)),
            };
        }

        // Resolve the screen point: mark centre (capture-bound) first, then a scaled frame point.
        let (sx, sy) = if let Some(id) = mark_id(req) {
            self.resolve_mark(win.hwnd, id, str_of(req, "capture_id"))?
        } else {
            let pt = point(req.get("target")).or_else(|| point_obj(req)).ok_or("invalid-args: click target must be a mark, element index or [x, y]")?;
            input::verify::scale_point(win, size, pt)?
        };

        match route {
            "background" => {
                let before = if verify { capture::window_luma_sig(win.hwnd) } else { None };
                let out = if mark_id(req).is_some() {
                    input::click_background(win, (sx, sy), &button, count, hold, mods)
                } else {
                    let pt = point(req.get("target")).or_else(|| point_obj(req)).ok_or("invalid-args: click target must be a mark or [x, y]")?;
                    input::click_point(win, size, pt, &button, count, hold, mods)
                };
                let mut out = out?;
                if verify {
                    return Ok((out, Some(LateVerify::start(win.hwnd, before, "background"))));
                }
                out.insert("verified".into(), Value::Bool(false));
                out.insert("effect".into(), Value::String("unknown".into()));
                out.insert("note".into(), Value::String("background route sent with verify=false".into()));
                Ok((out, None))
            }
            "uia" => self.uia_click_point(win, sx, sy, strict, verify),
            "taskbar" => self.taskbar_click(win, sx, sy, &button, count),
            _ => self.physical_click(win, sx, sy, &button, count, hold, mods, verify),
        }
    }

    /// Taskbar clicks are real shell clicks: UIA Invoke selects the button without activating the
    /// app, while the shell's own click handler switches to it. No auto focus session is started,
    /// so the taskbar's activation is not undone when the request ends.
    fn taskbar_click(&mut self, win: &Win, sx: i32, sy: i32, button: &str, count: u32) -> InputReply {
        crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
        let mut out = input::physical_click_taskbar(win, sx, sy, button, count, 22, &[])?;
        out.insert("movedPhysicalCursor".into(), Value::Bool(true));
        out.insert("verified".into(), Value::Bool(false));
        out.insert("effect".into(), Value::String("unknown".into()));
        Ok((out, None))
    }

    /// Physical route: ensure the focus session and send the click; visual feedback samples the
    /// real screen pixels after the gesture locks are released (LateVerify).
    fn physical_click(&mut self, win: &Win, sx: i32, sy: i32, button: &str, count: u32, hold: u32, mods: &[String], verify: bool) -> InputReply {
        crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
        if foreground::ensure_for_click(win.hwnd)? {
            // Let DWM compose the newly focused window before the pre-click screen sample.
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        crate::win::cancel::checkpoint().map_err(|e| e.to_string())?;
        let before = if verify { capture::screen_luma_sig(win.hwnd) } else { None };
        let mut out = input::physical_click(win, sx, sy, button, count, hold, mods)?;
        out.insert("movedPhysicalCursor".into(), Value::Bool(true));
        if verify {
            return Ok((out, Some(LateVerify::start(win.hwnd, before, "physical"))));
        }
        out.insert("verified".into(), Value::Bool(false));
        out.insert("effect".into(), Value::String("unknown".into()));
        Ok((out, None))
    }

    fn uia_click_element(&mut self, el: &IUIAutomationElement, win: &Win, strict: bool) -> InputReply {
        match uia_invoke(el) {
            Ok(what) => Ok((uia_reply(format!("uia-{what}"), None), None)),
            Err(e) if strict => Err(e),
            Err(_) => {
                let (cx, cy, _) = crate::win::uia::centre(el).map_err(|e| e.to_string())?;
                self.physical_click(win, cx.round() as i32, cy.round() as i32, "left", 1, 22, &[], true)
            }
        }
    }

    fn uia_click_point(&mut self, win: &Win, sx: i32, sy: i32, strict: bool, verify: bool) -> InputReply {
        let mut via: Option<String> = None;
        if let Ok(u) = self.uia() {
            if let Ok(el) = unsafe { u.auto.ElementFromPoint(POINT { x: sx, y: sy }) } {
                if let Ok(what) = uia_invoke(&el) {
                    via = Some(format!("uia-{what}"));
                }
            }
        }
        match via {
            Some(via) => Ok((uia_reply(via, Some((sx, sy))), None)),
            None => {
                if strict {
                    return Err("uia: element at the point supports neither Invoke nor SelectionItem".into());
                }
                self.physical_click(win, sx, sy, "left", 1, 22, &[], verify)
            }
        }
    }
}

/// Whether this gesture takes the foreground (and therefore needs user-activity admission before
/// the locks plus the gate alone around dispatch). `scroll` always uses its background route.
fn foreground_gesture(op: &str, route: &str) -> bool {
    op != "scroll" && route != "background"
}

fn mark_id(req: &Req) -> Option<i64> {
    int_of(req, "mark").or_else(|| req.get("target").and_then(|t| t.as_object()).and_then(|o| int_of(o, "mark")))
}

fn point_obj(req: &Req) -> Option<(f64, f64)> {
    let t = req.get("target")?.as_object()?;
    Some((t.get("x")?.as_f64()?, t.get("y")?.as_f64()?))
}

fn path_of(req: &Req) -> Vec<(f64, f64)> {
    req.get("path").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| point(Some(v))).collect()).unwrap_or_default()
}

#[cfg(test)]
#[path = "router_input_test.rs"]
mod tests;
