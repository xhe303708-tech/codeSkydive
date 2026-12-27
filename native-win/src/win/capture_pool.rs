//! Persistent per-HWND WGC session pool: bounded live sessions, a latest-frame slot per
//! session signalled by the frame-arrived callback, and reused D3D11 staging textures. The
//! pool lives on one worker thread; callback threads only touch the shared slot/condvar.

use super::geom;
use crate::error::OpError;
use crate::raster::Bgra;
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::{
    Direct3D11CaptureFrame, Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows_core::factory;

const MAX_SESSIONS: usize = 8;
const STALE_AFTER: Duration = Duration::from_millis(200);
const WAIT_NEW: Duration = Duration::from_millis(80);
const WAIT_FIRST: Duration = Duration::from_millis(200);
const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_STAGING: usize = 8;

struct Slot {
    latest: Option<Bgra>,
    /// Frame-arrival counter bumped by the callback for every new frame.
    seq: u64,
    /// Highest `seq` already drained into `latest` by a readback.
    read_seq: u64,
    ts: i64,
    age: Instant,
    closed: bool,
}

impl Slot {
    fn fresh() -> Arc<Mutex<Self>> { Arc::new(Mutex::new(Self { latest: None, seq: 0, read_seq: 0, ts: 0, age: Instant::now(), closed: false })) }
}

/// Read-only handles to the D3D11 device/context, borrowed from [`super::capture::Gpu`].
pub(crate) struct GpuHandles<'a> {
    pub d3d: &'a ID3D11Device,
    pub ctx: &'a ID3D11DeviceContext,
    pub device: &'a IDirect3DDevice,
}

/// One captured frame handed back to the caller, with how old the cached copy is.
pub struct CaptureOutcome {
    pub image: Bgra,
    pub age_ms: u64,
}

struct Session {
    hwnd: HWND, item: GraphicsCaptureItem, pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession, slot: Arc<Mutex<Slot>>, notify: Arc<Condvar>,
    frame_token: i64, item_token: i64, last_used: Instant,
}

pub(crate) struct PoolInner {
    sessions: Vec<Session>,
    staging: HashMap<(u32, u32), ID3D11Texture2D>,
}

impl PoolInner {
    pub(crate) fn new() -> Self { Self { sessions: Vec::new(), staging: HashMap::new() } }

    /// Latest frame for `hwnd`, honouring the fresh/stale/first-frame budgets.
    pub(crate) fn capture(&mut self, gpu: &GpuHandles, hwnd: HWND) -> Result<CaptureOutcome, OpError> {
        if !geom::is_window(hwnd) {
            return Err(OpError::Failed("window gone".into()));
        }
        let i = self.ensure(gpu, hwnd)?;
        let slot = self.sessions[i].slot.clone();
        let notify = self.sessions[i].notify.clone();
        let guard = slot.lock().unwrap();

        if guard.closed {
            drop(guard); self.drop_session(i);
            let j = self.ensure(gpu, hwnd)?;
            return self.readback(gpu, j);
        }

        let seen = guard.seq;
        let cached = guard.latest.clone();
        let age = guard.age.elapsed();
        let unread = guard.seq > guard.read_seq;

        match plan(cached.is_some(), age, unread) {
            Plan::Fresh => Ok(CaptureOutcome { image: cached.unwrap(), age_ms: ms(age) }),
            Plan::ReadPending => {
                drop(guard);
                self.readback(gpu, i).or_else(|_| {
                    let s = slot.lock().unwrap();
                    s.latest.clone().map(|image| CaptureOutcome { image, age_ms: ms(s.age.elapsed()) })
                        .ok_or_else(|| OpError::Failed("capture: no frame".into()))
                })
            }
            Plan::WaitNew => {
                let res = notify.wait_timeout_while(guard, WAIT_NEW, |s| s.seq == seen).unwrap();
                drop(res.0); // Timeout too: drain frames already queued before the seq snapshot (newest wins).
                self.readback(gpu, i).or_else(|_| { let s = slot.lock().unwrap(); s.latest.clone().map(|image| CaptureOutcome { image, age_ms: ms(s.age.elapsed()) }).ok_or_else(|| OpError::Failed("capture: no frame".into())) })
            }
            Plan::WaitFirst => {
                let res = notify.wait_timeout_while(guard, WAIT_FIRST, |s| s.seq == seen).unwrap();
                if res.1.timed_out() {
                    return Err(OpError::Failed("capture: no frame within 200 ms".into()));
                }
                drop(res.0);
                self.readback(gpu, i)
            }
        }
    }

