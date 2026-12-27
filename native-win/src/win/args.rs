//! Typed access to request fields, as the macOS router reads them.

use crate::error::OpError;
use serde_json::{Map, Value};

pub type Req = Map<String, Value>;

pub fn str_of<'a>(req: &'a Req, k: &str) -> Option<&'a str> {
    req.get(k).and_then(Value::as_str)
}

pub fn int_of(req: &Req, k: &str) -> Option<i64> {
    req.get(k).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
}

pub fn num_of(req: &Req, k: &str) -> Option<f64> {
    req.get(k).and_then(Value::as_f64)
}

pub fn point(v: Option<&Value>) -> Option<(f64, f64)> {
    let a = v?.as_array()?;
    (a.len() == 2).then_some(())?;
    Some((a[0].as_f64()?, a[1].as_f64()?))
}

pub fn point_of(req: &Req, k: &str) -> Result<(f64, f64), OpError> {
    point(req.get(k)).ok_or_else(|| OpError::InvalidArgs(format!("{k} must be [x, y]")))
}

/// `size: {width, height}` (or legacy `[w, h]`) sent by the client from its frame image size.
pub fn size_of(req: &Req) -> Option<(f64, f64)> {
    let v = req.get("size")?;
    let pair = match v {
        Value::Object(s) => (s.get("width")?.as_f64()?, s.get("height")?.as_f64()?),
        Value::Array(a) if a.len() == 2 => (a[0].as_f64()?, a[1].as_f64()?),
        _ => return None,
    };
    (pair.0.is_finite() && pair.1.is_finite() && pair.0 > 0.0 && pair.1 > 0.0).then_some(pair)
}

pub fn mods_of(req: &Req) -> Vec<String> {
    req.get("modifiers")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|m| m.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

pub fn text_of(req: &Req, k: &str) -> Result<String, OpError> {
    str_of(req, k).map(str::to_string).ok_or_else(|| OpError::InvalidArgs(format!("{k} is required")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn size_of_accepts_object_and_array_and_rejects_bad_values() {
        for good in [json!({"width": 960, "height": 540}), json!([960, 540])] {
            let req = json!({ "size": good }).as_object().unwrap().clone();
            assert_eq!(size_of(&req), Some((960.0, 540.0)));
        }
        for bad in [json!([0, 540]), json!([960]), json!({"width": 960}), json!("960x540")] {
            let req = json!({ "size": bad }).as_object().unwrap().clone();
            assert_eq!(size_of(&req), None);
        }
    }
}
