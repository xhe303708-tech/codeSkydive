//! Live animator runtime: stdin reader thread -> mpsc -> Win32 UI thread with a
//! ~16 ms timer that advances the shared `Engine` and presents layered windows.
#![cfg(windows)]

use std::collections::{HashMap, HashSet};
use std::io::BufReader;
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::thread;
use std::time::Instant;

use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, KillTimer, SetTimer, TranslateMessage, MSG,
};

use super::protocol::{next_line, parse_line};
use super::raster::Bitmap;
use super::render::{HEIGHT, TIP_X, TIP_Y, WIDTH};
use super::state::{Engine, Outcome};
use super::win::{ensure_class, LayeredWindow};

const TIMER_MS: u32 = 16;

enum Input {
    Line(String),
    Eof,
    ReadError(String),
}

/// Reads stdin on a background thread and forwards lines (plus EOF/error markers)
/// to the UI thread. The channel closes if the UI thread exits.
fn spawn_stdin_reader(sender: Sender<Input>) {
    let _ = thread::Builder::new().name("animator-stdin".into()).spawn(move || {
        let stdin = std::io::stdin();
        let mut reader = BufReader::new(stdin.lock());
        let mut buf = Vec::new();
        loop {
            match next_line(&mut reader, &mut buf) {
                Ok(Some(line)) => {
                    if sender.send(Input::Line(line)).is_err() {
                        return;
                    }
                }
                Ok(None) => {
                    let _ = sender.send(Input::Eof);
                    return;
                }
                Err(error) => {
                    let _ = sender.send(Input::ReadError(error.to_string()));
                    return;
                }
            }
        }
    });
}

struct Runtime {
    engine: Engine,
    windows: HashMap<String, LayeredWindow>,
    scratch: Bitmap,
    start: Instant,
}

impl Runtime {
    fn new() -> Self {
        Self {
            engine: Engine::new(),
            windows: HashMap::new(),
            scratch: Bitmap::new(WIDTH, HEIGHT),
            start: Instant::now(),
        }
    }

    fn now_ms(&self) -> f64 {
        self.start.elapsed().as_secs_f64() * 1000.0
    }

    /// Applies one input line; returns true when the animator should exit.
    fn handle_line(&mut self, line: &str) -> bool {
        let now = self.now_ms();
        match parse_line(line) {
            Ok(Some(command)) => self.engine.apply(command, now) == Outcome::Quit,
            Ok(None) => false,
            Err(error) => {
                eprintln!("animator: {error}");
                false
            }
        }
    }

    fn tick(&mut self) {
        let now = self.now_ms();
        self.engine.tick(now);
        self.sync(now);
    }

    /// Mirrors `engine` cursors onto layered windows: create missing ones, upload
    /// changed frames, and drop windows whose cursor was dismissed/cleared/expired.
    fn sync(&mut self, now: f64) {
        let live: HashSet<String> = self.engine.cursors().iter().map(|c| c.id.clone()).collect();
        self.windows.retain(|id, _| live.contains(id));
        for cursor in self.engine.cursors() {
            let view = cursor.view(now);
            if !self.windows.contains_key(&cursor.id) {
                let x = (view.tip_x - TIP_X as f64).round().clamp(-100_000.0, 100_000.0) as i32;
                let y = (view.tip_y - TIP_Y as f64).round().clamp(-100_000.0, 100_000.0) as i32;
                match LayeredWindow::create(x, y) {
                    Ok(window) => {
                        self.windows.insert(cursor.id.clone(), window);
                    }
                    Err(error) => {
                        eprintln!("animator: create window for '{}': {error}", cursor.id);
                        continue;
                    }
                }
            }
            if let Some(window) = self.windows.get_mut(&cursor.id) {
                if let Err(error) = window.present(&view, &mut self.scratch) {
                    eprintln!("animator: present '{}': {error}", cursor.id);
                }
            }
        }
    }
}

fn message_loop(runtime: &mut Runtime, receiver: &Receiver<Input>) -> i32 {
    loop {
        let mut message = MSG::default();
        let result = unsafe { GetMessageW(&mut message, None, 0, 0) };
        if result.0 <= 0 {
            return if result.0 < 0 { 1 } else { 0 };
        }
        unsafe {
            let _ = TranslateMessage(&message);
            DispatchMessageW(&message);
        }
        let mut quit = false;
        loop {
            match receiver.try_recv() {
                Ok(Input::Line(line)) => {
                    if runtime.handle_line(&line) {
                        quit = true;
                        break;
                    }
                }
                Ok(Input::Eof) => {
                    quit = true;
                    break;
                }
                Ok(Input::ReadError(error)) => {
                    eprintln!("animator: stdin read error: {error}");
                    quit = true;
                    break;
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    quit = true;
                    break;
                }
            }
        }
        if quit {
            return 0;
        }
        runtime.tick();
    }
}

/// Runs the live animator on the calling thread until `shutdown`, stdin EOF, or an
/// unrecoverable UI-thread error. All owned windows are destroyed before returning.
pub fn run_live() -> i32 {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    if let Err(error) = ensure_class() {
        eprintln!("animator: {error}");
        return 1;
    }
    let (sender, receiver) = mpsc::channel::<Input>();
    spawn_stdin_reader(sender);
    let timer = unsafe { SetTimer(None, 0, TIMER_MS, None) };
    if timer == 0 {
        eprintln!("animator: SetTimer failed");
        return 1;
    }
    let mut runtime = Runtime::new();
    let exit_code = message_loop(&mut runtime, &receiver);
    drop(runtime.windows.drain());
    unsafe {
        let _ = KillTimer(None, timer);
    }
    exit_code
}
