//! codeskydive-native.exe: codeSkydive's Windows helper. Same JSON-lines protocol and ops as the
//! macOS helper (docs/native-executor.md), served on a per-user named pipe
//! (docs/windows-executor.md).
#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]
// Off Windows only the platform-neutral modules build, for their unit tests.
#![cfg_attr(not(windows), allow(dead_code))]

mod animator;
mod appname;
mod axfmt;
mod cover;
mod env_compat;
mod error;
mod instance;
mod lanes;
mod ocrtext;
mod proto;
mod raster;

#[cfg(windows)]
mod input;
#[cfg(windows)]
mod win;

#[cfg(windows)]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    // The standalone cursor animator must be dispatched before the helper's pipe and
    // single-instance setup so it can run beside the service without touching it.
    if args.iter().skip(1).any(|arg| arg == "--animator") {
        std::process::exit(animator::run(&args));
    }
    std::process::exit(win::run());
}

#[cfg(not(windows))]
fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().skip(1).any(|arg| arg == "--animator") {
        std::process::exit(animator::run(&args));
    }
    eprintln!("codeskydive-native is the Windows helper; on macOS use native/ (codeSkydiveNative.app)");
    std::process::exit(2);
}
