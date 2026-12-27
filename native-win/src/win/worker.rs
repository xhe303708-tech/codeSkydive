//! Requests run on a pool of worker threads, each with COM initialised as MTA and its own Router
//! (UIA client, GPU device, OCR engine), so requests on different apps overlap as on macOS
//! (native/Sources/OSDNative/SocketServer.swift). What they share is in shared.rs.
//! CODESKYDIVE_NATIVE_TRACE=1 logs each op's start and end with its thread, for checking overlap.

use super::cancel::JobCtx;
use super::router::Router;
use super::session::log;
use super::shared::GATE;
use crate::error::OpError;
use crate::lanes::Pool;
use crate::proto::{encode_reply, parse_request};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED};

/// `RPC_E_CHANGED_MODE` `0x80010106`: the thread already entered a different apartment.
const RPC_E_CHANGED_MODE: i32 = -2147417840;

/// UIA-heavy reads run on their own four workers. A hung provider can stall those workers, but
/// input, launch/reset and health stay on the eight-worker control pool (health is answered even
/// earlier, on the pipe reader thread).
const UIA_WORKERS: usize = 4;
const CONTROL_WORKERS: usize = 8;
/// A request that has been running for this long is wedged (or blocked behind a wedged holder).
/// Its worker cannot be cancelled, so the helper exits and the service starts a clean one. The
/// longest legitimate operation is a foreground launch wait of about 12 s.
const JOB_STUCK: Duration = Duration::from_secs(25);

static JOB_SEQ: AtomicU64 = AtomicU64::new(1);
static JOBS: OnceLock<Mutex<HashMap<u64, (Instant, String)>>> = OnceLock::new();

fn jobs() -> &'static Mutex<HashMap<u64, (Instant, String)>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn op_name(line: &str) -> String {
    serde_json::from_str::<Value>(line)
        .ok()
        .and_then(|v| v.get("op").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| "?".into())
}

#[derive(Clone)]
pub struct Worker {
    uia: Pool,
    control: Pool,
}

impl Worker {
    pub fn submit_with_ctx<C: Send + Sync + 'static>(
        &self,
        line: &str,
        ctx: C,
        done: impl FnOnce(String) + Send + 'static,
    ) -> bool {
        let op = serde_json::from_str::<Value>(line)
            .ok()
            .and_then(|v| v.get("op").and_then(Value::as_str).map(str::to_owned));
        let pool = if matches!(op.as_deref(), Some("ax" | "hit_test" | "element" | "typetarget")) {
            &self.uia
        } else {
            &self.control
        };
        pool.submit_with_ctx(line, ctx, done)
    }
}

fn init_router() -> Router {
    // COM is initialized once per worker thread; the Router (and its UIA client) stays on
    // that thread for the thread's lifetime, so a UIA COM pointer never hops apartments.
    match unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok() {
        Ok(()) => {}
        Err(e) if e.code().0 == RPC_E_CHANGED_MODE => {
            // Already STA on this thread: enter the matching apartment instead of failing.
            let _ = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        }
        Err(e) => log(&format!("CoInitializeEx: {e}")),
    }
    Router::new()
}

fn handle_request(router: &mut Router, line: &str, ctx: &JobCtx, trace: bool) -> String {
    let req = match parse_request(line) {
        Ok(req) => req,
        Err(e) => {
            ctx.finish();
            return encode_reply(None, Err(e));
        }
    };
    let id = req.get("id").cloned();
    if ctx.cancelled() {
        // Cancelled while queued: never dispatch it to the router.
        ctx.finish();
        return encode_reply(id.as_ref(), Err(OpError::Failed("cancelled: queued request cancelled".into())));
    }
    let t0 = Instant::now();
    let what = trace.then(|| {
        let s = |k: &str| req.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let me = std::thread::current().name().unwrap_or("?").to_string();
        log(&format!("trace start {} {} {me}", s("op"), s("app")));
        (s("op"), s("app"), me)
    });
    let out = {
        let _guard = ctx.enter();
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| router.handle(&req)))
            .unwrap_or_else(|_| Err(OpError::Failed("internal error (panic)".into())))
    };
    if let Some((op, app, me)) = what {
        log(&format!("trace end {op} {app} {me} {} ms ok={}", t0.elapsed().as_millis(), out.is_ok()));
    }
    ctx.finish();
    encode_reply(id.as_ref(), out)
}

/// Runs `handle_request` while the watchdog can see it. Tracking starts when a worker picks the
/// request up, not while it is queued, so a normal wait behind long work is not mistaken for a
/// wedged operation.
fn tracked(router: &mut Router, line: &str, ctx: &JobCtx, trace: bool) -> String {
    let id = JOB_SEQ.fetch_add(1, Ordering::Relaxed);
    jobs().lock().unwrap_or_else(|e| e.into_inner()).insert(id, (Instant::now(), op_name(line)));
    let reply = handle_request(router, line, ctx, trace);
    jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    reply
}

/// Exits the helper when a worker thread is wedged inside a request or when the foreground input
/// gate has been held past its ceiling. Exiting is the only way to release a Win32 call that never
/// returns; the service relaunches the helper on the next request.
fn start_watchdog() {
    let spawned = std::thread::Builder::new()
        .name("codeskydive-watchdog".into())
        .spawn(|| loop {
            std::thread::sleep(Duration::from_secs(1));
            let now = Instant::now();
            let stuck = {
                let map = jobs().lock().unwrap_or_else(|e| e.into_inner());
                map.values()
                    .find(|(started, _)| now.duration_since(*started) >= JOB_STUCK)
                    .map(|(started, op)| (op.clone(), now.duration_since(*started)))
            };
            if let Some((op, elapsed)) = stuck {
                log(&format!(
                    "watchdog: {op} ran {}s without finishing; restarting the helper",
                    elapsed.as_secs()
                ));
                std::process::exit(1);
            }
            if let Some(held) = GATE.exclusive_overdue() {
                log(&format!(
                    "watchdog: foreground input lock held {}s without finishing; restarting the helper",
                    held.as_secs()
                ));
                std::process::exit(1);
            }
        });
    if let Err(e) = spawned {
        log(&format!("watchdog thread spawn failed: {e}"));
    }
}

pub fn start() -> Worker {
    let trace = crate::env_compat::var("CODESKYDIVE_NATIVE_TRACE").is_ok_and(|v| v == "1");
    let uia = Pool::start_with_ctx(
        UIA_WORKERS,
        init_router,
        move |router: &mut Router, line: &str, ctx: &JobCtx| {
            tracked(router, line, ctx, trace)
        },
    );
    let control = Pool::start_with_ctx(
        CONTROL_WORKERS,
        init_router,
        move |router: &mut Router, line: &str, ctx: &JobCtx| {
            tracked(router, line, ctx, trace)
        },
    );
    start_watchdog();
    Worker { uia, control }
}
