use openh264::encoder::{Encoder, EncoderConfig, FrameType, RateControlMode, SpsPpsStrategy, UsageType};
use openh264::formats::YUVSource;
use openh264::OpenH264API;

#[derive(Clone)]
pub struct I420Frame {
    pub width: usize,
    pub height: usize,
    pub y: Vec<u8>,
    pub u: Vec<u8>,
    pub v: Vec<u8>,
}

impl I420Frame {
    pub fn new(width: usize, height: usize) -> Self {
        let w = (width & !1).max(2);
        let h = (height & !1).max(2);
        let y_len = w * h;
        let uv_len = (w / 2) * (h / 2);
        Self {
            width: w,
            height: h,
            y: vec![0; y_len],
            u: vec![128; uv_len],
            v: vec![128; uv_len],
        }
    }

    pub fn ensure_size(&mut self, width: usize, height: usize) {
        let w = (width & !1).max(2);
        let h = (height & !1).max(2);
        if self.width != w || self.height != h {
            self.width = w;
            self.height = h;
            self.y.resize(w * h, 0);
            let uv_len = (w / 2) * (h / 2);
            self.u.resize(uv_len, 128);
            self.v.resize(uv_len, 128);
        }
    }

    pub fn downscale(&self, scale_pct: u8) -> Self {
        if scale_pct >= 98 || self.width <= 320 || self.height <= 180 {
            return self.clone();
        }
        let dst_w = (((self.width * scale_pct as usize) / 100).max(320) & !1).min(self.width);
        let dst_h = (((self.height * scale_pct as usize) / 100).max(180) & !1).min(self.height);
        if dst_w >= self.width || dst_h >= self.height {
            return self.clone();
        }
        let mut out = Self::new(dst_w, dst_h);
        for dy in 0..dst_h {
            let sy = (dy * self.height) / dst_h;
            let src_row = sy * self.width;
            let dst_row = dy * dst_w;
            for dx in 0..dst_w {
                let sx = (dx * self.width) / dst_w;
                out.y[dst_row + dx] = self.y[src_row + sx];
            }
        }
        let src_uw = self.width / 2;
        let src_uh = self.height / 2;
        let dst_uw = dst_w / 2;
        let dst_uh = dst_h / 2;
        for dy in 0..dst_uh {
            let sy = (dy * src_uh) / dst_uh;
            let src_row = sy * src_uw;
            let dst_row = dy * dst_uw;
            for dx in 0..dst_uw {
                let sx = (dx * src_uw) / dst_uw;
                out.u[dst_row + dx] = self.u[src_row + sx];
                out.v[dst_row + dx] = self.v[src_row + sx];
            }
        }
        out
    }

