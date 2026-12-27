//! Pure routing math and post-action signature verification (plan 5.3).
//!
//! Verification is feedback, not proof: it samples a 32x18 luma signature for a short bounded
//! window and stops at the first visible change. The sampling runs AFTER the gesture lock and the
//! desktop gate are released (DSH P5), so a late repaint never holds other input behind it.

use crate::input::Win;
use crate::win::{capture, geom};
use serde_json::{Map, Value};
use std::time::Duration;

/// Fraction of signature cells whose luma differs by more than 12.
pub fn changed_ratio(a: &[u8], b: &[u8]) -> f64 {
    let n = a.len().min(b.len());
    if n == 0 {
        return 0.0;
    }
    let diff = (0..n).filter(|&i| (a[i] as i16 - b[i] as i16).abs() > 12).count();
    diff as f64 / n as f64
}

fn confirmed(best: f64) -> bool {
    best > 0.01
}

/// Which capture a post-action visual check samples.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sampler {
    /// Real screen pixels of the window frame (foreground physical click).
    Screen,
    /// The window's own rendered content via PrintWindow (background posted input).
    Window,
}

impl Sampler {
    fn sample(self, hwnd_raw: isize) -> Option<Vec<u8>> {
        match self {
            Sampler::Screen => capture::screen_luma_sig(hwnd_raw),
            Sampler::Window => capture::window_luma_sig(hwnd_raw),
        }
    }

    fn waits(self) -> &'static [u64] {
        match self {
            Sampler::Screen => &[18, 40, 55],
            Sampler::Window => &[20, 40],
        }
    }
}

/// Post-action feedback whose sampling runs after the input locks are released. The click reply
/// still carries `verified` / `effect` / `changed_ratio` (dispatched + bounded visual hint), and
/// the first visible change ends sampling immediately.
pub struct LateVerify {
    hwnd: isize,
    before: Option<Vec<u8>>,
    best: f64,
    sampler: Sampler,
    route: &'static str,
}

impl LateVerify {
    /// `route` is "physical" (foreground click, screen sampler) or "background" (posted input,
    /// PrintWindow sampler). `before` may be None when the pre-click capture failed.
    pub fn start(hwnd: isize, before: Option<Vec<u8>>, route: &'static str) -> Self {
        let sampler = if route == "background" { Sampler::Window } else { Sampler::Screen };
        Self { hwnd, before: before.filter(|b| b.len() == 576), best: 0.0, sampler, route }
    }

    /// Wait out the remaining samples outside the locks and write the feedback fields.
    pub fn finish(mut self, out: &mut Map<String, Value>) {
        let available = self.before.is_some();
        if let Some(before) = self.before.as_ref() {
            for wait in self.sampler.waits() {
                if crate::win::cancel::is_cancelled() { break; }
                std::thread::sleep(Duration::from_millis(*wait));
                if let Some(after) = self.sampler.sample(self.hwnd) {
                    if after.len() == 576 {
                        self.best = self.best.max(changed_ratio(before, &after));
                        if confirmed(self.best) {
                            break;
                        }
                    }
                }
            }
        }
        write_feedback(out, self.best, self.route, available);
    }
}

/// Writes changed_ratio/verified/effect/note in the contract the JS action-result layer reads.
/// `available == false` means no pre-action capture existed: the effect stays unknown (never a
/// false "unchanged" that could trigger a blind repeat).
pub fn write_feedback(out: &mut Map<String, Value>, best: f64, route: &'static str, available: bool) {
    let changed = available && confirmed(best);
    out.insert("changed_ratio".into(), Value::from((if available { best } else { 0.0 } * 1000.0).round() / 1000.0));
    out.insert("verified".into(), Value::Bool(changed));
    let effect = if changed {
        "changed"
    } else if available && route != "background" {
        "unchanged"
    } else {
        "unknown"
    };
    out.insert("effect".into(), Value::String(effect.into()));
    let note = if changed {
        if route == "background" { Some("background route confirmed by visual change") } else { None }
    } else if route == "background" {
        Some("background route sent; visual effect not seen within 100 ms (may apply asynchronously)")
    } else if available {
        Some("no visible change detected after the click; the target may not have responded or the click missed")
    } else {
        None
    };
    if let Some(n) = note {
        out.insert("note".into(), Value::String(n.into()));
    }
}

