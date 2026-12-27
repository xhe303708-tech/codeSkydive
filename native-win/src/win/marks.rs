//! Set-of-Mark click resolution. Marks belong to the capture_id and window origin of the frame
//! that produced them: a click naming another capture is rejected as stale instead of resolving
//! the same numeric id against a newer frame (where it can be a different control). OCR marks
//! follow a moved window; UIA marks are re-grounded through ElementFromPoint and must still name
//! the same control in the same place, otherwise the click is refused with "observe again".

use super::geom;
use super::router::Router;
use super::shared::{last_marks, CachedMark, MarkSet};
use super::som::overlap_iou;
use windows::Win32::Foundation::POINT;

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedMark {
    pub mark: CachedMark,
    /// Captured centre translated by the window's move since the frame (screen physical px).
    pub center: (i32, i32),
    /// Captured box translated by the same move.
    pub bbox: [i32; 4],
}

/// `expected` is the capture_id the caller measured the mark on; omitting it accepts the latest
/// marks (older clients). A present id must equal the capture that produced the cached marks.
pub fn capture_is_current(stored: &str, expected: Option<&str>) -> bool {
    match expected.map(str::trim).filter(|e| !e.is_empty()) {
        Some(e) => e == stored,
        None => true,
    }
}

pub fn translate(center: (i32, i32), captured_origin: (i32, i32), current_origin: (i32, i32)) -> (i32, i32) {
    (center.0 + current_origin.0 - captured_origin.0, center.1 + current_origin.1 - captured_origin.1)
}

pub fn inside(p: (i32, i32), rect: (i32, i32, i32, i32)) -> bool {
    let (x, y, w, h) = rect;
    w > 0 && h > 0 && p.0 >= x && p.1 >= y && p.0 < x + w && p.1 < y + h
}

fn contains(b: [i32; 4], x: i32, y: i32) -> bool {
    b[2] > 0 && b[3] > 0 && x >= b[0] && y >= b[1] && x < b[0] + b[2] && y < b[1] + b[3]
}

/// The captured and live boxes describe the same control: one centre falls inside the other box,
/// or their overlap is substantial. Rejects a same-named sibling that replaced the mark elsewhere.
pub fn boxes_close(captured_box: [i32; 4], live_box: [i32; 4]) -> bool {
    if live_box[2] <= 0 || live_box[3] <= 0 {
        return false;
    }
    if contains(captured_box, live_box[0] + live_box[2] / 2, live_box[1] + live_box[3] / 2)
        || contains(live_box, captured_box[0] + captured_box[2] / 2, captured_box[1] + captured_box[3] / 2)
    {
        return true;
    }
    overlap_iou(captured_box, live_box) > 0.2
}

/// UIA identity re-grounding: empty stored fields are wildcards; otherwise the live name and
/// control type must match AND the live box must still be close to the captured one.
#[allow(clippy::too_many_arguments)]
pub fn uia_still_same(
    label: &str,
    control_type: &str,
    captured_box: [i32; 4],
    captured_center: (i32, i32),
    live_box: [i32; 4],
    live_name: &str,
    live_type: &str,
) -> bool {
    if !label.is_empty() && label != live_name {
        return false;
    }
    if !control_type.is_empty() && !live_type.is_empty() && control_type != live_type {
        return false;
    }
    boxes_close(captured_box, live_box) || contains(live_box, captured_center.0, captured_center.1)
}

/// Pure resolution against a cached mark set and the window's current frame rect. `frame_origin`
/// is the live window frame's top-left; `window_rect` is (x, y, w, h).
pub fn plan_mark(
    set: &MarkSet,
    id: i64,
    expected_capture: Option<&str>,
    frame_origin: (i32, i32),
    window_rect: (i32, i32, i32, i32),
) -> Result<ResolvedMark, String> {
    if !capture_is_current(&set.capture_id, expected_capture) {
        return Err(format!(
            "stale-mark: mark {id} belongs to screenshot {}, but the latest marks are from {}; observe again for fresh marks before clicking",
            expected_capture.unwrap_or("").trim(),
            set.capture_id
        ));
    }
    let mark = set
        .marks
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("not-found: mark {id} is not in the last frame ({}) ; observe again for fresh marks", set.capture_id))?;
    let delta = (frame_origin.0 - set.frame_origin.0, frame_origin.1 - set.frame_origin.1);
    let center = translate(mark.center, set.frame_origin, frame_origin);
    let bbox = [mark.bbox[0] + delta.0, mark.bbox[1] + delta.1, mark.bbox[2], mark.bbox[3]];
    if !inside(center, window_rect) {
        return Err(format!(
            "stale-mark: mark {id} ({}) now lies outside the window (it moved or the frame is stale); observe again for fresh marks",
            label_of(mark)
        ));
    }
    Ok(ResolvedMark { mark: mark.clone(), center, bbox })
}

fn label_of(m: &CachedMark) -> String {
    if m.label.is_empty() { m.control_type.clone() } else { format!("{} {}", m.control_type, m.label).trim().to_string() }
}

