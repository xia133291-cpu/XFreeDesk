#![cfg(target_os = "macos")]

use crate::encoder::{EncodedPacket, I420Frame};
use core_foundation::base::{CFRelease, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use std::ffi::c_void;
use std::sync::{Arc, Mutex};

type OSStatus = i32;
type VTCompressionSessionRef = *mut c_void;
type CVPixelBufferRef = *mut c_void;
type CMSampleBufferRef = *mut c_void;
type CMFormatDescriptionRef = *mut c_void;
type CMBlockBufferRef = *mut c_void;

const K_CM_VIDEO_CODEC_TYPE_H264: u32 = 0x61766331; // 'avc1'
const K_CV_PIXEL_FORMAT_420V: u32 = 0x34323076; // '420v' NV12

#[repr(C)]
#[derive(Clone, Copy)]
struct CMTime {
    value: i64,
    timescale: i32,
    flags: u32,
    epoch: i64,
}

#[link(name = "VideoToolbox", kind = "framework")]
extern "C" {
    fn VTCompressionSessionCreate(
        allocator: CFTypeRef,
        width: i32,
        height: i32,
        codec_type: u32,
        encoder_specification: CFTypeRef,
        source_image_buffer_attributes: CFTypeRef,
        compressed_data_allocator: CFTypeRef,
        output_callback: extern "C" fn(*mut c_void, *mut c_void, OSStatus, u32, CMSampleBufferRef),
        output_callback_ref_con: *mut c_void,
        compression_session_out: *mut VTCompressionSessionRef,
    ) -> OSStatus;
    fn VTCompressionSessionPrepareToEncodeFrames(session: VTCompressionSessionRef) -> OSStatus;
    fn VTCompressionSessionEncodeFrame(
        session: VTCompressionSessionRef,
        image_buffer: CVPixelBufferRef,
        presentation_time_stamp: CMTime,
        duration: CMTime,
        frame_properties: CFTypeRef,
        source_frame_ref_con: *mut c_void,
        info_flags_out: *mut u32,
    ) -> OSStatus;
    fn VTCompressionSessionCompleteFrames(
        session: VTCompressionSessionRef,
        complete_until_presentation_time_stamp: CMTime,
    ) -> OSStatus;
    fn VTCompressionSessionInvalidate(session: VTCompressionSessionRef);
    fn VTSessionSetProperty(session: VTCompressionSessionRef, property_key: CFTypeRef, property_value: CFTypeRef) -> OSStatus;
}

#[link(name = "CoreVideo", kind = "framework")]
extern "C" {
    fn CVPixelBufferCreate(
        allocator: CFTypeRef,
        width: usize,
        height: usize,
        pixel_format_type: u32,
        pixel_buffer_attributes: CFTypeRef,
        pixel_buffer_out: *mut CVPixelBufferRef,
    ) -> OSStatus;
    fn CVPixelBufferLockBaseAddress(pixel_buffer: CVPixelBufferRef, lock_flags: u64) -> OSStatus;
    fn CVPixelBufferUnlockBaseAddress(pixel_buffer: CVPixelBufferRef, unlock_flags: u64) -> OSStatus;
    fn CVPixelBufferGetBaseAddressOfPlane(pixel_buffer: CVPixelBufferRef, plane_index: usize) -> *mut u8;
    fn CVPixelBufferGetBytesPerRowOfPlane(pixel_buffer: CVPixelBufferRef, plane_index: usize) -> usize;
    fn CVPixelBufferRelease(pixel_buffer: CVPixelBufferRef);
}

#[link(name = "CoreMedia", kind = "framework")]
extern "C" {
    fn CMSampleBufferGetDataBuffer(sbuf: CMSampleBufferRef) -> CMBlockBufferRef;
    fn CMSampleBufferGetFormatDescription(sbuf: CMSampleBufferRef) -> CMFormatDescriptionRef;
    fn CMBlockBufferGetDataLength(the_buffer: CMBlockBufferRef) -> usize;
    fn CMBlockBufferCopyDataBytes(
        the_buffer: CMBlockBufferRef,
        offset_to_data: usize,
        data_length: usize,
        destination: *mut u8,
    ) -> OSStatus;
    fn CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
        video_desc: CMFormatDescriptionRef,
        parameter_set_index: usize,
        parameter_set_pointer_out: *mut *const u8,
        parameter_set_size_out: *mut usize,
        parameter_set_count_out: *mut usize,
        nal_unit_header_length_out: *mut i32,
    ) -> OSStatus;
}

