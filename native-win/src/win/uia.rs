//! UI Automation tree of an app's main window in the AX text format, read through one
//! CacheRequest per `ax`, and the element index store the click/element ops use.

use super::apps::ResolvedApp;
use super::geom;
use super::session;
use super::shared::{self, lock, shared, Elem};
use crate::axfmt::{self, AxNode, MAX_DEPTH, MAX_ELEMENTS};
use crate::error::OpError;
use std::sync::{Mutex, OnceLock};
use windows::core::{Interface, BSTR};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::*;

/// Serializes the first UIA factory activation process-wide: the 12 worker threads must not race
/// `CoCreateInstance(CUIAutomation8)` on startup (the observed `0x80004005` storm).
static INIT_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn init_lock() -> &'static Mutex<()> {
    INIT_LOCK.get_or_init(|| Mutex::new(()))
}

/// Wraps a Win32/COM failure with the UIA step that failed, so `native.log` shows exactly which
/// step (and which property) produced the HRESULT instead of a bare unspecified error.
fn context(step: &str, e: windows_core::Error) -> OpError {
    OpError::Failed(format!("UIA {step}: win32 0x{:08X} {}", e.code().0 as u32, e.message()))
}

/// Read-back of the element under a point for `hit_test`.
pub struct HitInfo {
    pub name: String,
    pub control_type: String,
    pub bbox: [i32; 4],
    pub pid: u32,
    pub password: bool,
}

pub struct Uia {
    pub auto: IUIAutomation,
    pub(crate) cache: IUIAutomationCacheRequest,
}

const PROPS: [UIA_PROPERTY_ID; 19] = [
    UIA_ControlTypePropertyId,
    UIA_NamePropertyId,
    UIA_AutomationIdPropertyId,
    UIA_FullDescriptionPropertyId,
    UIA_HelpTextPropertyId,
    UIA_BoundingRectanglePropertyId,
    UIA_IsOffscreenPropertyId,
    UIA_IsValuePatternAvailablePropertyId,
    UIA_ValueValuePropertyId,
    UIA_IsRangeValuePatternAvailablePropertyId,
    UIA_RangeValueValuePropertyId,
    UIA_IsTogglePatternAvailablePropertyId,
    UIA_ToggleToggleStatePropertyId,
    UIA_IsInvokePatternAvailablePropertyId,
    UIA_IsExpandCollapsePatternAvailablePropertyId,
    UIA_IsSelectionItemPatternAvailablePropertyId,
    UIA_IsScrollPatternAvailablePropertyId,
    UIA_IsLegacyIAccessiblePatternAvailablePropertyId,
    UIA_IsPasswordPropertyId,
];

