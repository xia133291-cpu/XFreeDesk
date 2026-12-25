#![cfg(target_os = "windows")]

use crate::encoder::I420Frame;
use windows::core::Interface;
use windows::Win32::Foundation::HMODULE;
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE, D3D11_MAP_READ, D3D11_SDK_VERSION,
    D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC;
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory1, IDXGIOutput, IDXGIOutput1, IDXGIOutputDuplication,
    DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorInfo, LoadCursorW, CURSORINFO, IDC_APPSTARTING, IDC_ARROW, IDC_CROSS, IDC_HAND,
    IDC_HELP, IDC_IBEAM, IDC_NO, IDC_SIZEALL, IDC_SIZENESW, IDC_SIZENS, IDC_SIZENWSE, IDC_SIZEWE,
    IDC_UPARROW, IDC_WAIT,
};

pub struct CaptureOutput {
    pub changed: bool,
    pub pointer_hw_visible: bool,
}

pub struct DxgiCapturer {
    display_index: usize,
    target_x: Option<i32>,
    target_y: Option<i32>,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    dupl: IDXGIOutputDuplication,
    staging: Option<ID3D11Texture2D>,
    width: u32,
    height: u32,
    last_bgra: Vec<u8>,
    last_w: usize,
    last_h: usize,
}

impl DxgiCapturer {
    pub fn new(display_index: usize) -> Result<Self, String> {
        Self::new_at(display_index, None, None)
    }

    pub fn new_at(display_index: usize, target_x: Option<i32>, target_y: Option<i32>) -> Result<Self, String> {
        unsafe {
            let factory: IDXGIFactory1 = CreateDXGIFactory1().map_err(|e| format!("CreateDXGIFactory1: {e}"))?;
            let mut found: Option<(IDXGIAdapter1, IDXGIOutput, u32, u32)> = None;
            let mut exact_matched = false;
            let mut current_idx = 0usize;
            let mut adapter_idx = 0u32;

            while let Ok(adapter) = factory.EnumAdapters1(adapter_idx) {
                let mut out_idx = 0u32;
                while let Ok(output) = adapter.EnumOutputs(out_idx) {
                    if let Ok(desc) = output.GetDesc() {
                        if desc.AttachedToDesktop.as_bool() {
                            let w = (desc.DesktopCoordinates.right - desc.DesktopCoordinates.left).max(2) as u32;
                            let h = (desc.DesktopCoordinates.bottom - desc.DesktopCoordinates.top).max(2) as u32;
                            let matches_xy = match (target_x, target_y) {
                                (Some(tx), Some(ty)) => desc.DesktopCoordinates.left == tx && desc.DesktopCoordinates.top == ty,
                                _ => false,
                            };
                            if matches_xy || (target_x.is_none() && current_idx == display_index) {
                                found = Some((adapter.clone(), output, w, h));
                                exact_matched = true;
                                break;
                            }
                            if found.is_none() {
                                found = Some((adapter.clone(), output, w, h));
                            }
                            current_idx += 1;
                        }
                    }
                    out_idx += 1;
                }
                if exact_matched {
                    break;
                }
                adapter_idx += 1;
            }

            let (adapter, output, width, height) = found.ok_or_else(|| "No active DXGI desktop output".to_string())?;
            let mut device: Option<ID3D11Device> = None;
            let mut context: Option<ID3D11DeviceContext> = None;
            D3D11CreateDevice(
                &adapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&[D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|e| format!("D3D11CreateDevice: {e}"))?;

            let device = device.ok_or("Missing ID3D11Device")?;
            let context = context.ok_or("Missing ID3D11DeviceContext")?;
            let output1: IDXGIOutput1 = output.cast().map_err(|e| format!("cast IDXGIOutput1: {e}"))?;
            let dupl = output1
                .DuplicateOutput(&device)
                .map_err(|e| format!("DuplicateOutput: {e}"))?;

            Ok(Self {
                display_index,
                target_x,
                target_y,
                device,
                context,
                dupl,
                staging: None,
                width,
                height,
                last_bgra: Vec::new(),
                last_w: 0,
                last_h: 0,
            })
        }
    }

    pub fn reinit(&mut self) -> Result<(), String> {
        let fresh = Self::new_at(self.display_index, self.target_x, self.target_y)?;
        *self = fresh;
        Ok(())
    }

    pub fn capture_into(&mut self, yuv: &mut I420Frame, timeout_ms: u32) -> Result<CaptureOutput, String> {
        unsafe {
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut res = None;
            match self.dupl.AcquireNextFrame(timeout_ms, &mut info, &mut res) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                    return Ok(CaptureOutput {
                        changed: false,
                        pointer_hw_visible: info.PointerPosition.Visible.as_bool(),
                    });
                }
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                    self.reinit()?;
                    return Ok(CaptureOutput {
                        changed: false,
                        pointer_hw_visible: true,
                    });
                }
                Err(e) => return Err(format!("AcquireNextFrame: {e}")),
            }