extern "C" fn vt_output_callback(
    ref_con: *mut c_void,
    _source_frame_ref_con: *mut c_void,
    status: OSStatus,
    _info_flags: u32,
    sample_buffer: CMSampleBufferRef,
) {
    if status != 0 || sample_buffer.is_null() || ref_con.is_null() {
        return;
    }
    unsafe {
        let out_slot = &*(ref_con as *const Mutex<Option<(Vec<u8>, bool)>>);
        let data_buf = CMSampleBufferGetDataBuffer(sample_buffer);
        if data_buf.is_null() {
            return;
        }
        let len = CMBlockBufferGetDataLength(data_buf);
        if len == 0 {
            return;
        }
        let mut avcc = vec![0u8; len];
        if CMBlockBufferCopyDataBytes(data_buf, 0, len, avcc.as_mut_ptr()) != 0 {
            return;
        }

        let mut annexb = Vec::with_capacity(len + 128);
        let mut is_kf = false;

        // Try extracting SPS/PPS on IDR frames
        let fmt = CMSampleBufferGetFormatDescription(sample_buffer);
        if !fmt.is_null() {
            let mut sps_ptr: *const u8 = std::ptr::null();
            let mut sps_len: usize = 0;
            let mut pps_ptr: *const u8 = std::ptr::null();
            let mut pps_len: usize = 0;
            let mut count: usize = 0;
            if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                fmt, 0, &mut sps_ptr, &mut sps_len, &mut count, std::ptr::null_mut(),
            ) == 0 && count >= 2 && !sps_ptr.is_null() && sps_len > 0 {
                let sps = std::slice::from_raw_parts(sps_ptr, sps_len);
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                    fmt, 1, &mut pps_ptr, &mut pps_len, &mut count, std::ptr::null_mut(),
                ) == 0 && !pps_ptr.is_null() && pps_len > 0 {
                    let pps = std::slice::from_raw_parts(pps_ptr, pps_len);
                    // Only prepend SPS/PPS if this sample actually contains an IDR NALU (type 5)
                    let mut scan = 0usize;
                    while scan + 4 < avcc.len() {
                        let nlen = u32::from_be_bytes([avcc[scan], avcc[scan + 1], avcc[scan + 2], avcc[scan + 3]]) as usize;
                        if scan + 4 + nlen > avcc.len() { break; }
                        if nlen > 0 && (avcc[scan + 4] & 0x1F) == 5 {
                            is_kf = true;
                            break;
                        }
                        scan += 4 + nlen;
                    }
                    if is_kf {
                        annexb.extend_from_slice(&[0, 0, 0, 1]);
                        annexb.extend_from_slice(sps);
                        annexb.extend_from_slice(&[0, 0, 0, 1]);
                        annexb.extend_from_slice(pps);
                    }
                }
            }
        }

        let mut off = 0usize;
        while off + 4 <= avcc.len() {
            let nlen = u32::from_be_bytes([avcc[off], avcc[off + 1], avcc[off + 2], avcc[off + 3]]) as usize;
            off += 4;
            if nlen == 0 || off + nlen > avcc.len() {
                break;
            }
            if (avcc[off] & 0x1F) == 5 {
                is_kf = true;
            }
            annexb.extend_from_slice(&[0, 0, 0, 1]);
            annexb.extend_from_slice(&avcc[off..off + nlen]);
            off += nlen;
        }

        if !annexb.is_empty() {
            if let Ok(mut g) = out_slot.lock() {
                *g = Some((annexb, is_kf));
            }
        }
    }
}

pub struct HwH264EncoderMac {
    session: VTCompressionSessionRef,
    out_slot: Arc<Mutex<Option<(Vec<u8>, bool)>>>,
    width: usize,
    height: usize,
    fps: i32,
    frame_idx: i64,
    consecutive_empty: u32,
}

unsafe impl Send for HwH264EncoderMac {}

impl Drop for HwH264EncoderMac {
    fn drop(&mut self) {
        unsafe {
            if !self.session.is_null() {
                VTCompressionSessionInvalidate(self.session);
                CFRelease(self.session.cast());
                self.session = std::ptr::null_mut();
            }
        }
    }
}

