//! xdotool-style key specs (`Return`, `super+a`, `ctrl+shift+Tab`) to Windows virtual keys.
//! Windows convention: `ctrl`/`control` -> Ctrl, `alt`/`option`/`opt`/`altgr` -> Alt,
//! `shift` -> Shift, `win`/`windows` -> the Windows key. The primary-command aliases
//! `cmd`/`command`/`meta`/`super`/`primary` map to Ctrl on Windows so Mac-written shortcut
//! plans keep working (copy/paste/select-all); there is no literal Cmd key on Windows.
//! Modifier and key names are matched case-insensitively; `altgr` is treated as Alt (Right
//! Alt) and is never expanded into Ctrl+Alt, which would mangle CJK and alternate layouts.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mod {
    Ctrl,
    Shift,
    Alt,
    Win,
}

impl Mod {
    pub fn vk(self) -> u16 {
        match self {
            Mod::Ctrl => 0x11,
            Mod::Shift => 0x10,
            Mod::Alt => 0x12,
            Mod::Win => 0x5B,
        }
    }
}

/// A key: a virtual-key code and whether it is an extended key (arrows, Home, Delete, ...).
/// `Char` is a printable character whose key depends on the keyboard layout.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Key {
    Vk(u16, bool),
    Char(char),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Spec {
    pub mods: Vec<Mod>,
    pub key: Key,
}

pub fn modifier(name: &str) -> Option<Mod> {
    Some(match name.to_ascii_lowercase().as_str() {
        "super" | "cmd" | "command" | "meta" | "ctrl" | "control" | "primary" => Mod::Ctrl,
        "shift" => Mod::Shift,
        "alt" | "altgr" | "alt_graph" | "opt" | "option" => Mod::Alt,
        "win" | "windows" => Mod::Win,
        _ => return None,
    })
}

fn named(n: &str) -> Option<Key> {
    let v = |c: u16| Some(Key::Vk(c, false));
    let x = |c: u16| Some(Key::Vk(c, true));
    match n {
        "return" | "enter" => v(0x0D),
        "kp_enter" => x(0x0D),
        "escape" | "esc" => v(0x1B),
        "tab" | "iso_left_tab" => v(0x09),
        "backspace" | "back_space" => v(0x08),
        "space" => v(0x20),
        "delete" | "del" => x(0x2E),
        "insert" => x(0x2D),
        "home" => x(0x24),
        "end" => x(0x23),
        "page_up" | "pageup" | "prior" => x(0x21),
        "page_down" | "pagedown" | "next" => x(0x22),
        "left" => x(0x25),
        "up" => x(0x26),
        "right" => x(0x27),
        "down" => x(0x28),
        "menu" => x(0x5D),
        "caps_lock" => v(0x14),
        "print" => x(0x2C),
        "pause" => v(0x13),
        "minus" => Some(Key::Char('-')),
        "plus" => Some(Key::Char('+')),
        "equal" => Some(Key::Char('=')),
        "comma" => Some(Key::Char(',')),
        "period" => Some(Key::Char('.')),
        "slash" => Some(Key::Char('/')),
        "backslash" => Some(Key::Char('\\')),
        "semicolon" => Some(Key::Char(';')),
        "apostrophe" => Some(Key::Char('\'')),
        "grave" => Some(Key::Char('`')),
        "bracketleft" => Some(Key::Char('[')),
        "bracketright" => Some(Key::Char(']')),
        _ => {
            if let Some(d) = n.strip_prefix("kp_").and_then(|d| d.parse::<u16>().ok()).filter(|d| *d <= 9) {
                return v(0x60 + d);
            }
            let f = n.strip_prefix('f').and_then(|d| d.parse::<u16>().ok()).filter(|d| (1..=24).contains(d))?;
            v(0x6F + f)
        }
    }
}

/// The key token alone: a name, a letter or digit, or any other single character.
pub fn key(token: &str) -> Option<Key> {
    let mut cs = token.chars();
    if let (Some(c), None) = (cs.next(), cs.clone().next()) {
        return Some(match c {
            'a'..='z' => Key::Vk(c.to_ascii_uppercase() as u16, false),
            'A'..='Z' | '0'..='9' => Key::Vk(c as u16, false),
            ' ' => Key::Vk(0x20, false),
            _ => Key::Char(c),
        });
    }
    named(&token.to_ascii_lowercase())
}

