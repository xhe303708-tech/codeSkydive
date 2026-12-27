//! JSON-lines command protocol for `codeskydive-native.exe --animator`.
//! One UTF-8 JSON object per line on stdin; unknown fields are ignored, malformed
//! lines are reported by the caller and skipped. Parsing never panics.

use std::io::BufRead;

use serde_json::{Map, Value};

use super::motion::Speed;

pub const DEFAULT_IDLE_SECONDS: f64 = 3.5;
pub const DEFAULT_DISMISS_SECONDS: f64 = 2.0;
const COORD_LIMIT: f64 = 100_000.0;
const MAX_DISMISS_SECONDS: f64 = 86_400.0;

#[derive(Clone, Debug, PartialEq)]
pub struct FollowCmd {
    pub id: String,
    pub agent: String,
    pub caption: Option<String>,
    pub x: f64,
    pub y: f64,
    pub approach: bool,
    pub speed: Option<Speed>,
    pub dark: Option<bool>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    Follow(FollowCmd),
    Dismiss { id: String, after_seconds: f64 },
    Clear,
    Config { speed: Option<Speed>, dark: Option<bool> },
    Shutdown,
}

/// Parses one stdin line. `Ok(None)` means blank; `Err` means a bad line to log and skip.
pub fn parse_line(line: &str) -> Result<Option<Command>, String> {
    let trimmed = line.trim().trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let value: Value = serde_json::from_str(trimmed).map_err(|e| format!("invalid JSON: {e}"))?;
    let obj = value.as_object().ok_or_else(|| "command must be a JSON object".to_string())?;
    let cmd = obj
        .get("cmd")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing string field 'cmd'".to_string())?;
    match cmd {
        "follow" => parse_follow(obj).map(|f| Some(Command::Follow(f))),
        "dismiss" => parse_dismiss(obj).map(|c| Some(c)),
        "clear" => Ok(Some(Command::Clear)),
        "config" => Ok(Some(Command::Config {
            speed: obj.get("speed").and_then(Value::as_str).and_then(Speed::parse),
            dark: obj.get("dark").and_then(Value::as_bool),
        })),
        "shutdown" => Ok(Some(Command::Shutdown)),
        other => Err(format!("unknown cmd '{other}'")),
    }
}

fn required_id(obj: &Map<String, Value>) -> Result<String, String> {
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing string field 'id'".to_string())?;
    if id.is_empty() {
        return Err("field 'id' must not be empty".to_string());
    }
    Ok(id.to_string())
}

fn parse_follow(obj: &Map<String, Value>) -> Result<FollowCmd, String> {
    let id = required_id(obj)?;
    let x = required_number(obj, "x")?;
    let y = required_number(obj, "y")?;
    let agent = obj.get("agent").and_then(Value::as_str).unwrap_or("").to_string();
    let caption = match obj.get("caption") {
        Some(Value::String(text)) => Some(text.clone()),
        _ => None,
    };
    let approach = obj.get("approach").and_then(Value::as_bool).unwrap_or(false);
    let speed = obj.get("speed").and_then(Value::as_str).and_then(Speed::parse);
    let dark = obj.get("dark").and_then(Value::as_bool);
    Ok(FollowCmd {
        id,
        agent,
        caption,
        x: x.clamp(-COORD_LIMIT, COORD_LIMIT),
        y: y.clamp(-COORD_LIMIT, COORD_LIMIT),
        approach,
        speed,
        dark,
    })
}

fn required_number(obj: &Map<String, Value>, name: &str) -> Result<f64, String> {
    obj.get(name)
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("missing finite numeric field '{name}'"))
}

fn parse_dismiss(obj: &Map<String, Value>) -> Result<Command, String> {
    let id = required_id(obj)?;
    let after_seconds = obj
        .get("afterSeconds")
        .and_then(Value::as_f64)
        .filter(|v| v.is_finite())
        .unwrap_or(DEFAULT_DISMISS_SECONDS)
        .clamp(0.0, MAX_DISMISS_SECONDS);
    Ok(Command::Dismiss { id, after_seconds })
}

