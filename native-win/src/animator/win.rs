//! Win32 layered-window surface for the animator: one click-through, topmost,
//! non-activating popup per cursor, presented from a premultiplied BGRA DIB.
#![cfg(windows)]

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{
    COLORREF, GetLastError, HINSTANCE, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CreateCompatibleDC,
    CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, HBRUSH, HDC, HGDIOBJ, HBITMAP,
    RGBQUAD, ReleaseDC, SelectObject,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, HCURSOR, HICON, RegisterClassExW, ShowWindow,
    UpdateLayeredWindow, SW_SHOWNOACTIVATE, ULW_ALPHA, WINDOW_EX_STYLE, WNDCLASSEXW, WNDCLASS_STYLES,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

use super::raster::Bitmap;
use super::render::{render_cursor, HEIGHT, TIP_X, TIP_Y, WIDTH};
use super::state::CursorView;

const CLASS_NAME: &str = "codeSkydiveAnimatorCursor";
const WINDOW_TITLE: &str = "codeSkydive Cursor";

static CLASS_REGISTERED: AtomicBool = AtomicBool::new(false);

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn module_instance() -> Result<HINSTANCE, String> {
    unsafe { GetModuleHandleW(PCWSTR::null()) }
        .map(|module| HINSTANCE(module.0))
        .map_err(|e| format!("GetModuleHandleW: {e}"))
}

/// Registers the shared window class once on the UI thread.
pub fn ensure_class() -> Result<(), String> {
    if CLASS_REGISTERED.load(Ordering::SeqCst) {
        return Ok(());
    }
    let class = wide(CLASS_NAME);
    let wc = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: WNDCLASS_STYLES(0),
        lpfnWndProc: Some(wnd_proc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: module_instance()?,
        hIcon: HICON::default(),
        hCursor: HCURSOR::default(),
        hbrBackground: HBRUSH::default(),
        lpszMenuName: PCWSTR::null(),
        lpszClassName: PCWSTR(class.as_ptr()),
        hIconSm: HICON::default(),
    };
    let atom = unsafe { RegisterClassExW(&wc) };
    if atom == 0 {
        let error = unsafe { GetLastError() };
        // ERROR_CLASS_ALREADY_EXISTS: acceptable if a previous attempt registered it.
        if error.0 != 1410 {
            return Err(format!("RegisterClassExW failed: {}", error.0));
        }
    }
    CLASS_REGISTERED.store(true, Ordering::SeqCst);
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FrameKey {
    x: i32,
    y: i32,
    alpha: u16,
    ripple_radius: u16,
    ripple_alpha: u16,
    visual_hash: u64,
}

/// One layered top-level window plus its reusable DIB/memory DC.
pub struct LayeredWindow {
    hwnd: HWND,
    mem_dc: HDC,
    dib: HBITMAP,
    old_obj: HGDIOBJ,
    bits: *mut u32,
    last_key: Option<FrameKey>,
    shown: bool,
}

impl LayeredWindow {
    /// Creates a hidden click-through popup at the screen position `(x, y)`.
    pub fn create(x: i32, y: i32) -> Result<Self, String> {
        ensure_class()?;
        let hinstance = module_instance()?;
        let class = wide(CLASS_NAME);
        let title = wide(WINDOW_TITLE);
        let ex_style = WINDOW_EX_STYLE(
            WS_EX_LAYERED.0
                | WS_EX_TRANSPARENT.0
                | WS_EX_TOPMOST.0
                | WS_EX_TOOLWINDOW.0
                | WS_EX_NOACTIVATE.0,
        );
        let hwnd = unsafe {
            CreateWindowExW(
                ex_style,
                PCWSTR(class.as_ptr()),
                PCWSTR(title.as_ptr()),
                WS_POPUP,
                x,
                y,
                WIDTH,
                HEIGHT,
                None,
                None,
                Some(hinstance),
                None,
            )
        }
        .map_err(|e| format!("CreateWindowExW: {e}"))?;

        let mem_dc = unsafe { CreateCompatibleDC(None) };
        if mem_dc.is_invalid() {
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
            return Err("CreateCompatibleDC failed".to_string());
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: WIDTH,
                biHeight: -HEIGHT,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                biSizeImage: (WIDTH * HEIGHT * 4) as u32,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            },
            bmiColors: [RGBQUAD::default()],
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let dib = match unsafe { CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) } {
            Ok(dib) if !bits.is_null() => dib,
            Ok(_) => {
                unsafe {
                    let _ = DeleteDC(mem_dc);
                    let _ = DestroyWindow(hwnd);
                }
                return Err("CreateDIBSection returned no pixel storage".to_string());
            }
            Err(e) => {
                unsafe {
                    let _ = DeleteDC(mem_dc);
                    let _ = DestroyWindow(hwnd);
                }
                return Err(format!("CreateDIBSection: {e}"));
            }
        };
        let old_obj = unsafe { SelectObject(mem_dc, HGDIOBJ(dib.0)) };
        if old_obj.0.is_null() {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(dib.0));
                let _ = DeleteDC(mem_dc);
                let _ = DestroyWindow(hwnd);
            }
            return Err("SelectObject(DIB) failed".to_string());
        }
        Ok(Self {
            hwnd,
            mem_dc,
            dib,
            old_obj,
            bits: bits as *mut u32,
            last_key: None,
            shown: false,
        })
    }

    /// Renders and uploads the frame at `view.tip_*` only when something visibly changed.
    pub fn present(&mut self, view: &CursorView, scratch: &mut Bitmap) -> Result<(), String> {
        let x = (view.tip_x - TIP_X as f64).round().clamp(-100_000.0, 100_000.0) as i32;
        let y = (view.tip_y - TIP_Y as f64).round().clamp(-100_000.0, 100_000.0) as i32;
        let key = FrameKey {
            x,
            y,
            alpha: (view.alpha.clamp(0.0, 1.0) * 255.0).round() as u16,
            ripple_radius: view
                .ripple
                .as_ref()
                .map(|r| (r.radius.max(0.0) * 4.0).round() as u16)
                .unwrap_or(0),
            ripple_alpha: view
                .ripple
                .as_ref()
                .map(|r| (r.alpha.clamp(0.0, 1.0) * 255.0).round() as u16)
                .unwrap_or(0),
            visual_hash: view.visual_hash,
        };
        if self.last_key == Some(key) {
            return Ok(());
        }
        render_cursor(scratch, view);
        debug_assert_eq!(scratch.data.len(), (WIDTH * HEIGHT) as usize);
        unsafe {
            std::ptr::copy_nonoverlapping(
                scratch.data.as_ptr() as *const u8,
                self.bits as *mut u8,
                scratch.data.len() * 4,
            );
        }
        let dst = POINT { x, y };
        let src = POINT { x: 0, y: 0 };
        let size = SIZE { cx: WIDTH, cy: HEIGHT };
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        let screen_dc = unsafe { GetDC(None) };
        let result = unsafe {
            UpdateLayeredWindow(
                self.hwnd,
                Some(screen_dc),
                Some(&dst),
                Some(&size),
                Some(self.mem_dc),
                Some(&src),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            )
        };
        unsafe {
            ReleaseDC(None, screen_dc);
        }
        result.map_err(|e| format!("UpdateLayeredWindow: {e}"))?;
        if !self.shown {
            unsafe {
                let _ = ShowWindow(self.hwnd, SW_SHOWNOACTIVATE);
            }
            self.shown = true;
        }
        self.last_key = Some(key);
        Ok(())
    }
}

impl Drop for LayeredWindow {
    fn drop(&mut self) {
        if !self.hwnd.0.is_null() {
            unsafe {
                let _ = DestroyWindow(self.hwnd);
            }
        }
        unsafe {
            if !self.mem_dc.is_invalid() {
                if !self.old_obj.0.is_null() {
                    SelectObject(self.mem_dc, self.old_obj);
                }
                if !self.dib.0.is_null() {
                    let _ = DeleteObject(HGDIOBJ(self.dib.0));
                }
                let _ = DeleteDC(self.mem_dc);
            }
        }
    }
}
