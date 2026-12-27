//! Named-pipe server: one byte-mode pipe instance per client, JSON lines both ways. Requests run
//! concurrently on the worker pool, matched by id. `op:"cancel"` lines are answered by the reader
//! thread itself without queueing behind work. The ACL grants the current user only.

use super::cancel;
use super::router::health_map;
use super::session::log;
use super::worker::Worker;
use crate::error::OpError;
use crate::lanes::Inflight;
use crate::proto::{encode_reply, parse_request, LineBuffer};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, HANDLE, HLOCAL, LocalFree, ERROR_IO_PENDING, ERROR_PIPE_CONNECTED, INVALID_HANDLE_VALUE,
};
use windows::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY, TOKEN_USER, TokenIntegrityLevel, TokenUser,
};
use windows::Win32::Storage::FileSystem::{
    FlushFileBuffers, ReadFile, WriteFile, FILE_FLAGS_AND_ATTRIBUTES, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED,
    PIPE_ACCESS_DUPLEX,
};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows::Win32::System::Threading::{CreateEventW, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};
use windows::Win32::System::IO::{GetOverlappedResult, OVERLAPPED};

/// Admin-pipe hardening: when on, every client's token is checked for the server SID and a
/// medium-or-higher integrity level before it may serve requests.
static ADMIN_MODE: AtomicBool = AtomicBool::new(false);
static PIPE_PATH: OnceLock<String> = OnceLock::new();

pub fn set_admin_mode(on: bool) {
    ADMIN_MODE.store(on, Ordering::Relaxed);
}

pub fn admin_mode() -> bool {
    ADMIN_MODE.load(Ordering::Relaxed)
}

/// Remembers the serving pipe path for the `health` reply.
pub fn set_pipe_path(path: &str) {
    let _ = PIPE_PATH.set(path.to_string());
}

pub fn current_pipe() -> &'static str {
    PIPE_PATH.get().map(|s| s.as_str()).unwrap_or("")
}

/// Mandatory integrity RID of a token (`0x1000` low, `0x2000` medium, `0x3000` high).
fn token_integrity_rid(tok: HANDLE) -> Option<u32> {
    let mut len = 0u32;
    let _ = unsafe { GetTokenInformation(tok, TokenIntegrityLevel, None, 0, &mut len) };
    let mut buf = vec![0u8; len as usize];
    unsafe { GetTokenInformation(tok, TokenIntegrityLevel, Some(buf.as_mut_ptr() as *mut _), len, &mut len) }.ok()?;
    let label = unsafe { &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL) };
    let n = unsafe { *GetSidSubAuthorityCount(label.Label.Sid) } as u32;
    Some(unsafe { *GetSidSubAuthority(label.Label.Sid, n.saturating_sub(1)) })
}

/// SID string of the token's user.
fn token_user_sid(tok: HANDLE) -> Option<String> {
    let mut len = 0u32;
    let _ = unsafe { GetTokenInformation(tok, TokenUser, None, 0, &mut len) };
    let mut buf = vec![0u8; len as usize];
    unsafe { GetTokenInformation(tok, TokenUser, Some(buf.as_mut_ptr() as *mut _), len, &mut len) }.ok()?;
    let user = unsafe { &*(buf.as_ptr() as *const TOKEN_USER) };
    let mut s = PWSTR::null();
    unsafe { ConvertSidToStringSidW(user.User.Sid, &mut s) }.ok()?;
    let out = unsafe { s.to_string().ok() };
    let _ = unsafe { LocalFree(Some(HLOCAL(s.0.cast()))) };
    out
}