/// Scale a frame point to screen pixels against the fresh DWM window rect at click moment.
pub fn scale_point(win: &Win, size: Option<(f64, f64)>, pt: (f64, f64)) -> Result<(i32, i32), String> {
    let h = geom::hwnd_from(win.hwnd as i64);
    let r = geom::frame_rect(h);
    let (x, y, w, hh) = (r.left, r.top, r.right - r.left, r.bottom - r.top);
    if w <= 0 || hh <= 0 {
        return Err("needs-focus: window has no area (minimized or hidden)".into());
    }
    let (sw, sh) = size.filter(|(a, b)| *a > 0.0 && *b > 0.0).unwrap_or((w as f64, hh as f64));
    if !pt.0.is_finite() || !pt.1.is_finite() || pt.0 < 0.0 || pt.1 < 0.0 || pt.0 >= sw || pt.1 >= sh {
        return Err(format!("invalid-args: point [{}, {}] is outside the {}x{} frame", pt.0, pt.1, sw, sh));
    }
    Ok(scale_math(x, y, w, hh, sw, sh, pt))
}

fn scale_math(x: i32, y: i32, w: i32, h: i32, sw: f64, sh: f64, pt: (f64, f64)) -> (i32, i32) {
    let sx = x + (pt.0 * w as f64 / sw).round() as i32;
    let sy = y + (pt.1 * h as f64 / sh).round() as i32;
    (sx.min(x + w - 1), sy.min(y + h - 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn luma_changed_ratio_counts_cells_over_threshold() {
        let a = vec![10u8; 576];
        let mut b = vec![10u8; 576];
        for v in b.iter_mut().take(58) {
            *v = 40;
        }
        let r = changed_ratio(&a, &b);
        assert!((r - 58.0 / 576.0).abs() < 1e-9);
        assert!(r > 0.01);
        assert_eq!(changed_ratio(&a, &a), 0.0);
        assert_eq!(changed_ratio(&[], &b), 0.0);
    }

    #[test]
    fn scale_math_rounds_and_clamps_to_window() {
        assert_eq!(scale_math(100, 50, 800, 600, 800.0, 600.0, (10.0, 20.0)), (110, 70));
        assert_eq!(scale_math(0, 0, 1200, 900, 600.0, 450.0, (300.0, 225.0)), (600, 450));
        assert_eq!(scale_math(0, 0, 800, 600, 800.0, 600.0, (799.9, 599.9)), (799, 599));
    }

    #[test]
    fn feedback_contract_distinguishes_dispatched_unchanged_and_unknown() {
        let mut out = Map::new();
        write_feedback(&mut out, 0.0, "physical", true);
        assert_eq!(out.get("effect").and_then(Value::as_str), Some("unchanged"));
        assert_eq!(out.get("verified").and_then(Value::as_bool), Some(false));
        assert!(out.get("note").is_some());
        let mut out = Map::new();
        write_feedback(&mut out, 0.05, "physical", true);
        assert_eq!(out.get("effect").and_then(Value::as_str), Some("changed"));
        assert_eq!(out.get("verified").and_then(Value::as_bool), Some(true));
        assert!((out.get("changed_ratio").and_then(Value::as_f64).unwrap() - 0.05).abs() < 1e-9);
        // No pre-click capture: never report a false unchanged that could trigger a blind retry.
        let mut out = Map::new();
        write_feedback(&mut out, 0.0, "physical", false);
        assert_eq!(out.get("effect").and_then(Value::as_str), Some("unknown"));
        let mut out = Map::new();
        write_feedback(&mut out, 0.0, "background", false);
        assert_eq!(out.get("effect").and_then(Value::as_str), Some("unknown"));
        assert!(out.get("note").unwrap().as_str().unwrap().contains("visual effect not seen"));
    }
}
