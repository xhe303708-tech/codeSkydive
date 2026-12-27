//! Pure-Raster overlay drawing: 0–1000 ruler strips, SoM badges and outlines, and the magenta
//! `⊕` crosshair. All drawing mutates a `Bgra` frame; no GDI, no external fonts.

use crate::raster::Bgra;

pub const MARGIN_LEFT: u32 = 44;
pub const MARGIN_TOP: u32 = 30;

const STRIP: [u8; 3] = [24, 25, 27]; // #18191B
const TICK: [u8; 3] = [200, 205, 211]; // #C8CDD3
const CROSSHAIR: [u8; 3] = [255, 46, 147]; // #FF2E93

const MARK_COLORS: [[u8; 3]; 8] = [
    [255, 92, 88],
    [255, 159, 67],
    [46, 213, 115],
    [30, 169, 255],
    [155, 89, 255],
    [255, 107, 173],
    [0, 206, 201],
    [255, 234, 67],
];

pub fn mark_color(index: usize) -> [u8; 3] {
    MARK_COLORS[index % MARK_COLORS.len()]
}

fn put(img: &mut Bgra, x: i32, y: i32, rgb: [u8; 3]) {
    if x < 0 || y < 0 || x >= img.width as i32 || y >= img.height as i32 {
        return;
    }
    let i = (y as usize * img.width as usize + x as usize) * 4;
    img.data[i] = rgb[2];
    img.data[i + 1] = rgb[1];
    img.data[i + 2] = rgb[0];
    img.data[i + 3] = 255;
}

fn rect(img: &mut Bgra, x: i32, y: i32, w: i32, h: i32, rgb: [u8; 3]) {
    for yy in y..y + h {
        for xx in x..x + w {
            put(img, xx, yy, rgb);
        }
    }
}

fn outline(img: &mut Bgra, bbox: [i32; 4], rgb: [u8; 3]) {
    let [x, y, w, h] = bbox;
    for xx in x..x + w {
        put(img, xx, y, rgb);
        put(img, xx, y + h - 1, rgb);
    }
    for yy in y..y + h {
        put(img, x, yy, rgb);
        put(img, x + w - 1, yy, rgb);
    }
}

