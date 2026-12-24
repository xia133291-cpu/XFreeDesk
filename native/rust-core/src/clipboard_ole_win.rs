#![cfg(target_os = "windows")]

use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use windows::core::{implement, w, Error, HRESULT, PWSTR};
use windows::Win32::Foundation::{
    BOOL, DV_E_DVASPECT, DV_E_FORMATETC, DV_E_LINDEX, DV_E_TYMED, E_FAIL, E_INVALIDARG,
    E_NOTIMPL, E_POINTER, GlobalFree, HGLOBAL, HWND, LPARAM, S_FALSE, S_OK, WPARAM,
};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
use windows::Win32::System::Com::{
    IAdviseSink, IDataObject, IDataObject_Impl, IEnumFORMATETC, IEnumFORMATETC_Impl,
    IEnumSTATDATA, ISequentialStream_Impl, IStream, IStream_Impl, DVASPECT_CONTENT, FORMATETC,
    LOCKTYPE, STATFLAG, STATFLAG_NONAME, STATSTG, STGC, STGMEDIUM, STGMEDIUM_0, STGTY_STREAM,
    STREAM_SEEK, STREAM_SEEK_CUR, STREAM_SEEK_END, STREAM_SEEK_SET, TYMED_HGLOBAL, TYMED_ISTREAM,
    DATADIR_GET,
};
use windows::Win32::System::DataExchange::RegisterClipboardFormatW;
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT};
use windows::Win32::System::Ole::{OleFlushClipboard, OleInitialize, OleSetClipboard, OleUninitialize};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Shell::{
    FD_ATTRIBUTES, FD_FILESIZE, FD_PROGRESSUI, FILEDESCRIPTORW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, GetMessageW, PostThreadMessageW, TranslateMessage, MSG, WM_APP,
};

const WM_APP_SET_VIRTUAL_FILES: u32 = WM_APP + 101;
const WM_APP_CLEAR_VIRTUAL_FILES: u32 = WM_APP + 102;
const DROPEFFECT_COPY: u32 = 1;

#[derive(Clone, Debug)]
pub struct VirtualFileInfo {
    pub name: String,
    pub size: u64,
}

pub type ReadChunkFn = Arc<dyn Fn(usize, u64, usize) -> Option<Vec<u8>> + Send + Sync>;

struct PendingOffer {
    files: Vec<VirtualFileInfo>,
    reader: ReadChunkFn,
}

static OLE_THREAD_ID: OnceLock<u32> = OnceLock::new();
static PENDING_OFFER: Mutex<Option<PendingOffer>> = Mutex::new(None);

fn fmt_file_descriptor_w() -> u16 {
    static FMT: OnceLock<u16> = OnceLock::new();
    *FMT.get_or_init(|| unsafe { RegisterClipboardFormatW(w!("FileGroupDescriptorW")) as u16 })
}

fn fmt_file_contents() -> u16 {
    static FMT: OnceLock<u16> = OnceLock::new();
    *FMT.get_or_init(|| unsafe { RegisterClipboardFormatW(w!("FileContents")) as u16 })
}

fn fmt_preferred_drop_effect() -> u16 {
    static FMT: OnceLock<u16> = OnceLock::new();
    *FMT.get_or_init(|| unsafe { RegisterClipboardFormatW(w!("Preferred DropEffect")) as u16 })
}

pub fn init_ole_clipboard_thread() {
    OLE_THREAD_ID.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<u32>();
        std::thread::Builder::new()
            .name("xfreedesk-ole-clip".to_string())
            .spawn(move || unsafe {
                let _ = OleInitialize(None);
                let tid = GetCurrentThreadId();
                let _ = tx.send(tid);
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                    if msg.message == WM_APP_SET_VIRTUAL_FILES {
                        let offer_opt = PENDING_OFFER.lock().ok().and_then(|mut g| g.take());
                        if let Some(offer) = offer_opt {
                            let obj: IDataObject = VirtualFilesDataObject {
                                files: offer.files,
                                reader: offer.reader,
                            }
                            .into();
                            let _ = OleSetClipboard(&obj);
                        }
                    } else if msg.message == WM_APP_CLEAR_VIRTUAL_FILES {
                        let _ = OleFlushClipboard();
                    } else {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
                OleUninitialize();
            })
            .expect("spawn ole clipboard thread");
        rx.recv().unwrap_or(0)
    });
}