    fn ensure(&mut self, gpu: &GpuHandles, hwnd: HWND) -> Result<usize, OpError> {
        if let Some(i) = self.sessions.iter().position(|s| s.hwnd == hwnd) {
            self.sessions[i].last_used = Instant::now();
            return Ok(i);
        }
        self.drop_idle();
        if self.sessions.len() >= MAX_SESSIONS {
            let last_used: Vec<Instant> = self.sessions.iter().map(|s| s.last_used).collect();
            for idx in lru_evict(&last_used, MAX_SESSIONS) {
                self.drop_session(idx);
            }
        }
        let sess = Session::new(gpu, hwnd)?;
        self.sessions.push(sess);
        Ok(self.sessions.len() - 1)
    }

    fn readback(&mut self, gpu: &GpuHandles, i: usize) -> Result<CaptureOutcome, OpError> {
        let (pool, slot) = { let s = &self.sessions[i]; (s.pool.clone(), s.slot.clone()) };
        let min_ts = slot.lock().unwrap().ts;
        // Snapshot the arrival counter BEFORE draining: an arrival during the drain stays
        // "unread" so the next capture reads the newest frame instead of a stale cached copy.
        let seq_snapshot = slot.lock().unwrap().seq;
        let deadline = Instant::now() + Duration::from_millis(90);
        let mut frame: Option<Direct3D11CaptureFrame> = None;
        loop {
            // Close superseded frames now; drop queued frames older than shared latest (never regress s.latest).
            while let Ok(f) = pool.TryGetNextFrame() { if f.SystemRelativeTime().map(|t| t.Duration).unwrap_or(0) < min_ts { let _ = f.Close(); continue; } if let Some(p) = frame.replace(f) { let _ = p.Close(); } }
            if frame.is_some() || Instant::now() >= deadline { break; }
            std::thread::sleep(Duration::from_millis(6));
        }
        let frame = frame.ok_or_else(|| OpError::Failed("capture: pending frame missing".into()))?;
        let content = frame.ContentSize()?;
        let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
        let tex: ID3D11Texture2D = unsafe { access.GetInterface() }?;
        let w = content.Width.max(0) as u32;
        let h = content.Height.max(0) as u32;
        let staging = self.staging_texture(gpu, w, h)?;
        unsafe { gpu.ctx.CopyResource(staging, &tex) };

        let mut map = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe { gpu.ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut map)) }?;
        let pitch = map.RowPitch as usize;
        let src = unsafe { std::slice::from_raw_parts(map.pData as *const u8, pitch * h as usize) };
        let img = Bgra::from_rows(w, h, pitch, src);
        unsafe { gpu.ctx.Unmap(staging, 0) };

        let f_ts = frame.SystemRelativeTime().map(|t| t.Duration).unwrap_or(0);
        let age = {
            let mut s = slot.lock().unwrap();
            s.latest = Some(img.clone()); s.ts = f_ts.max(s.ts);
            s.read_seq = s.read_seq.max(seq_snapshot);
            s.age = Instant::now();
            s.age.elapsed()
        };
        let _ = frame.Close();
        Ok(CaptureOutcome { image: img, age_ms: ms(age) })
    }

    fn staging_texture(&mut self, gpu: &GpuHandles, w: u32, h: u32) -> Result<&ID3D11Texture2D, OpError> {
        let key = (w, h);
        if !self.staging.contains_key(&key) {
            if self.staging.len() >= MAX_STAGING {
                if let Some(old) = self.staging.keys().next().copied() {
                    self.staging.remove(&old);
                }
            }
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            desc.Width = w; desc.Height = h; desc.MipLevels = 1; desc.ArraySize = 1;
            desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM; desc.SampleDesc.Count = 1;
            desc.Usage = D3D11_USAGE_STAGING; desc.BindFlags = 0; desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ.0 as u32;
            let mut staging = None;
            unsafe { gpu.d3d.CreateTexture2D(&desc, None, Some(&mut staging)) }?;
            self.staging.insert(key, staging.ok_or_else(|| OpError::Failed("no staging texture".into()))?);
        }
        Ok(&self.staging[&key])
    }

    fn drop_idle(&mut self) {
        let now = Instant::now();
        let mut i = 0;
        while i < self.sessions.len() { if now - self.sessions[i].last_used >= IDLE_TIMEOUT { self.drop_session(i); } else { i += 1; } }
    }
    fn drop_session(&mut self, i: usize) {
        let s = self.sessions.remove(i);
        let _ = s.pool.RemoveFrameArrived(s.frame_token);
        let _ = s.item.RemoveClosed(s.item_token);
        let _ = s.session.Close();
        let _ = s.pool.Close();
    }
}

