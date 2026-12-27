//! UIA click helpers split out of router_input.rs to keep that file under the repository line limit.
use serde_json::{Map, Value};
use windows::Win32::UI::Accessibility::{
    IUIAutomationElement, IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern, UIA_InvokePatternId,
    UIA_SelectionItemPatternId,
};

pub(super) fn uia_reply(via: String, point: Option<(i32, i32)>) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("via".into(), Value::String(via));
    if let Some((x, y)) = point {
        out.insert("point".into(), Value::Array(vec![Value::from(x), Value::from(y)]));
    }
    // UIA Invoke/SelectionItem success is dispatch evidence, not visible confirmation.
    out.insert("verified".into(), Value::Bool(false));
    out.insert("effect".into(), Value::String("unknown".into()));
    out
}

pub(super) fn uia_invoke(el: &IUIAutomationElement) -> Result<&'static str, String> {
    unsafe {
        if let Ok(inv) = el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
            inv.Invoke().map_err(|e| e.to_string())?;
            return Ok("invoke");
        }
        if let Ok(sel) = el.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId) {
            sel.Select().map_err(|e| e.to_string())?;
            return Ok("select");
        }
    }
    Err("element supports neither Invoke nor SelectionItem pattern".into())
}