pub fn parse(spec: &str) -> Result<Spec, String> {
    let spec = spec.trim();
    // a lone "+" or a trailing "+" (as in "ctrl++") names the plus key
    let (head, last) = match spec.strip_suffix("++") {
        Some(h) => (h, "+"),
        None if spec == "+" => ("", "+"),
        None => match spec.rfind('+') {
            Some(i) => (&spec[..i], &spec[i + 1..]),
            None => ("", spec),
        },
    };
    if last.is_empty() {
        return Err("invalid-args: empty key spec".into());
    }
    let mut mods = Vec::new();
    for m in head.split('+').map(str::trim).filter(|m| !m.is_empty()) {
        let m = modifier(m).ok_or_else(|| format!("invalid-args: unknown modifier: {m}"))?;
        if !mods.contains(&m) {
            mods.push(m);
        }
    }
    // a modifier named alone ("ctrl", "win") is a key press of that modifier
    let key = key(last)
        .or_else(|| modifier(last).map(|m| Key::Vk(m.vk(), m == Mod::Win)))
        .ok_or_else(|| format!("invalid-args: unknown key: {last}"))?;
    Ok(Spec { mods, key })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_modifiers() {
        assert_eq!(parse("Return").unwrap(), Spec { mods: vec![], key: Key::Vk(0x0D, false) });
        assert_eq!(parse("super+a").unwrap(), Spec { mods: vec![Mod::Ctrl], key: Key::Vk(b'A' as u16, false) });
        assert_eq!(parse("cmd+shift+Tab").unwrap().mods, vec![Mod::Ctrl, Mod::Shift]);
        assert_eq!(parse("win+d").unwrap().mods, vec![Mod::Win]);
        assert_eq!(parse("ctrl+Left").unwrap().key, Key::Vk(0x25, true));
        assert_eq!(parse("F12").unwrap().key, Key::Vk(0x7B, false));
        assert_eq!(parse("KP_7").unwrap().key, Key::Vk(0x67, false));
        assert_eq!(parse("Page_Down").unwrap().key, Key::Vk(0x22, true));
        assert_eq!(parse("ctrl+minus").unwrap().key, Key::Char('-'));
        assert_eq!(parse("ctrl++").unwrap(), Spec { mods: vec![Mod::Ctrl], key: Key::Char('+') });
        assert_eq!(parse("shift").unwrap().key, Key::Vk(0x10, false));
        assert_eq!(parse("ctrl+ctrl+c").unwrap().mods, vec![Mod::Ctrl]);
    }

    #[test]
    fn modifier_aliases() {
        assert_eq!(modifier("ctrl"), Some(Mod::Ctrl));
        assert_eq!(modifier("control"), Some(Mod::Ctrl));
        assert_eq!(modifier("alt"), Some(Mod::Alt));
        assert_eq!(modifier("option"), Some(Mod::Alt));
        assert_eq!(modifier("opt"), Some(Mod::Alt));
        assert_eq!(modifier("shift"), Some(Mod::Shift));
        assert_eq!(modifier("win"), Some(Mod::Win));
        assert_eq!(modifier("windows"), Some(Mod::Win));
        for a in ["meta", "cmd", "command", "super", "primary"] {
            assert_eq!(modifier(a), Some(Mod::Ctrl), "{a} should map to Ctrl on Windows");
        }
        assert_eq!(modifier("hyper"), None);
    }

    #[test]
    fn case_insensitive_normalization() {
        assert_eq!(parse("CTRL+C").unwrap().mods, vec![Mod::Ctrl]);
        assert_eq!(parse("CONTROL+V").unwrap().mods, vec![Mod::Ctrl]);
        assert_eq!(parse("ENTER").unwrap().key, Key::Vk(0x0D, false));
        assert_eq!(parse("RETURN").unwrap().key, Key::Vk(0x0D, false));
        assert_eq!(parse("ESC").unwrap().key, Key::Vk(0x1B, false));
        assert_eq!(parse("ESCAPE").unwrap().key, Key::Vk(0x1B, false));
        assert_eq!(parse("SUPER+A").unwrap().mods, vec![Mod::Ctrl]);
        assert_eq!(parse("META+A").unwrap().mods, vec![Mod::Ctrl]);
        assert_eq!(parse("WINDOWS+A").unwrap().mods, vec![Mod::Win]);
        assert_eq!(parse("ALTGR+E").unwrap().mods, vec![Mod::Alt]);
        assert_eq!(modifier("altgr"), Some(Mod::Alt));
        assert_eq!(modifier("Alt_Graph"), Some(Mod::Alt));
    }

    #[test]
    fn errors() {
        assert!(parse("").unwrap_err().starts_with("invalid-args"));
        assert!(parse("hyper+a").unwrap_err().contains("unknown modifier"));
        assert!(parse("ctrl+Foo").unwrap_err().contains("unknown key"));
        assert!(parse("F25").is_err());
    }
}
