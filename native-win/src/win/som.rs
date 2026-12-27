//! Set-of-Mark candidates: UIA clickable/text elements plus OCR boxes, filtered for offscreen,
//! tiny or occluded targets, then IoU-deduplicated before the overlay is drawn.

use super::uia::{children, flag, Uia};
use crate::axfmt::{self, clean};
use crate::error::OpError;
use serde_json::Value;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GA_ROOT, WindowFromPoint};

/// Where a mark's coordinates come from.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Uia,
    Ocr,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Uia => "uia",
            Source::Ocr => "ocr",
        }
    }
}

/// One overlay candidate. `bbox`/`center` are in the producer's own coordinate space: screen
/// physical pixels for UIA, cropped source pixels for OCR. The router maps them to rendered
/// content pixels and caches the screen-physical copy for later mark clicks.
pub struct MarkCandidate {
    pub bbox: [i32; 4],
    pub center: (i32, i32),
    pub name: String,
    pub control_type: String,
    pub source: Source,
}

/// UIA visible clickable/text elements under `hwnd`, in screen physical pixels. Password
/// elements are dropped here: neither their name nor value ever reaches the overlay.
pub fn collect_uia(uia: &Uia, hwnd: HWND) -> Result<Vec<MarkCandidate>, OpError> {
    // One bulk cached subtree snapshot (same CacheRequest as `ax`) instead of FindAll + 7 live
    // cross-process COM property/pattern calls per element (which took seconds on large windows).
    let root = unsafe { uia.auto.ElementFromHandle(hwnd) }
        .map_err(|e| OpError::Failed(format!("UIA ElementFromHandle: 0x{:08X}", e.code().0 as u32)))?;
    let root = unsafe { root.BuildUpdatedCache(&uia.cache) }
        .map_err(|e| OpError::Failed(format!("UIA BuildUpdatedCache: 0x{:08X}", e.code().0 as u32)))?;
    let mut out = Vec::new();
    walk_cached_uia(&root, 0, &mut out);
    Ok(out)
}

fn walk_cached_uia(el: &IUIAutomationElement, depth: usize, out: &mut Vec<MarkCandidate>) {
    if out.len() >= 8000 || depth > axfmt::MAX_DEPTH {
        return;
    }
    let r = unsafe { el.CachedBoundingRectangle() }.unwrap_or_default();
    let off = flag(el, UIA_IsOffscreenPropertyId);
    let password = flag(el, UIA_IsPasswordPropertyId);
    if (depth == 0 || !off) && r.right > r.left && r.bottom > r.top && !password {
        let ct = unsafe { el.CachedControlType() }.map(|c| c.0).unwrap_or(0);
        let name = unsafe { el.CachedName() }.map(|b| b.to_string()).unwrap_or_default();
        let clickable = flag(el, UIA_IsInvokePatternAvailablePropertyId) || flag(el, UIA_IsSelectionItemPatternAvailablePropertyId);
        let is_text = matches!(ct, 50004 | 50020) || !name.is_empty();
        if clickable || is_text {
            let (x, y, w, h) = (r.left, r.top, r.right - r.left, r.bottom - r.top);
            out.push(MarkCandidate {
                bbox: [x, y, w, h],
                center: ((x + x + w) / 2, (y + y + h) / 2),
                name: clean(&name),
                control_type: axfmt::role_noun(ct).to_string(),
                source: Source::Uia,
            });
        }
    }
    for c in children(el) {
        walk_cached_uia(&c, if depth == 0 { 1 } else { depth + 1 }, out);
    }
}

