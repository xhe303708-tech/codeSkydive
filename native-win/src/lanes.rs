//! Overlapping requests, platform-neutral so `cargo test` covers it on any host (mirrors the
//! macOS helper's SocketServer, InputGate and GestureLocks):
//! - `Pool`: a fixed set of threads that run request lines at once; each thread owns its state.
//! - `Gate`: background input shares it; anything that takes the foreground (brief focus, a launch,
//!   a restore that activates) holds it alone, so no request restores over another's focus take.
//! - `KeyLocks`: one gesture at a time per process, so two plans on one app alternate whole.
//! - `Inflight`: a connection closes only after its last reply is out.
//!
//! Lock order: a process's gesture lock, then the gate. A thread that holds the gate shared may
//! take it exclusive (`Gate::exclusive` releases its shared hold first), so the gesture lock must
//! come first: otherwise a shared holder waiting for that gesture lock would block the upgrade.

use std::cell::RefCell;
use std::any::Any;
use std::collections::HashMap;
use std::hash::Hash;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::{Duration, Instant};

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

type Done = Box<dyn FnOnce(String) + Send>;

struct Job {
    line: String,
    done: Done,
    ctx: Option<Box<dyn Any + Send + Sync>>,
}

/// Threads that run request lines concurrently. `init` builds each thread's own state on that
/// thread (COM objects that must not cross threads); `handle` turns one line into its reply.
#[derive(Clone)]
pub struct Pool {
    tx: Sender<Job>,
}

impl Pool {
    pub fn start<S, I, H>(threads: usize, init: I, handle: H) -> Pool
    where
        S: 'static,
        I: Fn() -> S + Send + Sync + 'static,
        H: Fn(&mut S, &str) -> String + Send + Sync + 'static,
    {
        Self::start_with_ctx(threads, init, move |s: &mut S, line: &str, _: &()| handle(s, line))
    }

    /// Like `start`, with a per-job context value passed through `submit_with_ctx` (the worker
    /// pool stays generic so platform-neutral tests keep using `start`/`submit`).
    pub fn start_with_ctx<S, I, H, C>(threads: usize, init: I, handle: H) -> Pool
    where
        S: 'static,
        I: Fn() -> S + Send + Sync + 'static,
        H: Fn(&mut S, &str, &C) -> String + Send + Sync + 'static,
        C: Send + Sync + 'static,
    {
        let (tx, rx) = channel::<Job>();
        let rx: Arc<Mutex<Receiver<Job>>> = Arc::new(Mutex::new(rx));
        let init = Arc::new(init);
        let handle = Arc::new(handle);
        for i in 0..threads.max(1) {
            let (rx, init, handle) = (rx.clone(), init.clone(), handle.clone());
            std::thread::Builder::new()
                .name(format!("osd-worker-{i}"))
                .spawn(move || {
                    let mut state = init();
                    loop {
                        // The receiver lock is held only while waiting for the next job.
                        let job = match lock(&rx).recv() {
                            Ok(j) => j,
                            Err(_) => return,
                        };
                        let reply = match job.ctx.as_deref().and_then(|c| c.downcast_ref::<C>()) {
                            Some(ctx) => handle(&mut state, &job.line, ctx),
                            None => "{\"ok\":false,\"error\":\"invalid-args: missing worker context\"}\n".to_string(),
                        };
                        (job.done)(reply);
                    }
                })
                .expect("worker thread");
        }
        Pool { tx }
    }

    /// Queues one line; `done` gets its reply on the worker thread. False when the pool stopped.
    pub fn submit(&self, line: &str, done: impl FnOnce(String) + Send + 'static) -> bool {
        self.submit_with_ctx(line, (), done)
    }

    /// Queues one line with a context value for a pool built with `start_with_ctx`.
    pub fn submit_with_ctx<C: Send + Sync + 'static>(
        &self,
        line: &str,
        ctx: C,
        done: impl FnOnce(String) + Send + 'static,
    ) -> bool {
        self.tx.send(Job { line: line.to_string(), done: Box::new(done), ctx: Some(Box::new(ctx)) }).is_ok()
    }

    /// Runs one line and waits for its reply.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn call(&self, line: &str) -> Option<String> {
        let (rtx, rrx) = channel();
        if !self.submit(line, move |r| {
            let _ = rtx.send(r);
        }) {
            return None;
        }
        rrx.recv().ok()
    }
}

thread_local! {
    static HELD: RefCell<Option<RwLockReadGuard<'static, ()>>> = const { RefCell::new(None) };
}

/// Shared by background input, held alone by whatever takes the foreground.
///
/// The exclusive hold is timed for the helper watchdog. A foreground call into another
/// application's UI thread can block indefinitely (for example `SetForegroundWindow` on a window
/// whose thread stopped pumping messages). The holder cannot be cancelled, so the helper must
/// restart instead of leaving every later gesture queued behind a lock that never drops.
pub struct Gate(RwLock<()>, ExclusiveWatch);

