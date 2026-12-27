//! Composes one animator cursor frame (aura, ripple, glass arrow, logo tail, badges)
//! into a premultiplied BGRA bitmap that `win.rs` uploads with UpdateLayeredWindow.

use super::motion::{Palette, Rgb};
use super::raster::{text_width, Bitmap};
use super::state::CursorView;

pub const WIDTH: i32 = 306;
pub const HEIGHT: i32 = 168;
/// Arrow tip inside the window; the window origin is placed at (tip - TIP).
pub const TIP_X: i32 = 57;
pub const TIP_Y: i32 = 57;

const ARROW: [(f32, f32); 7] = [
    (0.0, 0.0),
    (23.8, 11.4),
    (14.6, 13.8),
    (18.7, 23.6),
    (14.5, 25.3),
    (10.4, 15.4),
    (3.2, 21.6),
];
const AGENT_MAX_CHARS: usize = 16;
const CAPTION_MAX_CHARS: usize = 20;
const TEXT_SCALE: i32 = 2;
const WHITE: Rgb = Rgb::new(255, 255, 255);
const INK: Rgb = Rgb::new(8, 16, 36);

fn truncate(text: &str, max_chars: usize) -> String {
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let mut out: String = text.chars().take(max_chars - 3).collect();
    out.push_str("...");
    out
}

/// Assembles and renders one frame into `buf` (which must be `WIDTH` x `HEIGHT`).
pub fn render_cursor(buf: &mut Bitmap, view: &CursorView) {
    buf.clear();
    let alpha = view.alpha.clamp(0.0, 1.0);
    if alpha <= 0.0 {
        return;
    }
    let tx = TIP_X as f32;
    let ty = TIP_Y as f32;
    let palette = &view.palette;
    let main = palette.solid;

    draw_aura(buf, tx, ty, main, view.dark, alpha);
    if let Some(ripple) = &view.ripple {
        draw_ripple(buf, tx, ty, main, ripple.radius, ripple.alpha, alpha);
    }
    draw_pointer(buf, tx, ty, palette, alpha);
    draw_logo_tail(buf, tx, ty, main, alpha);
    draw_agent_badge(buf, tx, ty, &view.agent, palette, alpha);
    if let Some(caption) = view.caption.as_deref() {
        draw_caption(buf, tx, ty, caption, alpha);
    }
}

fn draw_aura(buf: &mut Bitmap, tx: f32, ty: f32, accent: Rgb, dark: bool, alpha: f32) {
    let outer = if dark { 0.34 } else { 0.24 };
    let inner = if dark { 0.60 } else { 0.42 };
    buf.soft_glow(tx + 7.0, ty + 11.0, 42.0, accent, outer * alpha);
    buf.soft_glow(tx + 4.0, ty + 8.0, 22.0, accent, inner * alpha);
}

fn draw_ripple(
    buf: &mut Bitmap,
    tx: f32,
    ty: f32,
    accent: Rgb,
    radius: f32,
    strength: f32,
    alpha: f32,
) {
    let strength = strength.clamp(0.0, 1.0);
    buf.ring(tx, ty, radius, 4.4, WHITE, strength * 0.45 * alpha);
    buf.ring(tx, ty, radius, 2.4, accent, strength * 0.90 * alpha);
    if radius < 25.0 {
        buf.fill_circle(tx, ty, (radius * 0.16).max(2.5), accent, strength * 0.32 * alpha);
    }
    let inner = radius * 0.58;
    if inner > 2.0 {
        buf.ring(tx, ty, inner, 1.6, accent, strength * 0.42 * alpha);
    }
}

fn draw_pointer(buf: &mut Bitmap, tx: f32, ty: f32, palette: &Palette, alpha: f32) {
    let points: Vec<(f32, f32)> = ARROW.iter().map(|&(dx, dy)| (tx + dx, ty + dy)).collect();
    let shadow: Vec<(f32, f32)> = ARROW.iter().map(|&(dx, dy)| (tx + dx, ty + dy + 1.8)).collect();
    buf.fill_polygon(&shadow, &|_, _| Rgb::new(0, 0, 0), 0.34 * alpha);
    buf.stroke_polygon(&points, 1.7, WHITE, 0.96 * alpha);
    let gradient = palette.clone();
    buf.fill_polygon(
        &points,
        &move |x, y| {
            let t = (((x - tx) + (y - ty)) / 52.0).clamp(0.0, 1.0);
            gradient.at(t)
        },
        alpha,
    );
    buf.stroke_polygon(&points, 0.35, WHITE, 0.22 * alpha);
}