/// Admin-pipe gate: the client process must run as the same user and at medium integrity or higher.
fn check_client(h: HANDLE, server_sid: &str) -> Result<(), String> {
    let mut pid = 0u32;
    unsafe { GetNamedPipeClientProcessId(h, &mut pid) }.map_err(|e| format!("pipe: client pid lookup 0x{:08X}", e.code().0 as u32))?;
    let p = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
        .map_err(|e| format!("pipe: OpenProcess({pid}) 0x{:08X}", e.code().0 as u32))?;
    let mut tok = HANDLE::default();
    let tok_ok = unsafe { OpenProcessToken(p, TOKEN_QUERY, &mut tok) }.is_ok();
    let sid_ok = tok_ok && token_user_sid(tok).map(|s| s == server_sid).unwrap_or(false);
    let il = tok_ok.then(|| token_integrity_rid(tok)).flatten().unwrap_or(0);
    if tok_ok {
        let _ = unsafe { CloseHandle(tok) };
    }
    let _ = unsafe { CloseHandle(p) };
    if !sid_ok {
        return Err(format!("pipe: client pid {pid} SID mismatch (rejected)"));
    }
    if il < 0x2000 {
        return Err(format!("pipe: client pid {pid} low integrity {il:#x} (rejected)"));
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Pipe(HANDLE);
// The reader thread owns the handle; workers write replies through `Writer`, under its lock, and
// the reader closes it only after the last reply is out.
unsafe impl Send for Pipe {}
unsafe impl Sync for Pipe {}

pub fn default_path(user: &str) -> String {
    format!("\\\\.\\pipe\\codeskydive-native-{user}")
}

struct Security {
    sd: PSECURITY_DESCRIPTOR,
    attrs: SECURITY_ATTRIBUTES,
}

fn security(sid: &str) -> Result<Security, String> {
    let sddl = HSTRING::from(format!("D:P(A;;GA;;;{sid})"));
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(PCWSTR(sddl.as_ptr()), SDDL_REVISION_1, &mut sd, None) }
        .map_err(|e| format!("pipe ACL: {e}"))?;
    let attrs = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd.0, bInheritHandle: false.into() };
    Ok(Security { sd, attrs })
}

fn create(path: &HSTRING, sec: &Security, first: bool) -> Result<HANDLE, String> {
    let flags = if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { FILE_FLAGS_AND_ATTRIBUTES(0) };
    let h = unsafe {
        CreateNamedPipeW(
            PCWSTR(path.as_ptr()),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | flags,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            1 << 20,
            1 << 16,
            0,
            Some(&sec.attrs),
        )
    };
    if h == INVALID_HANDLE_VALUE || h.is_invalid() {
        return Err(format!("CreateNamedPipe({path}): {:?}", unsafe { GetLastError() }));
    }
    Ok(h)
}

/// Serves forever. Returns an error only when the first instance cannot be created
/// (another helper owns the pipe, or the ACL failed).
pub fn serve(path: &str, sid: &str, worker: Worker) -> Result<(), String> {
    let sec = security(sid)?;
    let wpath = HSTRING::from(path);
    let mut first = true;
    loop {
        let h = match create(&wpath, &sec, first) {
            Ok(h) => h,
            Err(e) if first => {
                unsafe { LocalFree(Some(HLOCAL(sec.sd.0))) };
                return Err(e);
            }
            Err(e) => {
                log(&e);
                std::thread::sleep(std::time::Duration::from_millis(200));
                continue;
            }
        };
        first = false;
        if !connect(h) {
            unsafe { let _ = CloseHandle(h); }
            continue;
        }
        if admin_mode() {
            if let Err(e) = check_client(h, sid) {
                log(&e);
                unsafe { let _ = CloseHandle(h); }
                continue;
            }
        }
        let pipe = Pipe(h);
        let w = worker.clone();
        std::thread::spawn(move || client(pipe, w));
    }
}

/// An event for one overlapped call at a time (manual reset, as GetOverlappedResult expects).
struct Event(HANDLE);

impl Event {
    fn new() -> Option<Event> { unsafe { CreateEventW(None, true, false, None) }.ok().map(Event) }
    fn overlapped(&self) -> OVERLAPPED { OVERLAPPED { hEvent: self.0, ..Default::default() } }
}

impl Drop for Event {
    fn drop(&mut self) { unsafe { let _ = CloseHandle(self.0); } }
}
unsafe impl Send for Event {}

/// Waits for an overlapped call `start` began on `h`; the bytes it moved, or None on failure.
fn finish(h: HANDLE, ov: &OVERLAPPED, started: windows::core::Result<()>) -> Option<u32> {
    if let Err(e) = started { if e.code() != ERROR_IO_PENDING.to_hresult() { return None; } }
    let mut n = 0u32;
    unsafe { GetOverlappedResult(h, ov, &mut n, true) }.ok().map(|_| n)
}

