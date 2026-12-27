//! Cooperative cancellation for helper requests. Portable std-only state shared by the pipe
//! reader (cancel control requests, queue admission), the worker pool (skip/guard/finish) and
//! long-running input and wait loops (`checkpoint`).
//!
//! Each client connection owns a `Registry` keyed by the JSON request id textually, so ids from
//! different owner connections never collide. A `cancel` request flips the target's atomic flag
//! immediately in the pipe reader; the worker and the input loops observe it at checkpoints and
//! return `cancelled: ...` without waiting for the target to finish naturally.

use crate::error::OpError;
use serde_json::{Map, Value};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How many recently finished request ids stay recognizable for late cancel requests.
const FINISHED_MEMORY: usize = 128;

/// Canonical text key for a JSON request id (`7` -> `7`, `"a"` -> `"a"`).
pub fn id_key(id: &Value) -> String {
    id.to_string()
}

/// What a cancel request found: whether the target is known, whether it is (now) cancelled, and
/// whether it had already finished.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Outcome {
    pub found: bool,
    pub cancelled: bool,
    pub finished: bool,
}

/// One request's cancellation flag, shared between the pipe reader, its worker and its checkpoints.
pub struct Token {
    cancelled: AtomicBool,
    finished: AtomicBool,
}

impl Token {
    fn new() -> Token {
        Token { cancelled: AtomicBool::new(false), finished: AtomicBool::new(false) }
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn is_finished(&self) -> bool {
        self.finished.load(Ordering::SeqCst)
    }

    /// Marks the target cancelled; true when the target is cancelled now (including before).
    fn cancel(&self) -> bool {
        if self.finished.load(Ordering::SeqCst) {
            return false;
        }
        self.cancelled.store(true, Ordering::SeqCst);
        true
    }

    fn mark_finished(&self) {
        self.finished.store(true, Ordering::SeqCst);
    }
}

#[derive(Default)]
struct Live {
    tokens: HashMap<String, Arc<Token>>,
    finished: VecDeque<String>,
}

/// Per-connection cancellation registry: live tokens keyed by request id plus a bounded memory of
/// finished ids so a very late cancel can report `finished: true` instead of `found: false`.
#[derive(Default)]
pub struct Registry {
    live: Mutex<Live>,
}

impl Registry {
    pub fn new() -> Registry {
        Registry::default()
    }

    /// Registers a token for a request id being submitted. Returns the token to embed in the job.
    pub fn register(&self, id: &str) -> Arc<Token> {
        let token = Arc::new(Token::new());
        let mut g = self.live.lock().unwrap_or_else(|e| e.into_inner());
        g.tokens.insert(id.to_string(), token.clone());
        token
    }

    /// Cancels a target immediately (from the pipe reader, never behind the worker pool).
    pub fn request(&self, target: &str) -> Outcome {
        let g = self.live.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(t) = g.tokens.get(target) {
            let cancelled = t.is_cancelled() || t.cancel();
            return Outcome { found: true, cancelled, finished: t.is_finished() };
        }
        let finished = g.finished.iter().any(|k| k == target);
        Outcome { found: finished, cancelled: false, finished }
    }

    /// Removes a finished request and remembers it for late cancel acknowledgements.
    pub fn finish(&self, id: &str) -> bool {
        let mut g = self.live.lock().unwrap_or_else(|e| e.into_inner());
        match g.tokens.remove(id) {
            Some(t) => {
                t.mark_finished();
                g.finished.push_back(id.to_string());
                while g.finished.len() > FINISHED_MEMORY {
                    g.finished.pop_front();
                }
                true
            }
            None => false,
        }
    }
}

thread_local! {
    static CURRENT: RefCell<Option<Arc<Token>>> = const { RefCell::new(None) };
}

/// Restores the previous thread-local token when dropped (one worker handles one request at a time).
pub struct Guard {
    prev: Option<Arc<Token>>,
}

impl Drop for Guard {
    fn drop(&mut self) {
        let prev = self.prev.take();
        CURRENT.with(|c| *c.borrow_mut() = prev);
    }
}

/// Installs `token` as the calling thread's current request token.
pub fn enter(token: Arc<Token>) -> Guard {
    let prev = CURRENT.with(|c| c.borrow_mut().replace(token));
    Guard { prev }
}

/// True when the request running on this thread has been cancelled.
pub fn is_cancelled() -> bool {
    CURRENT.with(|c| c.borrow().as_ref().is_some_and(|t| t.is_cancelled()))
}

/// A cancellation checkpoint for long-running work: `Err(cancelled: ...)` once the request is
/// cancelled, `Ok(())` otherwise (so normal results are untouched).
pub fn checkpoint() -> Result<(), OpError> {
    if is_cancelled() {
        Err(OpError::Failed("cancelled: request cancelled".into()))
    } else {
        Ok(())
    }
}

/// Sleeps up to `d`, checkpointing at least every 20 ms so long waits return promptly on cancel.
pub fn sleep(d: Duration) -> Result<(), OpError> {
    let deadline = Instant::now() + d;
    loop {
        checkpoint()?;
        let now = Instant::now();
        if now >= deadline {
            return Ok(());
        }
        std::thread::sleep((deadline - now).min(Duration::from_millis(20)));
    }
}

/// One queued job's cancellation context: registry handle, key and token, so a worker can skip a
/// cancelled queued op and remove the registry entry when the op is finished.
#[derive(Clone)]
pub struct JobCtx {
    registry: Arc<Registry>,
    key: String,
    token: Arc<Token>,
}

impl JobCtx {
    pub fn new(registry: &Arc<Registry>, key: &str) -> JobCtx {
        let token = registry.register(key);
        JobCtx { registry: registry.clone(), key: key.to_string(), token }
    }