fn draw_logo_tail(buf: &mut Bitmap, tx: f32, ty: f32, accent: Rgb, alpha: f32) {
    // Original four-petal ice-blue flower with an accent centre riding as the arrow's tail.
    let cx = tx + 17.0;
    let cy = ty + 17.5;
    buf.fill_circle(cx + 0.6, cy + 1.4, 9.8, INK, 0.35 * alpha);
    buf.fill_circle(cx, cy, 9.2, accent, alpha);
    buf.fill_circle(cx, cy, 7.6, Rgb::new(244, 249, 255), alpha);
    for (dx, dy) in [(0.0, -2.9), (2.9, 0.0), (0.0, 2.9), (-2.9, 0.0)] {
        buf.fill_circle(cx + dx, cy + dy, 2.3, accent, 0.95 * alpha);
    }
    buf.fill_circle(cx, cy, 1.5, WHITE, alpha);
}

fn draw_agent_badge(
    buf: &mut Bitmap,
    tx: f32,
    ty: f32,
    agent: &str,
    palette: &Palette,
    alpha: f32,
) {
    let text = truncate(agent.trim(), AGENT_MAX_CHARS);
    if text.is_empty() {
        return;
    }
    let text_w = text_width(&text, TEXT_SCALE);
    let pad_x = 8.0;
    let h = 22.0;
    let w = text_w as f32 + pad_x * 2.0;
    let bx = tx + 37.0;
    let by = ty + 5.0;
    let shadow = Palette::solid(Rgb::new(0, 0, 0));
    buf.fill_round_rect(bx, by + 1.5, w, h, 11.0, &shadow, 0.30 * alpha);
    buf.fill_round_rect(bx, by, w, h, 11.0, palette, alpha);
    buf.stroke_round_rect(bx, by, w, h, 11.0, 1.0, WHITE, 0.65 * alpha);
    buf.draw_text(
        bx as i32 + pad_x as i32,
        by as i32 + 4,
        &text,
        TEXT_SCALE,
        WHITE,
        alpha,
        w as i32 - 2 * pad_x as i32,
    );
}