pub fn set_virtual_clipboard_files(files: Vec<VirtualFileInfo>, reader: ReadChunkFn) {
    if files.is_empty() {
        return;
    }
    init_ole_clipboard_thread();
    if let Ok(mut g) = PENDING_OFFER.lock() {
        *g = Some(PendingOffer { files, reader });
    }
    if let Some(&tid) = OLE_THREAD_ID.get() {
        if tid != 0 {
            unsafe {
                let _ = PostThreadMessageW(tid, WM_APP_SET_VIRTUAL_FILES, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[implement(IEnumFORMATETC)]
struct FormatEtcEnum {
    formats: Vec<FORMATETC>,
    index: AtomicU64,
}

impl IEnumFORMATETC_Impl for FormatEtcEnum_Impl {
    fn Next(&self, celt: u32, rgelt: *mut FORMATETC, pceltfetched: *mut u32) -> HRESULT {
        if rgelt.is_null() {
            return E_POINTER;
        }
        let mut copied = 0u32;
        let mut idx = self.index.load(Ordering::Relaxed) as usize;
        while copied < celt && idx < self.formats.len() {
            unsafe {
                *rgelt.add(copied as usize) = self.formats[idx];
            }
            copied += 1;
            idx += 1;
        }
        self.index.store(idx as u64, Ordering::Relaxed);
        if !pceltfetched.is_null() {
            unsafe { *pceltfetched = copied };
        }
        if copied == celt { S_OK } else { S_FALSE }
    }

    fn Skip(&self, celt: u32) -> windows::core::Result<()> {
        let cur = self.index.load(Ordering::Relaxed) as usize;
        let next = (cur + celt as usize).min(self.formats.len());
        self.index.store(next as u64, Ordering::Relaxed);
        if next - cur == celt as usize { Ok(()) } else { Err(Error::from(S_FALSE)) }
    }

    fn Reset(&self) -> windows::core::Result<()> {
        self.index.store(0, Ordering::Relaxed);
        Ok(())
    }

    fn Clone(&self) -> windows::core::Result<IEnumFORMATETC> {
        Ok(FormatEtcEnum {
            formats: self.formats.clone(),
            index: AtomicU64::new(self.index.load(Ordering::Relaxed)),
        }
        .into())
    }
}

#[implement(IStream)]
struct VirtualFileStream {
    file_index: usize,
    name: String,
    size: u64,
    pos: Mutex<u64>,
    reader: ReadChunkFn,
}

impl ISequentialStream_Impl for VirtualFileStream_Impl {
    fn Read(&self, pv: *mut c_void, cb: u32, pcbread: *mut u32) -> HRESULT {
        if pv.is_null() && cb > 0 {
            return E_POINTER;
        }
        let mut total_read = 0u32;
        let mut cur = match self.pos.lock() {
            Ok(g) => *g,
            Err(_) => return E_FAIL,
        };

        while total_read < cb && cur < self.size {
            let remaining_req = (cb - total_read) as usize;
            let remaining_file = (self.size - cur) as usize;
            let want = remaining_req.min(remaining_file).min(65536);
            let Some(chunk) = (self.reader)(self.file_index, cur, want) else {
                if !pcbread.is_null() {
                    unsafe { *pcbread = total_read };
                }
                return if total_read > 0 { S_OK } else { E_FAIL };
            };
            if chunk.is_empty() {
                break;
            }
            let take = chunk.len().min(want);
            unsafe {
                std::ptr::copy_nonoverlapping(chunk.as_ptr(), (pv as *mut u8).add(total_read as usize), take);
            }
            total_read += take as u32;
            cur += take as u64;
        }

        if let Ok(mut g) = self.pos.lock() {
            *g = cur;
        }
        if !pcbread.is_null() {
            unsafe { *pcbread = total_read };
        }
        S_OK
    }

    fn Write(&self, _pv: *const c_void, _cb: u32, _pcbwritten: *mut u32) -> HRESULT {
        E_NOTIMPL
    }
}

impl IStream_Impl for VirtualFileStream_Impl {
    fn Seek(&self, dlibmove: i64, dworigin: STREAM_SEEK, plibnewposition: *mut u64) -> windows::core::Result<()> {
        let mut pos = self.pos.lock().map_err(|_| Error::from(E_FAIL))?;
        let base: i128 = match dworigin {
            STREAM_SEEK_SET => 0,
            STREAM_SEEK_CUR => *pos as i128,
            STREAM_SEEK_END => self.size as i128,
            _ => return Err(Error::from(E_INVALIDARG)),
        };
        let next = base + dlibmove as i128;
        if next < 0 {
            return Err(Error::from(E_INVALIDARG));
        }
        *pos = next as u64;
        if !plibnewposition.is_null() {
            unsafe { *plibnewposition = *pos };
        }
        Ok(())
    }

    fn SetSize(&self, _libnewsize: u64) -> windows::core::Result<()> {
        Err(Error::from(E_NOTIMPL))
    }

    fn CopyTo(
        &self,
        pstm: Option<&IStream>,
        cb: u64,
        pcbread: *mut u64,
        pcbwritten: *mut u64,
    ) -> windows::core::Result<()> {
        let Some(dst) = pstm else {
            return Err(Error::from(E_POINTER));
        };
        let mut buf = vec![0u8; 65536];
        let mut total_r = 0u64;
        let mut total_w = 0u64;
        while total_r < cb {
            let ask = ((cb - total_r) as usize).min(buf.len()) as u32;
            let mut got = 0u32;
            let hr = self.Read(buf.as_mut_ptr() as *mut c_void, ask, &mut got);
            if hr.is_err() {
                return Err(Error::from(hr));
            }
            if got == 0 {
                break;
            }
            total_r += got as u64;
            let mut written = 0u32;
            unsafe {
                let whr = dst.Write(buf.as_ptr() as *const c_void, got, Some(&mut written));
                if whr.is_err() {
                    return Err(Error::from(whr));
                }
            }
            total_w += written as u64;
        }
        if !pcbread.is_null() {
            unsafe { *pcbread = total_r };
        }
        if !pcbwritten.is_null() {
            unsafe { *pcbwritten = total_w };
        }
        Ok(())
    }

    fn Commit(&self, _grfcommitflags: &STGC) -> windows::core::Result<()> {
        Ok(())
    }

    fn Revert(&self) -> windows::core::Result<()> {
        Ok(())
    }

    fn LockRegion(&self, _liboffset: u64, _cb: u64, _dwlocktype: &LOCKTYPE) -> windows::core::Result<()> {
        Err(Error::from(E_NOTIMPL))
    }

    fn UnlockRegion(&self, _liboffset: u64, _cb: u64, _dwlocktype: u32) -> windows::core::Result<()> {
        Err(Error::from(E_NOTIMPL))
    }

    fn Stat(&self, pstatstg: *mut STATSTG, grfstatflag: &STATFLAG) -> windows::core::Result<()> {
        if pstatstg.is_null() {
            return Err(Error::from(E_POINTER));
        }
        unsafe {
            *pstatstg = STATSTG::default();
            (*pstatstg).r#type = STGTY_STREAM.0 as u32;
            (*pstatstg).cbSize = self.size;
            if *grfstatflag != STATFLAG_NONAME {
                // Keep pwcsName null if caller didn't pass STATFLAG_NONAME or allocate via CoTaskMemAlloc
                (*pstatstg).pwcsName = PWSTR::null();
            }
        }
        Ok(())
    }

    fn Clone(&self) -> windows::core::Result<IStream> {
        let cur = self.pos.lock().map(|g| *g).unwrap_or(0);
        Ok(VirtualFileStream {
            file_index: self.file_index,
            name: self.name.clone(),
            size: self.size,
            pos: Mutex::new(cur),
            reader: self.reader.clone(),
        }
        .into())
    }
}

#[implement(IDataObject)]
struct VirtualFilesDataObject {
    files: Vec<VirtualFileInfo>,
    reader: ReadChunkFn,
}

impl VirtualFilesDataObject {
    fn build_fgd_hglobal(&self) -> windows::core::Result<HGLOBAL> {
        let count = self.files.len();
        let header_size = std::mem::size_of::<u32>();
        let desc_size = std::mem::size_of::<FILEDESCRIPTORW>();
        let total = header_size + count * desc_size;
        unsafe {
            let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total)?;
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                let _ = GlobalFree(HGLOBAL(hmem.0));
                return Err(Error::from(E_FAIL));
            }
            *(ptr as *mut u32) = count as u32;
            let descs = (ptr as *mut u8).add(header_size) as *mut FILEDESCRIPTORW;
            for (i, f) in self.files.iter().enumerate() {
                let mut fd = FILEDESCRIPTORW::default();
                fd.dwFlags = (FD_ATTRIBUTES.0 | FD_FILESIZE.0 | FD_PROGRESSUI.0) as u32;
                fd.dwFileAttributes = FILE_ATTRIBUTE_NORMAL.0;
                fd.nFileSizeHigh = (f.size >> 32) as u32;
                fd.nFileSizeLow = (f.size & 0xFFFF_FFFF) as u32;
                let wide: Vec<u16> = f.name.encode_utf16().take(259).collect();
                for (j, ch) in wide.iter().enumerate() {
                    fd.cFileName[j] = *ch;
                }
                std::ptr::write_unaligned(descs.add(i), fd);
            }
            let _ = GlobalUnlock(hmem);
            Ok(HGLOBAL(hmem.0))
        }
    }

    fn build_dropeffect_hglobal(&self) -> windows::core::Result<HGLOBAL> {
        unsafe {
            let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, 4)?;
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                let _ = GlobalFree(HGLOBAL(hmem.0));
                return Err(Error::from(E_FAIL));
            }
            *(ptr as *mut u32) = DROPEFFECT_COPY;
            let _ = GlobalUnlock(hmem);
            Ok(HGLOBAL(hmem.0))
        }
    }
}

impl IDataObject_Impl for VirtualFilesDataObject_Impl {
    fn GetData(&self, pformatetcin: *const FORMATETC) -> windows::core::Result<STGMEDIUM> {
        if pformatetcin.is_null() {
            return Err(Error::from(E_INVALIDARG));
        }
        let f = unsafe { &*pformatetcin };
        if f.dwAspect != DVASPECT_CONTENT.0 {
            return Err(Error::from(DV_E_DVASPECT));
        }
        if f.cfFormat == fmt_file_descriptor_w() {
            if (f.tymed & (TYMED_HGLOBAL.0 as u32)) == 0 {
                return Err(Error::from(DV_E_TYMED));
            }
            let hglobal = self.build_fgd_hglobal()?;
            return Ok(STGMEDIUM {
                tymed: TYMED_HGLOBAL.0 as u32,
                u: STGMEDIUM_0 { hGlobal: hglobal },
                pUnkForRelease: ManuallyDrop::new(None),
            });
        }
        if f.cfFormat == fmt_preferred_drop_effect() {
            if (f.tymed & (TYMED_HGLOBAL.0 as u32)) == 0 {
                return Err(Error::from(DV_E_TYMED));
            }
            let hglobal = self.build_dropeffect_hglobal()?;
            return Ok(STGMEDIUM {
                tymed: TYMED_HGLOBAL.0 as u32,
                u: STGMEDIUM_0 { hGlobal: hglobal },
                pUnkForRelease: ManuallyDrop::new(None),
            });
        }
        if f.cfFormat == fmt_file_contents() {
            if (f.tymed & (TYMED_ISTREAM.0 as u32)) == 0 {
                return Err(Error::from(DV_E_TYMED));
            }
            let idx = if f.lindex < 0 { 0usize } else { f.lindex as usize };
            if idx >= self.files.len() {
                return Err(Error::from(DV_E_LINDEX));
            }
            let info = &self.files[idx];
            let stream: IStream = VirtualFileStream {
                file_index: idx,
                name: info.name.clone(),
                size: info.size,
                pos: Mutex::new(0),
                reader: self.reader.clone(),
            }
            .into();
            return Ok(STGMEDIUM {
                tymed: TYMED_ISTREAM.0 as u32,
                u: STGMEDIUM_0 {
                    pstm: ManuallyDrop::new(Some(stream)),
                },
                pUnkForRelease: ManuallyDrop::new(None),
            });
        }
        Err(Error::from(DV_E_FORMATETC))
    }

    fn GetDataHere(&self, _pformatetc: *const FORMATETC, _pmedium: *mut STGMEDIUM) -> windows::core::Result<()> {
        Err(Error::from(E_NOTIMPL))
    }

    fn QueryGetData(&self, pformatetc: *const FORMATETC) -> HRESULT {
        if pformatetc.is_null() {
            return E_INVALIDARG;
        }
        let f = unsafe { &*pformatetc };
        if f.dwAspect != DVASPECT_CONTENT.0 {
            return DV_E_DVASPECT;
        }
        if f.cfFormat == fmt_file_descriptor_w() || f.cfFormat == fmt_preferred_drop_effect() {
            return if (f.tymed & (TYMED_HGLOBAL.0 as u32)) != 0 { S_OK } else { DV_E_TYMED };
        }
        if f.cfFormat == fmt_file_contents() {
            if f.lindex != -1 && (f.lindex < 0 || (f.lindex as usize) >= self.files.len()) {
                return DV_E_LINDEX;
            }
            return if (f.tymed & (TYMED_ISTREAM.0 as u32)) != 0 { S_OK } else { DV_E_TYMED };
        }
        DV_E_FORMATETC
    }

    fn GetCanonicalFormatEtc(
        &self,
        _pformatectin: *const FORMATETC,
        pformatetcout: *mut FORMATETC,
    ) -> HRESULT {
        if !pformatetcout.is_null() {
            unsafe { (*pformatetcout).ptd = std::ptr::null_mut() };
        }
        E_NOTIMPL
    }

    fn SetData(
        &self,
        _pformatetc: *const FORMATETC,
        _pmedium: *const STGMEDIUM,
        _frelease: BOOL,
    ) -> windows::core::Result<()> {
        Err(Error::from(E_NOTIMPL))
    }

    fn EnumFormatEtc(&self, dwdirection: u32) -> windows::core::Result<IEnumFORMATETC> {
        if dwdirection != DATADIR_GET.0 as u32 {
            return Err(Error::from(E_NOTIMPL));
        }
        let formats = vec![
            FORMATETC {
                cfFormat: fmt_file_descriptor_w(),
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            },
            FORMATETC {
                cfFormat: fmt_file_contents(),
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_ISTREAM.0 as u32,
            },
            FORMATETC {
                cfFormat: fmt_preferred_drop_effect(),
                ptd: std::ptr::null_mut(),
                dwAspect: DVASPECT_CONTENT.0,
                lindex: -1,
                tymed: TYMED_HGLOBAL.0 as u32,
            },
        ];
        Ok(FormatEtcEnum {
            formats,
            index: AtomicU64::new(0),
        }
        .into())
    }

    fn DAdvise(
        &self,
        _pformatetc: *const FORMATETC,
        _advf: u32,
        _padvsink: Option<&IAdviseSink>,
    ) -> windows::core::Result<u32> {
        Err(Error::from(E_NOTIMPL))
    }

    fn DUnadvise(&self, _dwconnection: u32) -> windows::core::Result<()> {
        Err(Error::from(E_NOTIMPL))
    }

    fn EnumDAdvise(&self) -> windows::core::Result<IEnumSTATDATA> {
        Err(Error::from(E_NOTIMPL))
    }
}