fn prop(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<VARIANT> {
    unsafe { el.GetCachedPropertyValueEx(id, true) }.ok()
}

pub(crate) fn flag(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> bool {
    prop(el, id).and_then(|v| bool::try_from(&v).ok()).unwrap_or(false)
}

fn text(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> String {
    prop(el, id).and_then(|v| BSTR::try_from(&v).ok()).map(|b| b.to_string()).unwrap_or_default()
}

fn node_of(el: &IUIAutomationElement) -> AxNode {
    let control_type = unsafe { el.CachedControlType() }.map(|c| c.0).unwrap_or(0);
    let mut description = text(el, UIA_FullDescriptionPropertyId);
    if description.is_empty() {
        description = text(el, UIA_HelpTextPropertyId);
    }
    let value = if flag(el, UIA_IsValuePatternAvailablePropertyId) {
        Some(text(el, UIA_ValueValuePropertyId))
    } else if flag(el, UIA_IsRangeValuePatternAvailablePropertyId) {
        prop(el, UIA_RangeValueValuePropertyId).and_then(|v| f64::try_from(&v).ok()).map(axfmt::number)
    } else if flag(el, UIA_IsTogglePatternAvailablePropertyId) {
        prop(el, UIA_ToggleToggleStatePropertyId).and_then(|v| i32::try_from(&v).ok()).map(|s| axfmt::toggle_state(s).to_string())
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
        if flag(el, id) {
            actions.push(name);
        }
    }
    AxNode {
        control_type,
        name: unsafe { el.CachedName() }.map(|b| b.to_string()).unwrap_or_default(),
        description,
        automation_id: unsafe { el.CachedAutomationId() }.map(|b| b.to_string()).unwrap_or_default(),
        value,
        actions,
    }
}

fn visible(el: &IUIAutomationElement) -> bool {
    let off = unsafe { el.CachedIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
    let r = unsafe { el.CachedBoundingRectangle() }.unwrap_or_default();
    !off && r.right > r.left && r.bottom > r.top
}

pub(crate) fn children(el: &IUIAutomationElement) -> Vec<IUIAutomationElement> {
    let Ok(arr) = (unsafe { el.GetCachedChildren() }) else { return Vec::new() };
    let n = unsafe { arr.Length() }.unwrap_or(0);
    (0..n).filter_map(|i| unsafe { arr.GetElement(i) }.ok()).collect()
}

struct Walk {
    lines: Vec<String>,
    elements: Vec<IUIAutomationElement>,
    cut: usize,
}

impl Walk {
    fn visit(&mut self, el: &IUIAutomationElement, depth: usize) {
        if self.elements.len() >= MAX_ELEMENTS {
            self.cut += 1;
            return;
        }
        let shown = depth == 0 || visible(el);
        if shown {
            self.lines.push(axfmt::format_line(depth, self.elements.len(), &node_of(el)));
            self.elements.push(el.clone());
        }
        if depth >= MAX_DEPTH {
            return;
        }
        // A hidden element's children may still be on screen (zero-size containers): keep
        // walking them at the same depth.
        let next = if shown { depth + 1 } else { depth };
        for c in children(el) {
            self.visit(&c, next);
        }
    }
}

impl Uia {
    pub fn new() -> Result<Uia, OpError> {
        // First activation across the 12 worker threads is serialized; a later per-thread build
        // re-enters the lock cheaply. No partial/broken instance is stored on any failure.
        let _guard = init_lock().lock().unwrap_or_else(|e| e.into_inner());
        let auto: IUIAutomation = match unsafe { CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER) } {
            Ok(a) => a,
            Err(e) => {
                session::log(&format!("UIA: CUIAutomation8 0x{:08X}, fallback CUIAutomation", e.code().0 as u32));
                unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(|e| context("CoCreateInstance", e))?
            }
        };
        if let Ok(a2) = auto.cast::<IUIAutomation2>() {
            unsafe {
                let _ = a2.SetConnectionTimeout(2000);
                let _ = a2.SetTransactionTimeout(5000);
            }
        }
        let cache = unsafe { auto.CreateCacheRequest() }.map_err(|e| context("CreateCacheRequest", e))?;
        unsafe {
            for p in PROPS {
                if let Err(e) = cache.AddProperty(p) {
                    session::log(&format!("UIA: AddProperty {p:?} failed 0x{:08X}", e.code().0 as u32));
                }
            }
            cache.SetTreeScope(TreeScope_Subtree).map_err(|e| context("SetTreeScope", e))?;
            // The control-view condition can fail when the property array is uninitialized; fall
            // back to the true condition (all elements), which never needs a property array.
            let cond = match auto.ControlViewCondition() {
                Ok(c) => c,
                Err(e) => {
                    session::log(&format!("UIA: ControlViewCondition 0x{:08X}, true condition fallback", e.code().0 as u32));
                    auto.CreateTrueCondition().map_err(|e| context("CreateTrueCondition", e))?
                }
            };
            cache.SetTreeFilter(&cond).map_err(|e| context("SetTreeFilter", e))?;
        }
        Ok(Uia { auto, cache })
    }

    /// `ax`: the main window's tree; replaces this app's element indices.
    pub fn dump(&self, app: &ResolvedApp) -> Result<String, OpError> {
        let hwnd = app.hwnd.ok_or_else(|| OpError::NotFound(format!("no window for {}", app.image)))?;
        let el = unsafe { self.auto.ElementFromHandle(hwnd) }.map_err(|e| context("ElementFromHandle", e))?;
        let root = match unsafe { el.BuildUpdatedCache(&self.cache) } {
            Ok(r) => r,
            Err(e) => return super::uia_live::dump_live(&self.auto, app, &e),
        };
        let mut w = Walk { lines: vec![axfmt::header(&geom::title(hwnd), &app.image)], elements: Vec::new(), cut: 0 };
        w.visit(&root, 0);
        if w.cut > 0 {
            w.lines.push(axfmt::cut_note(w.cut));
        }
        let els: Vec<Elem> = w.elements.into_iter().map(Elem).collect();
        shared::store_elements(app.pid, hwnd.0 as isize, els);
        Ok(w.lines.join("\n"))
    }

    /// `typetarget`: the element with the keyboard focus, when it belongs to this app: (found, is a password box,
    /// localized control type). A background window holds no keyboard focus, so it reports not found.
    pub fn focus(&self, app: &ResolvedApp) -> Result<(bool, bool, String), OpError> {
        let Ok(el) = (unsafe { self.auto.GetFocusedElement() }) else { return Ok((false, false, String::new())) };
        let pid = unsafe { el.CurrentProcessId() }.unwrap_or(0) as u32;
        if pid != app.pid { return Ok((false, false, String::new())); }
        let secure = unsafe { el.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(false);
        let role = unsafe { el.CurrentLocalizedControlType() }.map(|b| b.to_string()).unwrap_or_default();
        Ok((true, secure, role))
    }

    #[allow(dead_code)]
    pub fn element(&self, pid: u32, index: i64) -> Result<IUIAutomationElement, OpError> {
        self.element_for(pid, None, index)
    }

    /// Element `index` of the last `ax` of `hwnd` (never another window of the same pid); falls back to pid when unset.
    pub fn element_for(&self, pid: u32, hwnd: Option<isize>, index: i64) -> Result<IUIAutomationElement, OpError> {
        let list = shared::elements_for(pid, hwnd).ok_or_else(|| OpError::NotFound("no ax of this app yet".into()))?;
        usize::try_from(index).ok().and_then(|i| list.get(i)).map(|e| e.0.clone())
            .ok_or_else(|| OpError::NotFound(format!("element {index} not in the last ax")))
    }

    /// First element of the last `ax` whose AutomationId equals `id`, else whose name contains `text`.
    #[allow(dead_code)]
    pub fn find(&self, pid: u32, id: Option<&str>, text: Option<&str>) -> Result<IUIAutomationElement, OpError> {
        self.find_for(pid, None, id, text)
    }

    pub fn find_for(&self, pid: u32, hwnd: Option<isize>, id: Option<&str>, text: Option<&str>) -> Result<IUIAutomationElement, OpError> {
        let list: Vec<IUIAutomationElement> = shared::elements_for(pid, hwnd)
            .ok_or_else(|| OpError::NotFound("no ax of this app yet".into()))?
            .iter().map(|e| e.0.clone()).collect();
        let by_id = id.and_then(|id| list.iter().find(|e| {
            unsafe { e.CachedAutomationId() }.is_ok_and(|b| b.to_string() == id)
                || unsafe { e.CurrentAutomationId() }.is_ok_and(|b| b.to_string() == id)
        }));
        let by_text = || {
            let t = text?.to_lowercase();
            list.iter().find(|e| {
                unsafe { e.CachedName() }.is_ok_and(|b| b.to_string().to_lowercase().contains(&t))
                    || unsafe { e.CurrentName() }.is_ok_and(|b| b.to_string().to_lowercase().contains(&t))
            })
        };
        by_id.or_else(by_text).cloned().ok_or_else(|| OpError::NotFound("no element matches want".into()))
    }

    /// Element at a screen point (`ElementFromPoint`), for `hit_test`.
    pub fn element_at(&self, x: i32, y: i32) -> Result<IUIAutomationElement, OpError> {
        let point = windows::Win32::Foundation::POINT { x, y };
        unsafe { self.auto.ElementFromPoint(point) }.map_err(|e| crate::error::OpError::Failed(format!("UIA ElementFromPoint: 0x{:08X}", e.code().0 as u32)))
    }

    /// Reads the element at a screen point into a `HitInfo`; the name is blanked for password
    /// elements (their value/name never reaches the caller).
    pub fn describe_at(&self, x: i32, y: i32) -> Result<HitInfo, OpError> {
        let el = self.element_at(x, y)?;
        let r = unsafe { el.CurrentBoundingRectangle() }.unwrap_or_default();
        let password = unsafe { el.CurrentIsPassword() }.map(|b| b.as_bool()).unwrap_or(false);
        let ct = unsafe { el.CurrentControlType() }.map(|c| c.0).unwrap_or(0);
        let pid = unsafe { el.CurrentProcessId() }.unwrap_or(0) as u32;
        let name = if password { String::new() } else { unsafe { el.CurrentName() }.map(|b| b.to_string()).unwrap_or_default() };
        Ok(HitInfo {
            name,
            control_type: crate::axfmt::role_noun(ct).to_string(),
            bbox: [r.left, r.top, r.right - r.left, r.bottom - r.top],
            pid,
            password,
        })
    }

    /// Drops the indices of apps that quit.
    pub fn prune(alive: impl Fn(u32) -> bool) {
        lock(&shared().store).retain(|pid, _| alive(*pid));
        lock(&shared().hwnd_store).retain(|_, (p, _)| alive(*p));
    }
}

/// Centre of an element, live, in virtual-screen physical pixels, with its label.
pub fn centre(el: &IUIAutomationElement) -> Result<(f64, f64, String), OpError> {
    let r = unsafe { el.CurrentBoundingRectangle() }?;
    if r.right <= r.left || r.bottom <= r.top { return Err(OpError::NotFound("element has no size on screen".into())); }
    let label = unsafe { el.CurrentName() }.map(|b| b.to_string()).unwrap_or_default();
    Ok(((r.left + r.right) as f64 / 2.0, (r.top + r.bottom) as f64 / 2.0, label))
}