    /// Parallel multi-core fixed-point BT.601 BGRA -> I420 conversion with proportional scaling above 4K (3840px)
    pub fn fill_from_bgra(&mut self, bgra: &[u8], src_stride: usize, src_w: usize, src_h: usize, _downscale2x: bool) {
        let (dst_w, dst_h) = if src_w > 3840 {
            let scaled_h = ((src_h * 3840) / src_w.max(1)) & !1;
            (3840usize, scaled_h.max(2))
        } else {
            ((src_w & !1).max(2), (src_h & !1).max(2))
        };
        self.ensure_size(dst_w, dst_h);

        let w = self.width;
        let h = self.height;
        let half_w = w / 2;
        let pair_total = h / 2;
        let exact_match = w == (src_w & !1) && h == (src_h & !1);

        let workers = if pair_total >= 120 {
            std::thread::available_parallelism()
                .map(|n| n.get().clamp(2, 6))
                .unwrap_or(4)
        } else {
            1
        };
        let pairs_per_worker = pair_total.div_ceil(workers).max(1);

        if workers <= 1 {
            convert_strip(
                bgra,
                src_stride,
                src_w,
                src_h,
                w,
                h,
                exact_match,
                0,
                pair_total,
                &mut self.y,
                &mut self.u,
                &mut self.v,
            );
            return;
        }

        let y_chunks = self.y.chunks_mut(pairs_per_worker * 2 * w);
        let u_chunks = self.u.chunks_mut(pairs_per_worker * half_w);
        let v_chunks = self.v.chunks_mut(pairs_per_worker * half_w);

        std::thread::scope(|s| {
            for (band_idx, ((yc, uc), vc)) in y_chunks.zip(u_chunks).zip(v_chunks).enumerate() {
                let start_pair = band_idx * pairs_per_worker;
                let band_pairs = uc.len() / half_w;
                s.spawn(move || {
                    convert_strip(
                        bgra,
                        src_stride,
                        src_w,
                        src_h,
                        w,
                        h,
                        exact_match,
                        start_pair,
                        band_pairs,
                        yc,
                        uc,
                        vc,
                    );
                });
            }
        });
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn convert_strip(
    bgra: &[u8],
    src_stride: usize,
    src_w: usize,
    src_h: usize,
    w: usize,
    h: usize,
    exact_match: bool,
    start_pair: usize,
    band_pairs: usize,
    y_out: &mut [u8],
    u_out: &mut [u8],
    v_out: &mut [u8],
) {
    let half_w = w / 2;
    if exact_match {
        for p in 0..band_pairs {
            let dy = (start_pair + p) * 2;
            let row0_off = dy * src_stride;
            let row1_off = (dy + 1) * src_stride;
            if row1_off + w * 4 > bgra.len() {
                break;
            }
            let y_row0 = p * 2 * w;
            let y_row1 = (p * 2 + 1) * w;
            let uv_row = p * half_w;

            for dx in (0..w).step_by(2) {
                let sx0 = dx * 4;
                let sx1 = (dx + 1) * 4;

                let b00 = bgra[row0_off + sx0] as i32;
                let g00 = bgra[row0_off + sx0 + 1] as i32;
                let r00 = bgra[row0_off + sx0 + 2] as i32;

                let b01 = bgra[row0_off + sx1] as i32;
                let g01 = bgra[row0_off + sx1 + 1] as i32;
                let r01 = bgra[row0_off + sx1 + 2] as i32;

                let b10 = bgra[row1_off + sx0] as i32;
                let g10 = bgra[row1_off + sx0 + 1] as i32;
                let r10 = bgra[row1_off + sx0 + 2] as i32;

                let b11 = bgra[row1_off + sx1] as i32;
                let g11 = bgra[row1_off + sx1 + 1] as i32;
                let r11 = bgra[row1_off + sx1 + 2] as i32;

                y_out[y_row0 + dx] = (((66 * r00 + 129 * g00 + 25 * b00 + 128) >> 8) + 16).clamp(0, 255) as u8;
                y_out[y_row0 + dx + 1] = (((66 * r01 + 129 * g01 + 25 * b01 + 128) >> 8) + 16).clamp(0, 255) as u8;
                y_out[y_row1 + dx] = (((66 * r10 + 129 * g10 + 25 * b10 + 128) >> 8) + 16).clamp(0, 255) as u8;
                y_out[y_row1 + dx + 1] = (((66 * r11 + 129 * g11 + 25 * b11 + 128) >> 8) + 16).clamp(0, 255) as u8;

                let uv_idx = uv_row + (dx / 2);
                u_out[uv_idx] = (((-38 * r00 - 74 * g00 + 112 * b00 + 128) >> 8) + 128).clamp(0, 255) as u8;
                v_out[uv_idx] = (((112 * r00 - 94 * g00 - 18 * b00 + 128) >> 8) + 128).clamp(0, 255) as u8;
            }
        }
        return;
    }

    for p in 0..band_pairs {
        let dy = (start_pair + p) * 2;
        let sy0 = (dy * src_h) / h;
        let sy1 = (((dy + 1) * src_h) / h).min(src_h - 1);
        let row0_off = sy0 * src_stride;
        let row1_off = sy1 * src_stride;
        if row1_off + src_w * 4 > bgra.len() {
            break;
        }
        let y_row0 = p * 2 * w;
        let y_row1 = (p * 2 + 1) * w;
        let uv_row = p * half_w;

        for dx in (0..w).step_by(2) {
            let sx0 = ((dx * src_w) / w) * 4;
            let sx1 = ((((dx + 1) * src_w) / w).min(src_w - 1)) * 4;

            let b00 = bgra[row0_off + sx0] as i32;
            let g00 = bgra[row0_off + sx0 + 1] as i32;
            let r00 = bgra[row0_off + sx0 + 2] as i32;

            let b01 = bgra[row0_off + sx1] as i32;
            let g01 = bgra[row0_off + sx1 + 1] as i32;
            let r01 = bgra[row0_off + sx1 + 2] as i32;

            let b10 = bgra[row1_off + sx0] as i32;
            let g10 = bgra[row1_off + sx0 + 1] as i32;
            let r10 = bgra[row1_off + sx0 + 2] as i32;

            let b11 = bgra[row1_off + sx1] as i32;
            let g11 = bgra[row1_off + sx1 + 1] as i32;
            let r11 = bgra[row1_off + sx1 + 2] as i32;

            y_out[y_row0 + dx] = (((47 * r00 + 157 * g00 + 16 * b00 + 128) >> 8) + 16).clamp(16, 235) as u8;
            y_out[y_row0 + dx + 1] = (((47 * r01 + 157 * g01 + 16 * b01 + 128) >> 8) + 16).clamp(16, 235) as u8;
            y_out[y_row1 + dx] = (((47 * r10 + 157 * g10 + 16 * b10 + 128) >> 8) + 16).clamp(16, 235) as u8;
            y_out[y_row1 + dx + 1] = (((47 * r11 + 157 * g11 + 16 * b11 + 128) >> 8) + 16).clamp(16, 235) as u8;

            let r_avg = (r00 + r01 + r10 + r11 + 2) >> 2;
            let g_avg = (g00 + g01 + g10 + g11 + 2) >> 2;
            let b_avg = (b00 + b01 + b10 + b11 + 2) >> 2;
            let uv_idx = uv_row + (dx / 2);
            u_out[uv_idx] = (((-26 * r_avg - 86 * g_avg + 112 * b_avg + 128) >> 8) + 128).clamp(16, 240) as u8;
            v_out[uv_idx] = (((112 * r_avg - 102 * g_avg - 10 * b_avg + 128) >> 8) + 128).clamp(16, 240) as u8;
        }
    }
}

impl YUVSource for I420Frame {
    fn dimensions(&self) -> (usize, usize) {
        (self.width, self.height)
    }

    fn strides(&self) -> (usize, usize, usize) {
        (self.width, self.width / 2, self.width / 2)
    }

    fn y(&self) -> &[u8] {
        &self.y
    }

    fn u(&self) -> &[u8] {
        &self.u
    }

    fn v(&self) -> &[u8] {
        &self.v
    }
}

pub struct EncodedPacket {
    pub data: Vec<u8>,
    pub is_keyframe: bool,
    pub width: u16,
    pub height: u16,
}

pub struct H264Encoder {
    encoder: Encoder,
    #[cfg(target_os = "windows")]
    hw_win: Option<crate::hw_encoder_win::HwH264EncoderWin>,
    #[cfg(target_os = "windows")]
    hw_failed: bool,
    #[cfg(target_os = "macos")]
    hw_mac: Option<crate::hw_encoder_mac::HwH264EncoderMac>,
    #[cfg(target_os = "macos")]
    hw_failed: bool,
    bitrate_bps: u32,
    max_fps: f32,
    threads: u16,
    configured_dims: Option<(usize, usize)>,
    pending_force_idr: bool,
}

impl H264Encoder {
    pub fn new(bitrate_kbps: u32, max_fps: f32) -> Result<Self, String> {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 6) as u16)
            .unwrap_or(4);
        let bitrate_bps = bitrate_kbps.saturating_mul(1000).max(500_000);
        let cfg = EncoderConfig::new()
            .set_bitrate_bps(bitrate_bps)
            .max_frame_rate(max_fps.max(15.0))
            .rate_control_mode(RateControlMode::Bitrate)
            .usage_type(UsageType::ScreenContentRealTime)
            .sps_pps_strategy(SpsPpsStrategy::ConstantId)
            .enable_skip_frame(false)
            .set_multiple_thread_idc(threads)
            .debug(false);
        let api = OpenH264API::from_source();
        let encoder = Encoder::with_api_config(api, cfg).map_err(|e| format!("openh264 init: {e:?}"))?;
        Ok(Self {
            encoder,
            #[cfg(target_os = "windows")]
            hw_win: None,
            #[cfg(target_os = "windows")]
            hw_failed: false,
            #[cfg(target_os = "macos")]
            hw_mac: None,
            #[cfg(target_os = "macos")]
            hw_failed: false,
            bitrate_bps,
            max_fps: max_fps.max(15.0),
            threads,
            configured_dims: None,
            pending_force_idr: true,
        })
    }

