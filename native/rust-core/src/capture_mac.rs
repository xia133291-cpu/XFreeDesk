#![cfg(target_os = "macos")]

use crate::encoder::I420Frame;
use core_graphics::display::CGDisplay;

pub struct CaptureOutput {
    pub changed: bool,
    pub pointer_hw_visible: bool,
}

pub struct MacCapturer {
    display_index: usize,
    display_ids: Vec<u32>,
}

impl MacCapturer {
    pub fn new(display_index: usize) -> Result<Self, String> {
        Self::new_at(display_index, None, None)
    }

    pub fn new_at(display_index: usize, target_x: Option<i32>, target_y: Option<i32>) -> Result<Self, String> {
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
        yuv.fill_from_bgra(bytes, bpr, w, h, downscale);
        Ok(CaptureOutput {
            changed: true,
            pointer_hw_visible: true,
        })
    }
}

pub fn query_cursor_css(_pointer_hw_visible: bool) -> &'static str {
    "default"
}
