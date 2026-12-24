#![cfg(target_os = "windows")]

use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use windows::Win32::Foundation::{BOOL, GlobalFree, HANDLE, HGLOBAL, HWND, POINT};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};

const CF_UNICODETEXT_FMT: u32 = 13;
const CF_HDROP_FMT: u32 = 15;

pub fn read_clipboard_files() -> Vec<String> {
    let mut out = Vec::new();
    unsafe {
        if OpenClipboard(HWND::default()).is_err() {
            return out;
        }
        if let Ok(h) = GetClipboardData(CF_HDROP_FMT) {
            if !h.0.is_null() {
                let hdrop = HDROP(h.0);
                let count = DragQueryFileW(hdrop, u32::MAX, None);
                for i in 0..count {
                    let len = DragQueryFileW(hdrop, i, None);
                    if len > 0 {
                        let mut buf = vec![0u16; len as usize + 1];
                        let copied = DragQueryFileW(hdrop, i, Some(&mut buf));
                        if copied > 0 {
                            let s = String::from_utf16_lossy(&buf[..copied as usize]);
                            if !s.is_empty() {
                                out.push(s);
                            }
                        }
                    }
                }
            }
        }
        let _ = CloseClipboard();
    }
    out
}

pub fn write_clipboard_files(paths: &[String]) -> bool {
    if paths.is_empty() {
        return false;
    }
    let mut wide_chars: Vec<u16> = Vec::new();
    for p in paths {
        let mut units: Vec<u16> = OsStr::new(p).encode_wide().collect();
        wide_chars.append(&mut units);
        wide_chars.push(0);
    }
    wide_chars.push(0); // double-null terminator

    let header_size = std::mem::size_of::<DROPFILES>();
    let total_bytes = header_size + wide_chars.len() * 2;

    unsafe {
        let Ok(hmem) = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes) else {
            return false;
        };
        let ptr = GlobalLock(hmem);
        if ptr.is_null() {
            return false;
        }
        let df = DROPFILES {
            pFiles: header_size as u32,
            pt: POINT { x: 0, y: 0 },
            fNC: BOOL(0),
            fWide: BOOL(1),
        };
        std::ptr::write(ptr as *mut DROPFILES, df);
        let dst = (ptr as *mut u8).add(header_size) as *mut u16;
        std::ptr::copy_nonoverlapping(wide_chars.as_ptr(), dst, wide_chars.len());
        let _ = GlobalUnlock(hmem);
        set_clipboard_global(CF_HDROP_FMT, HGLOBAL(hmem.0))
    }
}

pub fn write_clipboard_text(text: &str) -> bool {
    let mut wide: Vec<u16> = text.encode_utf16().collect();
    wide.push(0);
    let total_bytes = wide.len() * 2;
    unsafe {
        let Ok(hmem) = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_bytes) else {
            return false;
        };
        let ptr = GlobalLock(hmem);
        if ptr.is_null() {
            let _ = GlobalFree(HGLOBAL(hmem.0));
            return false;
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), ptr as *mut u16, wide.len());
        let _ = GlobalUnlock(hmem);
        set_clipboard_global(CF_UNICODETEXT_FMT, HGLOBAL(hmem.0))
    }
}

unsafe fn set_clipboard_global(format: u32, hmem: HGLOBAL) -> bool {
    // Retry OpenClipboard briefly in case another app temporarily holds clipboard lock
    let mut opened = false;
    for _ in 0..5 {
        if OpenClipboard(HWND::default()).is_ok() {
            opened = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(4));
    }
    if !opened {
        let _ = GlobalFree(hmem);
        return false;
    }
    let _ = EmptyClipboard();
    let res = SetClipboardData(format, HANDLE(hmem.0));
    let _ = CloseClipboard();
    if res.is_err() {
        let _ = GlobalFree(hmem);
        return false;
    }
    true
}