impl HwH264EncoderMac {
    pub fn new(width: usize, height: usize, bitrate_bps: u32, fps: f32) -> Result<Self, String> {
        let out_slot = Arc::new(Mutex::new(None));
        let ref_con = Arc::as_ptr(&out_slot) as *mut c_void;
        let mut session: VTCompressionSessionRef = std::ptr::null_mut();
        let fps_i32 = (fps.round() as i32).clamp(15, 144);
        unsafe {
            let st = VTCompressionSessionCreate(
                std::ptr::null(),
                width as i32,
                height as i32,
                K_CM_VIDEO_CODEC_TYPE_H264,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                vt_output_callback,
                ref_con,
                &mut session,
            );
            if st != 0 || session.is_null() {
                return Err(format!("VTCompressionSessionCreate failed: {st}"));
            }
            let set_bool = |k: &str, v: bool| {
                let key = CFString::new(k);
                let val = if v { CFBoolean::true_value() } else { CFBoolean::false_value() };
                VTSessionSetProperty(session, key.as_CFTypeRef(), val.as_CFTypeRef());
            };
            let set_i32 = |k: &str, v: i32| {
                let key = CFString::new(k);
                let val = CFNumber::from(v);
                VTSessionSetProperty(session, key.as_CFTypeRef(), val.as_CFTypeRef());
            };
            let set_str = |k: &str, v: &str| {
                let key = CFString::new(k);
                let val = CFString::new(v);
                VTSessionSetProperty(session, key.as_CFTypeRef(), val.as_CFTypeRef());
            };
            set_bool("RealTime", true);
            set_bool("AllowFrameReordering", false);
            set_i32("AverageBitRate", bitrate_bps as i32);
            set_i32("MaxKeyFrameInterval", fps_i32 * 2);
            set_i32("ExpectedFrameRate", fps_i32);
            set_str("ProfileLevel", "H264_High_AutoLevel");
            VTCompressionSessionPrepareToEncodeFrames(session);
        }
        Ok(Self {
            session,
            out_slot,
            width,
            height,
            fps: fps_i32,
            frame_idx: 0,
            consecutive_empty: 0,
        })
    }

    pub fn encode(&mut self, yuv: &I420Frame, force_idr: bool) -> Result<Option<EncodedPacket>, String> {
        if yuv.width != self.width || yuv.height != self.height {
            return Err("dimension changed".to_string());
        }
        unsafe {
            let mut pb: CVPixelBufferRef = std::ptr::null_mut();
            let st = CVPixelBufferCreate(
                std::ptr::null(),
                self.width,
                self.height,
                K_CV_PIXEL_FORMAT_420V,
                std::ptr::null(),
                &mut pb,
            );
            if st != 0 || pb.is_null() {
                return Err(format!("CVPixelBufferCreate failed: {st}"));
            }
            CVPixelBufferLockBaseAddress(pb, 0);
            let y_dst = CVPixelBufferGetBaseAddressOfPlane(pb, 0);
            let y_stride = CVPixelBufferGetBytesPerRowOfPlane(pb, 0);
            for row in 0..self.height {
                std::ptr::copy_nonoverlapping(
                    yuv.y[row * self.width..].as_ptr(),
                    y_dst.add(row * y_stride),
                    self.width,
                );
            }
            let uv_dst = CVPixelBufferGetBaseAddressOfPlane(pb, 1);
            let uv_stride = CVPixelBufferGetBytesPerRowOfPlane(pb, 1);
            let half_w = self.width / 2;
            let half_h = self.height / 2;
            for row in 0..half_h {
                let dst_row = std::slice::from_raw_parts_mut(uv_dst.add(row * uv_stride), self.width);
                let u_row = &yuv.u[row * half_w..(row + 1) * half_w];
                let v_row = &yuv.v[row * half_w..(row + 1) * half_w];
                for x in 0..half_w {
                    dst_row[x * 2] = u_row[x];
                    dst_row[x * 2 + 1] = v_row[x];
                }
            }
            CVPixelBufferUnlockBaseAddress(pb, 0);

            if let Ok(mut g) = self.out_slot.lock() {
                *g = None;
            }
            let pts = CMTime { value: self.frame_idx, timescale: self.fps, flags: 1, epoch: 0 };
            let dur = CMTime { value: 1, timescale: self.fps, flags: 1, epoch: 0 };
            self.frame_idx += 1;

            let frame_props_dict = if force_idr {
                let k = CFString::new("ForceKeyFrame");
                let v = CFBoolean::true_value();
                Some(CFDictionary::from_CFType_pairs(&[(k.as_CFType(), v.as_CFType())]))
            } else {
                None
            };
            let frame_props_ref = frame_props_dict
                .as_ref()
                .map(|d| d.as_concrete_TypeRef() as CFTypeRef)
                .unwrap_or(std::ptr::null());

            let mut flags = 0u32;
            let est = VTCompressionSessionEncodeFrame(
                self.session,
                pb,
                pts,
                dur,
                frame_props_ref,
                std::ptr::null_mut(),
                &mut flags,
            );
            drop(frame_props_dict);
            CVPixelBufferRelease(pb);
            if est != 0 {
                return Err(format!("VTCompressionSessionEncodeFrame failed: {est}"));
            }
            VTCompressionSessionCompleteFrames(self.session, pts);

            if let Ok(mut g) = self.out_slot.lock() {
                if let Some((data, is_keyframe)) = g.take() {
                    self.consecutive_empty = 0;
                    return Ok(Some(EncodedPacket {
                        data,
                        is_keyframe,
                        width: self.width as u16,
                        height: self.height as u16,
                    }));
                }
            }
            self.consecutive_empty += 1;
            if self.consecutive_empty >= 5 {
                return Err("VideoToolbox produced no output for 5 consecutive frames".to_string());
            }
            Ok(None)
        }
    }
}