            let pointer_hw_visible = info.PointerPosition.Visible.as_bool();
            let has_desktop_pixels = info.AccumulatedFrames > 0 || self.staging.is_none();
            if !has_desktop_pixels {
                let _ = self.dupl.ReleaseFrame();
                return Ok(CaptureOutput {
                    changed: false,
                    pointer_hw_visible,
                });
            }

            let result = (|| -> Result<CaptureOutput, String> {
                let resource = res.ok_or("Empty desktop resource")?;
                let tex: ID3D11Texture2D = resource.cast().map_err(|e| format!("cast tex: {e}"))?;
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                tex.GetDesc(&mut desc);
                self.width = desc.Width;
                self.height = desc.Height;

                let need_new_staging = match &self.staging {
                    None => true,
                    Some(st) => {
                        let mut sd = D3D11_TEXTURE2D_DESC::default();
                        st.GetDesc(&mut sd);
                        sd.Width != desc.Width || sd.Height != desc.Height
                    }
                };

                if need_new_staging {
                    let st_desc = D3D11_TEXTURE2D_DESC {
                        Width: desc.Width,
                        Height: desc.Height,
                        MipLevels: 1,
                        ArraySize: 1,
                        Format: desc.Format,
                        SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                        Usage: D3D11_USAGE_STAGING,
                        BindFlags: 0,
                        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                        MiscFlags: 0,
                    };
                    let mut st = None;
                    self.device
                        .CreateTexture2D(&st_desc, None, Some(&mut st))
                        .map_err(|e| format!("CreateTexture2D: {e}"))?;
                    self.staging = st;
                }

                let staging = self.staging.as_ref().unwrap();
                self.context.CopyResource(staging, &tex);

                let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
                self.context
                    .Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                    .map_err(|e| format!("Map staging: {e}"))?;

                let row_pitch = mapped.RowPitch as usize;
                let total_bytes = row_pitch * (desc.Height as usize);
                let slice = std::slice::from_raw_parts(mapped.pData as *const u8, total_bytes);
                let w_us = desc.Width as usize;
                let h_us = desc.Height as usize;
                if w_us <= 3840 && h_us <= 2160 && row_pitch >= w_us * 4 {
                    let tight_len = w_us * h_us * 4;
                    if self.last_bgra.len() != tight_len {
                        self.last_bgra.resize(tight_len, 0);
                    }
                    let tight_stride = w_us * 4;
                    for r in 0..h_us {
                        self.last_bgra[r * tight_stride..(r + 1) * tight_stride]
                            .copy_from_slice(&slice[r * row_pitch..r * row_pitch + tight_stride]);
                    }
                    self.last_w = w_us;
                    self.last_h = h_us;
                }
                let downscale = desc.Width > 2200;
                yuv.fill_from_bgra(slice, row_pitch, w_us, h_us, downscale);

                self.context.Unmap(staging, 0);
                Ok(CaptureOutput {
                    changed: true,
                    pointer_hw_visible,
                })
            })();

            let _ = self.dupl.ReleaseFrame();
            result
        }
    }
    pub fn encode_last_qoi(&self) -> Option<(u16, u16, Vec<u8>)> {
        if self.last_w == 0 || self.last_h == 0 || self.last_bgra.len() < self.last_w * self.last_h * 4 {
            return None;
        }
        let qoi = crate::qoi::encode_bgra(&self.last_bgra, self.last_w * 4, self.last_w, self.last_h);
        if qoi.is_empty() {
            None
        } else {
            Some((self.last_w as u16, self.last_h as u16, qoi))
        }
    }
}

pub fn query_cursor_css(pointer_hw_visible: bool) -> &'static str {
    unsafe {
        let mut ci = CURSORINFO {
            cbSize: std::mem::size_of::<CURSORINFO>() as u32,
            ..Default::default()
        };
        if GetCursorInfo(&mut ci).is_ok() && !ci.hCursor.is_invalid() {
            let h = ci.hCursor;
            let matches = |id| LoadCursorW(None, id).map(|c| c == h).unwrap_or(false);
            if matches(IDC_ARROW) || matches(IDC_UPARROW) || matches(IDC_HELP) {
                return "default";
            }
            if matches(IDC_IBEAM) { return "text"; }
            if matches(IDC_HAND) { return "pointer"; }
            if matches(IDC_WAIT) { return "wait"; }
            if matches(IDC_APPSTARTING) { return "progress"; }
            if matches(IDC_CROSS) { return "crosshair"; }
            if matches(IDC_SIZENWSE) { return "nwse-resize"; }
            if matches(IDC_SIZENESW) { return "nesw-resize"; }
            if matches(IDC_SIZEWE) { return "ew-resize"; }
            if matches(IDC_SIZENS) { return "ns-resize"; }
            if matches(IDC_SIZEALL) { return "move"; }
            if matches(IDC_NO) { return "not-allowed"; }
            // In DXGI Desktop Duplication, hardware cursor is excluded from framebuffer,
            // whereas software/custom cursor (when hw visible == false) is already drawn on frame.
            return if pointer_hw_visible { "default" } else { "none" };
        }
        "default"
    }
}
