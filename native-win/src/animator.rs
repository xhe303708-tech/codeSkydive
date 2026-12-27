//! Out-of-process cursor animator (`codeskydive-native.exe --animator`).
//! Reads JSON-lines commands from stdin and animates click-through layered cursor
//! windows on its own UI thread. `--dry-run` validates the same command stream
//! without touching Win32 or creating any windows (safe for tests and CI).

mod font;
pub mod motion;
pub mod protocol;
pub mod raster;
pub mod render;
pub mod state;

#[cfg(windows)]
pub mod runtime;
#[cfg(windows)]
pub mod win;

use std::io::BufRead;

use protocol::{next_line, parse_line};
use state::{Engine, Outcome};

/// Entry point used by `main.rs` when `--animator` appears anywhere in argv.
/// `args` is the full argv (including the executable name). Returns the exit code.
pub fn run(args: &[String]) -> i32 {
    let dry_run = args.iter().skip(1).any(|arg| arg == "--dry-run");
    if dry_run {
        let stdin = std::io::stdin();
        return dry_run_stream(stdin.lock());
    }
    #[cfg(windows)]
    {
        runtime::run_live()
    }
    #[cfg(not(windows))]
    {
        eprintln!("--animator live mode requires Windows; use --animator --dry-run for protocol tests");
        2
    }
}

/// Parses and applies the whole command stream to an `Engine` without creating any
/// windows. Bad lines are logged to stderr and skipped. Returns 0 on shutdown or EOF.
pub fn dry_run_stream<R: BufRead>(mut reader: R) -> i32 {
    let mut engine = Engine::new();
    let mut buffer = Vec::new();
    let mut line_no: u64 = 0;
    loop {
        match next_line(&mut reader, &mut buffer) {
            Ok(None) => return 0,
            Err(error) => {
                eprintln!("animator dry-run: stdin read error: {error}");
                return 1;
            }
            Ok(Some(line)) => {
                line_no += 1;
                match parse_line(&line) {
                    Ok(Some(command)) => {
                        // Synthetic clock: one millisecond per consumed line.
                        if engine.apply(command, line_no as f64) == Outcome::Quit {
                            return 0;
                        }
                    }
                    Ok(None) => {}
                    Err(error) => eprintln!("animator dry-run: line {line_no}: {error}"),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn dry_run_applies_protocol_and_exits_zero_on_shutdown() {
        let script = [
            "{\"cmd\":\"config\",\"speed\":\"fast\",\"dark\":true}",
            "not json at all",
            "{\"cmd\":\"bogus\"}",
            "",
            "{\"cmd\":\"follow\",\"id\":\"a\",\"agent\":\"Claude\",\"caption\":\"hi\",\"x\":100,\"y\":200,\"approach\":false,\"speed\":\"deliberate\",\"dark\":false}",
            "{\"cmd\":\"follow\",\"id\":\"b\",\"x\":10,\"y\":20,\"unknown\":123}",
            "{\"cmd\":\"dismiss\",\"id\":\"a\",\"afterSeconds\":1.5}",
            "{\"cmd\":\"clear\"}",
            "{\"cmd\":\"shutdown\"}",
            "{\"cmd\":\"follow\",\"id\":\"after-shutdown\",\"x\":0,\"y\":0}",
        ]
        .join("\n");
        assert_eq!(dry_run_stream(Cursor::new(script)), 0);
    }

    #[test]
    fn dry_run_treats_eof_as_clean_exit_and_survives_bad_utf8() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"{\"cmd\":\"follow\",\"id\":\"a\",\"x\":1,\"y\":2}\n");
        bytes.extend_from_slice(&[0xff, 0xfe, b'\n']);
        bytes.extend_from_slice(b"{\"cmd\":\"clear\"}");
        assert_eq!(dry_run_stream(Cursor::new(bytes)), 0);
        assert_eq!(dry_run_stream(Cursor::new("")), 0);
    }
}
