//! Live (non-cached) UIA tree fallback for `ax` when `BuildUpdatedCache` fails (e.g.
//! `0x80040201` UIA_E_EVENTHANDLER_NOT_AVAILABLE when another UIA client on the machine has broken
//! event subscribers, or apps that refuse cache updates). Uses `ControlViewWalker` and `Current*`
//! property reads, stores the same element index store and AX text format as the cached path.

use super::apps::ResolvedApp;
use super::geom;
use super::session;
use super::shared::{self, Elem};
use crate::axfmt::{self, AxNode, MAX_DEPTH, MAX_ELEMENTS};
use crate::error::OpError;
use windows::core::BSTR;
use windows::Win32::UI::Accessibility::*;
use windows::Win32::System::Variant::VARIANT;

fn cur(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<VARIANT> {
    unsafe { el.GetCurrentPropertyValue(id) }.ok()
}

fn cflag(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> bool {
    cur(el, id).and_then(|v| bool::try_from(&v).ok()).unwrap_or(false)
}

fn ctext(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> String {
    cur(el, id).and_then(|v| BSTR::try_from(&v).ok()).map(|b| b.to_string()).unwrap_or_default()
}

fn node_live(el: &IUIAutomationElement) -> AxNode {
    let control_type = unsafe { el.CurrentControlType() }.map(|c| c.0).unwrap_or(0);
    let mut description = ctext(el, UIA_FullDescriptionPropertyId);
    if description.is_empty() {
        description = ctext(el, UIA_HelpTextPropertyId);
    }
    let value = if cflag(el, UIA_IsValuePatternAvailablePropertyId) {
        Some(ctext(el, UIA_ValueValuePropertyId))
    } else if cflag(el, UIA_IsRangeValuePatternAvailablePropertyId) {
        cur(el, UIA_RangeValueValuePropertyId).and_then(|v| f64::try_from(&v).ok()).map(axfmt::number)
    } else if cflag(el, UIA_IsTogglePatternAvailablePropertyId) {
        cur(el, UIA_ToggleToggleStatePropertyId).and_then(|v| i32::try_from(&v).ok()).map(|s| axfmt::toggle_state(s).to_string())
    } else {
        None
    };
    let mut actions = Vec::new();
    for (id, name) in [
        (UIA_IsInvokePatternAvailablePropertyId, "Invoke"),
        (UIA_IsTogglePatternAvailablePropertyId, "Toggle"),
        (UIA_IsExpandCollapsePatternAvailablePropertyId, "Expand"),
        (UIA_IsSelectionItemPatternAvailablePropertyId, "Select"),
        (UIA_IsScrollPatternAvailablePropertyId, "Scroll"),
    ] {
        if cflag(el, id) {
            actions.push(name);
        }
    }
    AxNode {
        control_type,
        name: unsafe { el.CurrentName() }.map(|b| b.to_string()).unwrap_or_default(),
        description,
        automation_id: unsafe { el.CurrentAutomationId() }.map(|b| b.to_string()).unwrap_or_default(),
        value,
        actions,
    }
}

fn visible_live(el: &IUIAutomationElement) -> bool {
    let off = unsafe { el.CurrentIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
    let r = unsafe { el.CurrentBoundingRectangle() }.unwrap_or_default();
    !off && r.right > r.left && r.bottom > r.top
}

fn visit(walker: &IUIAutomationTreeWalker, el: &IUIAutomationElement, depth: usize, lines: &mut Vec<String>, elements: &mut Vec<IUIAutomationElement>, cut: &mut usize) {
    if elements.len() >= MAX_ELEMENTS {
        *cut += 1;
        return;
    }
    let shown = depth == 0 || visible_live(el);
    if shown {
        lines.push(axfmt::format_line(depth, elements.len(), &node_live(el)));
        elements.push(el.clone());
    }
    if depth >= MAX_DEPTH {
        return;
    }
    let next = if shown { depth + 1 } else { depth };
    let mut child = unsafe { walker.GetFirstChildElement(el) }.ok();
    while let Some(c) = child {
        visit(walker, &c, next, lines, elements, cut);
        child = unsafe { walker.GetNextSiblingElement(&c) }.ok();
    }
}

pub fn dump_live(auto: &IUIAutomation, app: &ResolvedApp, cause: &windows_core::Error) -> Result<String, OpError> {
    let hwnd = app.hwnd.ok_or_else(|| OpError::NotFound(format!("no window for {}", app.image)))?;
    session::log(&format!("UIA: BuildUpdatedCache failed 0x{:08X}; using live ControlViewWalker fallback", cause.code().0 as u32));
    let root = unsafe { auto.ElementFromHandle(hwnd) }.map_err(|e| OpError::Failed(format!("UIA ElementFromHandle: {e}")))?;
    let walker = unsafe { auto.ControlViewWalker() }.map_err(|e| OpError::Failed(format!("UIA ControlViewWalker: {e}")))?;
    let mut lines = vec![axfmt::header(&geom::title(hwnd), &app.image)];
    let mut elements = Vec::new();
    let mut cut = 0usize;
    visit(&walker, &root, 0, &mut lines, &mut elements, &mut cut);
    if cut > 0 {
        lines.push(axfmt::cut_note(cut));
    }
    let els: Vec<Elem> = elements.into_iter().map(Elem).collect();
    shared::store_elements(app.pid, hwnd.0 as isize, els);
    Ok(lines.join("\n"))
}
