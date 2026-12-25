#![cfg(target_os = "macos")]

use crate::encoder::I420Frame;
use core_graphics::display::CGDisplay;
use std::sync::atomic::{AtomicBool, Ordering};

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

static SCREEN_PROMPTED: AtomicBool = AtomicBool::new(false);

pub struct CaptureOutput {
    pub changed: bool,
    pub pointer_hw_visible: bool,
}

pub struct MacCapturer {
    display_index: usize,
    display_ids: Vec<u32>,
    last_bgra: Vec<u8>,
    last_w: usize,
    last_h: usize,
}

impl MacCapturer {
    pub fn new(display_index: usize) -> Result<Self, String> {
        Self::new_at(display_index, None, None)
    }

    pub fn new_at(display_index: usize, target_x: Option<i32>, target_y: Option<i32>) -> Result<Self, String> {
        unsafe {
            if !CGPreflightScreenCaptureAccess() && !SCREEN_PROMPTED.swap(true, Ordering::Relaxed) {
                let _ = CGRequestScreenCaptureAccess();
            }
        }
        let displays = CGDisplay::active_displays().map_err(|e| format!("active_displays: {e:?}"))?;
        if displays.is_empty() {
            return Err("No active macOS displays".to_string());
        }
        let mut resolved_idx = display_index;
        if let (Some(tx), Some(ty)) = (target_x, target_y) {
            for (i, &did) in displays.iter().enumerate() {
                let b = CGDisplay::new(did).bounds();
                if (b.origin.x.round() as i32 - tx).abs() <= 4 && (b.origin.y.round() as i32 - ty).abs() <= 4 {
                    resolved_idx = i;
                    break;
                }
            }
        }
        Ok(Self {
            display_index: resolved_idx,
            display_ids: displays,
            last_bgra: Vec::new(),
            last_w: 0,
            last_h: 0,
        })
    }

    pub fn reinit(&mut self) -> Result<(), String> {
        if let Ok(displays) = CGDisplay::active_displays() {
            if !displays.is_empty() {
                self.display_ids = displays;
            }
        }
        Ok(())
    }

    pub fn capture_into(&mut self, yuv: &mut I420Frame, _timeout_ms: u32) -> Result<CaptureOutput, String> {
        let did = *self
            .display_ids
            .get(self.display_index)
            .or_else(|| self.display_ids.first())
            .ok_or("No display ID")?;
        let display = CGDisplay::new(did);
        let img = display.image().ok_or_else(|| "CGDisplay::image failed (check Screen Recording permission)".to_string())?;
        let w = img.width();
        let h = img.height();
        let bpr = img.bytes_per_row();
        let data = img.data();
        let bytes = data.bytes();
        let downscale = w > 2200;
        if w <= 3840 && h <= 2160 && bpr >= w * 4 {
            let tight_stride = w * 4;
            let tight_len = tight_stride * h;
            if self.last_bgra.len() != tight_len {
                self.last_bgra.resize(tight_len, 0);
            }
            for r in 0..h {
                self.last_bgra[r * tight_stride..(r + 1) * tight_stride]
                    .copy_from_slice(&bytes[r * bpr..r * bpr + tight_stride]);
            }
            self.last_w = w;
            self.last_h = h;
        }
        yuv.fill_from_bgra(bytes, bpr, w, h, downscale);
        Ok(CaptureOutput {
            changed: true,
            pointer_hw_visible: true,
        })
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

pub fn query_cursor_css(_pointer_hw_visible: bool) -> &'static str {
    "default"
}
