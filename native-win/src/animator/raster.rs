//! Tiny software rasteriser producing premultiplied BGRA pixels for layered windows.
//! All shapes are anti-aliased with per-pixel coverage; no GDI drawing is needed for art.

use super::font;
use super::motion::{Palette, Rgb};
use geometry::{bbox, dist_to_segment, point_in_polygon, polygon_bounds, round_rect_sdf};

mod geometry;

/// Top-down bitmap stored as `0xAARRGGBB` words, i.e. premultiplied BGRA byte order in memory.
pub struct Bitmap {
    pub w: i32,
    pub h: i32,
    pub data: Vec<u32>,
}

impl Bitmap {
    pub fn new(w: i32, h: i32) -> Self {
        Self { w, h, data: vec![0; (w.max(0) * h.max(0)) as usize] }
    }

    pub fn clear(&mut self) {
        self.data.fill(0);
    }

    #[inline]
    fn blend(&mut self, x: i32, y: i32, color: Rgb, alpha: f32) {
        if alpha <= 0.0 || x < 0 || y < 0 || x >= self.w || y >= self.h {
            return;
        }
        let a = alpha.min(1.0);
        let idx = (y * self.w + x) as usize;
        let dst = self.data[idx];
        let inv = 1.0 - a;
        let da = ((dst >> 24) & 0xff) as f32 / 255.0;
        let dr = ((dst >> 16) & 0xff) as f32 / 255.0;
        let dg = ((dst >> 8) & 0xff) as f32 / 255.0;
        let db = (dst & 0xff) as f32 / 255.0;
        let out_a = a + da * inv;
        let out_r = color.r as f32 / 255.0 * a + dr * inv;
        let out_g = color.g as f32 / 255.0 * a + dg * inv;
        let out_b = color.b as f32 / 255.0 * a + db * inv;
        let to_u8 = |v: f32| (v * 255.0).round().clamp(0.0, 255.0) as u32;
        self.data[idx] =
            (to_u8(out_a) << 24) | (to_u8(out_r) << 16) | (to_u8(out_g) << 8) | to_u8(out_b);
    }

    fn fill_rect(&mut self, x: i32, y: i32, w: i32, h: i32, color: Rgb, alpha: f32) {
        for py in y..y + h {
            for px in x..x + w {
                self.blend(px, py, color, alpha);
            }
        }
    }

