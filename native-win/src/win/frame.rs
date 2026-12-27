//! `frame` op: capture, optional crop, rulers/SoM/crosshair annotation, and the reply contract.

use super::annotate::{self, draw_crosshair, draw_mark, MARGIN_LEFT, MARGIN_TOP};
use super::apps::ResolvedApp;
use super::capture;
use super::geom;
use super::router::Router;
use super::shared::{self, CachedMark, Frame};
use super::som::{self, Source};
use crate::error::OpError;
use crate::raster::Bgra;
use serde_json::{json, Map, Value};
use std::sync::atomic::{AtomicU64, Ordering};

static CAPTURE_SEQ: AtomicU64 = AtomicU64::new(0);

fn capture_id() -> String {
    let n = CAPTURE_SEQ.fetch_add(1, Ordering::Relaxed);
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("c{}-{}", n, millis)
}

/// Maps a screen-physical `[x, y, w, h]` box onto the rendered content image, intersecting it
/// with the crop's screen rectangle first so off-crop elements never clamp onto the border.
fn bbox_content(
    sb: [i32; 4],
    frame: &windows::Win32::Foundation::RECT,
    source_size: (u32, u32),
    crop: (i32, i32, i32, i32),
    content: (u32, u32),
) -> Option<[i32; 4]> {
    let sx = (frame.right - frame.left).max(1) as f64 / source_size.0.max(1) as f64;
    let sy = (frame.bottom - frame.top).max(1) as f64 / source_size.1.max(1) as f64;
    let cx0 = frame.left as f64 + crop.0 as f64 * sx;
    let cy0 = frame.top as f64 + crop.1 as f64 * sy;
    let cx1 = cx0 + crop.2 as f64 * sx;
    let cy1 = cy0 + crop.3 as f64 * sy;
    let ix0 = (sb[0] as f64).max(cx0);
    let iy0 = (sb[1] as f64).max(cy0);
    let ix1 = ((sb[0] + sb[2]) as f64).min(cx1);
    let iy1 = ((sb[1] + sb[3]) as f64).min(cy1);
    if ix1 - ix0 < 2.0 || iy1 - iy0 < 2.0 {
        return None;
    }
    let to_x = |v: f64| capture::source_to_content((v - frame.left as f64) / sx, crop.0 as f64, crop.2 as f64, content.0 as f64);
    let to_y = |v: f64| capture::source_to_content((v - frame.top as f64) / sy, crop.1 as f64, crop.3 as f64, content.1 as f64);
    let (left, top) = (to_x(ix0), to_y(iy0));
    let (right, bottom) = (to_x(ix1), to_y(iy1));
    if right - left < 2.0 || bottom - top < 2.0 {
        return None;
    }
    Some([left.round() as i32, top.round() as i32, (right - left).round().max(1.0) as i32, (bottom - top).round().max(1.0) as i32])
}

