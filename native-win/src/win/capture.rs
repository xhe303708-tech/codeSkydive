//! One frame of one window: Windows.Graphics.Capture via the persistent session pool in
//! [`capture_pool`], PrintWindow as the fallback. The result is cropped to the DWM extended
//! frame bounds, the same rect `window` reports, so frame pixels map 1:1 onto screen pixels.

use super::capture_pool::{CaptureOutcome, GpuHandles, PoolInner};
use super::{geom, printwin, session};
use crate::error::OpError;
use crate::raster::Bgra;
use std::sync::Mutex;
use windows::core::Interface;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Win32::Foundation::{HMODULE, HWND, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_HARDWARE;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::System::WinRT::Direct3D11::CreateDirect3D11DeviceFromDXGIDevice;
use windows::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

/// Per-worker-thread D3D11 device plus the persistent WGC session pool.
pub struct Gpu {
    d3d: ID3D11Device,
    ctx: ID3D11DeviceContext,
    device: IDirect3DDevice,
    pool: Mutex<PoolInner>,
}

impl Gpu {
    pub fn new() -> Result<Gpu, OpError> {
        let mut d3d = None;
        let mut ctx = None;
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut d3d),
                None,
                Some(&mut ctx),
            )?;
        }
        let d3d: ID3D11Device = d3d.ok_or_else(|| OpError::Failed("no D3D11 device".into()))?;
        let ctx = ctx.ok_or_else(|| OpError::Failed("no D3D11 context".into()))?;
        let dxgi: IDXGIDevice = d3d.cast()?;
        let device: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }?.cast()?;
        Ok(Gpu { d3d, ctx, device, pool: Mutex::new(PoolInner::new()) })
    }

    /// Captures the target window through the persistent pool; budgets the wait so a static
    /// window never stalls up to 1.5 s. The caller falls back to PrintWindow on error.
    pub fn capture_wgc(&self, hwnd: HWND) -> Result<CaptureOutcome, OpError> {
        let handles = GpuHandles { d3d: &self.d3d, ctx: &self.ctx, device: &self.device };
        self.pool.lock().unwrap().capture(&handles, hwnd)
    }

}

/// Crops a capture of `hwnd` to its frame bounds.
pub fn crop_to_frame(img: Bgra, frame: RECT, wr: RECT) -> Bgra {
    let (fw, fh) = (frame.right - frame.left, frame.bottom - frame.top);
    if img.width as i32 == fw && img.height as i32 == fh {
        return img;
    }
    img.crop(frame.left - wr.left, frame.top - wr.top, fw, fh)
}

pub struct Captured {
    pub image: Bgra,
    pub frame: RECT,
    pub method: &'static str,
    /// The window shows nothing below its title bar (`Bgra::looks_blank`), whichever method ran.
    pub blank: bool,
    /// Age of the captured frame in ms, when WGC produced it; `None` for PrintWindow.
    pub frame_age_ms: Option<u64>,
}

/// Captures the window, WGC first (persistent pool, short wait budgets), PrintWindow when WGC
/// fails, returns nothing or a blank window (PrintWindow's frame is kept only when it shows something).
pub fn capture(gpu: Option<&Gpu>, hwnd: HWND) -> Result<Captured, OpError> {
    let frame = geom::frame_rect(hwnd);
    let wr = geom::window_rect(hwnd);
    let wgc = gpu
        .map(|g| g.capture_wgc(hwnd))
        .unwrap_or_else(|| Err(OpError::Failed("no GPU device".into())));

    let (image, method, age) = match wgc {
        Ok(out) => (crop_to_frame(out.image, frame, wr), "wgc", Some(out.age_ms)),
        Err(e) => {
            session::log(&format!("WGC pool fell back to PrintWindow: {e}"));
            (crop_to_frame(printwin::print_window(hwnd, wr)?, frame, wr), "printwindow", None)
        }
    };
    if method == "wgc" && image.looks_blank() {
        if let Ok(pw) = printwin::print_window(hwnd, wr).map(|raw| crop_to_frame(raw, frame, wr)) {
            if !pw.looks_blank() {
                return Ok(Captured { image: pw, frame, method: "printwindow", blank: false, frame_age_ms: None });
            }
        }
    }
    let blank = image.looks_blank();
    Ok(Captured { image, frame, method, blank, frame_age_ms: age })
}

/// Crops a requested `(x, y, w, h)` rect (uncropped source content pixels) to the image bounds.
/// Returns the clamped origin and size; an empty/invalid request falls back to the full image.
pub fn clamp_crop(src_w: i32, src_h: i32, x: i32, y: i32, w: i32, h: i32) -> (i32, i32, i32, i32) {
    if w <= 0 || h <= 0 || src_w <= 0 || src_h <= 0 {
        return (0, 0, src_w.max(0), src_h.max(0));
    }
    let x0 = x.clamp(0, src_w);
    let y0 = y.clamp(0, src_h);
    let x1 = (x + w).clamp(x0, src_w);
    let y1 = (y + h).clamp(y0, src_h);
    (x0, y0, x1 - x0, y1 - y0)
}

/// Source (uncropped content) coordinate -> rendered content coordinate after crop + downscale.
/// `origin` is the crop origin in source pixels, `crop_len` the crop side, `content_len` the
/// rendered side. Clamped to the content image.
pub fn source_to_content(p: f64, origin: f64, crop_len: f64, content_len: f64) -> f64 {
    if crop_len <= 0.0 || content_len <= 0.0 {
        return 0.0;
    }
    ((p - origin) * content_len / crop_len).clamp(0.0, content_len - 1.0)
}