    pub fn cancelled(&self) -> bool {
        self.token.is_cancelled()
    }

    pub fn enter(&self) -> Guard {
        enter(self.token.clone())
    }

    pub fn finish(&self) {
        self.registry.finish(&self.key);
    }
}

/// Builds the protocol reply line for a `cancel` control request without submitting anything to
/// the worker pool: `{id, ok:true, cancelled, finished, found, target}`.
pub fn cancel_ack(registry: &Registry, req: &Map<String, Value>) -> String {
    let target = req.get("target").cloned().unwrap_or(Value::Null);
    let outcome = req.get("target").map(|t| registry.request(&id_key(t))).unwrap_or_default();
    let mut m = Map::new();
    m.insert("ok".into(), Value::Bool(true));
    m.insert("cancelled".into(), Value::Bool(outcome.cancelled));
    m.insert("finished".into(), Value::Bool(outcome.finished));
    m.insert("found".into(), Value::Bool(outcome.found));
    m.insert("target".into(), target);
    crate::proto::encode_reply(req.get("id"), Ok(m))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn request_cancels_and_finish_remembers_the_target() {
        let reg = Registry::new();
        let token = reg.register("7");
        assert!(!token.is_cancelled());
        assert_eq!(reg.request("7"), Outcome { found: true, cancelled: true, finished: false });
        assert!(token.is_cancelled());
        assert_eq!(reg.request("7"), Outcome { found: true, cancelled: true, finished: false });
        assert!(reg.finish("7"));
        assert!(!reg.finish("7"));
        assert!(token.is_finished());
        assert_eq!(reg.request("7"), Outcome { found: true, cancelled: false, finished: true });
        assert_eq!(reg.request("999"), Outcome::default());
    }

    #[test]
    fn checkpoints_use_the_current_token_and_guards_nest() {
        assert!(!is_cancelled());
        assert!(checkpoint().is_ok());
        let reg = Registry::new();
        let outer = reg.register("1");
        let inner = reg.register("2");
        let g1 = enter(outer);
        reg.request("1");
        assert!(is_cancelled());
        let err = checkpoint().unwrap_err();
        assert!(err.to_string().starts_with("cancelled: "));
        {
            let _g2 = enter(inner);
            assert!(!is_cancelled());
            assert!(checkpoint().is_ok());
            reg.request("2");
            assert!(is_cancelled());
        }
        assert!(is_cancelled(), "the outer token is restored after the inner guard drops");
        drop(g1);
        assert!(!is_cancelled());
        assert!(checkpoint().is_ok());
    }

    #[test]
    fn queued_job_can_be_cancelled_before_it_starts() {
        let reg = Arc::new(Registry::new());
        let ctx = JobCtx::new(&reg, "42");
        assert!(!ctx.cancelled());
        let outcome = reg.request("42");
        assert!(outcome.found && outcome.cancelled && !outcome.finished);
        assert!(ctx.cancelled(), "the worker sees the cancel before dispatching");
        ctx.finish();
        assert_eq!(reg.request("42"), Outcome { found: true, cancelled: false, finished: true });
    }

    #[test]
    fn cancel_ack_reports_id_target_and_state() {
        let reg = Registry::new();
        let local = Arc::new(reg);
        let _live = JobCtx::new(&local, "5");
        let req: Map<String, Value> = json!({"id": 9, "op": "cancel", "target": 5}).as_object().unwrap().clone();
        let ack: Value = serde_json::from_str(&cancel_ack(&local, &req)).unwrap();
        assert_eq!(ack, json!({"id": 9, "ok": true, "cancelled": true, "finished": false, "found": true, "target": 5}));
        let unknown: Map<String, Value> = json!({"id": "c", "op": "cancel", "target": 404}).as_object().unwrap().clone();
        let miss: Value = serde_json::from_str(&cancel_ack(&local, &unknown)).unwrap();
        assert_eq!(miss, json!({"id": "c", "ok": true, "cancelled": false, "finished": false, "found": false, "target": 404}));
    }

    #[test]
    fn numeric_and_string_ids_have_distinct_keys() {
        assert_eq!(id_key(&json!(7)), "7");
        assert_eq!(id_key(&json!("7")), "\"7\"");
        assert_ne!(id_key(&json!(7)), id_key(&json!("7")));
    }
}
