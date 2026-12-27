//! Platform-neutral animation state machine shared by the live renderer and dry-run mode.
//! No Win32 calls live here, so timing, glide and fade behaviour are unit-testable.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use super::motion::{ease_out_cubic, glide_ms, tint_for, Palette, Speed};
use super::protocol::{Command, FollowCmd, DEFAULT_IDLE_SECONDS};

pub const RIPPLE_MS: f64 = 430.0;
pub const FADE_IN_MS: f64 = 80.0;
pub const FADE_OUT_MS: f64 = 220.0;
pub const NEAR_TARGET_PX: f64 = 10.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    pub speed: Speed,
    pub dark: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self { speed: Speed::Balanced, dark: false }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Continue,
    Quit,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RippleView {
    pub radius: f32,
    pub alpha: f32,
}

/// Everything the renderer needs for one frame of one cursor.
#[derive(Clone, Debug)]
pub struct CursorView {
    pub agent: String,
    pub caption: Option<String>,
    pub palette: Palette,
    pub dark: bool,
    pub tip_x: f64,
    pub tip_y: f64,
    pub alpha: f32,
    pub ripple: Option<RippleView>,
    pub visual_hash: u64,
}

pub struct CursorState {
    pub id: String,
    pub agent: String,
    pub caption: Option<String>,
    pub palette: Palette,
    pub dark: bool,
    pub speed: Speed,
    from_x: f64,
    from_y: f64,
    to_x: f64,
    to_y: f64,
    glide_start: f64,
    glide_dur: f64,
    born: f64,
    deadline: f64,
    pending_ripple: bool,
    ripple_start: Option<f64>,
    visual_hash: u64,
}

fn visual_hash(agent: &str, caption: Option<&str>, dark: bool) -> u64 {
    let mut hasher = DefaultHasher::new();
    agent.hash(&mut hasher);
    caption.hash(&mut hasher);
    dark.hash(&mut hasher);
    hasher.finish()
}

impl CursorState {
    fn new(follow: &FollowCmd, speed: Speed, dark: bool, now: f64) -> Self {
        let mut cursor = Self {
            id: follow.id.clone(),
            agent: follow.agent.clone(),
            caption: follow.caption.clone(),
            palette: tint_for(&follow.agent),
            dark,
            speed,
            from_x: follow.x,
            from_y: follow.y,
            to_x: follow.x,
            to_y: follow.y,
            glide_start: now,
            glide_dur: 0.0,
            born: now,
            deadline: now + DEFAULT_IDLE_SECONDS * 1000.0,
            pending_ripple: false,
            ripple_start: None,
            visual_hash: visual_hash(&follow.agent, follow.caption.as_deref(), dark),
        };
        // A brand-new cursor materialises at its target, so a click follow ripples at once.
        if !follow.approach {
            cursor.ripple_start = Some(now);
        }
        cursor
    }

    fn apply_follow(&mut self, follow: &FollowCmd, speed: Speed, dark: bool, now: f64) {
        let (cur_x, cur_y) = self.position_at(now);
        let dx = follow.x - cur_x;
        let dy = follow.y - cur_y;
        let dist = (dx * dx + dy * dy).sqrt();
        self.agent = follow.agent.clone();
        self.caption = follow.caption.clone();
        self.dark = dark;
        self.speed = speed;
        self.palette = tint_for(&follow.agent);
        self.visual_hash = visual_hash(&self.agent, self.caption.as_deref(), dark);
        self.from_x = cur_x;
        self.from_y = cur_y;
        self.to_x = follow.x;
        self.to_y = follow.y;
        self.glide_start = now;
        self.glide_dur = glide_ms(dist, speed).max(1.0);
        self.deadline = now + DEFAULT_IDLE_SECONDS * 1000.0;
        if follow.approach {
            // Approach only pre-positions; the click follow that follows triggers feedback.
            self.pending_ripple = false;
        } else if dist <= NEAR_TARGET_PX {
            self.ripple_start = Some(now);
            self.pending_ripple = false;
        } else {
            self.ripple_start = None;
            self.pending_ripple = true;
        }
    }

