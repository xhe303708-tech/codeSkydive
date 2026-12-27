//! State every worker thread shares: the element indices of each app's last `ax`, the pixel size
//! of each window's last frame, the input gate and the per-process gesture locks. Worker threads
//! are all in the process's MTA, so a UIA element read on one may be used on another.

use crate::lanes::{Gate, KeyLocks};
use super::geom;
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};
use windows::Win32::UI::Accessibility::IUIAutomationElement;

/// Ceiling on distinct cached HWNDs (frames + marks) before stale/closed entries are evicted.
const MAX_HWNDS: usize = 64;
/// Ceiling on marks kept per window (the rest of the SoM list is dropped after dedup).
const MAX_MARKS_PER_HWND: usize = 200;
/// Ceiling on distinct pids held in the UIA element store.
const MAX_STORE_PIDS: usize = 64;

/// A UIA element held across MTA threads (UIA client objects are free-threaded).
#[derive(Clone)]
pub struct Elem(pub IUIAutomationElement);
unsafe impl Send for Elem {}
unsafe impl Sync for Elem {}

/// Pixel size of a window's last frame and the process that owns it.
#[derive(Clone, Copy)]
pub struct Frame {
    pub pid: u32,
    pub size: (f64, f64),
}

/// A SoM mark from the last annotated frame of one window, in screen physical pixels.
/// The rendered-frame bbox/center are mapped back to screen at capture time, so a later
/// `mark` click can resolve a physical point without re-deriving crop/scale state.
#[derive(Debug, Clone, PartialEq)]
pub struct CachedMark {
    pub id: i64,
    /// Screen physical `[x, y, w, h]` at capture time (identity/position re-grounding on click).
    pub bbox: [i32; 4],
    /// Element Name or OCR text, retained on the record.
    pub label: String,
    /// Control type noun ("button", "text", ...) for UIA identity re-grounding.
    pub control_type: String,
    /// Screen physical `(x, y)` centre.
    pub center: (i32, i32),
    /// `"uia"` or `"ocr"`.
    pub source: String,
}

/// The marks of one annotated frame, bound to the capture id that produced them and to the
/// window origin they were measured against (so OCR/non-UIA marks can follow a moved window).
#[derive(Debug, Clone)]
pub struct MarkSet {
    pub capture_id: String,
    pub frame_origin: (i32, i32),
    pub marks: Vec<CachedMark>,
}

pub struct Shared {
    /// Element index -> element, per pid, from the last `ax` of that app (fallback).
    pub store: Mutex<HashMap<u32, Vec<Elem>>>,
    /// HWND -> (pid, elements) from the last `ax` of that exact window (same-pid multi-window safe).
    pub hwnd_store: Mutex<HashMap<isize, (u32, Vec<Elem>)>>,
    /// HWND -> last frame of that window, for input in frame pixels.
    pub frames: Mutex<HashMap<isize, Frame>>,
    /// HWND -> marks of its last annotated frame (screen physical coords + capture id).
    pub marks: Mutex<HashMap<isize, MarkSet>>,
    pub gestures: KeyLocks<u32>,
}

/// Background input holds it shared; brief focus, a launch and a restore that may activate hold it alone.
pub static GATE: Gate = Gate::new();

pub fn shared() -> &'static Shared {
    static S: OnceLock<Shared> = OnceLock::new();
    S.get_or_init(|| Shared {
        store: Mutex::new(HashMap::new()),
        hwnd_store: Mutex::new(HashMap::new()),
        frames: Mutex::new(HashMap::new()),
        marks: Mutex::new(HashMap::new()),
        gestures: KeyLocks::new(),
    })
}

pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// True when the HWND still exists on the desktop.
fn alive(hwnd_raw: isize) -> bool {
    geom::is_window(geom::hwnd_from(hwnd_raw as i64))
}

/// Removes entries whose HWND has been closed; keeps only live windows.
fn sweep_closed<V>(map: &mut HashMap<isize, V>) {
    map.retain(|k, _| alive(*k));
}