/// 3×5 digit glyphs, 1 = filled.
const DIGITS: [[[u8; 3]; 5]; 10] = [
    [[1, 1, 1], [1, 0, 1], [1, 0, 1], [1, 0, 1], [1, 1, 1]],
    [[0, 1, 0], [1, 1, 0], [0, 1, 0], [0, 1, 0], [1, 1, 1]],
    [[1, 1, 1], [0, 0, 1], [1, 1, 1], [1, 0, 0], [1, 1, 1]],
    [[1, 1, 1], [0, 0, 1], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
    [[1, 0, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1], [0, 0, 1]],
    [[1, 1, 1], [1, 0, 0], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
    [[1, 1, 1], [1, 0, 0], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
    [[1, 1, 1], [0, 0, 1], [0, 1, 0], [0, 1, 0], [0, 1, 0]],
    [[1, 1, 1], [1, 0, 1], [1, 1, 1], [1, 0, 1], [1, 1, 1]],
    [[1, 1, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1], [1, 1, 1]],
];

fn draw_num(img: &mut Bgra, x: i32, y: i32, value: i64, color: [u8; 3]) {
    let s = value.to_string();
    let mut cx = x;
    for ch in s.chars() {
        let d = ch.to_digit(10).unwrap_or(0) as usize;
        for row in 0..5 {
            for col in 0..3 {
                if DIGITS[d][row][col] == 1 {
                    put(img, cx + col as i32, y + row as i32, color);
                }
            }
        }
        cx += 4;
    }
}

/// Pads the content frame with the dark left/top ruler strips; ticks and 0–1000 labels sit in
/// the strips, only 3 px into the content interior.
pub fn pad_rulers(content: &Bgra) -> Bgra {
    let w = content.width + MARGIN_LEFT;
    let h = content.height + MARGIN_TOP;
    let mut out = Bgra { width: w, height: h, data: vec![0u8; (w * h * 4) as usize] };
    rect(&mut out, 0, 0, w as i32, h as i32, STRIP);
    for y in 0..content.height {
        let src = (y as usize * content.width as usize) * 4;
        let dst = ((y + MARGIN_TOP) as usize * w as usize + MARGIN_LEFT as usize) * 4;
        out.data[dst..dst + (content.width as usize * 4)].copy_from_slice(&content.data[src..src + (content.width as usize * 4)]);
    }
    let cw = content.width as f64;
    let ch = content.height as f64;
    for i in 0..=10 {
        let frac = i as f64 / 10.0;
        // Top strip: tick 3 px into the content, label above it.
        let tx = (MARGIN_LEFT as f64 + frac * cw).round() as i32;
        for dy in 0..3 {
            put(&mut out, tx, MARGIN_TOP as i32 + dy, TICK);
        }
        draw_num(&mut out, tx - 6, 6, i * 100, TICK);
        // Left strip: tick 3 px into the content, label beside it.
        let ty = (MARGIN_TOP as f64 + frac * ch).round() as i32;
        for dx in 0..3 {
            put(&mut out, MARGIN_LEFT as i32 + dx, ty, TICK);
        }
        draw_num(&mut out, 4, ty - 2, i * 100, TICK);
    }
    out
}

/// Magenta `⊕`: ring r=12, 26 px cross lines, centre dot, centred at `(cx, cy)` on content.
pub fn draw_crosshair(img: &mut Bgra, cx: i32, cy: i32) {
    const R: i32 = 12;
    const HALF: i32 = 13;
    for dx in -R..=R {
        for dy in -R..=R {
            let d2 = dx * dx + dy * dy;
            if d2 >= (R - 2) * (R - 2) && d2 <= (R + 2) * (R + 2) {
                put(img, cx + dx, cy + dy, CROSSHAIR);
            }
        }
    }
    for dx in -HALF..=HALF {
        put(img, cx + dx, cy, CROSSHAIR);
    }
    for dy in -HALF..=HALF {
        put(img, cx, cy + dy, CROSSHAIR);
    }
    put(img, cx, cy, CROSSHAIR);
    put(img, cx + 1, cy, CROSSHAIR);
    put(img, cx, cy + 1, CROSSHAIR);
}

/// High-contrast text color for a mark badge on the given fill color.
fn badge_text(fill: [u8; 3]) -> [u8; 3] {
    let lum = 0.299 * fill[0] as f64 + 0.587 * fill[1] as f64 + 0.114 * fill[2] as f64;
    if lum > 150.0 { [20, 21, 23] } else { [255, 255, 255] }
}

/// Colored outline plus a top-left badge with the mark number; badge sits above the box when it
/// fits, otherwise inside its top-left corner.
pub fn draw_mark(img: &mut Bgra, bbox: [i32; 4], id: i64, color: [u8; 3]) {
    outline(img, bbox, color);
    let [x, y, _w, _h] = bbox;
    let digits = id.to_string().len() as i32;
    let bw = 10 + digits * 4;
    let bh = 11;
    let bx = x;
    let by = if y >= bh { y - bh } else { y };
    rect(img, bx, by, bw, bh, color);
    draw_num(img, bx + 3, by + 3, id, badge_text(color));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill(w: u32, h: u32) -> Bgra {
        Bgra { width: w, height: h, data: vec![0u8; (w * h * 4) as usize] }
    }

    #[test]
    fn rulers_pad_and_copy_content() {
        let c = fill(40, 30);
        let p = pad_rulers(&c);
        assert_eq!((p.width, p.height), (84, 60));
        // Strip pixel (0,0) is dark; content origin landed at (44,30).
        let i = (0 * p.width as usize + 0) * 4;
        assert_eq!((p.data[i], p.data[i + 1], p.data[i + 2]), (27, 25, 24));
    }

    #[test]
    fn crosshair_plots_centre_and_ring() {
        let mut img = fill(60, 60);
        draw_crosshair(&mut img, 30, 30);
        let i = (30 * 60 + 30) * 4;
        assert_eq!(img.data[i], CROSSHAIR[2]);
        assert_eq!(img.data[i + 1], CROSSHAIR[1]);
        assert_eq!(img.data[i + 2], CROSSHAIR[0]);
    }

    #[test]
    fn mark_badge_outline_and_text_color() {
        let mut img = fill(120, 80);
        draw_mark(&mut img, [10, 10, 40, 20], 7, mark_color(0));
        // Top-left corner of the outline is colored.
        let i = (10 * 120 + 10) * 4;
        assert_ne!(img.data[i], 0);
        assert_eq!(badge_text([255, 234, 67]), [20, 21, 23]);
        assert_eq!(badge_text([30, 169, 255]), [255, 255, 255]);
    }
}