    pub fn force_keyframe(&mut self) {
        self.pending_force_idr = true;
        self.encoder.force_intra_frame();
    }

    fn apply_multislice_realtime(&mut self, width: usize, height: usize) {
        unsafe {
            let raw = self.encoder.raw_api();
            let mut params = openh264_sys2::SEncParamExt::default();
            if raw.get_option(
                openh264_sys2::ENCODER_OPTION_SVC_ENCODE_PARAM_EXT,
                (&mut params as *mut openh264_sys2::SEncParamExt).cast(),
            ) == 0
            {
                // Cap RC frame-rate budget at 60fps so idle/desktop frames get 2.4x more bits per frame for crisp text
                let rc_fps = self.max_fps.min(60.0);
                params.iUsageType = openh264_sys2::SCREEN_CONTENT_REAL_TIME;
                params.iPicWidth = width as i32;
                params.iPicHeight = height as i32;
                params.iTargetBitrate = self.bitrate_bps as i32;
                params.iMaxBitrate = self.bitrate_bps.saturating_mul(2) as i32;
                params.iRCMode = openh264_sys2::RC_BITRATE_MODE;
                params.fMaxFrameRate = rc_fps;
                params.iComplexityMode = openh264_sys2::LOW_COMPLEXITY;
                params.eSpsPpsIdStrategy = openh264_sys2::CONSTANT_ID;
                params.bEnableFrameSkip = false;
                params.bEnableDenoise = false;
                params.bEnableBackgroundDetection = false;
                params.bEnableAdaptiveQuant = true;
                params.bEnableLongTermReference = false;
                params.iMinQp = 10;
                params.iMaxQp = if self.bitrate_bps >= 25_000_000 {
                    22
                } else if self.bitrate_bps >= 15_000_000 {
                    25
                } else {
                    30
                };
                params.iMultipleThreadIdc = self.threads;
                params.iSpatialLayerNum = 1;
                params.sSpatialLayers[0].iVideoWidth = width as i32;
                params.sSpatialLayers[0].iVideoHeight = height as i32;
                params.sSpatialLayers[0].fFrameRate = rc_fps;
                params.sSpatialLayers[0].iSpatialBitrate = self.bitrate_bps as i32;
                params.sSpatialLayers[0].iMaxSpatialBitrate = self.bitrate_bps.saturating_mul(2) as i32;
                params.sSpatialLayers[0].sSliceArgument.uiSliceMode = openh264_sys2::SM_FIXEDSLCNUM_SLICE;
                params.sSpatialLayers[0].sSliceArgument.uiSliceNum = self.threads as u32;
                let _ = raw.set_option(
                    openh264_sys2::ENCODER_OPTION_SVC_ENCODE_PARAM_EXT,
                    (&mut params as *mut openh264_sys2::SEncParamExt).cast(),
                );
                let mut trace: i32 = openh264_sys2::WELS_LOG_QUIET as i32;
                let _ = raw.set_option(
                    openh264_sys2::ENCODER_OPTION_TRACE_LEVEL,
                    (&mut trace as *mut i32).cast(),
                );
                raw.force_intra_frame(true);
            }
        }
    }