impl Router {
    /// Resolve a mark id to its live screen centre, enforcing capture binding and identity.
    pub(super) fn resolve_mark(&mut self, hwnd_raw: isize, id: i64, expected_capture: Option<&str>) -> Result<(i32, i32), String> {
        let h = geom::hwnd_from(hwnd_raw as i64);
        if !geom::is_window(h) {
            return Err("not-found: click target window is gone; observe again".into());
        }
        let frame = geom::frame_rect(h);
        let origin = (frame.left, frame.top);
        let rect = (frame.left, frame.top, frame.right - frame.left, frame.bottom - frame.top);
        let set = last_marks(hwnd_raw).ok_or_else(|| {
            format!("not-found: mark {id} is not in the last frame (no marks were rendered for this window); observe with marks first")
        })?;
        let r = plan_mark(&set, id, expected_capture, origin, rect)?;
        if r.mark.source != "uia" {
            return Ok(r.center);
        }
        // UIA marks are re-centred on the live element, but only when it is still the same control
        // in the same place; a different element at the old point must not receive the click.
        let Ok(u) = self.uia() else { return Ok(r.center); };
        let Ok(el) = (unsafe { u.auto.ElementFromPoint(POINT { x: r.center.0, y: r.center.1 }) }) else {
            return Ok(r.center);
        };
        let lr = unsafe { el.CurrentBoundingRectangle() }.unwrap_or_default();
        let live = [lr.left, lr.top, lr.right - lr.left, lr.bottom - lr.top];
        let live_name = crate::axfmt::clean(&unsafe { el.CurrentName() }.map(|b| b.to_string()).unwrap_or_default());
        let ct = unsafe { el.CurrentControlType() }.map(|c| c.0).unwrap_or(0);
        let live_type = crate::axfmt::role_noun(ct).to_string();
        if uia_still_same(&r.mark.label, &r.mark.control_type, r.bbox, r.center, live, &live_name, &live_type) {
            if live[2] > 0 && live[3] > 0 {
                return Ok(((lr.left + lr.right) / 2, (lr.top + lr.bottom) / 2));
            }
            return Ok(r.center);
        }
        Err(format!(
            "stale-mark: mark {id} ({}) at its captured position is now a different element or has moved; observe again for fresh marks",
            label_of(&r.mark)
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(capture: &str) -> MarkSet {
        MarkSet {
            capture_id: capture.into(),
            frame_origin: (100, 100),
            marks: vec![CachedMark {
                id: 3, bbox: [150, 150, 40, 30], label: "Save".into(), control_type: "button".into(),
                center: (170, 165), source: "uia".into(),
            }],
        }
    }

    #[test]
    fn stale_capture_is_rejected_and_latest_is_accepted_without_binding() {
        assert!(!capture_is_current("c2", Some("c1")));
        assert!(capture_is_current("c2", Some("c2")));
        assert!(capture_is_current("c2", None));
        let e = plan_mark(&set("c2"), 3, Some("c1"), (100, 100), (100, 100, 800, 600)).unwrap_err();
        assert!(e.starts_with("stale-mark:"), "{e}");
        assert!(matches!(plan_mark(&set("c2"), 3, Some("c2"), (100, 100), (100, 100, 800, 600)), Ok(_)));
    }

    #[test]
    fn window_move_translates_mark_and_outside_is_stale() {
        let r = plan_mark(&set("c2"), 3, Some("c2"), (140, 120), (140, 120, 800, 600)).unwrap();
        assert_eq!(r.center, (210, 185));
        assert_eq!(r.bbox, [190, 170, 40, 30]);
        // The frame origin did not move with the mark: the cached centre is now outside the window.
        let e = plan_mark(&set("c2"), 3, Some("c2"), (100, 100), (900, 900, 800, 600)).unwrap_err();
        assert!(e.starts_with("stale-mark:") && e.contains("outside the window"), "{e}");
        let e = plan_mark(&set("c2"), 9, Some("c2"), (100, 100), (100, 100, 800, 600)).unwrap_err();
        assert!(e.starts_with("not-found:"), "{e}");
    }

    #[test]
    fn uia_identity_requires_same_name_type_and_place() {
        let box0 = [150, 150, 40, 30];
        let centre = (170, 165);
        assert!(uia_still_same("Save", "button", box0, centre, [152, 151, 40, 30], "Save", "button"));
        assert!(!uia_still_same("Save", "button", box0, centre, [152, 151, 40, 30], "Delete", "button"));
        assert!(!uia_still_same("Save", "button", box0, centre, [152, 151, 40, 30], "Save", "text"));
        // Same-named sibling far away replaced the mark: refuse rather than click the wrong item.
        assert!(!uia_still_same("Save", "button", box0, centre, [650, 550, 40, 30], "Save", "button"));
        // A moved resize (same control, shifted a little) still re-centres on the live box.
        assert!(uia_still_same("Save", "button", box0, centre, [160, 156, 44, 30], "Save", "button"));
        assert_eq!(translate((170, 165), (100, 100), (140, 120)), (210, 185));
        assert!(inside((170, 165), (100, 100, 800, 600)));
        assert!(!inside((170, 165), (200, 100, 800, 600)));
        assert!(boxes_close(box0, [150, 150, 40, 30]));
    }
}