fn draw_caption(buf: &mut Bitmap, tx: f32, ty: f32, caption: &str, alpha: f32) {
    let text = truncate(caption.trim(), CAPTION_MAX_CHARS);
    if text.is_empty() {
        return;
    }
    let text_w = text_width(&text, TEXT_SCALE);
    let pad_x = 8.0;
    let h = 24.0;
    let w = text_w as f32 + pad_x * 2.0;
    let bx = tx - 39.0; // 18 px from the left edge, below the arrow and agent pill.
    let by = ty + 34.0;
    let pill = Palette::solid(Rgb::new(22, 31, 48));
    let shadow = Palette::solid(Rgb::new(0, 0, 0));
    buf.fill_round_rect(bx, by + 1.5, w, h, 12.0, &shadow, 0.28 * alpha);
    buf.fill_round_rect(bx, by, w, h, 12.0, &pill, 0.88 * alpha);
    buf.stroke_round_rect(bx, by, w, h, 12.0, 1.0, WHITE, 0.55 * alpha);
    buf.draw_text(
        bx as i32 + pad_x as i32,
        by as i32 + 5,
        &text,
        TEXT_SCALE,
        WHITE,
        alpha,
        w as i32 - 2 * pad_x as i32,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::animator::motion::{tint_for, Speed};
    use crate::animator::protocol::{Command, FollowCmd};
    use crate::animator::state::{Engine, RippleView};

    fn sample_view() -> CursorView {
        CursorView {
            agent: "Claude Code".into(),
            caption: Some("Reviewing the diff".into()),
            palette: tint_for("Claude Code"),
            dark: true,
            tip_x: 400.0,
            tip_y: 300.0,
            alpha: 1.0,
            ripple: Some(RippleView { radius: 26.0, alpha: 0.7 }),
            visual_hash: 1,
        }
    }

    fn alpha_at(buf: &Bitmap, x: i32, y: i32) -> u32 {
        (buf.data[(y * buf.w + x) as usize] >> 24) & 0xff
    }

    #[test]
    fn frame_has_transparent_corners_and_drawn_content() {
        let mut buf = Bitmap::new(WIDTH, HEIGHT);
        render_cursor(&mut buf, &sample_view());
        assert_eq!(alpha_at(&buf, 0, 0), 0);
        assert_eq!(alpha_at(&buf, WIDTH - 1, HEIGHT - 1), 0);
        let opaque = buf.data.iter().filter(|p| (**p >> 24) > 200).count();
        assert!(opaque > 500, "expected pointer/badges to be opaque, got {opaque}");
        // Arrow body (accent fill) sits at the tip and must be opaque.
        assert!(alpha_at(&buf, TIP_X + 7, TIP_Y + 9) > 200);
        // Agent pill lies to the right of the tip.
        assert!(alpha_at(&buf, TIP_X + 42, TIP_Y + 14) > 150);
        // Caption pill lives below the arrow.
        assert!(alpha_at(&buf, TIP_X - 30, TIP_Y + 45) > 150);
    }

    #[test]
    fn ripple_and_alpha_affect_pixels_and_zero_alpha_clears() {
        let mut base = Bitmap::new(WIDTH, HEIGHT);
        render_cursor(&mut base, &sample_view());
        let mut no_ripple_view = sample_view();
        no_ripple_view.ripple = None;
        let mut no_ripple = Bitmap::new(WIDTH, HEIGHT);
        render_cursor(&mut no_ripple, &no_ripple_view);
        let ring_pixel = (TIP_X, TIP_Y - 26);
        assert!(alpha_at(&base, ring_pixel.0, ring_pixel.1) > alpha_at(&no_ripple, ring_pixel.0, ring_pixel.1));
        assert_ne!(base.data, no_ripple.data);
        let mut faded_view = sample_view();
        faded_view.alpha = 0.0;
        render_cursor(&mut base, &faded_view);
        assert!(base.data.iter().all(|&p| p == 0), "zero alpha must leave a fully transparent frame");
    }

    #[test]
    fn engine_view_renders_after_follow_command() {
        let mut engine = Engine::new();
        engine.apply(
            Command::Follow(FollowCmd {
                id: "a".into(),
                agent: "Grok Bot".into(),
                caption: None,
                x: 50.0,
                y: 50.0,
                approach: false,
                speed: Some(Speed::Balanced),
                dark: Some(false),
            }),
            0.0,
        );
        engine.tick(500.0);
        let view = engine.cursor("a").unwrap().view(500.0);
        let mut buf = Bitmap::new(WIDTH, HEIGHT);
        render_cursor(&mut buf, &view);
        assert!(buf.data.iter().any(|&p| p != 0));
    }

    #[test]
    fn optional_preview_png_for_manual_review() {
        let Ok(path) = std::env::var("CODESKYDIVE_ANIMATOR_PREVIEW") else {
            return;
        };
        let mut buf = Bitmap::new(WIDTH, HEIGHT);
        render_cursor(&mut buf, &sample_view());
        let mut rgb = Vec::with_capacity((WIDTH * HEIGHT * 4) as usize);
        for &p in &buf.data {
            let a = (p >> 24) & 0xff;
            let un = |c: u32| if a == 0 { 0 } else { ((c * 255) / a).min(255) };
            rgb.extend_from_slice(&[un((p >> 16) & 0xff) as u8, un((p >> 8) & 0xff) as u8, un(p & 0xff) as u8, a as u8]);
        }
        let file = std::fs::File::create(&path).expect("create preview");
        let mut enc = png::Encoder::new(std::io::BufWriter::new(file), WIDTH as u32, HEIGHT as u32);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().expect("png header");
        writer.write_image_data(&rgb).expect("png data");
    }
}
