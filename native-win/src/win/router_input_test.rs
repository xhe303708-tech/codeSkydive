use super::*;

#[test]
fn mark_id_reads_top_level_or_target_object() {
    let mut req = Req::new();
    req.insert("mark".into(), Value::from(7));
    assert_eq!(mark_id(&req), Some(7));
    let mut req2 = Req::new();
    req2.insert("target".into(), Value::Object(Map::from_iter([("mark".into(), Value::from(3))])));
    assert_eq!(mark_id(&req2), Some(3));
    assert_eq!(mark_id(&Req::new()), None);
}

#[test]
fn foreground_gesture_classification() {
    assert!(foreground_gesture("click", "auto"));
    assert!(foreground_gesture("click", "physical"));
    assert!(foreground_gesture("drag", "auto"));
    assert!(foreground_gesture("type", "auto"));
    assert!(foreground_gesture("key", "physical"));
    assert!(!foreground_gesture("click", "background"));
    assert!(!foreground_gesture("scroll", "auto"));
}

#[test]
fn uia_reply_is_dispatch_evidence_not_confirmation() {
    let m = uia_reply("uia-invoke".into(), Some((10, 20)));
    assert_eq!(m.get("via").and_then(Value::as_str), Some("uia-invoke"));
    assert_eq!(m.get("verified").and_then(Value::as_bool), Some(false));
    assert_eq!(m.get("effect").and_then(Value::as_str), Some("unknown"));
    assert_eq!(m.get("point").unwrap().as_array().unwrap().len(), 2);
}