pub fn frame_op(router: &mut Router, app: &mut ResolvedApp, req: &Map<String, Value>) -> Result<Map<String, Value>, OpError> {
    let h = super::router::main(app)?;
    // Marks, crop and reply share one capture id and one frame rect so a mark click can be bound
    // to the exact snapshot that produced it.
    let frame = geom::frame_rect(h);
    let cap_id = capture_id();
    if router.gpu.is_none() {
        router.gpu = capture::Gpu::new()
            .map_err(|e| super::session::log(&format!("GPU: {e}")))
            .ok();
    }
    let cap = capture::capture(router.gpu.as_ref(), h)?;
    let source = cap.image;
    let source_width = source.width.max(1);
    let source_height = source.height.max(1);

    // Crop in uncropped source content pixels, clamped to the image.
    let (crop_x, crop_y, crop_w, crop_h) = match req.get("crop").and_then(Value::as_array) {
        Some(a) if a.len() == 4 => {
            let x = a[0].as_f64().unwrap_or(0.0) as i32;
            let y = a[1].as_f64().unwrap_or(0.0) as i32;
            let w = a[2].as_f64().unwrap_or(0.0) as i32;
            let hgt = a[3].as_f64().unwrap_or(0.0) as i32;
            capture::clamp_crop(source_width as i32, source_height as i32, x, y, w, hgt)
        }
        _ => (0, 0, source_width as i32, source_height as i32),
    };
    let cropped = source.crop(crop_x, crop_y, crop_w, crop_h);
    let crop_w = cropped.width as i32;
    let crop_h = cropped.height as i32;

    let max_width = req.get("max_width").and_then(Value::as_i64);
    let content = match max_width {
        Some(m) if m > 0 => cropped.fit_width(m as u32),
        _ => cropped.clone(),
    };
    let content_width = content.width;
    let content_height = content.height;
    // The returned image is the coordinate space for input: record its size for the input layer.
    shared::set_frame(h.0 as isize, Frame {
        pid: app.pid,
        size: (content_width as f64, content_height as f64),
    });

    let annot = req.get("annotate").and_then(Value::as_object);
    let rulers = annot.and_then(|a| a.get("rulers")).and_then(Value::as_bool).unwrap_or(false);
    let som_on = annot.and_then(|a| a.get("som")).and_then(Value::as_bool).unwrap_or(false);
    let crosshair = annot.and_then(|a| a.get("crosshair")).and_then(|v| v.as_array());
    let max_marks = annot.and_then(|a| a.get("max_marks")).and_then(Value::as_i64).unwrap_or(80).max(1) as usize;
    let want_sig = req.get("want_sig").and_then(Value::as_bool).unwrap_or(annot.is_some());

    let mut marks_json: Vec<Value> = Vec::new();
    let mut cached: Vec<CachedMark> = Vec::new();
    let mut out_image = content.clone();

    if som_on {
        let (uia_marks, ocr_words) = collect_marks(
            router, h, &cropped, (source_width, source_height), &frame, (crop_x, crop_y, crop_w, crop_h),
        )?;
        let candidates = som::dedup_iou(uia_marks, 0.6);
        for c in candidates {
            if marks_json.len() >= max_marks {
                break;
            }
            let Some(bbox) = bbox_content(c.bbox, &frame, (source_width, source_height), (crop_x, crop_y, crop_w, crop_h), (content_width, content_height)) else {
                continue;
            };
            let id = (marks_json.len() + 1) as i64;
            let center = (bbox[0] + bbox[2] / 2, bbox[1] + bbox[3] / 2);
            marks_json.push(json!({
                "id": id,
                "bbox": bbox,
                "center": [center.0, center.1],
                "label": c.name,
                "name": c.name,
                "control_type": c.control_type,
                "source": c.source.as_str(),
            }));
            cached.push(CachedMark {
                id, bbox: c.bbox, center: c.center, label: c.name.clone(),
                control_type: c.control_type.clone(), source: c.source.as_str().to_string(),
            });
            let color = annotate::mark_color((id - 1) as usize);
            draw_mark(&mut out_image, bbox, id, color);
        }
        if !cached.is_empty() {
            shared::set_marks(h.0 as isize, cap_id.clone(), (frame.left, frame.top), cached);
        }
        // OCR words were already consumed for boxes; keep the returned list empty here.
        let _ = ocr_words;
    }

    let crosshair_reply: Option<(i32, i32)> = match crosshair {
        Some(a) if a.len() == 2 => {
            let x = a[0].as_f64().unwrap_or(0.0);
            let y = a[1].as_f64().unwrap_or(0.0);
            let rx = capture::source_to_content(x, crop_x as f64, crop_w as f64, content_width as f64);
            let ry = capture::source_to_content(y, crop_y as f64, crop_h as f64, content_height as f64);
            draw_crosshair(&mut out_image, rx as i32, ry as i32);
            Some((rx as i32, ry as i32))
        }
        _ => None,
    };

    let final_image = if rulers {
        annotate::pad_rulers(&out_image)
    } else {
        out_image
    };

    let jpeg = req.get("format").and_then(Value::as_str).map_or(false, |f| f.eq_ignore_ascii_case("jpeg"));
    let quality = req.get("quality").and_then(Value::as_f64).unwrap_or(0.75);
    let encoded = if jpeg { final_image.jpeg_base64(quality)? } else { final_image.png_base64()? };

    let mut out = Map::new();
    out.insert("png".into(), Value::String(encoded));
    out.insert("width".into(), json!(final_image.width));
    out.insert("height".into(), json!(final_image.height));
    out.insert("content_width".into(), json!(content_width));
    out.insert("content_height".into(), json!(content_height));
    let offset: [i32; 2] = if rulers { [MARGIN_LEFT as i32, MARGIN_TOP as i32] } else { [0, 0] };
    out.insert("content_offset".into(), json!(offset));
    out.insert("source_width".into(), json!(source_width));
    out.insert("source_height".into(), json!(source_height));
    out.insert("crop_origin".into(), json!([crop_x, crop_y]));
    out.insert("crop_width".into(), json!(crop_w));
    out.insert("crop_height".into(), json!(crop_h));
    out.insert("capture_id".into(), Value::String(cap_id));
    out.insert("scale".into(), json!(geom::dpi_scale(h) * content_width as f64 / source_width as f64));
    out.insert("capture".into(), Value::String(cap.method.to_string()));
    out.insert("frameAgeMs".into(), json!(cap.frame_age_ms));
    out.insert(
        "window".into(),
        json!({ "x": frame.left, "y": frame.top, "width": frame.right - frame.left, "height": frame.bottom - frame.top, "id": geom::hwnd_id(h), "title": geom::title(h) }),
    );
    if cap.blank {
        out.insert("blank".into(), Value::Bool(true));
    }
    if want_sig {
        if let Some(sig) = capture::luma_sig_of(&source) {
            out.insert("sig".into(), Value::Array(sig.into_iter().map(Value::from).collect()));
        }
    }
    if som_on && !marks_json.is_empty() {
        out.insert("marks".into(), Value::Array(marks_json));
    }
    if let Some((cx, cy)) = crosshair_reply {
        out.insert("crosshair".into(), json!([cx, cy]));
    }
    // Legacy `ocr` field: recognized words on the content image.
    if req.get("ocr").and_then(Value::as_bool) == Some(true) {
        out.insert("text".into(), Value::Array(router.ocr.recognize(&content).unwrap_or_default()));
    }
    Ok(out)
}

