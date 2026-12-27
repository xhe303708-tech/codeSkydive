//! Geometry helpers for the software rasteriser (bounding boxes, polygons, rounded rects).

pub(super) fn bbox(cx: f32, cy: f32, rx: f32, ry: f32) -> (i32, i32, i32, i32) {
    (
        (cx - rx).floor() as i32,
        (cx + rx).ceil() as i32,
        (cy - ry).floor() as i32,
        (cy + ry).ceil() as i32,
    )
}

pub(super) fn polygon_bounds(points: &[(f32, f32)], pad: f32) -> (i32, i32, i32, i32) {
    let mut min_x = f32::MAX;
    let mut max_x = f32::MIN;
    let mut min_y = f32::MAX;
    let mut max_y = f32::MIN;
    for &(x, y) in points {
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
    }
    (
        (min_x - pad).floor() as i32,
        (max_x + pad).ceil() as i32,
        (min_y - pad).floor() as i32,
        (max_y + pad).ceil() as i32,
    )
}

pub(super) fn point_in_polygon(px: f32, py: f32, points: &[(f32, f32)]) -> bool {
    let mut inside = false;
    let n = points.len();
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = points[i];
        let (xj, yj) = points[j];
        if (yi > py) != (yj > py) && px < (xj - xi) * (py - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

pub(super) fn dist_to_segment(px: f32, py: f32, ax: f32, ay: f32, bx: f32, by: f32) -> f32 {
    let vx = bx - ax;
    let vy = by - ay;
    let len2 = vx * vx + vy * vy;
    let t = if len2 <= f32::EPSILON {
        0.0
    } else {
        (((px - ax) * vx + (py - ay) * vy) / len2).clamp(0.0, 1.0)
    };
    let dx = px - (ax + t * vx);
    let dy = py - (ay + t * vy);
    (dx * dx + dy * dy).sqrt()
}

pub(super) fn round_rect_sdf(px: f32, py: f32, x: f32, y: f32, w: f32, h: f32, radius: f32) -> f32 {
    let r = radius.clamp(0.0, w.min(h) * 0.5);
    let qx = (px - (x + w * 0.5)).abs() - (w * 0.5 - r);
    let qy = (py - (y + h * 0.5)).abs() - (h * 0.5 - r);
    (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt() + qx.max(qy).min(0.0) - r
}
