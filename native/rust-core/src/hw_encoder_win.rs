#![cfg(target_os = "windows")]

use crate::encoder::{EncodedPacket, I420Frame};
use std::ffi::c_void;
use windows::core::{Interface, GUID};
use windows::Win32::Media::MediaFoundation::{
    IMFActivate, IMFMediaBuffer, IMFMediaEventGenerator, IMFMediaType, IMFSample, IMFTransform,
    MEDIA_EVENT_GENERATOR_GET_EVENT_FLAGS, METransformHaveOutput, METransformNeedInput,
    MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample, MFTEnumEx, MFStartup,
    MFSTARTUP_NOSOCKET, MFT_CATEGORY_VIDEO_ENCODER,
    MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SORTANDFILTER,
    MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, MFT_MESSAGE_NOTIFY_START_OF_STREAM,
    MFT_OUTPUT_DATA_BUFFER, MFT_OUTPUT_STREAM_INFO, MFT_REGISTER_TYPE_INFO,
    MFMediaType_Video, MFVideoFormat_H264, MFVideoFormat_NV12,
    MF_E_TRANSFORM_NEED_MORE_INPUT, MF_E_TRANSFORM_STREAM_CHANGE,
    MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE,
    MF_MT_MAJOR_TYPE, MF_MT_MPEG2_PROFILE, MF_MT_SUBTYPE,
    MF_TRANSFORM_ASYNC, MF_TRANSFORM_ASYNC_UNLOCK, MF_VERSION,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, COINIT_MULTITHREADED,
};

#[repr(C)]
struct RawVariant {
    vt: u16,
    r1: u16,
    r2: u16,
    r3: u16,
    data: [u64; 2],
}

impl RawVariant {
    fn from_bool(b: bool) -> Self {
        Self {
            vt: 11, // VT_BOOL
            r1: 0,
            r2: 0,
            r3: 0,
            data: [if b { 0xFFFFu16 as u64 } else { 0 }, 0],
        }
    }
    fn from_u32(v: u32) -> Self {
        Self {
            vt: 19, // VT_UI4
            r1: 0,
            r2: 0,
            r3: 0,
            data: [v as u64, 0],
        }
    }
}

// CodecAPI GUIDs
const CODECAPI_AV_LOW_LATENCY_MODE: GUID = GUID::from_u128(0x9c27891a_ed7a_40e1_88e8_b22727a024ee);
const CODECAPI_AV_ENC_COMMON_RATE_CONTROL_MODE: GUID = GUID::from_u128(0x1c0608e9_370c_4710_8a58_cb6181c42423);
const CODECAPI_AV_ENC_COMMON_MEAN_BIT_RATE: GUID = GUID::from_u128(0xf7222374_2144_4815_b550_a37f8e12ee52);
const CODECAPI_AV_ENC_COMMON_QUALITY: GUID = GUID::from_u128(0xfcbf57a3_7ea5_4b0c_9644_69b40c39c691);
const CODECAPI_AV_ENC_MPV_GOP_SIZE: GUID = GUID::from_u128(0x95f31b26_95a4_41aa_9303_246a7fc6eef1);
const CODECAPI_AV_ENC_VIDEO_FORCE_KEY_FRAME: GUID = GUID::from_u128(0x398c1b98_8353_475a_9ef2_8f265d260345);

#[windows::core::interface("901db4c7-31ce-41a2-85dc-8fa0bf41b8da")]
unsafe trait ICodecAPI: windows::core::IUnknown {
    fn is_supported(&self, api: *const GUID) -> windows::core::HRESULT;
    fn is_modifiable(&self, api: *const GUID) -> windows::core::HRESULT;
    fn get_parameter_range(&self, api: *const GUID, min: *mut RawVariant, max: *mut RawVariant, delta: *mut RawVariant) -> windows::core::HRESULT;
    fn get_parameter_values(&self, api: *const GUID, values: *mut *mut RawVariant, count: *mut u32) -> windows::core::HRESULT;
    fn get_default_value(&self, api: *const GUID, value: *mut RawVariant) -> windows::core::HRESULT;
    fn get_value(&self, api: *const GUID, value: *mut RawVariant) -> windows::core::HRESULT;
    fn set_value(&self, api: *const GUID, value: *const RawVariant) -> windows::core::HRESULT;
    fn register_for_event(&self, api: *const GUID, user_data: isize) -> windows::core::HRESULT;
    fn unregister_for_event(&self, api: *const GUID) -> windows::core::HRESULT;
    fn set_all_defaults(&self) -> windows::core::HRESULT;
    fn set_all_defaults_with_notify(&self, changed: *mut *mut GUID, count: *mut u32) -> windows::core::HRESULT;
    fn get_all_settings(&self, stream: *mut c_void) -> windows::core::HRESULT;
    fn set_all_settings(&self, stream: *mut c_void) -> windows::core::HRESULT;
    fn set_all_settings_with_notify(&self, stream: *mut c_void, changed: *mut *mut GUID, count: *mut u32) -> windows::core::HRESULT;
}