struct ExclusiveWatch {
    /// Milliseconds since `base`, plus one; zero while no exclusive hold is active.
    since_ms: AtomicU64,
    /// Zero means the hold is not watchdogged.
    limit_ms: AtomicU64,
    base: OnceLock<Instant>,
}

impl ExclusiveWatch {
    const fn new() -> Self {
        Self { since_ms: AtomicU64::new(0), limit_ms: AtomicU64::new(0), base: OnceLock::new() }
    }

    fn now_ms(&self) -> u64 {
        let base = self.base.get_or_init(Instant::now);
        base.elapsed().as_millis().min(u64::MAX as u128) as u64
    }

    fn mark(&self, limit: Duration) {
        self.limit_ms.store(limit.as_millis().min(u64::MAX as u128) as u64, Ordering::Relaxed);
        self.since_ms.store(self.now_ms() + 1, Ordering::Release);
    }

    fn clear(&self) {
        self.since_ms.store(0, Ordering::Release);
        self.limit_ms.store(0, Ordering::Relaxed);
    }

    fn overdue(&self) -> Option<Duration> {
        let since = self.since_ms.load(Ordering::Acquire);
        let limit = self.limit_ms.load(Ordering::Relaxed);
        if since == 0 || limit == 0 {
            return None;
        }
        let held = self.now_ms().saturating_sub(since - 1);
        (held >= limit).then(|| Duration::from_millis(held))
    }
}

pub struct SharedHold;

impl Drop for SharedHold {
    fn drop(&mut self) {
        HELD.with(|h| h.borrow_mut().take());
    }
}

pub struct ExclusiveHold {
    guard: Option<RwLockWriteGuard<'static, ()>>,
    gate: &'static Gate,
    reshare: bool,
}

impl Drop for ExclusiveHold {
    fn drop(&mut self) {
        self.gate.1.clear();
        self.guard.take();
        if self.reshare {
            let g = self.gate.0.read().unwrap_or_else(|e| e.into_inner());
            HELD.with(|h| *h.borrow_mut() = Some(g));
        }
    }
}

impl Gate {
    pub const fn new() -> Gate {
        Gate(RwLock::new(()), ExclusiveWatch::new())
    }

    /// Holds the gate shared until the returned value drops. One shared hold per thread.
    pub fn shared(&'static self) -> SharedHold {
        let g = self.0.read().unwrap_or_else(|e| e.into_inner());
        HELD.with(|h| *h.borrow_mut() = Some(g));
        SharedHold
    }

    /// Holds the gate alone for one input gesture. A shared hold of this thread is released first
    /// and taken again when the returned value drops, so background input that turns out to need
    /// the front upgrades. The watchdog restarts the helper if the hold exceeds 10 seconds.
    pub fn exclusive(&'static self) -> ExclusiveHold {
        self.exclusive_for(Duration::from_secs(10))
    }

    /// Holds the gate alone with an explicit watchdog ceiling. A launch legitimately waits up to
    /// 12 s for an app window, so it uses a longer ceiling than a gesture.
    pub fn exclusive_for(&'static self, limit: Duration) -> ExclusiveHold {
        let reshare = HELD.with(|h| h.borrow_mut().take()).is_some();
        let guard = self.0.write().unwrap_or_else(|e| e.into_inner());
        self.1.mark(limit);
        ExclusiveHold { guard: Some(guard), gate: self, reshare }
    }

    /// How long the current exclusive hold has been held, when it is over its ceiling.
    pub fn exclusive_overdue(&self) -> Option<Duration> {
        self.1.overdue()
    }
}

/// One lock per key (a process id), made on first use.
pub struct KeyLocks<K> {
    map: Mutex<HashMap<K, Arc<Mutex<()>>>>,
}

impl<K: Eq + Hash + Clone> KeyLocks<K> {
    pub fn new() -> Self {
        KeyLocks { map: Mutex::new(HashMap::new()) }
    }

    pub fn with<T>(&self, key: &K, f: impl FnOnce() -> T) -> T {
        let l = lock(&self.map).entry(key.clone()).or_insert_with(|| Arc::new(Mutex::new(()))).clone();
        let _held = lock(&l);
        f()
    }
}

/// Requests of one connection that have not replied yet.
#[derive(Default)]
pub struct Inflight {
    n: Mutex<usize>,
    zero: Condvar,
}

impl Inflight {
    pub fn enter(&self) {
        *lock(&self.n) += 1;
    }

    pub fn leave(&self) {
        let mut n = lock(&self.n);
        *n = n.saturating_sub(1);
        if *n == 0 {
            self.zero.notify_all();
        }
    }

    pub fn wait_zero(&self) {
        let mut n = lock(&self.n);
        while *n > 0 {
            n = self.zero.wait(n).unwrap_or_else(|e| e.into_inner());
        }
    }
}

#[cfg(test)]
#[path = "lanes_test.rs"]
mod tests;