    pub fn fill_circle(&mut self, cx: f32, cy: f32, radius: f32, color: Rgb, alpha: f32) {
        if radius <= 0.0 || alpha <= 0.0 {
            return;
        }
        let (x0, x1, y0, y1) = bbox(cx, cy, radius + 1.0, radius + 1.0);
        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = x as f32 + 0.5 - cx;
                let dy = y as f32 + 0.5 - cy;
                let dist = (dx * dx + dy * dy).sqrt();
                let cov = (radius + 0.5 - dist).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend(x, y, color, alpha * cov);
                }
            }
        }
    }

    /// Soft radial aura fading smoothly to zero at `radius`.
    pub fn soft_glow(&mut self, cx: f32, cy: f32, radius: f32, color: Rgb, alpha: f32) {
        if radius <= 0.0 || alpha <= 0.0 {
            return;
        }
        let (x0, x1, y0, y1) = bbox(cx, cy, radius, radius);
        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = x as f32 + 0.5 - cx;
                let dy = y as f32 + 0.5 - cy;
                let dist = (dx * dx + dy * dy).sqrt();
                if dist < radius {
                    let t = 1.0 - dist / radius;
                    let falloff = t * t * (3.0 - 2.0 * t);
                    self.blend(x, y, color, alpha * falloff);
                }
            }
        }
    }

    /// Anti-aliased circular outline of the given stroke width, centred on `radius`.
    pub fn ring(&mut self, cx: f32, cy: f32, radius: f32, width: f32, color: Rgb, alpha: f32) {
        if radius <= 0.0 || width <= 0.0 || alpha <= 0.0 {
            return;
        }
        let reach = radius + width * 0.5 + 1.0;
        let (x0, x1, y0, y1) = bbox(cx, cy, reach, reach);
        for y in y0..=y1 {
            for x in x0..=x1 {
                let dx = x as f32 + 0.5 - cx;
                let dy = y as f32 + 0.5 - cy;
                let dist = (dx * dx + dy * dy).sqrt();
                let cov = (width * 0.5 + 0.5 - (dist - radius).abs()).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend(x, y, color, alpha * cov);
                }
            }
        }
    }

    pub fn fill_polygon(
        &mut self,
        points: &[(f32, f32)],
        color_at: &dyn Fn(f32, f32) -> Rgb,
        alpha: f32,
    ) {
        if points.len() < 3 || alpha <= 0.0 {
            return;
        }
        let (min_x, max_x, min_y, max_y) = polygon_bounds(points, 1.0);
        const OFFSETS: [(f32, f32); 4] = [(0.25, 0.25), (0.75, 0.25), (0.25, 0.75), (0.75, 0.75)];
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let mut hits = 0;
                for (ox, oy) in OFFSETS {
                    if point_in_polygon(x as f32 + ox, y as f32 + oy, points) {
                        hits += 1;
                    }
                }
                if hits > 0 {
                    let cov = hits as f32 / OFFSETS.len() as f32;
                    let color = color_at(x as f32 + 0.5, y as f32 + 0.5);
                    self.blend(x, y, color, alpha * cov);
                }
            }
        }
    }

    /// Thick anti-aliased outline of a closed polygon (used for the arrow's white rim).
    pub fn stroke_polygon(&mut self, points: &[(f32, f32)], radius: f32, color: Rgb, alpha: f32) {
        if points.len() < 2 || radius <= 0.0 || alpha <= 0.0 {
            return;
        }
        let (min_x, max_x, min_y, max_y) = polygon_bounds(points, radius + 1.0);
        let n = points.len();
        for y in min_y..=max_y {
            for x in min_x..=max_x {
                let px = x as f32 + 0.5;
                let py = y as f32 + 0.5;
                let mut best = f32::MAX;
                for i in 0..n {
                    let (ax, ay) = points[i];
                    let (bx, by) = points[(i + 1) % n];
                    best = best.min(dist_to_segment(px, py, ax, ay, bx, by));
                }
                let cov = (radius + 0.5 - best).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend(x, y, color, alpha * cov);
                }
            }
        }
    }

    pub fn fill_round_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        palette: &Palette,
        alpha: f32,
    ) {
        if w <= 0.0 || h <= 0.0 || alpha <= 0.0 {
            return;
        }
        let (x0, x1, y0, y1) = bbox(x + w * 0.5, y + h * 0.5, w * 0.5 + 1.0, h * 0.5 + 1.0);
        for py in y0..=y1 {
            for px in x0..=x1 {
                let d = round_rect_sdf(px as f32 + 0.5, py as f32 + 0.5, x, y, w, h, radius);
                let cov = (0.5 - d).clamp(0.0, 1.0);
                if cov > 0.0 {
                    let t = ((px as f32 + 0.5 - x) + (py as f32 + 0.5 - y)) / (w + h);
                    self.blend(px, py, palette.at(t), alpha * cov);
                }
            }
        }
    }

    pub fn stroke_round_rect(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        radius: f32,
        width: f32,
        color: Rgb,
        alpha: f32,
    ) {
        if w <= 0.0 || h <= 0.0 || width <= 0.0 || alpha <= 0.0 {
            return;
        }
        let (x0, x1, y0, y1) = bbox(x + w * 0.5, y + h * 0.5, w * 0.5 + 1.0, h * 0.5 + 1.0);
        for py in y0..=y1 {
            for px in x0..=x1 {
                let d = round_rect_sdf(px as f32 + 0.5, py as f32 + 0.5, x, y, w, h, radius);
                let cov = (width * 0.5 + 0.5 - d.abs()).clamp(0.0, 1.0);
                if cov > 0.0 {
                    self.blend(px, py, color, alpha * cov);
                }
            }
        }
    }

    /// Draws blocky 5x7 pixel text and returns the width consumed in pixels.
    pub fn draw_text(
        &mut self,
        x: i32,
        y: i32,
        text: &str,
        scale: i32,
        color: Rgb,
        alpha: f32,
        max_width: i32,
    ) -> i32 {
        let scale = scale.max(1);
        let advance = 6 * scale;
        let mut cursor = x;
        for ch in text.chars() {
            if cursor + 5 * scale > x + max_width {
                break;
            }
            let glyph = font::glyph(ch);
            for (row, bits) in glyph.iter().enumerate() {
                for col in 0..5 {
                    if bits & (1 << (4 - col)) != 0 {
                        self.fill_rect(cursor + col * scale, y + row as i32 * scale, scale, scale, color, alpha);
                    }
                }
            }
            cursor += advance;
        }
        cursor - x
    }
}

/// Width of `text` as rendered by `draw_text` (no trailing inter-glyph gap).
pub fn text_width(text: &str, scale: i32) -> i32 {
    let count = text.chars().count() as i32;
    if count == 0 {
        0
    } else {
        (count * 6 - 1) * scale.max(1)
    }
}