/// OCR word/line boxes from `ocr::recognize`, in cropped-source pixel coordinates.
pub fn collect_ocr(words: &[Value]) -> Vec<MarkCandidate> {
    words
        .iter()
        .filter_map(|w| {
            let x = w.get("x")?.as_f64()? as i32;
            let y = w.get("y")?.as_f64()? as i32;
            let wd = w.get("width")?.as_f64()? as i32;
            let h = w.get("height")?.as_f64()? as i32;
            let name = w.get("text")?.as_str()?.to_string();
            if name.is_empty() {
                return None;
            }
            Some(MarkCandidate {
                bbox: [x, y, wd, h],
                center: ((x * 2 + wd) / 2, (y * 2 + h) / 2),
                name: clean(&name),
                control_type: "text".to_string(),
                source: Source::Ocr,
            })
        })
        .collect()
}

/// IoU of two `[x, y, w, h]` boxes; 0 when disjoint.
pub fn overlap_iou(a: [i32; 4], b: [i32; 4]) -> f64 {
    let (ax2, ay2) = (a[0] + a[2], a[1] + a[3]);
    let (bx2, by2) = (b[0] + b[2], b[1] + b[3]);
    let ix0 = a[0].max(b[0]);
    let iy0 = a[1].max(b[1]);
    let iw = (ax2.min(bx2) - ix0).max(0);
    let ih = (ay2.min(by2) - iy0).max(0);
    let inter = iw * ih;
    if inter == 0 {
        return 0.0;
    }
    let union = a[2] * a[3] + b[2] * b[3] - inter;
    inter as f64 / union.max(1) as f64
}

/// Drops a candidate when its box overlaps an already-kept one above `threshold` IoU.
pub fn dedup_iou(cands: Vec<MarkCandidate>, threshold: f64) -> Vec<MarkCandidate> {
    let mut out: Vec<MarkCandidate> = Vec::new();
    for c in cands {
        if out.iter().any(|o| overlap_iou(o.bbox, c.bbox) > threshold) {
            continue;
        }
        out.push(c);
    }
    out
}

/// True when the top-level window under the mark's centre is not the target window (covered by
/// another app's window).
pub fn occluded_by_other(hwnd: HWND, center: (i32, i32)) -> bool {
    let pt = POINT { x: center.0, y: center.1 };
    let hit = unsafe { WindowFromPoint(pt) };
    if hit.is_invalid() {
        return false;
    }
    let root = unsafe { GetAncestor(hit, GA_ROOT) };
    !root.is_invalid() && root != hwnd
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(bbox: [i32; 4]) -> MarkCandidate {
        MarkCandidate { bbox, center: (bbox[0] + bbox[2] / 2, bbox[1] + bbox[3] / 2), name: String::new(), control_type: String::new(), source: Source::Uia }
    }

    #[test]
    fn iou_disjoint_and_equal() {
        assert_eq!(overlap_iou([0, 0, 10, 10], [20, 20, 10, 10]), 0.0);
        assert_eq!(overlap_iou([0, 0, 10, 10], [0, 0, 10, 10]), 1.0);
    }

    #[test]
    fn iou_partial_overlap() {
        // 10x10 and 10x10 shifted 5 right: overlap 5x10=50, union 100+100-50=150 -> 1/3.
        let v = overlap_iou([0, 0, 10, 10], [5, 0, 10, 10]);
        assert!((v - 1.0 / 3.0).abs() < 1e-9);
    }

    #[test]
    fn dedup_keeps_first_above_threshold() {
        let c = vec![cand([0, 0, 10, 10]), cand([1, 1, 10, 10]), cand([50, 50, 10, 10])];
        let kept = dedup_iou(c, 0.6);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].bbox, [0, 0, 10, 10]);
        assert_eq!(kept[1].bbox, [50, 50, 10, 10]);
    }

    #[test]
    fn ocr_boxes_parse() {
        let words = serde_json::from_str::<Vec<Value>>(
            r#"[{"text":"Hello","x":1,"y":2,"width":30,"height":12},{"text":"","x":0,"y":0,"width":5,"height":5}]"#,
        )
        .unwrap();
        let got = collect_ocr(&words);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].source.as_str(), "ocr");
        assert_eq!(got[0].bbox, [1, 2, 30, 12]);
        assert_eq!(got[0].center, (16, 8));
    }
}