pub struct HwH264EncoderWin {
    mft: IMFTransform,
    event_gen: Option<IMFMediaEventGenerator>,
    pending_need_input: u32,
    codec_api: Option<ICodecAPI>,
    width: usize,
    height: usize,
    fps: u32,
    mft_allocates_output: bool,
    out_buf_size: u32,
    timestamp_100ns: i64,
    nv12_scratch: Vec<u8>,
}

unsafe impl Send for HwH264EncoderWin {}

impl HwH264EncoderWin {
    pub fn new(width: usize, height: usize, bitrate_bps: u32, fps: f32) -> Result<Self, String> {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET).map_err(|e| format!("MFStartup: {e}"))?;

            let out_info = MFT_REGISTER_TYPE_INFO {
                guidMajorType: MFMediaType_Video,
                guidSubtype: MFVideoFormat_H264,
            };
            let mut activates_ptr: *mut Option<IMFActivate> = std::ptr::null_mut();
            let mut count: u32 = 0;
            MFTEnumEx(
                MFT_CATEGORY_VIDEO_ENCODER,
                MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
                None,
                Some(&out_info),
                &mut activates_ptr,
                &mut count,
            )
            .map_err(|e| format!("MFTEnumEx: {e}"))?;

            if count == 0 || activates_ptr.is_null() {
                return Err("No hardware H264 MFT found".to_string());
            }

            let activates = std::slice::from_raw_parts(activates_ptr, count as usize);
            let mut chosen_mft: Option<IMFTransform> = None;
            let mut chosen_idx: Option<usize> = None;
            let mut chosen_async = false;
            let fps_u32 = (fps.round() as u32).clamp(15, 144);

