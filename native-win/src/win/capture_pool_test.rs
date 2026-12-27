use super::*;
use std::time::Duration;

#[test]
fn plan_branches() {
    let fresh = Duration::from_millis(50);
    let stale = Duration::from_millis(600);
    assert!(matches!(plan(false, fresh, false), Plan::WaitFirst));
    assert!(matches!(plan(true, fresh, false), Plan::Fresh));
    assert!(matches!(plan(true, fresh, true), Plan::ReadPending));
    assert!(matches!(plan(true, stale, false), Plan::WaitNew));
    assert!(matches!(plan(true, stale, true), Plan::ReadPending));
}

#[test]
fn arrival_seq_does_not_refresh_cached_image_age() {
    let mut s = Slot { latest: None, seq: 0, read_seq: 0, ts: 0, age: Instant::now() - Duration::from_millis(400), closed: false };
    s.seq += 1;
    // A frame arrived after the last readback: it must be read, not hidden behind the cache.
    assert!(matches!(plan(true, s.age.elapsed(), s.seq > s.read_seq), Plan::ReadPending));
    s.read_seq = s.seq;
    assert!(matches!(plan(true, s.age.elapsed(), s.seq > s.read_seq), Plan::WaitNew));
    s.age = Instant::now();
    assert!(matches!(plan(true, s.age.elapsed(), s.seq > s.read_seq), Plan::Fresh));
    let a = shared_slot(HWND(0x1000usize as *mut std::ffi::c_void));
    assert!(Arc::ptr_eq(&a, &shared_slot(HWND(0x1000usize as *mut std::ffi::c_void))));
}

#[test]
fn lru_evicts_only_oldest_over_cap() {
    let base = Instant::now();
    let times: Vec<Instant> = (0..10).map(|i| base + Duration::from_millis(i)).collect();
    assert_eq!(lru_evict(&times, 8), vec![0, 1]);
    assert!(lru_evict(&times, 12).is_empty());
}
