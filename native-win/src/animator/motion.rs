//! Platform-neutral motion, easing and colour rules for the out-of-process animator.
//! The glide curves mirror `AgentCursorMotion.cs` / `src/action-speed.js`; the tint
//! families mirror `CursorTint.cs` so the separate process looks like the in-process cursor.

/// Action speed profile chosen in Settings (`AppPrefs.ActionSpeed`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Speed {
    Deliberate,
    #[default]
    Balanced,
    Fast,
}

impl Speed {
    /// Tolerant parser: unknown or empty strings return `None` so the caller can fall back.
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "deliberate" => Some(Self::Deliberate),
            "balanced" => Some(Self::Balanced),
            "fast" => Some(Self::Fast),
            _ => None,
        }
    }

    fn profile(self) -> (f64, f64, f64, f64) {
        match self {
            Self::Deliberate => (200.0, 0.28, 240.0, 380.0),
            Self::Fast => (80.0, 0.09, 105.0, 190.0),
            Self::Balanced => (130.0, 0.16, 170.0, 300.0),
        }
    }
}

/// Cursor glide duration in milliseconds for a distance measured in physical pixels.
/// Matches C# `Math.Round(Math.Clamp(base + perPx * max(0, distance), min, max))`.
pub fn glide_ms(distance_px: f64, speed: Speed) -> f64 {
    let (base, per_px, min, max) = speed.profile();
    let raw = base + per_px * distance_px.max(0.0);
    if !raw.is_finite() {
        return max;
    }
    raw.clamp(min, max).round_ties_even()
}

