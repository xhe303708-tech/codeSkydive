//! Unit tests for the platform-neutral animator state machine.

use super::*;
use crate::animator::motion::tint_for;

fn follow(id: &str, agent: &str, x: f64, y: f64) -> Command {
    Command::Follow(FollowCmd {
        id: id.into(),
        agent: agent.into(),
        caption: None,
        x,
        y,
        approach: false,
        speed: Some(Speed::Balanced),
        dark: Some(false),
    })
}

#[test]
fn new_follow_materialises_with_ripple_and_fades_in() {
    let mut engine = Engine::new();
    assert_eq!(engine.apply(follow("a", "Claude Code", 200.0, 300.0), 1000.0), Outcome::Continue);
    let cursor = engine.cursor("a").expect("cursor created");
    assert_eq!(cursor.palette, tint_for("Claude Code"));
    let v = cursor.view(1000.0);
    assert_eq!((v.tip_x, v.tip_y), (200.0, 300.0));
    assert_eq!(v.alpha, 0.0);
    let ripple = v.ripple.expect("click ripple on materialise");
    assert!((ripple.radius - 6.0).abs() < 1e-4);
    let mid = cursor.view(1040.0);
    assert!((mid.alpha - 0.5).abs() < 1e-4);
    let late = cursor.view(1450.0);
    assert!((late.alpha - 1.0).abs() < 1e-6);
    assert!(late.ripple.is_none(), "ripple lasts 430 ms");
}

#[test]
fn approach_follow_never_ripples() {
    let mut engine = Engine::new();
    engine.apply(
        Command::Follow(FollowCmd {
            id: "a".into(),
            agent: "Claude".into(),
            caption: None,
            x: 50.0,
            y: 60.0,
            approach: true,
            speed: None,
            dark: None,
        }),
        0.0,
    );
    engine.tick(1000.0);
    assert!(engine.cursor("a").unwrap().view(1000.0).ripple.is_none());
}

#[test]
fn follow_glides_and_ripples_on_arrival() {
    let mut engine = Engine::new();
    engine.apply(follow("a", "Claude", 100.0, 100.0), 0.0);
    engine.tick(1000.0);
    // Balanced profile for 500 px is 130 + 0.16 * 500 = 210 ms.
    engine.apply(follow("a", "Claude", 600.0, 100.0), 2000.0);
    let cursor = engine.cursor("a").unwrap();
    assert_eq!(cursor.view(2000.0).tip_x, 100.0);
    assert!(cursor.view(2000.0).ripple.is_none(), "ripple is deferred until arrival");
    let mid = cursor.view(2105.0).tip_x;
    assert!(mid > 500.0 && mid < 600.0, "ease-out midpoint is far along, got {mid}");
    assert!(cursor.view(2105.0).ripple.is_none());
    engine.tick(2209.0);
    assert!(engine.cursor("a").unwrap().view(2209.0).ripple.is_none());
    engine.tick(2210.0);
    let arrived = engine.cursor("a").unwrap().view(2210.0);
    assert_eq!(arrived.tip_x, 600.0);
    assert!(arrived.ripple.is_some(), "ripple starts on arrival");
    engine.tick(2700.0);
    assert!(engine.cursor("a").unwrap().view(2700.0).ripple.is_none());
}

#[test]
fn fast_and_deliberate_follows_use_requested_profile() {
    let mut engine = Engine::new();
    engine.apply(follow("a", "Claude", 0.0, 0.0), 0.0);
    engine.tick(1000.0);
    let mut fast = follow("a", "Claude", 500.0, 0.0);
    if let Command::Follow(f) = &mut fast {
        f.speed = Some(Speed::Fast);
    }
    engine.apply(fast, 2000.0);
    assert_eq!(engine.cursor("a").unwrap().speed, Speed::Fast);
    engine.tick(2125.0);
    assert_eq!(engine.cursor("a").unwrap().view(2125.0).tip_x, 500.0);
    let mut slow = follow("a", "Claude", 0.0, 0.0);
    if let Command::Follow(f) = &mut slow {
        f.speed = Some(Speed::Deliberate);
    }
    engine.apply(slow, 3000.0);
    engine.tick(3339.0);
    assert!(engine.cursor("a").unwrap().view(3339.0).tip_x > 0.0);
    engine.tick(3340.0);
    assert_eq!(engine.cursor("a").unwrap().view(3340.0).tip_x, 0.0);
}

#[test]
fn idle_timeout_defaults_to_3_5s_and_follow_resets_it() {
    let mut engine = Engine::new();
    engine.apply(follow("a", "Claude", 0.0, 0.0), 0.0);
    engine.tick(2000.0);
    engine.apply(follow("a", "DeepSeek", 5.0, 5.0), 2000.0);
    let cursor = engine.cursor("a").unwrap();
    assert_eq!(cursor.agent, "DeepSeek");
    assert_eq!(cursor.palette, tint_for("DeepSeek"));
    engine.tick(5499.0);
    assert!(engine.cursor("a").is_some());
    engine.tick(5500.0);
    assert!(engine.cursor("a").is_none());
}

#[test]
fn dismiss_fades_then_removes_and_clear_drops_everything() {
    let mut engine = Engine::new();
    engine.apply(follow("a", "Claude", 10.0, 10.0), 1000.0);
    engine.apply(Command::Dismiss { id: "missing".into(), after_seconds: 2.0 }, 1000.0);
    engine.apply(Command::Dismiss { id: "a".into(), after_seconds: 1.0 }, 1000.0);
    let cursor = engine.cursor("a").unwrap();
    assert!((cursor.view(1700.0).alpha - 1.0).abs() < 1e-6);
    let fading = cursor.view(1900.0).alpha;
    assert!(fading > 0.3 && fading < 0.6, "expected fade near the deadline, got {fading}");
    engine.tick(1999.0);
    assert!(engine.cursor("a").is_some());
    engine.tick(2000.0);
    assert!(engine.cursor("a").is_none());
    engine.apply(follow("b", "Codex", 0.0, 0.0), 3000.0);
    engine.apply(Command::Clear, 3000.0);
    assert!(engine.cursors().is_empty());
}

#[test]
fn config_supplies_follow_defaults_and_shutdown_quits() {
    let mut engine = Engine::new();
    engine.apply(Command::Config { speed: Some(Speed::Fast), dark: Some(true) }, 0.0);
    assert_eq!(engine.config().speed, Speed::Fast);
    assert!(engine.config().dark);
    engine.apply(
        Command::Follow(FollowCmd {
            id: "a".into(),
            agent: "Grok Bot".into(),
            caption: Some("Looking at the screen".into()),
            x: 10.0,
            y: 20.0,
            approach: false,
            speed: None,
            dark: None,
        }),
        0.0,
    );
    let cursor = engine.cursor("a").unwrap();
    assert_eq!(cursor.speed, Speed::Fast);
    assert!(cursor.dark);
    assert_eq!(cursor.caption.as_deref(), Some("Looking at the screen"));
    assert_eq!(engine.apply(Command::Shutdown, 0.0), Outcome::Quit);
}