/// Drops arbitrary entries once the distinct-HWND ceiling is exceeded (after closed ones are gone).
fn evict_over<V>(map: &mut HashMap<isize, V>) {
    if map.len() > MAX_HWNDS {
        let excess = map.len() - MAX_HWNDS;
        let keys: Vec<isize> = map.keys().take(excess).copied().collect();
        for k in keys {
            map.remove(&k);
        }
    }
}

/// Drops the frames of one process (its request ended or it quit), or of every process.
pub fn forget_frames(pid: Option<u32>) {
    let mut f = lock(&shared().frames);
    match pid {
        Some(p) => f.retain(|_, v| v.pid != p),
        None => f.clear(),
    }
    // Marks are keyed by HWND; they are replaced on the next annotated frame. A full reset
    // clears them too; a per-app reset keeps the latest frame's marks until that window's
    // next frame (a mark click re-verifies the target window live).
    if pid.is_none() {
        lock(&shared().marks).clear();
    }
}

/// Caches the latest frame size of one window; prunes closed HWNDs and honors the HWND ceiling.
pub(crate) fn set_frame(hwnd_raw: isize, frame: Frame) {
    let mut f = lock(&shared().frames);
    sweep_closed(&mut *f);
    f.insert(hwnd_raw, frame);
    evict_over(&mut *f);
}

/// Clones the marks of the latest annotated frame of `hwnd_raw`; None when none were rendered.
/// A closed HWND entry is dropped on access.
pub fn last_marks(hwnd_raw: isize) -> Option<MarkSet> {
    let mut m = lock(&shared().marks);
    if !alive(hwnd_raw) {
        m.remove(&hwnd_raw);
        return None;
    }
    m.get(&hwnd_raw).cloned()
}

/// Caches the marks of one window's latest annotated frame with its capture id (called by frame).
/// Truncates to the per-window mark ceiling and prunes closed/evicted HWNDs.
pub(crate) fn set_marks(hwnd_raw: isize, capture_id: String, frame_origin: (i32, i32), mut marks: Vec<CachedMark>) {
    marks.truncate(MAX_MARKS_PER_HWND);
    let mut m = lock(&shared().marks);
    sweep_closed(&mut *m);
    m.insert(hwnd_raw, MarkSet { capture_id, frame_origin, marks });
    evict_over(&mut *m);
}

/// Records the last `ax` elements of one window (both by pid for legacy callers and by HWND).
pub(crate) fn store_elements(pid: u32, hwnd_raw: isize, elements: Vec<Elem>) {
    {
        let mut s = lock(&shared().store);
        s.insert(pid, elements.clone());
        bound_store(&mut s);
    }
    let mut hm = lock(&shared().hwnd_store);
    sweep_closed(&mut *hm);
    hm.insert(hwnd_raw, (pid, elements));
    evict_over(&mut *hm);
}

/// Looks up the element list for `(pid, hwnd)` first; falls back to pid only when that HWND has no `ax`.
/// An HWND entry whose index is out of range never falls back to another window's elements.
pub(crate) fn elements_for(pid: u32, hwnd_raw: Option<isize>) -> Option<Vec<Elem>> {
    if let Some(h) = hwnd_raw {
        let mut hm = lock(&shared().hwnd_store);
        if !alive(h) {
            hm.remove(&h);
        } else if let Some((p, list)) = hm.get(&h) {
            if *p == pid {
                return Some(list.clone());
            }
            // The entry belongs to another pid: drop the hwnd-specific list and fall through
            // to the legacy pid store instead of returning an empty selection.
        }
    }
    lock(&shared().store).get(&pid).cloned()
}

/// Drops UIA element entries for pids no longer in the store, honoring the pid ceiling.
pub(crate) fn bound_store(store: &mut HashMap<u32, Vec<Elem>>) {
    if store.len() > MAX_STORE_PIDS {
        let excess = store.len() - MAX_STORE_PIDS;
        let pids: Vec<u32> = store.keys().take(excess).copied().collect();
        for p in pids {
            store.remove(&p);
        }
    }
}