/// Cubic ease-out, identical to `1 - (1 - t)^3` in `AgentCursorWindow.StartGlide`.
pub fn ease_out_cubic(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    1.0 - (1.0 - t).powi(3)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Rgb {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgb {
    pub const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    pub fn lerp(self, other: Self, t: f32) -> Self {
        let t = t.clamp(0.0, 1.0);
        let mix = |a: u8, b: u8| (a as f32 + (b as f32 - a as f32) * t).round().clamp(0.0, 255.0) as u8;
        Self::new(mix(self.r, other.r), mix(self.g, other.g), mix(self.b, other.b))
    }
}

/// A solid accent or a multi-stop gradient (Grok rainbow, codeSkydive brand).
#[derive(Clone, Debug, PartialEq)]
pub struct Palette {
    pub solid: Rgb,
    pub gradient: Vec<Rgb>,
}

impl Palette {
    pub fn solid(color: Rgb) -> Self {
        Self { solid: color, gradient: Vec::new() }
    }

    fn gradient(color: Rgb, stops: &[Rgb]) -> Self {
        Self { solid: color, gradient: stops.to_vec() }
    }

    /// Colour at `t` in `0..=1`; solid palettes return their accent everywhere.
    pub fn at(&self, t: f32) -> Rgb {
        if self.gradient.len() < 2 {
            return self.solid;
        }
        let scaled = t.clamp(0.0, 1.0) * (self.gradient.len() - 1) as f32;
        let index = (scaled.floor() as usize).min(self.gradient.len() - 2);
        self.gradient[index].lerp(self.gradient[index + 1], scaled - index as f32)
    }
}

const BRAND: Palette = Palette {
    solid: Rgb::new(28, 71, 199),
    gradient: Vec::new(),
};
const CLAUDE: Palette = Palette { solid: Rgb::new(224, 107, 71), gradient: Vec::new() };
const DEEPSEEK: Palette = Palette { solid: Rgb::new(76, 107, 250), gradient: Vec::new() };
const GPT: Palette = Palette { solid: Rgb::new(143, 82, 219), gradient: Vec::new() };
const WORKBUDDY: Palette = Palette { solid: Rgb::new(33, 163, 92), gradient: Vec::new() };
const RAINBOW: Palette = Palette { solid: Rgb::new(178, 92, 214), gradient: Vec::new() };

const BRAND_STOPS: [Rgb; 2] = [Rgb::new(15, 33, 74), Rgb::new(43, 112, 245)];
const RAINBOW_STOPS: [Rgb; 5] = [
    Rgb::new(237, 69, 84),
    Rgb::new(242, 140, 31),
    Rgb::new(56, 178, 92),
    Rgb::new(51, 133, 242),
    Rgb::new(158, 87, 230),
];
const FALLBACKS: [Palette; 6] = [
    Palette { solid: Rgb::new(15, 153, 158), gradient: Vec::new() }, // teal
    Palette { solid: Rgb::new(219, 76, 143), gradient: Vec::new() }, // pink
    Palette { solid: Rgb::new(219, 148, 26), gradient: Vec::new() }, // amber
    Palette { solid: Rgb::new(18, 148, 214), gradient: Vec::new() }, // sky
    Palette { solid: Rgb::new(158, 115, 76), gradient: Vec::new() }, // bronze
    Palette { solid: Rgb::new(107, 122, 148), gradient: Vec::new() }, // slate
];

fn brand_palette() -> Palette {
    Palette::gradient(BRAND.solid, &BRAND_STOPS)
}

fn rainbow_palette() -> Palette {
    Palette::gradient(RAINBOW.solid, &RAINBOW_STOPS)
}

/// Preferred agent family colour. Matching is case-insensitive substring, in the same
/// order as `CursorTint.ThemeFor`; unknown agents use the 64-bit wrapping hash fallback.
pub fn tint_for(agent: &str) -> Palette {
    let name = agent.trim().to_lowercase();
    if name.contains("skydive") {
        return brand_palette();
    }
    if name.contains("claude") {
        return CLAUDE;
    }
    if name.contains("deepseek") {
        return DEEPSEEK;
    }
    if name.contains("gpt") || name.contains("codex") || name.contains("openai") {
        return GPT;
    }
    if name.contains("workbuddy") || name.contains("work buddy") {
        return WORKBUDDY;
    }
    if name.contains("grok") {
        return rainbow_palette();
    }
    // Same hash as CursorTint.PreferredFor: 64-bit wrapping h = h * 31 + scalar.
    let mut hash: i64 = 0;
    for ch in agent.chars() {
        hash = hash.wrapping_mul(31).wrapping_add(ch as i64);
    }
    let index = if hash == i64::MIN { 0 } else { (hash.unsigned_abs() % FALLBACKS.len() as u64) as usize };
    FALLBACKS[index].clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glide_profiles_match_csharp_curves() {
        assert_eq!(glide_ms(0.0, Speed::Balanced), 170.0);
        assert_eq!(glide_ms(100.0, Speed::Balanced), 170.0);
        assert_eq!(glide_ms(300.0, Speed::Balanced), 178.0);
        assert_eq!(glide_ms(500.0, Speed::Balanced), 210.0);
        assert_eq!(glide_ms(5000.0, Speed::Balanced), 300.0);
        assert_eq!(glide_ms(0.0, Speed::Fast), 105.0);
        assert_eq!(glide_ms(500.0, Speed::Fast), 125.0);
        assert_eq!(glide_ms(5000.0, Speed::Fast), 190.0);
        assert_eq!(glide_ms(0.0, Speed::Deliberate), 240.0);
        assert_eq!(glide_ms(500.0, Speed::Deliberate), 340.0);
        assert_eq!(glide_ms(5000.0, Speed::Deliberate), 380.0);
        assert_eq!(glide_ms(-20.0, Speed::Fast), 105.0);
        assert_eq!(glide_ms(f64::INFINITY, Speed::Fast), 190.0);
    }

    #[test]
    fn speed_parse_is_tolerant() {
        assert_eq!(Speed::parse("deliberate"), Some(Speed::Deliberate));
        assert_eq!(Speed::parse(" Balanced "), Some(Speed::Balanced));
        assert_eq!(Speed::parse("FAST"), Some(Speed::Fast));
        assert_eq!(Speed::parse("turbo"), None);
        assert_eq!(Speed::parse(""), None);
    }

    #[test]
    fn ease_out_is_monotonic_and_bounded() {
        assert_eq!(ease_out_cubic(0.0), 0.0);
        assert_eq!(ease_out_cubic(1.0), 1.0);
        assert!((ease_out_cubic(0.5) - 0.875).abs() < 1e-9);
        let mut last = 0.0;
        for i in 0..=20 {
            let v = ease_out_cubic(i as f64 / 20.0);
            assert!(v >= last);
            last = v;
        }
    }

    #[test]
    fn tint_families_and_hash_fallback() {
        assert_eq!(tint_for("Claude Code").solid, CLAUDE.solid);
        assert_eq!(tint_for("deepseek-v3").solid, DEEPSEEK.solid);
        assert_eq!(tint_for("Codex").solid, GPT.solid);
        assert_eq!(tint_for("WorkBuddy").solid, WORKBUDDY.solid);
        assert_eq!(tint_for("Grok Bot").gradient.len(), 5);
        assert_eq!(tint_for("codeSkydive").gradient.len(), 2);
        assert_eq!(tint_for("Mystery Agent"), tint_for("Mystery Agent"));
        assert_eq!(FALLBACKS.len(), 6);
        let t = tint_for("Grok Bot");
        assert_eq!(t.at(0.0), RAINBOW_STOPS[0]);
        assert_eq!(t.at(1.0), *RAINBOW_STOPS.last().unwrap());
    }
}