/// Collects UIA elements and OCR boxes of the cropped frame, normalized to **screen physical
/// pixels** so IoU dedup, occlusion checks and crop intersection share one coordinate space.
fn collect_marks(
    router: &mut Router,
    h: windows::Win32::Foundation::HWND,
    cropped: &Bgra,
    source_size: (u32, u32),
    frame: &windows::Win32::Foundation::RECT,
    crop: (i32, i32, i32, i32),
) -> Result<(Vec<som::MarkCandidate>, Vec<Value>), OpError> {
    let uia_marks = match router.uia() {
        Ok(uia) => som::collect_uia(uia, h).unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    let ocr_words = router.ocr.recognize(cropped).unwrap_or_default();
    let sx = (frame.right - frame.left).max(1) as f64 / source_size.0.max(1) as f64;
    let sy = (frame.bottom - frame.top).max(1) as f64 / source_size.1.max(1) as f64;
    let mut candidates: Vec<som::MarkCandidate> = uia_marks.into_iter().chain(som::collect_ocr(&ocr_words)).map(|mut c| {
        if c.source == Source::Ocr {
            let b = c.bbox;
            c.bbox = [
                (frame.left as f64 + (crop.0 + b[0]) as f64 * sx).round() as i32,
                (frame.top as f64 + (crop.1 + b[1]) as f64 * sy).round() as i32,
                (b[2] as f64 * sx).round().max(1.0) as i32,
                (b[3] as f64 * sy).round().max(1.0) as i32,
            ];
        }
        c.center = (c.bbox[0] + c.bbox[2] / 2, c.bbox[1] + c.bbox[3] / 2);
        c
    }).collect();
    candidates.retain(|c| {
        c.bbox[2] >= 4
            && c.bbox[3] >= 4
            && bbox_content(c.bbox, frame, source_size, crop, (crop.2.max(1) as u32, crop.3.max(1) as u32)).is_some()
    });
    candidates.retain(|c| c.source != Source::Uia || !som::occluded_by_other(h, c.center));
    Ok((candidates, ocr_words))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(l: i32, t: i32, r: i32, b: i32) -> windows::Win32::Foundation::RECT {
        windows::Win32::Foundation::RECT { left: l, top: t, right: r, bottom: b }
    }

    #[test]
    fn screen_bbox_maps_into_cropped_content_without_squashing() {
        let f = rect(500, 300, 1500, 1100); // 1000x800 screen, source 1000x800 (scale 1)
        let crop = (100, 50, 800, 600);
        let got = bbox_content([600, 350, 80, 40], &f, (1000, 800), crop, (400, 300)).unwrap();
        assert_eq!(got, [0, 0, 40, 20]);
    }

    #[test]
    fn partial_and_outside_boxes_intersect_cleanly() {
        let f = rect(500, 300, 1500, 1100);
        let crop = (100, 50, 800, 600);
        // Left 10 screen px hang outside crop's left screen edge (x = 600); right 20 px stay inside.
        let clipped = bbox_content([590, 360, 30, 20], &f, (1000, 800), crop, (400, 300)).unwrap();
        assert_eq!(clipped, [0, 5, 10, 10]);
        assert!(bbox_content([100, 100, 40, 40], &f, (1000, 800), crop, (400, 300)).is_none());
    }

    #[test]
    fn negative_origin_monitor_maps_without_clamp() {
        // A second monitor left of the primary has a negative virtual-screen origin; the crop
        // intersection must map into content pixels without clamping the origin to 0.
        let f = rect(-1920, 0, 0, 1080);
        let crop = (100, 50, 800, 600);
        let got = bbox_content([-1820, 50, 80, 40], &f, (1920, 1080), crop, (400, 300)).unwrap();
        assert_eq!(got, [0, 0, 40, 20]);
    }
}