/// Box-sample resize to an exact size (nearest-in-pixel average not needed for the luma probe).
fn resize_exact(src: &Bgra, w: u32, h: u32) -> Bgra {
    let mut data = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h {
        let sy = (y as u64 * src.height as u64 / h as u64) as usize;
        let sy = sy.min(src.height.saturating_sub(1) as usize);
        for x in 0..w {
            let sx = (x as u64 * src.width as u64 / w as u64) as usize;
            let sx = sx.min(src.width.saturating_sub(1) as usize);
            let i = (sy * src.width as usize + sx) * 4;
            data.extend_from_slice(&src.data[i..i + 4]);
        }
    }
    Bgra { width: w, height: h, data }
}

/// 576 luma bytes (32×18) of a frame: `round(0.299r + 0.587g + 0.114b)`.
fn luma(img: &Bgra) -> Vec<u8> {
    img.data
        .chunks_exact(4)
        .map(|p| {
            let (b, g, r) = (p[0] as f64, p[1] as f64, p[2] as f64);
            (0.299 * r + 0.587 * g + 0.114 * b).round().clamp(0.0, 255.0) as u8
        })
        .collect()
}

/// 32×18 luma signature computed from an already captured frame (no extra PrintWindow call).
pub fn luma_sig_of(img: &Bgra) -> Option<Vec<u8>> {
    if img.width == 0 || img.height == 0 {
        return None;
    }
    let small = resize_exact(img, 32, 18);
    let sig = luma(&small);
    (sig.len() == 576).then_some(sig)
}

/// Fast 32×18 luma signature of a window for change detection (pre/post click verification).
/// No PNG encode; returns `None` when the window is minimized, gone, or cannot be captured.
pub fn window_luma_sig(hwnd_raw: isize) -> Option<Vec<u8>> {
    let h = geom::hwnd_from(hwnd_raw as i64);
    if !geom::is_window(h) || geom::minimized(h) {
        return None;
    }
    let frame = geom::frame_rect(h);
    let wr = geom::window_rect(h);
    let img = printwin::print_window(h, wr).ok()?;
    let img = crop_to_frame(img, frame, wr);
    luma_sig_of(&img)
}

/// Luma signature of the pixels actually visible on screen inside the window's frame (GDI BitBlt
/// from the screen DC; layered windows such as the agent cursor/HUD are not captured). Very fast
/// and works for every renderer, so foreground clicks use it for post-click feedback instead of a
/// synchronous PrintWindow round trip. None when minimized, off-screen or BitBlt fails.
pub fn screen_luma_sig(hwnd_raw: isize) -> Option<Vec<u8>> {
    let h = geom::hwnd_from(hwnd_raw as i64);
    if !geom::is_window(h) || geom::minimized(h) {
        return None;
    }
    let r = geom::frame_rect(h);
    let (vx, vy, vw, vh) = unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    };
    let (x0, y0) = (r.left.max(vx), r.top.max(vy));
    let (x1, y1) = (r.right.min(vx + vw), r.bottom.min(vy + vh));
    let (w, hgt) = (x1 - x0, y1 - y0);
    if w <= 0 || hgt <= 0 {
        return None;
    }
    unsafe {
        let screen = GetDC(None);
        if screen.0.is_null() {
            return None;
        }
        let mem = CreateCompatibleDC(Some(screen));
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -hgt,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let img = match CreateDIBSection(Some(mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(dib) => {
                let old = SelectObject(mem, dib.into());
                let ok = BitBlt(mem, 0, 0, w, hgt, Some(screen), x0, y0, SRCCOPY).is_ok();
                let bgra = ok.then(|| {
                    let src = std::slice::from_raw_parts(bits as *const u8, (w * hgt * 4) as usize);
                    Bgra::from_rows(w as u32, hgt as u32, (w * 4) as usize, src)
                });
                SelectObject(mem, old);
                let _ = DeleteObject(dib.into());
                bgra
            }
            Err(_) => None,
        };
        let _ = DeleteDC(mem);
        let _ = ReleaseDC(None, screen);
        return img.and_then(|i| luma_sig_of(&i));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crop_clamps_to_bounds() {
        assert_eq!(clamp_crop(800, 600, -10, -20, 100, 100), (0, 0, 90, 80));
        assert_eq!(clamp_crop(800, 600, 760, 560, 100, 100), (760, 560, 40, 40));
        assert_eq!(clamp_crop(800, 600, 100, 50, 0, 50), (0, 0, 800, 600));
        assert_eq!(clamp_crop(800, 600, 900, 900, 50, 50), (800, 600, 0, 0));
    }

    #[test]
    fn source_to_content_maps_and_clamps() {
        // Crop origin (100, 50), crop 400×300, content 400×300 (1:1).
        assert_eq!(source_to_content(100.0, 100.0, 400.0, 400.0), 0.0);
        assert_eq!(source_to_content(500.0, 100.0, 400.0, 400.0), 399.0);
        // Downscale 800×600 crop to 400×300.
        assert_eq!(source_to_content(200.0, 0.0, 800.0, 400.0), 100.0);
        assert_eq!(source_to_content(-50.0, 0.0, 800.0, 400.0), 0.0);
    }

    #[test]
    fn luma_weights_black_white() {
        let white = Bgra { width: 1, height: 1, data: vec![255, 255, 255, 0] };
        assert_eq!(luma(&white), vec![255]);
        let black = Bgra { width: 1, height: 1, data: vec![0, 0, 0, 0] };
        assert_eq!(luma(&black), vec![0]);
        // Pure red: 0.299*255 ≈ 76.
        let red = Bgra { width: 1, height: 1, data: vec![0, 0, 255, 0] };
        assert_eq!(luma(&red), vec![76]);
    }
}