impl Session {
    fn new(gpu: &GpuHandles, hwnd: HWND) -> Result<Self, OpError> {
        let interop = factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
        let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd) }?;
        let size = item.Size()?;
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
            gpu.device, windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size,
        )?;
        let session = pool.CreateCaptureSession(&item)?;
        let _ = session.SetIsBorderRequired(false);
        let _ = session.SetIsCursorCaptureEnabled(false);

        let slot = shared_slot(hwnd);
        let notify = Arc::new(Condvar::new());

        let slot_c = slot.clone();
        let notify_c = notify.clone();
        let on_frame = TypedEventHandler::new(move |_, _| {
            // Bump seq (arrival signal) ONLY: `age` tracks `latest` buffer age, set in readback.
            let mut s = slot_c.lock().unwrap();
            s.seq += 1;
            notify_c.notify_all();
            Ok(())
        });
        let frame_token = pool.FrameArrived(&on_frame)?;

        let slot_c2 = slot.clone();
        let on_closed = TypedEventHandler::new(move |_, _| {
            slot_c2.lock().unwrap().closed = true;
            Ok(())
        });
        let item_token = item.Closed(&on_closed)?;

        session.StartCapture()?;
        Ok(Self { hwnd, item, pool, session, slot, notify, frame_token, item_token, last_used: Instant::now() })
    }
}

// One Slot per HWND shared across all worker threads (12 threads each own a PoolInner): a paused
// window has no new WGC frames, so every thread must read the SAME latest frame, never its own old one.
fn shared_slot(hwnd: HWND) -> Arc<Mutex<Slot>> {
    static MAP: std::sync::OnceLock<Mutex<HashMap<isize, Arc<Mutex<Slot>>>>> = std::sync::OnceLock::new();
    let map = MAP.get_or_init(|| Mutex::new(HashMap::new()));
    let mut m = map.lock().unwrap();
    m.retain(|_, v| Arc::strong_count(v) > 1);
    m.entry(hwnd.0 as isize).or_insert_with(Slot::fresh).clone()
}

fn ms(d: Duration) -> u64 { d.as_millis() as u64 }

enum Plan {
    Fresh,
    ReadPending,
    WaitNew,
    WaitFirst,
}

fn plan(cached: bool, age: Duration, unread: bool) -> Plan {
    if !cached {
        Plan::WaitFirst
    } else if unread {
        Plan::ReadPending
    } else if age <= STALE_AFTER {
        Plan::Fresh
    } else {
        Plan::WaitNew
    }
}

/// Indices (oldest first) evicted to keep `last_used` within `cap` entries.
fn lru_evict(last_used: &[Instant], cap: usize) -> Vec<usize> {
    if last_used.len() <= cap { return Vec::new(); }
    let mut order: Vec<usize> = (0..last_used.len()).collect();
    order.sort_by_key(|&i| last_used[i]);
    order.truncate(last_used.len() - cap);
    order
}

#[cfg(test)]
#[path = "capture_pool_test.rs"]
mod tests;