            for (idx, act_opt) in activates.iter().enumerate() {
                if let Some(act) = act_opt {
                    if let Ok(mft) = act.ActivateObject::<IMFTransform>() {
                        let mut is_async = false;
                        if let Ok(attrs) = mft.GetAttributes() {
                            if attrs.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) != 0 {
                                let _ = attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1);
                                is_async = true;
                            }
                        }
                        if Self::configure_mft(&mft, width, height, bitrate_bps, fps_u32).is_ok() {
                            chosen_mft = Some(mft);
                            chosen_idx = Some(idx);
                            chosen_async = is_async;
                            break;
                        } else {
                            drop(mft);
                            let _ = act.ShutdownObject();
                        }
                    }
                }
            }
            for (idx, act_opt) in activates.iter().enumerate() {
                if Some(idx) != chosen_idx {
                    if let Some(act) = act_opt {
                        let _ = act.ShutdownObject();
                    }
                }
            }
            CoTaskMemFree(Some(activates_ptr.cast()));

            let mft = chosen_mft.ok_or_else(|| "No compatible HW H264 MFT".to_string())?;
            let codec_api = mft.cast::<ICodecAPI>().ok();
            if let Some(api) = &codec_api {
                let v_true = RawVariant::from_bool(true);
                let _ = api.set_value(&CODECAPI_AV_LOW_LATENCY_MODE, &v_true);
                // Use UnconstrainedVBR (2) + Quality (82) so motion frames stay lean (zero bufferbloat) while idle gets 4:4:4 QOI
                let v_vbr = RawVariant::from_u32(2); // eAVEncCommonRateControlMode_UnconstrainedVBR
                let _ = api.set_value(&CODECAPI_AV_ENC_COMMON_RATE_CONTROL_MODE, &v_vbr);
                let v_q = RawVariant::from_u32(82);
                let _ = api.set_value(&CODECAPI_AV_ENC_COMMON_QUALITY, &v_q);
                let v_br = RawVariant::from_u32(bitrate_bps);
                let _ = api.set_value(&CODECAPI_AV_ENC_COMMON_MEAN_BIT_RATE, &v_br);
                let v_gop = RawVariant::from_u32(fps_u32.saturating_mul(10));
                let _ = api.set_value(&CODECAPI_AV_ENC_MPV_GOP_SIZE, &v_gop);
            }

            let stream_info: MFT_OUTPUT_STREAM_INFO = mft
                .GetOutputStreamInfo(0)
                .map_err(|e| format!("GetOutputStreamInfo: {e}"))?;
            let mft_allocates_output = (stream_info.dwFlags & 0x100) != 0 || (stream_info.dwFlags & 0x200) != 0; // MFT_OUTPUT_STREAM_PROVIDES_SAMPLES | CAN_PROVIDE_SAMPLES
            let out_buf_size = stream_info.cbSize.max(512 * 1024);

            let event_gen = if chosen_async {
                mft.cast::<IMFMediaEventGenerator>().ok()
            } else {
                None
            };

            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)
                .map_err(|e| format!("BEGIN_STREAMING: {e}"))?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
                .map_err(|e| format!("START_OF_STREAM: {e}"))?;

            Ok(Self {
                mft,
                event_gen,
                pending_need_input: 0,
                codec_api,
                width,
                height,
                fps: fps_u32,
                mft_allocates_output,
                out_buf_size,
                timestamp_100ns: 0,
                nv12_scratch: vec![0u8; width * height * 3 / 2],
            })
        }
    }

    unsafe fn configure_mft(
        mft: &IMFTransform,
        width: usize,
        height: usize,
        bitrate_bps: u32,
        fps: u32,
    ) -> Result<(), String> {
        let out_type: IMFMediaType = MFCreateMediaType().map_err(|e| format!("out mt: {e}"))?;
        out_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| format!("{e}"))?;
        out_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264).map_err(|e| format!("{e}"))?;
        out_type.SetUINT32(&MF_MT_AVG_BITRATE, bitrate_bps).map_err(|e| format!("{e}"))?;
        out_type.SetUINT32(&MF_MT_INTERLACE_MODE, 2).map_err(|e| format!("{e}"))?; // MFVideoInterlace_Progressive
        out_type.SetUINT32(&MF_MT_MPEG2_PROFILE, 100).map_err(|e| format!("{e}"))?; // eAVEncH264VProfile_High
        out_type.SetUINT64(&MF_MT_FRAME_SIZE, ((width as u64) << 32) | (height as u64)).map_err(|e| format!("{e}"))?;
        out_type.SetUINT64(&MF_MT_FRAME_RATE, ((fps as u64) << 32) | 1).map_err(|e| format!("{e}"))?;
        mft.SetOutputType(0, &out_type, 0).map_err(|e| format!("SetOutputType: {e}"))?;

        let in_type: IMFMediaType = MFCreateMediaType().map_err(|e| format!("in mt: {e}"))?;
        in_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(|e| format!("{e}"))?;
        in_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12).map_err(|e| format!("{e}"))?;
        in_type.SetUINT32(&MF_MT_INTERLACE_MODE, 2).map_err(|e| format!("{e}"))?;
        in_type.SetUINT64(&MF_MT_FRAME_SIZE, ((width as u64) << 32) | (height as u64)).map_err(|e| format!("{e}"))?;
        in_type.SetUINT64(&MF_MT_FRAME_RATE, ((fps as u64) << 32) | 1).map_err(|e| format!("{e}"))?;
        mft.SetInputType(0, &in_type, 0).map_err(|e| format!("SetInputType: {e}"))?;
        Ok(())
    }

    pub fn encode(&mut self, yuv: &I420Frame, force_idr: bool) -> Result<Option<EncodedPacket>, String> {
        if yuv.width != self.width || yuv.height != self.height {
            return Err("dimension changed".to_string());
        }
        unsafe {
            if force_idr {
                if let Some(api) = &self.codec_api {
                    let v = RawVariant::from_u32(1);
                    let _ = api.set_value(&CODECAPI_AV_ENC_VIDEO_FORCE_KEY_FRAME, &v);
                }
            }

            let y_len = self.width * self.height;
            let uv_len = y_len / 2;
            let total_len = y_len + uv_len;
            if self.nv12_scratch.len() != total_len {
                self.nv12_scratch.resize(total_len, 0);
            }
            self.nv12_scratch[..y_len].copy_from_slice(&yuv.y[..y_len]);
            let uv_dst = &mut self.nv12_scratch[y_len..];
            let pair_cnt = uv_len / 2;
            for i in 0..pair_cnt {
                uv_dst[i * 2] = yuv.u[i];
                uv_dst[i * 2 + 1] = yuv.v[i];
            }

            let buf: IMFMediaBuffer = MFCreateMemoryBuffer(total_len as u32).map_err(|e| format!("MFCreateMemoryBuffer: {e}"))?;
            let mut ptr: *mut u8 = std::ptr::null_mut();
            buf.Lock(&mut ptr, None, None).map_err(|e| format!("Lock: {e}"))?;
            std::ptr::copy_nonoverlapping(self.nv12_scratch.as_ptr(), ptr, total_len);
            buf.Unlock().map_err(|e| format!("Unlock: {e}"))?;
            buf.SetCurrentLength(total_len as u32).map_err(|e| format!("SetCurrentLength: {e}"))?;

            let sample: IMFSample = MFCreateSample().map_err(|e| format!("MFCreateSample: {e}"))?;
            sample.AddBuffer(&buf).map_err(|e| format!("AddBuffer: {e}"))?;
            let dur = (10_000_000i64) / (self.fps.max(1) as i64);
            sample.SetSampleTime(self.timestamp_100ns).map_err(|e| format!("SetSampleTime: {e}"))?;
            sample.SetSampleDuration(dur).map_err(|e| format!("SetSampleDuration: {e}"))?;
            self.timestamp_100ns += dur;

            if let Some(ev_gen) = &self.event_gen {
                let t_wait = std::time::Instant::now();
                while self.pending_need_input == 0 {
                    match ev_gen.GetEvent(MEDIA_EVENT_GENERATOR_GET_EVENT_FLAGS(1)) {
                        Ok(ev) => {
                            let et = ev.GetType().map_err(|e| format!("GetType(in): {e}"))?;
                            if et == METransformNeedInput.0 as u32 {
                                self.pending_need_input += 1;
                            }
                        }
                        Err(_) => {
                            if t_wait.elapsed() > std::time::Duration::from_millis(80) {
                                return Err("GetEvent(in) timeout".to_string());
                            }
                            std::thread::sleep(std::time::Duration::from_micros(400));
                        }
                    }
                }
                self.pending_need_input -= 1;
            }

            self.mft.ProcessInput(0, &sample, 0).map_err(|e| format!("ProcessInput: {e}"))?;

            let mut out_data = Vec::new();
            let mut is_kf = false;
            if let Some(ev_gen) = &self.event_gen {
                let t_wait = std::time::Instant::now();
                loop {
                    match ev_gen.GetEvent(MEDIA_EVENT_GENERATOR_GET_EVENT_FLAGS(1)) {
                        Ok(ev) => {
                            let et = ev.GetType().map_err(|e| format!("GetType(out): {e}"))?;
                            if et == METransformNeedInput.0 as u32 {
                                self.pending_need_input += 1;
                            } else if et == METransformHaveOutput.0 as u32 {
                                let mut out_buf = MFT_OUTPUT_DATA_BUFFER {
                                    dwStreamID: 0,
                                    pSample: std::mem::ManuallyDrop::new(None),
                                    dwStatus: 0,
                                    pEvents: std::mem::ManuallyDrop::new(None),
                                };
                                if !self.mft_allocates_output {
                                    let osamp = MFCreateSample().map_err(|e| format!("out sample: {e}"))?;
                                    let obuf = MFCreateMemoryBuffer(self.out_buf_size).map_err(|e| format!("out buf: {e}"))?;
                                    let _ = osamp.AddBuffer(&obuf);
                                    out_buf.pSample = std::mem::ManuallyDrop::new(Some(osamp));
                                }
                                let mut status: u32 = 0;
                                let res = self.mft.ProcessOutput(0, std::slice::from_mut(&mut out_buf), &mut status);
                                if let Err(err) = res {
                                    let _ = std::mem::ManuallyDrop::take(&mut out_buf.pSample);
                                    let _ = std::mem::ManuallyDrop::take(&mut out_buf.pEvents);
                                    if err.code() == MF_E_TRANSFORM_STREAM_CHANGE {
                                        if let Ok(nt) = self.mft.GetOutputAvailableType(0, 0) {
                                            let _ = self.mft.SetOutputType(0, &nt, 0);
                                        }
                                        continue;
                                    }
                                    return Err(format!("ProcessOutput(async): {err}"));
                                }
                                if let Some(osamp) = std::mem::ManuallyDrop::take(&mut out_buf.pSample) {
                                    if let Ok(mbuf) = osamp.ConvertToContiguousBuffer() {
                                        let mut optr: *mut u8 = std::ptr::null_mut();
                                        let mut olen: u32 = 0;
                                        if mbuf.Lock(&mut optr, None, Some(&mut olen)).is_ok() && olen > 0 {
                                            let slice = std::slice::from_raw_parts(optr, olen as usize);
                                            if contains_idr_nalu(slice) {
                                                is_kf = true;
                                            }
                                            out_data.extend_from_slice(slice);
                                            let _ = mbuf.Unlock();
                                        }
                                    }
                                }
                                let _ = std::mem::ManuallyDrop::take(&mut out_buf.pEvents);
                                break;
                            }
                        }
                        Err(_) => {
                            if self.pending_need_input > 0 && t_wait.elapsed() > std::time::Duration::from_millis(8) {
                                break;
                            }
                            if t_wait.elapsed() > std::time::Duration::from_millis(35) {
                                break;
                            }
                            std::thread::sleep(std::time::Duration::from_micros(400));
                        }
                    }
                }
            } else {
                loop {
                    let mut out_buf = MFT_OUTPUT_DATA_BUFFER {
                        dwStreamID: 0,
                        pSample: std::mem::ManuallyDrop::new(None),
                        dwStatus: 0,
                        pEvents: std::mem::ManuallyDrop::new(None),
                    };
                    if !self.mft_allocates_output {
                        let osamp = MFCreateSample().map_err(|e| format!("out sample: {e}"))?;
                        let obuf = MFCreateMemoryBuffer(self.out_buf_size).map_err(|e| format!("out buf: {e}"))?;
                        let _ = osamp.AddBuffer(&obuf);
                        out_buf.pSample = std::mem::ManuallyDrop::new(Some(osamp));
                    }

                    let mut status: u32 = 0;
                    let res = self.mft.ProcessOutput(0, std::slice::from_mut(&mut out_buf), &mut status);
                    if let Err(err) = res {
                        let _ = std::mem::ManuallyDrop::take(&mut out_buf.pSample);
                        let _ = std::mem::ManuallyDrop::take(&mut out_buf.pEvents);
                        if err.code() == MF_E_TRANSFORM_NEED_MORE_INPUT {
                            break;
                        }
                        if err.code() == MF_E_TRANSFORM_STREAM_CHANGE {
                            if let Ok(nt) = self.mft.GetOutputAvailableType(0, 0) {
                                let _ = self.mft.SetOutputType(0, &nt, 0);
                            }
                            continue;
                        }
                        return Err(format!("ProcessOutput: {err}"));
                    }

                    if let Some(osamp) = std::mem::ManuallyDrop::take(&mut out_buf.pSample) {
                        if let Ok(mbuf) = osamp.ConvertToContiguousBuffer() {
                            let mut optr: *mut u8 = std::ptr::null_mut();
                            let mut olen: u32 = 0;
                            if mbuf.Lock(&mut optr, None, Some(&mut olen)).is_ok() && olen > 0 {
                                let slice = std::slice::from_raw_parts(optr, olen as usize);
                                if contains_idr_nalu(slice) {
                                    is_kf = true;
                                }
                                out_data.extend_from_slice(slice);
                                let _ = mbuf.Unlock();
                            }
                        }
                    }
                    let _ = std::mem::ManuallyDrop::take(&mut out_buf.pEvents);
                }
            }

            if out_data.is_empty() {
                Ok(None)
            } else {
                Ok(Some(EncodedPacket {
                    data: out_data,
                    is_keyframe: is_kf,
                    width: self.width as u16,
                    height: self.height as u16,
                }))
            }
        }
    }
}

fn contains_idr_nalu(data: &[u8]) -> bool {
    let mut i = 0;
    while i + 4 < data.len() {
        if data[i] == 0 && data[i + 1] == 0 {
            let hdr_idx = if data[i + 2] == 1 {
                i + 3
            } else if i + 4 < data.len() && data[i + 2] == 0 && data[i + 3] == 1 {
                i + 4
            } else {
                i += 1;
                continue;
            };
            if hdr_idx < data.len() {
                let nalu_type = data[hdr_idx] & 0x1F;
                if nalu_type == 5 {
                    return true;
                }
            }
            i = hdr_idx + 1;
        } else {
            i += 1;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_hw_encode_smoke() {
        let mut enc = HwH264EncoderWin::new(1920, 1080, 20_000_000, 60.0).expect("hw init");
        let yuv = I420Frame::new(1920, 1080);
        for i in 0..5 {
            let res = enc.encode(&yuv, i == 0 || i == 3).expect("encode");
            println!("frame {i}: {:?}", res.as_ref().map(|p| (p.data.len(), p.is_keyframe)));
            if i == 3 {
                assert!(res.as_ref().map(|p| p.is_keyframe).unwrap_or(false), "frame 3 must be IDR");
            }
        }
    }
}