    pub fn encode(&mut self, yuv: &I420Frame) -> Result<Option<EncodedPacket>, String> {
        let dims = (yuv.width, yuv.height);
        #[cfg(target_os = "windows")]
        {
            if !self.hw_failed {
                if self.hw_win.is_none() || self.configured_dims != Some(dims) {
                    self.hw_win = None;
                    match crate::hw_encoder_win::HwH264EncoderWin::new(
                        yuv.width,
                        yuv.height,
                        self.bitrate_bps,
                        self.max_fps,
                    ) {
                        Ok(hw) => {
                            self.hw_win = Some(hw);
                            self.configured_dims = Some(dims);
                            self.pending_force_idr = true;
                        }
                        Err(e) => {
                            eprintln!("[hw_encoder_win] fallback to OpenH264: {e}");
                            self.hw_failed = true;
                            self.configured_dims = None;
                            self.encoder.force_intra_frame();
                        }
                    }
                }
                if let Some(hw) = &mut self.hw_win {
                    let idr = self.pending_force_idr;
                    match hw.encode(yuv, idr) {
                        Ok(res) => {
                            if res.is_some() {
                                #[cfg(target_os = "macos")]
        {
            if !self.hw_failed {
                if self.hw_mac.is_none() || self.configured_dims != Some(dims) {
                    self.hw_mac = None;
                    match crate::hw_encoder_mac::HwH264EncoderMac::new(
                        yuv.width,
                        yuv.height,
                        self.bitrate_bps,
                        self.max_fps,
                    ) {
                        Ok(hw) => {
                            self.hw_mac = Some(hw);
                            self.configured_dims = Some(dims);
                            self.pending_force_idr = true;
                        }
                        Err(e) => {
                            eprintln!("[hw_encoder_mac] fallback to OpenH264: {e}");
                            self.hw_failed = true;
                            self.configured_dims = None;
                            self.encoder.force_intra_frame();
                        }
                    }
                }
                if let Some(hw) = &mut self.hw_mac {
                    let idr = self.pending_force_idr;
                    match hw.encode(yuv, idr) {
                        Ok(res) => {
                            if res.is_some() {
                                self.pending_force_idr = false;
                            }
                            return Ok(res);
                        }
                        Err(e) => {
                            eprintln!("[hw_encoder_mac] encode err, fallback to OpenH264: {e}");
                            self.hw_mac = None;
                            self.hw_failed = true;
                            self.configured_dims = None;
                            self.encoder.force_intra_frame();
                        }
                    }
                }
            }
        }
        self.pending_force_idr = false;
                            }
                            return Ok(res);
                        }
                        Err(e) => {
                            eprintln!("[hw_encoder_win] encode err, fallback to OpenH264: {e}");
                            self.hw_win = None;
                            self.hw_failed = true;
                            self.configured_dims = None;
                            self.encoder.force_intra_frame();
                        }
                    }
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            if !self.hw_failed {
                if self.hw_mac.is_none() || self.configured_dims != Some(dims) {
                    self.hw_mac = None;
                    match crate::hw_encoder_mac::HwH264EncoderMac::new(
                        yuv.width,
                        yuv.height,
                        self.bitrate_bps,
                        self.max_fps,
                    ) {
                        Ok(hw) => {
                            self.hw_mac = Some(hw);
                            self.configured_dims = Some(dims);
                            self.pending_force_idr = true;
                        }
                        Err(e) => {
                            eprintln!("[hw_encoder_mac] fallback to OpenH264: {e}");
                            self.hw_failed = true;
                            self.configured_dims = None;
                            self.encoder.force_intra_frame();
                        }
                    }
                }
                if let Some(hw) = &mut self.hw_mac {
                    let idr = self.pending_force_idr;
                    match hw.encode(yuv, idr) {
                        Ok(res) => {
                            if res.is_some() {
                                self.pending_force_idr = false;
                            }
                            return Ok(res);
                        }
                        Err(e) => {
                            eprintln!("[hw_encoder_mac] encode err, fallback to OpenH264: {e}");
                            self.hw_mac = None;
                            self.hw_failed = true;
                            self.configured_dims = None;
                            self.encoder.force_intra_frame();
                        }
                    }
                }
            }
        }
        self.pending_force_idr = false;
        if self.configured_dims != Some(dims) {
            let _ = self.encoder.encode(yuv);
            self.apply_multislice_realtime(yuv.width, yuv.height);
            self.configured_dims = Some(dims);
        }
        let bs = self.encoder.encode(yuv).map_err(|e| format!("openh264 encode: {e:?}"))?;
        let ft = bs.frame_type();
        if matches!(ft, FrameType::Skip | FrameType::Invalid) {
            return Ok(None);
        }
        let data = bs.to_vec();
        if data.is_empty() {
            return Ok(None);
        }
        let is_keyframe = matches!(ft, FrameType::IDR | FrameType::I);
        Ok(Some(EncodedPacket {
            data,
            is_keyframe,
            width: yuv.width as u16,
            height: yuv.height as u16,
        }))
    }
}