/// Reads one newline-delimited line tolerantly: invalid UTF-8 becomes replacement
/// characters (then fails JSON parsing and is skipped) instead of aborting the stream.
/// Returns `Ok(None)` at EOF; the returned text keeps any trailing newline.
pub fn next_line<R: BufRead>(reader: &mut R, buf: &mut Vec<u8>) -> std::io::Result<Option<String>> {
    buf.clear();
    let read = reader.read_until(b'\n', buf)?;
    if read == 0 {
        return Ok(None);
    }
    Ok(Some(String::from_utf8_lossy(buf).into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_documented_follow_shape() {
        let line = r#"{"cmd":"follow","id":"a1","agent":"Claude Code","caption":null,"x":640.4,"y":300,"approach":false,"speed":"balanced","dark":false}"#;
        let cmd = parse_line(line).unwrap().unwrap();
        let Command::Follow(f) = cmd else { panic!("expected follow") };
        assert_eq!(f.id, "a1");
        assert_eq!(f.agent, "Claude Code");
        assert_eq!(f.caption, None);
        assert_eq!(f.x, 640.4);
        assert_eq!(f.y, 300.0);
        assert!(!f.approach);
        assert_eq!(f.speed, Some(Speed::Balanced));
        assert_eq!(f.dark, Some(false));
    }

    #[test]
    fn ignores_unknown_fields_and_tolerates_optionals() {
        let line = r#"{"cmd":"follow","id":"x","x":10,"y":20,"extra":{"a":1},"caption":7,"speed":"turbo","dark":"yes"}"#;
        let Command::Follow(f) = parse_line(line).unwrap().unwrap() else { panic!("expected follow") };
        assert_eq!(f.agent, "");
        assert_eq!(f.caption, None);
        assert_eq!(f.approach, false);
        assert_eq!(f.speed, None);
        assert_eq!(f.dark, None);
        assert_eq!(parse_line("  {\"cmd\":\"clear\",\"ignored\":true}\r\n").unwrap(), Some(Command::Clear));
        assert_eq!(parse_line("\u{feff}{\"cmd\":\"shutdown\"}").unwrap(), Some(Command::Shutdown));
    }

    #[test]
    fn parses_dismiss_config_and_tolerates_bad_lines() {
        let Command::Dismiss { id, after_seconds } =
            parse_line(r#"{"cmd":"dismiss","id":"a1","afterSeconds":2}"#).unwrap().unwrap()
        else {
            panic!("expected dismiss")
        };
        assert_eq!(id, "a1");
        assert_eq!(after_seconds, 2.0);
        let Some(Command::Config { speed, dark }) =
            parse_line(r#"{"cmd":"config","speed":"fast","dark":true}"#).unwrap()
        else {
            panic!("expected config")
        };
        assert_eq!(speed, Some(Speed::Fast));
        assert_eq!(dark, Some(true));
        assert_eq!(parse_line("   \r\n").unwrap(), None);
        assert!(parse_line("not json").is_err());
        assert!(parse_line("[]").is_err());
        assert!(parse_line(r#"{"cmd":"warp"}"#).is_err());
        assert!(parse_line(r#"{"cmd":"follow","x":1,"y":2}"#).is_err());
        assert!(parse_line(r#"{"cmd":"follow","id":"","x":1,"y":2}"#).is_err());
        assert!(parse_line(r#"{"cmd":"follow","id":"a","x":"1","y":2}"#).is_err());
        assert!(parse_line(r#"{"cmd":"dismiss","id":"a","afterSeconds":null}"#).is_ok());
    }

    #[test]
    fn next_line_handles_missing_newline_and_invalid_utf8() {
        let data: &[u8] = b"one\n\xff\xfe\nthree";
        let mut reader = data;
        let mut buf = Vec::new();
        assert_eq!(next_line(&mut reader, &mut buf).unwrap().as_deref(), Some("one\n"));
        let bad = next_line(&mut reader, &mut buf).unwrap().unwrap();
        assert!(bad.contains('\u{fffd}'));
        assert!(parse_line(&bad).is_err());
        assert_eq!(next_line(&mut reader, &mut buf).unwrap().as_deref(), Some("three"));
        assert_eq!(next_line(&mut reader, &mut buf).unwrap(), None);
    }
}