fn connect(h: HANDLE) -> bool {
    let Some(ev) = Event::new() else { return false };
    let mut ov = ev.overlapped();
    match unsafe { ConnectNamedPipe(h, Some(&mut ov)) } {
        Ok(()) => true,
        Err(e) if e.code() == ERROR_PIPE_CONNECTED.to_hresult() => true,
        Err(e) if e.code() == ERROR_IO_PENDING.to_hresult() => finish(h, &ov, Ok(())).is_some(),
        Err(_) => (unsafe { GetLastError() }) == ERROR_PIPE_CONNECTED,
    }
}

/// Writes whole reply lines from any worker thread or the reader thread, one at a time.
struct Writer {
    pipe: Pipe,
    ev: Mutex<Option<Event>>,
}

impl Writer {
    fn write(&self, mut bytes: &[u8]) -> bool {
        let ev = self.ev.lock().unwrap_or_else(|e| e.into_inner());
        let Some(ev) = ev.as_ref() else { return false };
        while !bytes.is_empty() {
            let mut ov = ev.overlapped();
            let started = unsafe { WriteFile(self.pipe.0, Some(bytes), None, Some(&mut ov)) };
            match finish(self.pipe.0, &ov, started) { Some(n) if n > 0 => bytes = &bytes[n as usize..], _ => return false }
        }
        true
    }
}

/// Routes one parsed request: `op:"cancel"` is answered immediately by the reader thread (not
/// counted as inflight, never queued); normal requests get a cancellation token and a pool job.
fn submit(line: &str, writer: &Arc<Writer>, inflight: &Arc<Inflight>, worker: &Worker, registry: &Arc<cancel::Registry>) {
    let req = match parse_request(line) {
        Ok(r) => r,
        Err(e) => {
            writer.write(encode_reply(None, Err(e)).as_bytes());
            return;
        }
    };
    if req.get("op").and_then(Value::as_str) == Some("cancel") {
        writer.write(cancel::cancel_ack(registry, &req).as_bytes());
        return;
    }
    // Health must not queue behind long/hung UIA or capture work: the agent preflight and
    // doctor use it to decide whether the helper is usable at all. The reader thread answers
    // this stateless request immediately.
    if matches!(req.get("op").and_then(Value::as_str), Some("health" | "ping")) {
        writer.write(encode_reply(req.get("id"), health_map(true)).as_bytes());
        return;
    }
    inflight.enter();
    let ctx = cancel::JobCtx::new(registry, &req.get("id").map(cancel::id_key).unwrap_or_default());
    let fin = ctx.clone();
    let (w, f) = (writer.clone(), inflight.clone());
    if !worker.submit_with_ctx(line, ctx, move |reply| { w.write(reply.as_bytes()); f.leave(); }) {
        fin.finish();
        writer.write(encode_reply(req.get("id"), Err(OpError::Failed("worker stopped".into()))).as_bytes());
        inflight.leave();
    }
}

fn client(pipe: Pipe, worker: Worker) {
    let h = pipe.0;
    let writer = Arc::new(Writer { pipe, ev: Mutex::new(Event::new()) });
    let inflight = Arc::new(Inflight::default());
    let registry = Arc::new(cancel::Registry::new());
    if let Some(rev) = Event::new() {
        let mut lines = LineBuffer::default();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let mut ov = rev.overlapped();
            let started = unsafe { ReadFile(h, Some(&mut buf), None, Some(&mut ov)) };
            let n = match finish(h, &ov, started) {
                Some(n) if n > 0 => n,
                _ => break,
            };
            for line in lines.push(&buf[..n as usize]) {
                match line {
                    Ok(l) => submit(&l, &writer, &inflight, &worker, &registry),
                    Err(e) => { writer.write(encode_reply(None, Err(OpError::Failed(e))).as_bytes()); }
                }
            }
        }
    } else {
        log("pipe: no event for reads");
    }
    // The client hung up or the read failed: replies still running finish (and fail to write)
    // before the handle goes.
    inflight.wait_zero();
    unsafe {
        let _ = FlushFileBuffers(h);
        let _ = DisconnectNamedPipe(h);
        let _ = CloseHandle(h);
    }
}