    fn position_at(&self, now: f64) -> (f64, f64) {
        if self.glide_dur <= 0.0 {
            return (self.to_x, self.to_y);
        }
        let t = ((now - self.glide_start) / self.glide_dur).clamp(0.0, 1.0);
        let eased = ease_out_cubic(t);
        (
            self.from_x + (self.to_x - self.from_x) * eased,
            self.from_y + (self.to_y - self.from_y) * eased,
        )
    }

    fn alpha_at(&self, now: f64) -> f64 {
        let fade_in = ((now - self.born) / FADE_IN_MS).clamp(0.0, 1.0);
        let fade_out = ((self.deadline - now) / FADE_OUT_MS).clamp(0.0, 1.0);
        fade_in.min(fade_out)
    }

    fn ripple_at(&self, now: f64) -> Option<(f64, f64)> {
        let start = self.ripple_start?;
        let elapsed = now - start;
        if !(0.0..RIPPLE_MS).contains(&elapsed) {
            return None;
        }
        let progress = elapsed / RIPPLE_MS;
        let radius = 6.0 + 44.0 * (1.0 - (1.0 - progress).powi(2));
        let alpha = (1.0 - progress).powf(1.4);
        Some((radius, alpha))
    }

    /// Snapshot for the renderer at time `now` (milliseconds on any monotonic clock).
    pub fn view(&self, now: f64) -> CursorView {
        let (tip_x, tip_y) = self.position_at(now);
        let ripple = self.ripple_at(now).map(|(radius, alpha)| RippleView {
            radius: radius as f32,
            alpha: alpha as f32,
        });
        CursorView {
            agent: self.agent.clone(),
            caption: self.caption.clone(),
            palette: self.palette.clone(),
            dark: self.dark,
            tip_x,
            tip_y,
            alpha: self.alpha_at(now) as f32,
            ripple,
            visual_hash: self.visual_hash,
        }
    }
}

/// Holds active cursors and applies protocol commands. `tick` advances arrival ripples
/// and drops cursors whose deadline (idle timeout or Dismiss) has passed.
#[derive(Default)]
pub struct Engine {
    config: Config,
    cursors: Vec<CursorState>,
}

impl Engine {
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn cursors(&self) -> &[CursorState] {
        &self.cursors
    }

    #[cfg(test)]
    pub fn cursor(&self, id: &str) -> Option<&CursorState> {
        self.cursors.iter().find(|c| c.id == id)
    }

    pub fn apply(&mut self, command: Command, now: f64) -> Outcome {
        match command {
            Command::Follow(follow) => {
                let speed = follow.speed.unwrap_or(self.config.speed);
                let dark = follow.dark.unwrap_or(self.config.dark);
                if let Some(cursor) = self.cursors.iter_mut().find(|c| c.id == follow.id) {
                    cursor.apply_follow(&follow, speed, dark, now);
                } else {
                    self.cursors.push(CursorState::new(&follow, speed, dark, now));
                }
                Outcome::Continue
            }
            Command::Dismiss { id, after_seconds } => {
                if let Some(cursor) = self.cursors.iter_mut().find(|c| c.id == id) {
                    cursor.deadline = now + after_seconds.max(0.0) * 1000.0;
                }
                Outcome::Continue
            }
            Command::Clear => {
                self.cursors.clear();
                Outcome::Continue
            }
            Command::Config { speed, dark } => {
                if let Some(speed) = speed {
                    self.config.speed = speed;
                }
                if let Some(dark) = dark {
                    self.config.dark = dark;
                }
                Outcome::Continue
            }
            Command::Shutdown => Outcome::Quit,
        }
    }

    pub fn tick(&mut self, now: f64) {
        for cursor in &mut self.cursors {
            if cursor.pending_ripple && now >= cursor.glide_start + cursor.glide_dur {
                cursor.pending_ripple = false;
                // Anchor the ripple to the exact arrival instant so its growth is smooth
                // even if the timer tick lands a few milliseconds late.
                cursor.ripple_start = Some(cursor.glide_start + cursor.glide_dur);
            }
        }
        self.cursors.retain(|cursor| now < cursor.deadline);
    }
}

#[cfg(test)]
#[path = "state_tests.rs"]
mod tests;
