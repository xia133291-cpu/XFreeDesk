mod encoder;
mod input;
mod protocol;
mod qoi;
mod transport;

#[cfg(target_os = "windows")]
mod capture_win;
#[cfg(target_os = "windows")]
mod clipboard_ole_win;
#[cfg(target_os = "windows")]
mod clipboard_win;
#[cfg(target_os = "windows")]
mod hw_encoder_win;
#[cfg(target_os = "macos")]
mod capture_mac;
#[cfg(target_os = "macos")]
mod hw_encoder_mac;

#[cfg(target_os = "windows")]
use capture_win::{query_cursor_css, DxgiCapturer as PlatformCapturer};
#[cfg(target_os = "macos")]
use capture_mac::{query_cursor_css, MacCapturer as PlatformCapturer};

use encoder::{H264Encoder, I420Frame};
use futures_util::{SinkExt, StreamExt};
use input::NativeInputCmd;
use protocol::{InnerMsgType, FEC_GROUP_SIZE, MAX_CHUNK_PAYLOAD};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_tungstenite::{accept_async, tungstenite::Message};
use transport::Transport;

#[derive(Deserialize)]
#[serde(tag = "type")]
enum StdinCmd {
    #[serde(rename = "peer-endpoints")]
    PeerEndpoints { endpoints: Vec<String> },
    #[serde(rename = "display-rects")]
    DisplayRects { rects: Vec<[i32; 4]> },
    #[serde(rename = "switch-display")]
    SwitchDisplay { #[serde(rename = "displayIndex")] display_index: usize },
    #[serde(rename = "keyframe")]
    Keyframe,
    #[serde(rename = "bitrate")]
    Bitrate { kbps: u32 },
    #[serde(rename = "quit")]
    Quit,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct ClipboardOfferMeta {
    name: String,
    size: u64,
    #[serde(default)]
    path: String,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum ViewerLocalMsg {
    #[serde(rename = "mouse-move")]
    MouseMove { #[serde(default)] display_idx: u8, #[serde(rename = "xNorm")] x_norm: f32, #[serde(rename = "yNorm")] y_norm: f32 },
    #[serde(rename = "mouse-down")]
    MouseDown { #[serde(default)] display_idx: u8, button: String, #[serde(rename = "xNorm")] x_norm: f32, #[serde(rename = "yNorm")] y_norm: f32 },
    #[serde(rename = "mouse-up")]
    MouseUp { #[serde(default)] display_idx: u8, button: String, #[serde(rename = "xNorm")] x_norm: f32, #[serde(rename = "yNorm")] y_norm: f32 },
    #[serde(rename = "mouse-wheel")]
    MouseWheel { #[serde(rename = "deltaY")] delta_y: f32 },
    #[serde(rename = "key-down")]
    KeyDown { code: String },
    #[serde(rename = "key-up")]
    KeyUp { code: String },
    #[serde(rename = "shortcut")]
    Shortcut { name: String },
    #[serde(rename = "switch-display")]
    SwitchDisplay { #[serde(rename = "displayIndex")] display_index: u8 },
    #[serde(rename = "subscribe-display")]
    SubscribeDisplay { #[serde(rename = "displayIndex")] display_index: u8 },
    #[serde(rename = "clipboard-sync")]
    ClipboardSync { text: String },
    #[serde(rename = "clipboard-file-offer")]
    ClipboardFileOffer { files: Vec<ClipboardOfferMeta> },
    #[serde(rename = "bitrate")]
    Bitrate {
        kbps: u32,
        #[serde(default)]
        fps: Option<u8>,
        #[serde(default, rename = "scalePct")]
        scale_pct: Option<u8>,
    },
    #[serde(rename = "keyframe")]
    Keyframe,
}

struct ClipPullSlotInner {
    total_chunks: Option<u16>,
    chunks: BTreeMap<u16, Vec<u8>>,
}

impl ClipPullSlotInner {
    fn is_complete(&self) -> bool {
        match self.total_chunks {
            Some(0) => true,
            Some(t) => self.chunks.len() >= t as usize,
            None => false,
        }
    }
}

struct ClipPullSlot {
    inner: Mutex<ClipPullSlotInner>,
    cv: Condvar,
}

struct FecGroup {
    group_count: u16,
    xor_payload: Vec<u8>,
}

struct FrameAssembler {
    frame_id: u32,
    total_chunks: u16,
    is_keyframe: bool,
    width: u16,
    height: u16,
    chunks: BTreeMap<u16, Vec<u8>>,
    fec_groups: BTreeMap<u16, FecGroup>,
    started_at: Instant,
    last_chunk_at: Instant,
    last_nack_at: Instant,
}

struct ViewerReorderState {
    frames: BTreeMap<u32, FrameAssembler>,
    last_done: u32,
    await_kf: bool,
    kf_retry_count: u32,
    last_kf_req: Instant,
}

struct LatestFrameSlot {
    inner: Mutex<(Option<I420Frame>, Vec<I420Frame>)>,
    cv: Condvar,
}

impl LatestFrameSlot {
    fn new() -> Self {
        Self {
            inner: Mutex::new((None, vec![I420Frame::new(1920, 1080), I420Frame::new(1920, 1080)])),
            cv: Condvar::new(),
        }
    }

    fn take_spare(&self) -> I420Frame {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(f) = g.1.pop() {
                return f;
            }
        }
        I420Frame::new(1920, 1080)
    }

    fn publish(&self, frame: I420Frame) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(old) = g.0.replace(frame) {
                if g.1.len() < 3 {
                    g.1.push(old);
                }
            }
            self.cv.notify_one();
        }
    }

    fn recycle(&self, frame: I420Frame) {
        if let Ok(mut g) = self.inner.lock() {
            if g.1.len() < 3 {
                g.1.push(frame);
            }
        }
    }

    fn wait_take(&self, shutdown: &AtomicBool) -> Option<I420Frame> {
        let Ok(mut g) = self.inner.lock() else { return None };
        while g.0.is_none() && !shutdown.load(Ordering::Relaxed) {
            let (guard, _) = self.cv.wait_timeout(g, Duration::from_millis(16)).ok()?;
            g = guard;
        }
        if shutdown.load(Ordering::Relaxed) {
            return None;
        }
        g.0.take()
    }
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(target_os = "windows")]
    if let Some(pos) = args.iter().position(|a| a == "--test-ole-clipboard") {
        let src = args.get(pos + 1).cloned().unwrap_or_default();
        let meta = std::fs::metadata(&src).expect("src file");
        let name = std::path::Path::new(&src)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "test.bin".to_string());
        let src_arc = std::sync::Arc::new(src);
        let reader: clipboard_ole_win::ReadChunkFn = std::sync::Arc::new(move |_idx, offset, want| {
            use std::io::{Read, Seek, SeekFrom};
            let mut f = std::fs::File::open(src_arc.as_str()).ok()?;
            f.seek(SeekFrom::Start(offset)).ok()?;
            let mut buf = vec![0u8; want];
            let n = f.read(&mut buf).ok()?;
            buf.truncate(n);
            Some(buf)
        });
        clipboard_ole_win::set_virtual_clipboard_files(
            vec![clipboard_ole_win::VirtualFileInfo { name, size: meta.len() }],
            reader,
        );
        println!("OLE_CLIPBOARD_READY");
        std::thread::sleep(std::time::Duration::from_secs(6));
        return;
    }
    #[cfg(target_os = "windows")]
    if args.iter().any(|a| a == "--read-clipboard-files") {
        let paths = clipboard_win::read_clipboard_files();
        println!("{}", serde_json::to_string(&paths).unwrap_or_else(|_| "[]".to_string()));
        return;
    }
    #[cfg(target_os = "windows")]
    if let Some(pos) = args.iter().position(|a| a == "--write-clipboard-files") {
        let paths: Vec<String> = args[pos + 1..].to_vec();
        let ok = clipboard_win::write_clipboard_files(&paths);
        if ok {
            println!("CLIPBOARD_WRITE_OK");
            return;
        }
        std::process::exit(1);
    }
    if args.iter().any(|a| a == "--self-test") {
        let mut cap = PlatformCapturer::new(0).expect("capturer");
        let mut enc = H264Encoder::new(14000, 60.0).expect("encoder");
        let mut yuv = I420Frame::new(1920, 1080);
        let mut cap_ms_sum = 0.0f64;
        let mut enc_ms_sum = 0.0f64;
        let mut bytes_sum = 0usize;
        let mut encoded_cnt = 0usize;
        for f in 0..10 {
            let t0 = Instant::now();
            let out = cap.capture_into(&mut yuv, 50).expect("capture");
            let t_cap = t0.elapsed().as_secs_f64() * 1000.0;
            if out.changed || f == 0 {
                if f == 0 {
                    enc.force_keyframe();
                }
                let t1 = Instant::now();
                if let Some(pkt) = enc.encode(&yuv).expect("encode") {
                    let t_enc = t1.elapsed().as_secs_f64() * 1000.0;
                    cap_ms_sum += t_cap;
                    enc_ms_sum += t_enc;
                    bytes_sum += pkt.data.len();
                    encoded_cnt += 1;
                }
            }
            std::thread::sleep(Duration::from_millis(16));
        }
        println!(
            "SELF_TEST_OK: frames={encoded_cnt} res={}x{} avg_cap_ms={:.2} avg_enc_ms={:.2} avg_bytes={}",
            yuv.width,
            yuv.height,
            cap_ms_sum / encoded_cnt.max(1) as f64,
            enc_ms_sum / encoded_cnt.max(1) as f64,
            bytes_sum / encoded_cnt.max(1)
        );
        return;
    }

    let mut mode = "host".to_string();
    let mut session_id = "default-session".to_string();
    let mut secret = "xfreedesk-secret".to_string();
    let mut relay_ws = "ws://121.41.198.211:9420/relay".to_string();
    let mut udp_relay: Option<SocketAddr> = "121.41.198.211:9421".parse().ok();
    let mut stun_addr: Option<SocketAddr> = "121.41.198.211:3478".parse().ok();
    let mut display_index: usize = 0;
    let mut max_fps: u32 = 60;
    let mut bitrate_kbps: u32 = 14000;
    let mut local_ws_port: u16 = 0;

    let mut i = 1;
    while i + 1 < args.len() {
        match args[i].as_str() {
            "--mode" => mode = args[i + 1].clone(),
            "--session" => session_id = args[i + 1].clone(),
            "--secret" => secret = args[i + 1].clone(),
            "--relay-ws" => relay_ws = args[i + 1].clone(),
            "--udp-relay" => udp_relay = args[i + 1].parse().ok(),
            "--stun" => stun_addr = args[i + 1].parse().ok(),
            "--display" => display_index = args[i + 1].parse().unwrap_or(0),
            "--fps" => max_fps = args[i + 1].parse().unwrap_or(60).clamp(15, 144),
            "--bitrate" => bitrate_kbps = args[i + 1].parse().unwrap_or(50000).clamp(1000, 100000),
            "--local-ws" => local_ws_port = args[i + 1].parse().unwrap_or(0),
            _ => {}
        }
        i += 2;
    }

    let is_host = mode != "viewer";
    let shutdown = Arc::new(AtomicBool::new(false));

    let ws_listener = TcpListener::bind(("127.0.0.1", local_ws_port))
        .await
        .expect("bind local ws");
    let bound_port = ws_listener.local_addr().unwrap().port();
    println!("READY:{bound_port}");

    let (viewer_out_tx, _viewer_out_rx) = mpsc::channel::<Message>(256);
    let viewer_out_tx = Arc::new(viewer_out_tx);
    let ws_clients: Arc<Mutex<Vec<(u64, Arc<std::sync::atomic::AtomicU8>, mpsc::Sender<Message>)>>> =
        Arc::new(Mutex::new(Vec::new()));
    let next_ws_client_id = Arc::new(std::sync::atomic::AtomicU64::new(1));
    let viewer_in_tx_holder: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>> = Arc::new(Mutex::new(None));

    // Shared host state
    let force_idr = Arc::new(AtomicBool::new(true));
    let force_idr_reliable = Arc::new(AtomicBool::new(false));
    let target_display = Arc::new(AtomicUsize::new(display_index));
    let display_changed = Arc::new(AtomicBool::new(false));
    let target_bitrate = Arc::new(AtomicU32::new(bitrate_kbps));
    let target_fps = Arc::new(AtomicU32::new(max_fps));
    let target_scale = Arc::new(AtomicU32::new(100));
    let bitrate_changed = Arc::new(AtomicBool::new(false));
    let current_rtt_ms = Arc::new(AtomicU32::new(0));
    let host_cap_ms = Arc::new(AtomicU32::new(0));
    let host_proc_ms = Arc::new(AtomicU32::new(0));
    let peer_proc_ms = Arc::new(AtomicU32::new(0));
    let peer_cap_mode = Arc::new(AtomicU32::new(if cfg!(target_os = "windows") { 1 } else { 2 }));
    let peer_reported_ip: Arc<Mutex<String>> = Arc::new(Mutex::new(String::new()));
    let rx_chunks_sec = Arc::new(AtomicU32::new(0));
    let nack_sent_sec = Arc::new(AtomicU32::new(0));
    let clip_pull_slots: Arc<Mutex<HashMap<u32, Arc<ClipPullSlot>>>> = Arc::new(Mutex::new(HashMap::new()));
    let next_clip_pull_id = Arc::new(AtomicU32::new(1));
    let viewer_offered_paths: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
    let rt_handle = tokio::runtime::Handle::current();

    // Dedicated OS input thread with MouseMove coalescing so SendInput/CGEvent never stalls UDP recv
    let host_input_tx: Option<std::sync::mpsc::SyncSender<NativeInputCmd>> = if is_host {
        let (tx, rx) = std::sync::mpsc::sync_channel::<NativeInputCmd>(512);
        std::thread::spawn(move || {
            let mut pending: Option<NativeInputCmd> = None;
            loop {
                let first = match pending.take() {
                    Some(cmd) => cmd,
                    None => match rx.recv() {
                        Ok(cmd) => cmd,
                        Err(_) => break,
                    },
                };
                if matches!(first, NativeInputCmd::MouseMove { .. }) {
                    let mut latest_move = first;
                    while let Ok(next) = rx.try_recv() {
                        if matches!(next, NativeInputCmd::MouseMove { .. }) {
                            latest_move = next;
                        } else {
                            pending = Some(next);
                            break;
                        }
                    }
                    input::execute(latest_move);
                } else if let NativeInputCmd::MouseWheel { delta_y } = first {
                    let mut total_dy = delta_y as i32;
                    while let Ok(next) = rx.try_recv() {
                        if let NativeInputCmd::MouseWheel { delta_y: ndy } = next {
                            total_dy += ndy as i32;
                        } else {
                            pending = Some(next);
                            break;
                        }
                    }
                    let clamped = total_dy.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                    if clamped != 0 {
                        input::execute(NativeInputCmd::MouseWheel { delta_y: clamped });
                    }
                } else {
                    input::execute(first);
                }
            }
        });
        Some(tx)
    } else {
        None
    };

    // Recent frame packets cache on host for instant NACK retransmit (data chunks indexed by chunk_idx)
    let frame_cache: Arc<Mutex<VecDeque<(u32, Vec<Vec<u8>>)>>> = Arc::new(Mutex::new(VecDeque::with_capacity(48)));

    // Viewer strict ordered reassembly & FEC state
    let reorder_state = Arc::new(Mutex::new(ViewerReorderState {
        frames: BTreeMap::new(),
        last_done: 0,
        await_kf: true,
        kf_retry_count: 0,
        last_kf_req: Instant::now() - Duration::from_secs(1),
    }));
    let extra_reorder_states: Arc<Mutex<HashMap<u8, ViewerReorderState>>> = Arc::new(Mutex::new(HashMap::new()));
    let lossless_rx_state: Arc<Mutex<(u32, u16, u16, u16, BTreeMap<u16, Vec<u8>>)>> =
        Arc::new(Mutex::new((0, 0, 0, 0, BTreeMap::new())));
    let extra_host_streams: Arc<Mutex<HashMap<u8, (Arc<AtomicBool>, Arc<AtomicBool>)>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let (frame_tx, mut frame_rx) = mpsc::channel::<(bool, Vec<Vec<u8>>)>(4);

    if is_host {
        input::init_input();
        #[cfg(target_os = "windows")]
        clipboard_ole_win::init_ole_clipboard_thread();
    }

    let transport_slot: Arc<Mutex<Option<Arc<Transport>>>> = Arc::new(Mutex::new(None));

    let t_slot_rx = transport_slot.clone();
    let clip_slots_rx = clip_pull_slots.clone();
    let next_pull_rx = next_clip_pull_id.clone();
    let t_slot_clip = transport_slot.clone();
    let rt_clip = rt_handle.clone();
    let offered_paths_rx = viewer_offered_paths.clone();
    let t_slot_viewer_clip = transport_slot.clone();
    let rt_viewer_clip = rt_handle.clone();
    let force_idr_rx = force_idr.clone();
    let force_idr_rel_rx = force_idr_reliable.clone();
    let target_disp_rx = target_display.clone();
    let disp_chg_rx = display_changed.clone();
    let target_br_rx = target_bitrate.clone();
    let target_fps_rx = target_fps.clone();
    let target_scale_rx = target_scale.clone();
    let br_chg_rx = bitrate_changed.clone();
    let cache_rx = frame_cache.clone();
    let viewer_out_rx_cb = viewer_out_tx.clone();
    let ws_clients_cb = ws_clients.clone();
    let reorder_rx = reorder_state.clone();
    let extra_reorder_rx = extra_reorder_states.clone();
    let lossless_rx = lossless_rx_state.clone();
    let extra_host_rx = extra_host_streams.clone();
    let frame_tx_extra_rx = frame_tx.clone();
    let frame_tx_cap = frame_tx.clone();
    let shut_extra_rx = shutdown.clone();
    let br_extra_rx = target_bitrate.clone();
    let fps_extra_rx = target_fps.clone();
    let scale_extra_rx = target_scale.clone();
    let rtt_rx = current_rtt_ms.clone();
    let host_proc_pong = host_proc_ms.clone();
    let peer_proc_rx = peer_proc_ms.clone();
    let peer_cap_rx = peer_cap_mode.clone();
    let peer_ip_rx = peer_reported_ip.clone();
    let rx_chunks_cb = rx_chunks_sec.clone();

    let transport = Transport::start(
        &session_id,
        &secret,
        is_host,
        &relay_ws,
        udp_relay,
        stun_addr,
        move |plain| {
            if plain.is_empty() {
                return;
            }
            let mtype = plain[0];
            let body = &plain[1..];

            if is_host {
                match mtype {
                    x if x == InnerMsgType::MouseMove as u8 && body.len() >= 9 => {
                        let d_idx = body[0];
                        let x_norm = f32::from_le_bytes([body[1], body[2], body[3], body[4]]);
                        let y_norm = f32::from_le_bytes([body[5], body[6], body[7], body[8]]);
                        if std::env::var_os("XFREE_DEBUG").is_some() {
                            eprintln!("[host] MouseMove d={} x={:.3} y={:.3}", d_idx, x_norm, y_norm);
                        }
                        if let Some(tx) = &host_input_tx {
                            let _ = tx.try_send(NativeInputCmd::MouseMove { display_idx: d_idx, x_norm, y_norm });
                        }
                    }
                    x if x == InnerMsgType::MouseBtn as u8 && body.len() >= 11 => {
                        let d_idx = body[0];
                        let button = body[1];
                        let down = body[2] != 0;
                        let x_norm = f32::from_le_bytes([body[3], body[4], body[5], body[6]]);
                        let y_norm = f32::from_le_bytes([body[7], body[8], body[9], body[10]]);
                        if let Some(tx) = &host_input_tx {
                            let _ = tx.try_send(NativeInputCmd::MouseBtn { display_idx: d_idx, button, down, x_norm, y_norm });
                        }
                    }
                    x if x == InnerMsgType::MouseWheel as u8 && body.len() >= 2 => {
                        let dy = i16::from_le_bytes([body[0], body[1]]);
                        if let Some(tx) = &host_input_tx {
                            let _ = tx.try_send(NativeInputCmd::MouseWheel { delta_y: dy });
                        }
                    }
                    x if x == InnerMsgType::KeyEvent as u8 && body.len() >= 2 => {
                        let down = body[0] != 0;
                        let len = body[1] as usize;
                        if body.len() >= 2 + len {
                            if let Ok(code) = std::str::from_utf8(&body[2..2 + len]) {
                                if let Some(tx) = &host_input_tx {
                                    let _ = tx.try_send(NativeInputCmd::Key { code: code.to_string(), down });
                                }
                            }
                        }
                    }
                    x if x == InnerMsgType::Shortcut as u8 && !body.is_empty() => {
                        if let Some(tx) = &host_input_tx {
                            let _ = tx.try_send(NativeInputCmd::Shortcut { id: body[0] });
                        }
                    }
                    x if x == InnerMsgType::ClipboardText as u8 && !body.is_empty() => {
                        if let Ok(text) = std::str::from_utf8(body) {
                            #[cfg(target_os = "windows")]
                            {
                                let _ = clipboard_win::write_clipboard_text(text);
                            }
                            #[cfg(not(target_os = "windows"))]
                            if let Ok(j) = serde_json::to_string(text) {
                                println!("CLIPBOARD_TEXT:{}", j);
                            }
                        }
                    }
                    x if x == InnerMsgType::ClipboardFileOffer as u8 && !body.is_empty() => {
                        #[cfg(target_os = "windows")]
                        if let Ok(files) = serde_json::from_slice::<Vec<ClipboardOfferMeta>>(body) {
                            let vfiles: Vec<clipboard_ole_win::VirtualFileInfo> = files
                                .into_iter()
                                .map(|f| clipboard_ole_win::VirtualFileInfo { name: f.name, size: f.size })
                                .collect();
                            let slots = clip_slots_rx.clone();
                            let next_id = next_pull_rx.clone();
                            let t_slot = t_slot_clip.clone();
                            let rt = rt_clip.clone();
                            let reader: clipboard_ole_win::ReadChunkFn = Arc::new(move |file_idx, offset, want| {
                                let ask = want.min(32768) as u32;
                                if ask == 0 {
                                    return Some(Vec::new());
                                }
                                let req_id = next_id.fetch_add(1, Ordering::Relaxed);
                                let slot = Arc::new(ClipPullSlot {
                                    inner: Mutex::new(ClipPullSlotInner {
                                        total_chunks: None,
                                        chunks: BTreeMap::new(),
                                    }),
                                    cv: Condvar::new(),
                                });
                                if let Ok(mut g) = slots.lock() {
                                    g.insert(req_id, slot.clone());
                                }
                                let mut pull_pkt = Vec::with_capacity(19);
                                pull_pkt.push(InnerMsgType::ClipboardFilePull as u8);
                                pull_pkt.extend_from_slice(&req_id.to_le_bytes());
                                pull_pkt.extend_from_slice(&(file_idx as u16).to_le_bytes());
                                pull_pkt.extend_from_slice(&offset.to_le_bytes());
                                pull_pkt.extend_from_slice(&ask.to_le_bytes());

                                let mut out: Option<Vec<u8>> = None;
                                for _retry in 0..14 {
                                    if let Some(tr) = t_slot.lock().ok().and_then(|t| t.clone()) {
                                        let pkt_clone = pull_pkt.clone();
                                        rt.spawn(async move {
                                            tr.send_inner(&pkt_clone).await;
                                        });
                                    }
                                    if let Ok(guard) = slot.inner.lock() {
                                        let (g_after, _) = slot
                                            .cv
                                            .wait_timeout_while(guard, Duration::from_millis(180), |st| !st.is_complete())
                                            .unwrap_or_else(|e| e.into_inner());
                                        if g_after.is_complete() {
                                            let total = g_after.total_chunks.unwrap_or(0);
                                            let mut buf = Vec::new();
                                            for ci in 0..total {
                                                if let Some(c) = g_after.chunks.get(&ci) {
                                                    buf.extend_from_slice(c);
                                                }
                                            }
                                            out = Some(buf);
                                            break;
                                        }
                                    }
                                }
                                if let Ok(mut g) = slots.lock() {
                                    g.remove(&req_id);
                                }
                                out
                            });
                            clipboard_ole_win::set_virtual_clipboard_files(vfiles, reader);
                        }
                    }
                    x if x == InnerMsgType::ClipboardFileData as u8 && body.len() >= 8 => {
                        let req_id = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                        let chunk_idx = u16::from_le_bytes([body[4], body[5]]);
                        let total_chunks = u16::from_le_bytes([body[6], body[7]]);
                        let data = &body[8..];
                        let slot_opt = clip_slots_rx.lock().ok().and_then(|g| g.get(&req_id).cloned());
                        if let Some(slot) = slot_opt {
                            if let Ok(mut inner) = slot.inner.lock() {
                                inner.total_chunks = Some(total_chunks);
                                if total_chunks > 0 {
                                    inner.chunks.insert(chunk_idx, data.to_vec());
                                }
                                if inner.is_complete() {
                                    slot.cv.notify_all();
                                }
                            }
                        }
                    }
                    x if x == InnerMsgType::SwitchDisplay as u8 && !body.is_empty() => {
                        target_disp_rx.store(body[0] as usize, Ordering::Relaxed);
                        disp_chg_rx.store(true, Ordering::Relaxed);
                        force_idr_rx.store(true, Ordering::Relaxed);
                    }
                    x if x == InnerMsgType::ExtraDisplayReq as u8 && body.len() >= 2 => {
                        let d_idx = body[0];
                        let enabled = body[1] != 0;
                        if !enabled {
                            if let Ok(mut g) = extra_host_rx.lock() {
                                if let Some((stop_f, _)) = g.remove(&d_idx) {
                                    stop_f.store(true, Ordering::Relaxed);
                                }
                            }
                        } else if let Ok(mut g) = extra_host_rx.lock() {
                            if !g.contains_key(&d_idx) {
                                let stop_f = Arc::new(AtomicBool::new(false));
                                let idr_f = Arc::new(AtomicBool::new(true));
                                g.insert(d_idx, (stop_f.clone(), idr_f.clone()));
                                spawn_extra_display_stream(
                                    d_idx,
                                    stop_f,
                                    idr_f,
                                    shut_extra_rx.clone(),
                                    br_extra_rx.clone(),
                                    fps_extra_rx.clone(),
                                    scale_extra_rx.clone(),
                                    frame_tx_extra_rx.clone(),
                                );
                            } else if let Some((_, idr_f)) = g.get(&d_idx) {
                                idr_f.store(true, Ordering::Relaxed);
                            }
                        }
                    }
                    x if x == InnerMsgType::KeyframeReqEx as u8 && !body.is_empty() => {
                        let d_idx = body[0];
                        if let Ok(g) = extra_host_rx.lock() {
                            if let Some((_, idr_f)) = g.get(&d_idx) {
                                idr_f.store(true, Ordering::Relaxed);
                            }
                        }
                    }
                    x if x == InnerMsgType::KeyframeReq as u8 => {
                        if std::env::var_os("XFREE_DEBUG").is_some() {
                            eprintln!("[host] KeyframeReq rx rel={}", !body.is_empty() && body[0] != 0);
                        }
                        if !body.is_empty() && body[0] != 0 {
                            force_idr_rel_rx.store(true, Ordering::Relaxed);
                        }
                        force_idr_rx.store(true, Ordering::Relaxed);
                    }
                    x if x == InnerMsgType::BitrateHint as u8 && body.len() >= 4 => {
                        let kbps = u32::from_le_bytes([body[0], body[1], body[2], body[3]]).clamp(800, 100000);
                        let fps = if body.len() >= 5 { (body[4] as u32).clamp(15, 144) } else { 60 };
                        let scale = if body.len() >= 6 { (body[5] as u32).clamp(40, 100) } else { 100 };
                        target_br_rx.store(kbps, Ordering::Relaxed);
                        target_fps_rx.store(fps, Ordering::Relaxed);
                        target_scale_rx.store(scale, Ordering::Relaxed);
                        br_chg_rx.store(true, Ordering::Relaxed);
                        force_idr_rel_rx.store(true, Ordering::Relaxed);
                        force_idr_rx.store(true, Ordering::Relaxed);
                    }
                    x if x == InnerMsgType::VideoNack as u8 && body.len() >= 6 => {
                        let fid = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                        let cidx = u16::from_le_bytes([body[4], body[5]]) as usize;
                        if let Ok(g) = cache_rx.lock() {
                            if let Some((_, chunks)) = g.iter().find(|(id, _)| *id == fid) {
                                if let Some(pkt) = chunks.get(cidx).cloned() {
                                    if let Some(tr) = t_slot_rx.lock().ok().and_then(|t| t.clone()) {
                                        tokio::spawn(async move {
                                            tr.send_inner(&pkt).await;
                                        });
                                    }
                                }
                            }
                        }
                    }
                    x if x == InnerMsgType::Ping as u8 && body.len() >= 8 => {
                        let proc_ms = host_proc_pong.load(Ordering::Relaxed).min(u16::MAX as u32) as u16;
                        let cap_id: u8 = if cfg!(target_os = "windows") { 1 } else { 2 };
                        let host_ip = t_slot_rx
                            .lock()
                            .ok()
                            .and_then(|t| t.as_ref().map(|tr| tr.self_ip()))
                            .unwrap_or_default();
                        let ip_bytes = host_ip.as_bytes();
                        let ip_len = ip_bytes.len().min(48) as u8;
                        let mut pong = Vec::with_capacity(13 + ip_len as usize);
                        pong.push(InnerMsgType::Pong as u8);
                        pong.extend_from_slice(&body[..8]);
                        pong.extend_from_slice(&proc_ms.to_le_bytes());
                        pong.push(cap_id);
                        pong.push(ip_len);
                        pong.extend_from_slice(&ip_bytes[..ip_len as usize]);
                        if let Some(tr) = t_slot_rx.lock().ok().and_then(|t| t.clone()) {
                            tokio::spawn(async move {
                                tr.send_inner(&pong).await;
                            });
                        }
                    }
                    _ => {}
                }
            } else {
                match mtype {
                    x if x == InnerMsgType::VideoChunk as u8 && body.len() >= 13 => {
                        rx_chunks_cb.fetch_add(1, Ordering::Relaxed);
                        let fid = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                        let cidx = u16::from_le_bytes([body[4], body[5]]);
                        let total = u16::from_le_bytes([body[6], body[7]]);
                        let is_kf = body[8] != 0;
                        let width = u16::from_le_bytes([body[9], body[10]]);
                        let height = u16::from_le_bytes([body[11], body[12]]);
                        let chunk_data = body[13..].to_vec();

                        let ready_frames = {
                            let Ok(mut st) = reorder_rx.lock() else { return };
                            if fid <= st.last_done || (st.await_kf && !is_kf) || total == 0 {
                                return;
                            }
                            let now = Instant::now();
                            let frame = st.frames.entry(fid).or_insert_with(|| FrameAssembler {
                                frame_id: fid,
                                total_chunks: total,
                                is_keyframe: is_kf,
                                width,
                                height,
                                chunks: BTreeMap::new(),
                                fec_groups: BTreeMap::new(),
                                started_at: now,
                                last_chunk_at: now,
                                last_nack_at: now,
                            });
                            frame.last_chunk_at = now;
                            frame.chunks.entry(cidx).or_insert(chunk_data);
                            try_fec_recover(frame);
                            drain_completed_frames(&mut st)
                        };
                        for pkt in ready_frames {
                            let _ = viewer_out_rx_cb.try_send(Message::Binary(pkt.clone()));
                            broadcast_ws(&ws_clients_cb, Some(255), Message::Binary(pkt));
                        }
                    }
                    x if x == InnerMsgType::VideoChunkEx as u8 && body.len() >= 14 => {
                        rx_chunks_cb.fetch_add(1, Ordering::Relaxed);
                        let d_idx = body[0];
                        let fid = u32::from_le_bytes([body[1], body[2], body[3], body[4]]);
                        let cidx = u16::from_le_bytes([body[5], body[6]]);
                        let total = u16::from_le_bytes([body[7], body[8]]);
                        let is_kf = body[9] != 0;
                        let width = u16::from_le_bytes([body[10], body[11]]);
                        let height = u16::from_le_bytes([body[12], body[13]]);
                        let chunk_data = body[14..].to_vec();

                        let ready_frames = {
                            let Ok(mut map) = extra_reorder_rx.lock() else { return };
                            let st = map.entry(d_idx).or_insert_with(|| ViewerReorderState {
                                frames: BTreeMap::new(),
                                last_done: 0,
                                await_kf: true,
                                kf_retry_count: 0,
                                last_kf_req: Instant::now() - Duration::from_secs(1),
                            });
                            if fid <= st.last_done || (st.await_kf && !is_kf) || total == 0 {
                                return;
                            }
                            let now = Instant::now();
                            let frame = st.frames.entry(fid).or_insert_with(|| FrameAssembler {
                                frame_id: fid,
                                total_chunks: total,
                                is_keyframe: is_kf,
                                width,
                                height,
                                chunks: BTreeMap::new(),
                                fec_groups: BTreeMap::new(),
                                started_at: now,
                                last_chunk_at: now,
                                last_nack_at: now,
                            });
                            frame.last_chunk_at = now;
                            frame.chunks.entry(cidx).or_insert(chunk_data);
                            try_fec_recover(frame);
                            drain_completed_frames(st)
                        };
                        for pkt in ready_frames {
                            broadcast_ws(&ws_clients_cb, Some(d_idx), Message::Binary(pkt));
                        }
                    }
                    x if x == InnerMsgType::VideoFecEx as u8 && body.len() >= 18 => {
                        let d_idx = body[0];
                        let fid = u32::from_le_bytes([body[1], body[2], body[3], body[4]]);
                        let group_start = u16::from_le_bytes([body[5], body[6]]);
                        let group_count = u16::from_le_bytes([body[7], body[8]]);
                        let total = u16::from_le_bytes([body[9], body[10]]);
                        let is_kf = body[11] != 0;
                        let width = u16::from_le_bytes([body[12], body[13]]);
                        let height = u16::from_le_bytes([body[14], body[15]]);
                        let xor_payload = body[16..].to_vec();

                        let ready_frames = {
                            let Ok(mut map) = extra_reorder_rx.lock() else { return };
                            let st = map.entry(d_idx).or_insert_with(|| ViewerReorderState {
                                frames: BTreeMap::new(),
                                last_done: 0,
                                await_kf: true,
                                kf_retry_count: 0,
                                last_kf_req: Instant::now() - Duration::from_secs(1),
                            });
                            if fid <= st.last_done || (st.await_kf && !is_kf) || total == 0 || group_count == 0 {
                                return;
                            }
                            let now = Instant::now();
                            let frame = st.frames.entry(fid).or_insert_with(|| FrameAssembler {
                                frame_id: fid,
                                total_chunks: total,
                                is_keyframe: is_kf,
                                width,
                                height,
                                chunks: BTreeMap::new(),
                                fec_groups: BTreeMap::new(),
                                started_at: now,
                                last_chunk_at: now,
                                last_nack_at: now,
                            });
                            frame.last_chunk_at = now;
                            frame.fec_groups.entry(group_start).or_insert(FecGroup {
                                group_count,
                                xor_payload,
                            });
                            try_fec_recover(frame);
                            drain_completed_frames(st)
                        };
                        for pkt in ready_frames {
                            broadcast_ws(&ws_clients_cb, Some(d_idx), Message::Binary(pkt));
                        }
                    }
                    x if x == InnerMsgType::VideoFec as u8 && body.len() >= 17 => {
                        let fid = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                        let group_start = u16::from_le_bytes([body[4], body[5]]);
                        let group_count = u16::from_le_bytes([body[6], body[7]]);
                        let total = u16::from_le_bytes([body[8], body[9]]);
                        let is_kf = body[10] != 0;
                        let width = u16::from_le_bytes([body[11], body[12]]);
                        let height = u16::from_le_bytes([body[13], body[14]]);
                        let xor_payload = body[15..].to_vec();

                        let ready_frames = {
                            let Ok(mut st) = reorder_rx.lock() else { return };
                            if fid <= st.last_done || (st.await_kf && !is_kf) || total == 0 || group_count == 0 {
                                return;
                            }
                            let now = Instant::now();
                            let frame = st.frames.entry(fid).or_insert_with(|| FrameAssembler {
                                frame_id: fid,
                                total_chunks: total,
                                is_keyframe: is_kf,
                                width,
                                height,
                                chunks: BTreeMap::new(),
                                fec_groups: BTreeMap::new(),
                                started_at: now,
                                last_chunk_at: now,
                                last_nack_at: now,
                            });
                            frame.last_chunk_at = now;
                            frame.fec_groups.entry(group_start).or_insert(FecGroup {
                                group_count,
                                xor_payload,
                            });
                            try_fec_recover(frame);
                            drain_completed_frames(&mut st)
                        };
                        for pkt in ready_frames {
                            let _ = viewer_out_rx_cb.try_send(Message::Binary(pkt.clone()));
                            broadcast_ws(&ws_clients_cb, Some(255), Message::Binary(pkt));
                        }
                    }
                    x if x == InnerMsgType::LosslessChunk as u8 && body.len() >= 12 => {
                        let fid = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                        let cidx = u16::from_le_bytes([body[4], body[5]]);
                        let total = u16::from_le_bytes([body[6], body[7]]);
                        let width = u16::from_le_bytes([body[8], body[9]]);
                        let height = u16::from_le_bytes([body[10], body[11]]);
                        let slice = &body[12..];
                        if total > 0 {
                            let mut assembled: Option<Vec<u8>> = None;
                            if let Ok(mut st) = lossless_rx.lock() {
                                if fid != st.0 {
                                    *st = (fid, total, width, height, BTreeMap::new());
                                }
                                st.4.entry(cidx).or_insert_with(|| slice.to_vec());
                                if st.4.len() >= st.1 as usize {
                                    let total_len: usize = st.4.values().map(|v| v.len()).sum();
                                    let mut msg = Vec::with_capacity(5 + total_len);
                                    msg.push(0x02);
                                    msg.extend_from_slice(&st.2.to_le_bytes());
                                    msg.extend_from_slice(&st.3.to_le_bytes());
                                    for c in st.4.values() {
                                        msg.extend_from_slice(c);
                                    }
                                    st.4.clear();
                                    assembled = Some(msg);
                                }
                            }
                            if let Some(pkt) = assembled {
                                let _ = viewer_out_rx_cb.try_send(Message::Binary(pkt.clone()));
                                broadcast_ws(&ws_clients_cb, Some(255), Message::Binary(pkt));
                            }
                        }
                    }
                    x if x == InnerMsgType::CursorUpdate as u8 => {
                        if let Ok(shape) = std::str::from_utf8(body) {
                            let json = serde_json::json!({ "type": "cursor", "shape": shape }).to_string();
                            let _ = viewer_out_rx_cb.try_send(Message::Text(json.clone()));
                            broadcast_ws(&ws_clients_cb, None, Message::Text(json));
                        }
                    }
                    x if x == InnerMsgType::ClipboardFilePull as u8 && body.len() >= 18 => {
                        let req_id = u32::from_le_bytes([body[0], body[1], body[2], body[3]]);
                        let file_idx = u16::from_le_bytes([body[4], body[5]]) as usize;
                        let offset = u64::from_le_bytes([
                            body[6], body[7], body[8], body[9], body[10], body[11], body[12], body[13],
                        ]);
                        let ask = u32::from_le_bytes([body[14], body[15], body[16], body[17]]) as usize;
                        let path_opt = offered_paths_rx.lock().ok().and_then(|v| v.get(file_idx).cloned());
                        let t_slot = t_slot_viewer_clip.clone();
                        let rt = rt_viewer_clip.clone();
                        let rt_inner = rt.clone();
                        rt.spawn_blocking(move || {
                            use std::io::{Read, Seek, SeekFrom};
                            let mut data = Vec::new();
                            if let Some(path) = path_opt {
                                if let Ok(mut f) = std::fs::File::open(&path) {
                                    if f.seek(SeekFrom::Start(offset)).is_ok() {
                                        let mut buf = vec![0u8; ask.min(65536)];
                                        if let Ok(n) = f.read(&mut buf) {
                                            buf.truncate(n);
                                            data = buf;
                                        }
                                    }
                                }
                            }
                            let Some(tr) = t_slot.lock().ok().and_then(|t| t.clone()) else { return };
                            if data.is_empty() {
                                let mut pkt = Vec::with_capacity(9);
                                pkt.push(InnerMsgType::ClipboardFileData as u8);
                                pkt.extend_from_slice(&req_id.to_le_bytes());
                                pkt.extend_from_slice(&0u16.to_le_bytes());
                                pkt.extend_from_slice(&0u16.to_le_bytes());
                                rt_inner.block_on(tr.send_inner(&pkt));
                                return;
                            }
                            let chunk_cap = 1080usize;
                            let total_chunks = ((data.len() + chunk_cap - 1) / chunk_cap) as u16;
                            for (ci, slice) in data.chunks(chunk_cap).enumerate() {
                                let mut pkt = Vec::with_capacity(9 + slice.len());
                                pkt.push(InnerMsgType::ClipboardFileData as u8);
                                pkt.extend_from_slice(&req_id.to_le_bytes());
                                pkt.extend_from_slice(&(ci as u16).to_le_bytes());
                                pkt.extend_from_slice(&total_chunks.to_le_bytes());
                                pkt.extend_from_slice(slice);
                                rt_inner.block_on(tr.send_inner(&pkt));
                            }
                        });
                    }
                    x if x == InnerMsgType::Pong as u8 && body.len() >= 8 => {
                        let sent = u64::from_le_bytes([
                            body[0], body[1], body[2], body[3], body[4], body[5], body[6], body[7],
                        ]);
                        let now_ms = now_unix_ms();
                        let rtt = now_ms.saturating_sub(sent) as u32;
                        rtt_rx.store(rtt, Ordering::Relaxed);
                        if body.len() >= 12 {
                            let hproc = u16::from_le_bytes([body[8], body[9]]) as u32;
                            peer_proc_rx.store(hproc, Ordering::Relaxed);
                            peer_cap_rx.store(body[10] as u32, Ordering::Relaxed);
                            let ip_len = body[11] as usize;
                            if body.len() >= 12 + ip_len && ip_len > 0 {
                                if let Ok(s) = std::str::from_utf8(&body[12..12 + ip_len]) {
                                    if let Ok(mut g) = peer_ip_rx.lock() {
                                        *g = s.to_string();
                                    }
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        },
        |eps| {
            if let Ok(json) = serde_json::to_string(&eps) {
                println!("ENDPOINTS:{json}");
            }
        },
    )
    .await
    .expect("start transport");

    if let Ok(mut g) = transport_slot.lock() {
        *g = Some(transport.clone());
    }

    // Stdin command reader (from Electron main process)
    {
        let tr_in = transport.clone();
        let shut_in = shutdown.clone();
        let td = target_display.clone();
        let dc = display_changed.clone();
        let tb = target_bitrate.clone();
        let bc = bitrate_changed.clone();
        let fi = force_idr.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(tokio::io::stdin()).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(cmd) = serde_json::from_str::<StdinCmd>(&line) {
                    match cmd {
                        StdinCmd::PeerEndpoints { endpoints } => {
                            tr_in.add_peer_endpoints(&endpoints);
                        }
                        StdinCmd::DisplayRects { rects } => {
                            let tuples = rects.into_iter().map(|r| (r[0], r[1], r[2], r[3])).collect();
                            input::set_display_rects(tuples);
                            dc.store(true, Ordering::Relaxed);
                            fi.store(true, Ordering::Relaxed);
                        }
                        StdinCmd::SwitchDisplay { display_index } => {
                            td.store(display_index, Ordering::Relaxed);
                            dc.store(true, Ordering::Relaxed);
                            fi.store(true, Ordering::Relaxed);
                        }
                        StdinCmd::Keyframe => fi.store(true, Ordering::Relaxed),
                        StdinCmd::Bitrate { kbps } => {
                            tb.store(kbps.clamp(1000, 100000), Ordering::Relaxed);
                            bc.store(true, Ordering::Relaxed);
                            fi.store(true, Ordering::Relaxed);
                        }
                        StdinCmd::Quit => {
                            shut_in.store(true, Ordering::Relaxed);
                            std::process::exit(0);
                        }
                    }
                }
            }
        });
    }

    // Local WebSocket server task (supports reconnects cleanly)
    {
        let tr_ws = transport.clone();
        let (in_tx, mut in_rx) = mpsc::channel::<Vec<u8>>(1024);
        if let Ok(mut g) = viewer_in_tx_holder.lock() {
            *g = Some(in_tx.clone());
        }
        tokio::spawn(async move {
            let mut pending_pkt: Option<Vec<u8>> = None;
            loop {
                let pkt = match pending_pkt.take() {
                    Some(p) => p,
                    None => match in_rx.recv().await {
                        Some(p) => p,
                        None => break,
                    },
                };
                // Coalesce queued MouseMove & MouseWheel packets so rapid motion/scroll never delays clicks/keys
                if pkt.first().copied() == Some(InnerMsgType::MouseMove as u8) {
                    let mut latest_move = pkt;
                    while let Ok(next) = in_rx.try_recv() {
                        if next.first().copied() == Some(InnerMsgType::MouseMove as u8) {
                            latest_move = next;
                        } else {
                            pending_pkt = Some(next);
                            break;
                        }
                    }
                    tr_ws.send_inner(&latest_move).await;
                } else if pkt.first().copied() == Some(InnerMsgType::MouseWheel as u8) && pkt.len() >= 3 {
                    let mut total_dy = i16::from_le_bytes([pkt[1], pkt[2]]) as i32;
                    while let Ok(next) = in_rx.try_recv() {
                        if next.first().copied() == Some(InnerMsgType::MouseWheel as u8) && next.len() >= 3 {
                            total_dy += i16::from_le_bytes([next[1], next[2]]) as i32;
                        } else {
                            pending_pkt = Some(next);
                            break;
                        }
                    }
                    let clamped = total_dy.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                    if clamped != 0 {
                        let mut merged = Vec::with_capacity(3);
                        merged.push(InnerMsgType::MouseWheel as u8);
                        merged.extend_from_slice(&clamped.to_le_bytes());
                        tr_ws.send_inner(&merged).await;
                    }
                } else {
                    tr_ws.send_inner(&pkt).await;
                }
            }
        });

        let in_tx_loop = in_tx;
        let ws_clients_srv = ws_clients.clone();
        let next_cid_srv = next_ws_client_id.clone();
        let offered_paths_ws = viewer_offered_paths.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = ws_listener.accept().await else { break };
                let _ = stream.set_nodelay(true);
                let Ok(ws_stream) = accept_async(stream).await else { continue };
                let cid = next_cid_srv.fetch_add(1, Ordering::Relaxed);
                let sub_disp = Arc::new(std::sync::atomic::AtomicU8::new(255));
                let (c_tx, mut c_rx) = mpsc::channel::<Message>(256);
                if let Ok(mut g) = ws_clients_srv.lock() {
                    g.push((cid, sub_disp.clone(), c_tx));
                }

                let in_tx_c = in_tx_loop.clone();
                let ws_clients_c = ws_clients_srv.clone();
                let offered_c = offered_paths_ws.clone();
                tokio::spawn(async move {
                    let (mut sink, mut rx) = ws_stream.split();
                    loop {
                        tokio::select! {
                            Some(msg) = c_rx.recv() => {
                                if sink.send(msg).await.is_err() {
                                    break;
                                }
                            }
                            incoming = rx.next() => {
                                match incoming {
                                    Some(Ok(Message::Text(txt))) => {
                                        if std::env::var_os("XFREE_DEBUG").is_some() {
                                            eprintln!("[viewer-ws] rx text: {}", txt);
                                        }
                                        match serde_json::from_str::<ViewerLocalMsg>(&txt) {
                                            Ok(ViewerLocalMsg::SubscribeDisplay { display_index }) => {
                                                sub_disp.store(display_index, Ordering::Relaxed);
                                                if display_index != 255 {
                                                    let _ = in_tx_c.try_send(vec![InnerMsgType::ExtraDisplayReq as u8, display_index, 1]);
                                                    let _ = in_tx_c.try_send(vec![InnerMsgType::KeyframeReqEx as u8, display_index, 1]);
                                                }
                                            }
                                            Ok(ViewerLocalMsg::ClipboardFileOffer { files }) => {
                                                if let Ok(mut guard) = offered_c.lock() {
                                                    *guard = files.iter().map(|f| f.path.clone()).collect();
                                                }
                                                let stripped: Vec<serde_json::Value> = files
                                                    .iter()
                                                    .take(10)
                                                    .map(|f| serde_json::json!({ "name": f.name, "size": f.size }))
                                                    .collect();
                                                if let Ok(jb) = serde_json::to_vec(&stripped) {
                                                    if jb.len() <= 1150 {
                                                        let mut pkt = Vec::with_capacity(1 + jb.len());
                                                        pkt.push(InnerMsgType::ClipboardFileOffer as u8);
                                                        pkt.extend_from_slice(&jb);
                                                        let _ = in_tx_c.try_send(pkt);
                                                    }
                                                }
                                            }
                                            Ok(vmsg) => {
                                                if let Some(pkt) = encode_viewer_msg(vmsg) {
                                                    let _ = in_tx_c.try_send(pkt);
                                                }
                                            }
                                            Err(e) => {
                                                if std::env::var_os("XFREE_DEBUG").is_some() {
                                                    eprintln!("[viewer-ws] parse err: {} for {}", e, txt);
                                                }
                                            }
                                        }
                                    }
                                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                                    _ => {}
                                }
                            }
                        }
                    }
                    let d_idx = sub_disp.load(Ordering::Relaxed);
                    let mut still_used = false;
                    if let Ok(mut g) = ws_clients_c.lock() {
                        g.retain(|(id, _, _)| *id != cid);
                        still_used = g.iter().any(|(_, s, _)| s.load(Ordering::Relaxed) == d_idx);
                    }
                    if d_idx != 255 && !still_used {
                        let _ = in_tx_c.try_send(vec![InnerMsgType::ExtraDisplayReq as u8, d_idx, 0]);
                    }
                });
            }
        });
    }

    if !is_host {
        // Viewer NACK + Keyframe Recovery task (6ms tick) ensures no missing tail chunk ever stalls a frame
        {
            let tr_nack = transport.clone();
            let reorder_nack = reorder_state.clone();
            let shut_nack = shutdown.clone();
            let nack_cnt_tx = nack_sent_sec.clone();
    // Viewer stats loop
            tokio::spawn(async move {
                while !shut_nack.load(Ordering::Relaxed) {
                    tokio::time::sleep(Duration::from_millis(6)).await;
                    let mut nacks_to_send: Vec<(u32, u16)> = Vec::new();
                    let mut kf_req_mode: Option<u8> = None;

                    if let Ok(mut st) = reorder_nack.lock() {
                        let first_fid_opt = st.frames.keys().next().copied();
                        if let Some(first_fid) = first_fid_opt {
                            let (is_kf, oldest_elapsed, stall_elapsed) = st
                                .frames
                                .get(&first_fid)
                                .map(|f| (f.is_keyframe, f.started_at.elapsed(), f.last_chunk_at.elapsed()))
                                .unwrap_or((false, Duration::ZERO, Duration::ZERO));
                            let is_gap = st.last_done > 0 && first_fid > st.last_done + 1 && !is_kf;

                            let timed_out = if is_kf {
                                stall_elapsed > Duration::from_millis(120) || oldest_elapsed > Duration::from_millis(350)
                            } else {
                                (is_gap && oldest_elapsed > Duration::from_millis(45))
                                    || oldest_elapsed > Duration::from_millis(90)
                                    || st.frames.len() > 10
                            };

                            if timed_out {
                                st.frames.clear();
                                st.await_kf = true;
                                if st.last_kf_req.elapsed() > Duration::from_millis(180) {
                                    st.last_kf_req = Instant::now();
                                    let prefer_reliable = if st.kf_retry_count >= 1 { 1 } else { 0 };
                                    st.kf_retry_count = st.kf_retry_count.saturating_add(1);
                                    kf_req_mode = Some(prefer_reliable);
                                }
                            } else {
                                for (&fid, f) in st.frames.iter_mut() {
                                    if f.chunks.len() < f.total_chunks as usize
                                        && f.started_at.elapsed() >= Duration::from_millis(8)
                                        && f.last_nack_at.elapsed() >= Duration::from_millis(12)
                                    {
                                        f.last_nack_at = Instant::now();
                                        for cidx in 0..f.total_chunks {
                                            if !f.chunks.contains_key(&cidx) {
                                                nacks_to_send.push((fid, cidx));
                                                if nacks_to_send.len() >= 16 {
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                    if nacks_to_send.len() >= 16 {
                                        break;
                                    }
                                }
                            }
                        } else if st.await_kf && st.last_kf_req.elapsed() > Duration::from_millis(350) {
                            st.last_kf_req = Instant::now();
                            let prefer_reliable = if st.kf_retry_count >= 1 { 1 } else { 0 };
                            st.kf_retry_count = st.kf_retry_count.saturating_add(1);
                            kf_req_mode = Some(prefer_reliable);
                        }
                    }

                    if let Some(rel) = kf_req_mode {
                        if rel != 0 {
                            tr_nack.send_reliable(&[InnerMsgType::KeyframeReq as u8, 1]).await;
                        } else {
                            tr_nack.send_inner(&[InnerMsgType::KeyframeReq as u8, 0]).await;
                        }
                    }
                    for (fid, cidx) in nacks_to_send {
                        nack_cnt_tx.fetch_add(1, Ordering::Relaxed);
                        let mut nack = Vec::with_capacity(7);
                        nack.push(InnerMsgType::VideoNack as u8);
                        nack.extend_from_slice(&fid.to_le_bytes());
                        nack.extend_from_slice(&cidx.to_le_bytes());
                        tr_nack.send_inner(&nack).await;
                    }
                }
            });
        }

        // Viewer ping + stats loop
        let tr_ping = transport.clone();
        let v_out = viewer_out_tx.clone();
        let rtt_v = current_rtt_ms.clone();
        let peer_proc_v = peer_proc_ms.clone();
        let peer_cap_v = peer_cap_mode.clone();
        let peer_ip_v = peer_reported_ip.clone();
        let rx_cnt_v = rx_chunks_sec.clone();
        let nack_cnt_v = nack_sent_sec.clone();
        let mut tick = 0u32;
        while !shutdown.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(500)).await;
            tick += 1;
            let mut ping = Vec::with_capacity(9);
            ping.push(InnerMsgType::Ping as u8);
            ping.extend_from_slice(&now_unix_ms().to_le_bytes());
            tr_ping.send_inner(&ping).await;
            if tick % 2 == 0 {
                let rx_c = rx_cnt_v.swap(0, Ordering::Relaxed);
                let nack_c = nack_cnt_v.swap(0, Ordering::Relaxed);
                let denom = rx_c.saturating_add(nack_c);
                let loss_pct = if denom > 0 {
                    ((nack_c as f64 / denom as f64) * 100.0).min(100.0)
                } else {
                    0.0
                };
                let mut host_ip = peer_ip_v.lock().ok().map(|g| g.clone()).unwrap_or_default();
                if host_ip.is_empty() {
                    host_ip = tr_ping.peer_ip();
                }
                let cap_mode = if peer_cap_v.load(Ordering::Relaxed) == 2 {
                    "CoreGraphics"
                } else {
                    "DXGI"
                };
                let stats = serde_json::json!({
                    "type": "stats",
                    "rttMs": rtt_v.load(Ordering::Relaxed),
                    "hostProcMs": peer_proc_v.load(Ordering::Relaxed),
                    "lossPct": (loss_pct * 10.0).round() / 10.0,
                    "mode": tr_ping.mode().as_str(),
                    "hostIp": host_ip,
                    "viewerIp": tr_ping.self_ip(),
                    "captureMode": cap_mode,
                })
                .to_string();
                let _ = v_out.try_send(Message::Text(stats.clone()));
                broadcast_ws(&ws_clients, None, Message::Text(stats));
            }
        }
        return;
    }

    // Host 2-Stage Pipeline: Capture Thread -> Bounded(1) Slot -> Encode Thread -> Async Sender
    let (ctrl_tx, mut ctrl_rx) = mpsc::channel::<Vec<u8>>(64);
    let latest_slot = Arc::new(LatestFrameSlot::new());

    // Stage 1: Dedicated DXGI / CoreGraphics Capture Thread (never stalls on H.264 encode)
    {
        let shut_cap = shutdown.clone();
        let disp_idx_cap = target_display.clone();
        let disp_chg_cap = display_changed.clone();
        let force_idr_cap = force_idr.clone();
        let slot_cap = latest_slot.clone();
        let ctrl_cap = ctrl_tx.clone();
        let cap_ms_ref = host_cap_ms.clone();
        let fps_cap = target_fps.clone();

        std::thread::spawn(move || {
            let mut capturer = loop {
                if shut_cap.load(Ordering::Relaxed) {
                    return;
                }
                let idx = disp_idx_cap.load(Ordering::Relaxed);
                let rect = input::get_display_rect(idx);
                match PlatformCapturer::new_at(idx, rect.map(|r| r.0), rect.map(|r| r.1)) {
                    Ok(c) => break c,
                    Err(e) => {
                        eprintln!("Capturer init error: {e}");
                        std::thread::sleep(Duration::from_millis(300));
                    }
                }
            };

            let mut last_cursor = String::new();
            let mut last_yuv: Option<I420Frame> = None;
            let mut last_change_at = Instant::now();
            let mut idle_qoi_sent = false;
            let mut qoi_seq = 1u32;

            while !shut_cap.load(Ordering::Relaxed) {
                let cur_cap_fps = fps_cap.load(Ordering::Relaxed).clamp(15, 144);
                let frame_interval = Duration::from_millis((1000 / cur_cap_fps) as u64);
                let t0 = Instant::now();
                if disp_chg_cap.swap(false, Ordering::Relaxed) {
                    let idx = disp_idx_cap.load(Ordering::Relaxed);
                    let rect = input::get_display_rect(idx);
                    if let Ok(new_cap) = PlatformCapturer::new_at(idx, rect.map(|r| r.0), rect.map(|r| r.1)) {
                        capturer = new_cap;
                        last_yuv = None;
                        idle_qoi_sent = false;
                        force_idr_cap.store(true, Ordering::Relaxed);
                    }
                }

                let mut yuv = slot_cap.take_spare();
                let wait_ms = if cur_cap_fps >= 100 { 6 } else { 16 };
                match capturer.capture_into(&mut yuv, wait_ms) {
                    Ok(cap_out) => {
                        let css = query_cursor_css(cap_out.pointer_hw_visible);
                        if css != last_cursor {
                            last_cursor = css.to_string();
                            let mut cpkt = Vec::with_capacity(1 + last_cursor.len());
                            cpkt.push(InnerMsgType::CursorUpdate as u8);
                            cpkt.extend_from_slice(last_cursor.as_bytes());
                            let _ = ctrl_cap.try_send(cpkt);
                        }
                        if cap_out.changed {
                            cap_ms_ref.store(t0.elapsed().as_millis() as u32, Ordering::Relaxed);
                            last_change_at = Instant::now();
                            idle_qoi_sent = false;
                            last_yuv = Some(yuv.clone());
                            slot_cap.publish(yuv);
                        } else if force_idr_cap.load(Ordering::Relaxed) {
                            if let Some(prev) = &last_yuv {
                                yuv.ensure_size(prev.width, prev.height);
                                yuv.y.copy_from_slice(&prev.y);
                                yuv.u.copy_from_slice(&prev.u);
                                yuv.v.copy_from_slice(&prev.v);
                                slot_cap.publish(yuv);
                            } else {
                                slot_cap.recycle(yuv);
                            }
                            continue;
                        } else {
                            slot_cap.recycle(yuv);
                            if !idle_qoi_sent && last_change_at.elapsed() >= Duration::from_millis(180) {
                                idle_qoi_sent = true;
                                if let Some((qw, qh, qoi_bytes)) = capturer.encode_last_qoi() {
                                    if qoi_bytes.len() <= 280_000 {
                                        let qid = qoi_seq;
                                        qoi_seq = qoi_seq.wrapping_add(1).max(1);
                                        let total = qoi_bytes.len().div_ceil(MAX_CHUNK_PAYLOAD).max(1) as u16;
                                        let mut pkts = Vec::with_capacity(total as usize);
                                        for cidx in 0..total {
                                            let s = cidx as usize * MAX_CHUNK_PAYLOAD;
                                            let e = ((cidx as usize + 1) * MAX_CHUNK_PAYLOAD).min(qoi_bytes.len());
                                            let mut p = Vec::with_capacity(13 + (e - s));
                                            p.push(InnerMsgType::LosslessChunk as u8);
                                            p.extend_from_slice(&qid.to_le_bytes());
                                            p.extend_from_slice(&cidx.to_le_bytes());
                                            p.extend_from_slice(&total.to_le_bytes());
                                            p.extend_from_slice(&qw.to_le_bytes());
                                            p.extend_from_slice(&qh.to_le_bytes());
                                            p.extend_from_slice(&qoi_bytes[s..e]);
                                            pkts.push(p);
                                        }
                                        let _ = frame_tx_cap.try_send((false, pkts));
                                    }
                                }
                            }
                            continue;
                        }
                    }
                    Err(e) => {
                        slot_cap.recycle(yuv);
                        eprintln!("Capture err: {e}");
                        if capturer.reinit().is_ok() {
                            force_idr_cap.store(true, Ordering::Relaxed);
                        }
                        std::thread::sleep(Duration::from_millis(60));
                    }
                }

                let elapsed = t0.elapsed();
                if elapsed < frame_interval {
                    std::thread::sleep(frame_interval - elapsed);
                }
            }
        });
    }

    // Stage 2: Dedicated OpenH264 Encode Thread (never drops an already-encoded P-frame)
    {
        let shut_enc = shutdown.clone();
        let force_idr_enc = force_idr.clone();
        let force_idr_rel_enc = force_idr_reliable.clone();
        let br_enc = target_bitrate.clone();
        let fps_enc = target_fps.clone();
        let scale_enc = target_scale.clone();
        let br_chg_enc = bitrate_changed.clone();
        let cache_enc = frame_cache.clone();
        let slot_enc = latest_slot.clone();
        let cap_ms_enc = host_cap_ms.clone();
        let proc_ms_enc = host_proc_ms.clone();

        std::thread::spawn(move || {
            let mut cur_br = br_enc.load(Ordering::Relaxed);
            let mut cur_fps = fps_enc.load(Ordering::Relaxed).clamp(15, 144);
            let mut cur_scale = scale_enc.load(Ordering::Relaxed).clamp(40, 100);
            let mut encoder = H264Encoder::new(cur_br, cur_fps as f32).expect("H264 encoder");
            let mut frame_id = 1u32;

            while let Some(yuv) = slot_enc.wait_take(&shut_enc) {
                if br_chg_enc.swap(false, Ordering::Relaxed) {
                    let next_br = br_enc.load(Ordering::Relaxed);
                    let next_fps = fps_enc.load(Ordering::Relaxed).clamp(15, 144);
                    let next_scale = scale_enc.load(Ordering::Relaxed).clamp(40, 100);
                    if next_br != cur_br || next_fps != cur_fps || next_scale != cur_scale {
                        cur_br = next_br;
                        cur_fps = next_fps;
                        cur_scale = next_scale;
                        if let Ok(new_enc) = H264Encoder::new(cur_br, cur_fps as f32) {
                            encoder = new_enc;
                            force_idr_rel_enc.store(true, Ordering::Relaxed);
                            force_idr_enc.store(true, Ordering::Relaxed);
                        }
                    }
                }

                let is_forced_idr = force_idr_enc.swap(false, Ordering::Relaxed);
                let send_reliable = is_forced_idr && force_idr_rel_enc.swap(false, Ordering::Relaxed);
                if is_forced_idr || frame_id == 1 || frame_id % (cur_fps * 10) == 0 {
                    encoder.force_keyframe();
                }

                let t_enc = Instant::now();
                let scale_pct = scale_enc.load(Ordering::Relaxed).clamp(40, 100) as u8;
                let encoded = if scale_pct < 98 {
                    let scaled = yuv.downscale(scale_pct);
                    encoder.encode(&scaled)
                } else {
                    encoder.encode(&yuv)
                };
                let enc_elapsed = t_enc.elapsed().as_millis() as u32;
                proc_ms_enc.store(cap_ms_enc.load(Ordering::Relaxed).saturating_add(enc_elapsed), Ordering::Relaxed);
                slot_enc.recycle(yuv);

                if let Ok(Some(pkt)) = encoded {
                    if std::env::var_os("XFREE_DEBUG").is_some() {
                        eprintln!("[host] encoded fid={} kf={} bytes={}", frame_id, pkt.is_keyframe, pkt.data.len());
                    }
                    let (data_chunks, fec_packets) = fragment_video_with_fec(frame_id, &pkt);
                    if let Ok(mut g) = cache_enc.lock() {
                        if g.len() >= 48 {
                            g.pop_front();
                        }
                        g.push_back((frame_id, data_chunks.clone()));
                    }
                    let mut batch = Vec::with_capacity(data_chunks.len() + fec_packets.len());
                    batch.extend(data_chunks);
                    batch.extend(fec_packets);

                    if frame_tx.blocking_send((send_reliable, batch)).is_err() {
                        break;
                    }
                    frame_id = frame_id.wrapping_add(1).max(1);
                }
            }
        });
    }

    let tr_ctrl = transport.clone();
    tokio::spawn(async move {
        while let Some(pkt) = ctrl_rx.recv().await {
            tr_ctrl.send_inner(&pkt).await;
        }
    });

    while let Some((use_reliable, pkts)) = frame_rx.recv().await {
        for (idx, pkt) in pkts.into_iter().enumerate() {
            if use_reliable {
                transport.send_reliable(&pkt).await;
            } else {
                transport.send_inner(&pkt).await;
            }
            if idx > 0 && idx % 16 == 0 {
                tokio::task::yield_now().await;
            }
        }
    }
}

fn try_fec_recover(frame: &mut FrameAssembler) {
    let group_starts: Vec<u16> = frame.fec_groups.keys().copied().collect();
    for gs in group_starts {
        let Some(fec) = frame.fec_groups.get(&gs) else { continue };
        let end = gs.saturating_add(fec.group_count).min(frame.total_chunks);
        let mut missing_idx: Option<u16> = None;
        let mut missing_cnt = 0usize;
        for cidx in gs..end {
            if !frame.chunks.contains_key(&cidx) {
                missing_idx = Some(cidx);
                missing_cnt += 1;
                if missing_cnt > 1 {
                    break;
                }
            }
        }
        if missing_cnt != 1 {
            continue;
        }
        let Some(m_idx) = missing_idx else { continue };
        let mut buf = fec.xor_payload.clone();
        if buf.len() < 2 {
            continue;
        }
        for cidx in gs..end {
            if cidx == m_idx {
                continue;
            }
            if let Some(chunk) = frame.chunks.get(&cidx) {
                let len_bytes = (chunk.len() as u16).to_le_bytes();
                buf[0] ^= len_bytes[0];
                buf[1] ^= len_bytes[1];
                if buf.len() < 2 + chunk.len() {
                    buf.resize(2 + chunk.len(), 0);
                }
                for (i, &b) in chunk.iter().enumerate() {
                    buf[2 + i] ^= b;
                }
            }
        }
        let orig_len = u16::from_le_bytes([buf[0], buf[1]]) as usize;
        if orig_len > 0 && orig_len <= MAX_CHUNK_PAYLOAD && buf.len() >= 2 + orig_len {
            frame.chunks.insert(m_idx, buf[2..2 + orig_len].to_vec());
        }
    }
}

fn drain_completed_frames(st: &mut ViewerReorderState) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    // If any newer keyframe completed cleanly, jump directly to the newest complete keyframe
    if let Some(kf_id) = st
        .frames
        .iter()
        .rev()
        .find(|(_, f)| f.is_keyframe && f.chunks.len() >= f.total_chunks as usize)
        .map(|(&fid, _)| fid)
    {
        st.frames = st.frames.split_off(&kf_id);
        st.await_kf = false;
    }

    while let Some(&first_id) = st.frames.keys().next() {
        let ready = st
            .frames
            .get(&first_id)
            .map(|f| {
                f.chunks.len() >= f.total_chunks as usize
                    && (f.is_keyframe || first_id == st.last_done + 1)
            })
            .unwrap_or(false);
        if !ready {
            break;
        }
        let f = st.frames.remove(&first_id).unwrap();
        let total_len: usize = f.chunks.values().map(|v| v.len()).sum();
        let mut msg = Vec::with_capacity(9 + total_len);
        msg.push(0x01);
        msg.push(if f.is_keyframe { 1 } else { 0 });
        msg.extend_from_slice(&f.width.to_le_bytes());
        msg.extend_from_slice(&f.height.to_le_bytes());
        msg.extend_from_slice(&f.frame_id.to_le_bytes());
        for c in f.chunks.values() {
            msg.extend_from_slice(c);
        }
        st.last_done = f.frame_id;
        if f.is_keyframe {
            st.await_kf = false;
            st.kf_retry_count = 0;
        }
        out.push(msg);
    }
    out
}

fn fragment_video_with_fec(frame_id: u32, pkt: &encoder::EncodedPacket) -> (Vec<Vec<u8>>, Vec<Vec<u8>>) {
    fragment_video_with_fec_ex(None, frame_id, pkt)
}

fn fragment_video_with_fec_ex(display_idx: Option<u8>, frame_id: u32, pkt: &encoder::EncodedPacket) -> (Vec<Vec<u8>>, Vec<Vec<u8>>) {
    let total_chunks = pkt.data.len().div_ceil(MAX_CHUNK_PAYLOAD).max(1) as u16;
    let mut data_packets = Vec::with_capacity(total_chunks as usize);
    let mut raw_slices: Vec<&[u8]> = Vec::with_capacity(total_chunks as usize);

    for idx in 0..total_chunks {
        let start = idx as usize * MAX_CHUNK_PAYLOAD;
        let end = ((idx as usize + 1) * MAX_CHUNK_PAYLOAD).min(pkt.data.len());
        let slice = &pkt.data[start..end];
        raw_slices.push(slice);

        let mut msg = Vec::with_capacity(15 + slice.len());
        if let Some(d_idx) = display_idx {
            msg.push(InnerMsgType::VideoChunkEx as u8);
            msg.push(d_idx);
        } else {
            msg.push(InnerMsgType::VideoChunk as u8);
        }
        msg.extend_from_slice(&frame_id.to_le_bytes());
        msg.extend_from_slice(&idx.to_le_bytes());
        msg.extend_from_slice(&total_chunks.to_le_bytes());
        msg.push(if pkt.is_keyframe { 1 } else { 0 });
        msg.extend_from_slice(&pkt.width.to_le_bytes());
        msg.extend_from_slice(&pkt.height.to_le_bytes());
        msg.extend_from_slice(slice);
        data_packets.push(msg);
    }

    let mut fec_packets = Vec::with_capacity(total_chunks.div_ceil(FEC_GROUP_SIZE as u16) as usize);
    for gs in (0..total_chunks).step_by(FEC_GROUP_SIZE) {
        let end = gs.saturating_add(FEC_GROUP_SIZE as u16).min(total_chunks);
        let group_count = end - gs;
        let max_len = raw_slices[gs as usize..end as usize]
            .iter()
            .map(|s| s.len())
            .max()
            .unwrap_or(0);
        let mut xor_buf = vec![0u8; 2 + max_len];
        for s in &raw_slices[gs as usize..end as usize] {
            let lb = (s.len() as u16).to_le_bytes();
            xor_buf[0] ^= lb[0];
            xor_buf[1] ^= lb[1];
            for (i, &b) in s.iter().enumerate() {
                xor_buf[2 + i] ^= b;
            }
        }
        let mut fmsg = Vec::with_capacity(17 + xor_buf.len());
        if let Some(d_idx) = display_idx {
            fmsg.push(InnerMsgType::VideoFecEx as u8);
            fmsg.push(d_idx);
        } else {
            fmsg.push(InnerMsgType::VideoFec as u8);
        }
        fmsg.extend_from_slice(&frame_id.to_le_bytes());
        fmsg.extend_from_slice(&gs.to_le_bytes());
        fmsg.extend_from_slice(&group_count.to_le_bytes());
        fmsg.extend_from_slice(&total_chunks.to_le_bytes());
        fmsg.push(if pkt.is_keyframe { 1 } else { 0 });
        fmsg.extend_from_slice(&pkt.width.to_le_bytes());
        fmsg.extend_from_slice(&pkt.height.to_le_bytes());
        fmsg.extend_from_slice(&xor_buf);
        fec_packets.push(fmsg);
    }

    (data_packets, fec_packets)
}

fn broadcast_ws(
    clients: &Arc<Mutex<Vec<(u64, Arc<std::sync::atomic::AtomicU8>, mpsc::Sender<Message>)>>>,
    target_display: Option<u8>,
    msg: Message,
) {
    if let Ok(g) = clients.lock() {
        for (_, sub, tx) in g.iter() {
            if let Some(td) = target_display {
                if sub.load(Ordering::Relaxed) != td {
                    continue;
                }
            }
            let _ = tx.try_send(msg.clone());
        }
    }
}

fn spawn_extra_display_stream(
    d_idx: u8,
    stop_flag: Arc<AtomicBool>,
    idr_flag: Arc<AtomicBool>,
    shutdown: Arc<AtomicBool>,
    target_bitrate: Arc<AtomicU32>,
    target_fps: Arc<AtomicU32>,
    target_scale: Arc<AtomicU32>,
    frame_tx: mpsc::Sender<(bool, Vec<Vec<u8>>)>,
) {
    let slot = Arc::new(LatestFrameSlot::new());
    {
        let stop_cap = stop_flag.clone();
        let shut_cap = shutdown.clone();
        let idr_cap = idr_flag.clone();
        let slot_cap = slot.clone();
        let fps_cap = target_fps.clone();
        std::thread::spawn(move || {
            let mut capturer = loop {
                if shut_cap.load(Ordering::Relaxed) || stop_cap.load(Ordering::Relaxed) {
                    return;
                }
                let rect = input::get_display_rect(d_idx as usize);
                match PlatformCapturer::new_at(d_idx as usize, rect.map(|r| r.0), rect.map(|r| r.1)) {
                    Ok(c) => break c,
                    Err(e) => {
                        eprintln!("Extra capturer({d_idx}) init error: {e}");
                        std::thread::sleep(Duration::from_millis(300));
                    }
                }
            };
            let mut last_yuv: Option<I420Frame> = None;
            while !shut_cap.load(Ordering::Relaxed) && !stop_cap.load(Ordering::Relaxed) {
                let cur_fps = fps_cap.load(Ordering::Relaxed).clamp(15, 144);
                let frame_interval = Duration::from_millis((1000 / cur_fps) as u64);
                let t0 = Instant::now();
                let mut yuv = slot_cap.take_spare();
                let wait_ms = if cur_fps >= 100 { 6 } else { 16 };
                match capturer.capture_into(&mut yuv, wait_ms) {
                    Ok(cap_out) => {
                        if cap_out.changed {
                            last_yuv = Some(yuv.clone());
                            slot_cap.publish(yuv);
                        } else if idr_cap.load(Ordering::Relaxed) {
                            if let Some(prev) = &last_yuv {
                                yuv.ensure_size(prev.width, prev.height);
                                yuv.y.copy_from_slice(&prev.y);
                                yuv.u.copy_from_slice(&prev.u);
                                yuv.v.copy_from_slice(&prev.v);
                                slot_cap.publish(yuv);
                            } else {
                                slot_cap.recycle(yuv);
                            }
                            continue;
                        } else {
                            slot_cap.recycle(yuv);
                            continue;
                        }
                    }
                    Err(_) => {
                        slot_cap.recycle(yuv);
                        let _ = capturer.reinit();
                        idr_cap.store(true, Ordering::Relaxed);
                        std::thread::sleep(Duration::from_millis(60));
                    }
                }
                let elapsed = t0.elapsed();
                if elapsed < frame_interval {
                    std::thread::sleep(frame_interval - elapsed);
                }
            }
            slot_cap.cv.notify_all();
        });
    }
    {
        let stop_enc = stop_flag;
        let shut_enc = shutdown;
        let idr_enc = idr_flag;
        let br_enc = target_bitrate;
        let fps_enc = target_fps;
        let scale_enc = target_scale;
        let slot_enc = slot;
        std::thread::spawn(move || {
            let mut cur_br = br_enc.load(Ordering::Relaxed);
            let mut cur_fps = fps_enc.load(Ordering::Relaxed).clamp(15, 144);
            let mut encoder = match H264Encoder::new(cur_br, cur_fps as f32) {
                Ok(e) => e,
                Err(_) => return,
            };
            let mut frame_id = 1u32;
            while !shut_enc.load(Ordering::Relaxed) && !stop_enc.load(Ordering::Relaxed) {
                let Some(yuv) = slot_enc.wait_take(&shut_enc) else { break };
                if stop_enc.load(Ordering::Relaxed) {
                    slot_enc.recycle(yuv);
                    break;
                }
                let next_br = br_enc.load(Ordering::Relaxed);
                let next_fps = fps_enc.load(Ordering::Relaxed).clamp(15, 144);
                if next_br != cur_br || next_fps != cur_fps {
                    cur_br = next_br;
                    cur_fps = next_fps;
                    if let Ok(new_enc) = H264Encoder::new(cur_br, cur_fps as f32) {
                        encoder = new_enc;
                        idr_enc.store(true, Ordering::Relaxed);
                    }
                }
                if idr_enc.swap(false, Ordering::Relaxed) || frame_id == 1 || frame_id % (cur_fps * 10) == 0 {
                    encoder.force_keyframe();
                }
                let scale_pct = scale_enc.load(Ordering::Relaxed).clamp(40, 100) as u8;
                let encoded = if scale_pct < 98 {
                    let scaled = yuv.downscale(scale_pct);
                    encoder.encode(&scaled)
                } else {
                    encoder.encode(&yuv)
                };
                slot_enc.recycle(yuv);
                if let Ok(Some(pkt)) = encoded {
                    let (data_chunks, fec_packets) = fragment_video_with_fec_ex(Some(d_idx), frame_id, &pkt);
                    let mut batch = Vec::with_capacity(data_chunks.len() + fec_packets.len());
                    batch.extend(data_chunks);
                    batch.extend(fec_packets);
                    if frame_tx.blocking_send((false, batch)).is_err() {
                        break;
                    }
                    frame_id = frame_id.wrapping_add(1).max(1);
                }
            }
        });
    }
}

fn encode_viewer_msg(msg: ViewerLocalMsg) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(32);
    match msg {
        ViewerLocalMsg::MouseMove { display_idx, x_norm, y_norm } => {
            out.push(InnerMsgType::MouseMove as u8);
            out.push(display_idx);
            out.extend_from_slice(&x_norm.to_le_bytes());
            out.extend_from_slice(&y_norm.to_le_bytes());
        }
        ViewerLocalMsg::MouseDown { display_idx, button, x_norm, y_norm } => {
            let b = if button == "right" { 2 } else if button == "middle" { 1 } else { 0 };
            out.push(InnerMsgType::MouseBtn as u8);
            out.push(display_idx);
            out.push(b);
            out.push(1);
            out.extend_from_slice(&x_norm.to_le_bytes());
            out.extend_from_slice(&y_norm.to_le_bytes());
        }
        ViewerLocalMsg::MouseUp { display_idx, button, x_norm, y_norm } => {
            let b = if button == "right" { 2 } else if button == "middle" { 1 } else { 0 };
            out.push(InnerMsgType::MouseBtn as u8);
            out.push(display_idx);
            out.push(b);
            out.push(0);
            out.extend_from_slice(&x_norm.to_le_bytes());
            out.extend_from_slice(&y_norm.to_le_bytes());
        }
        ViewerLocalMsg::MouseWheel { delta_y } => {
            out.push(InnerMsgType::MouseWheel as u8);
            let dy = (delta_y.round() as i32).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
            out.extend_from_slice(&dy.to_le_bytes());
        }
        ViewerLocalMsg::KeyDown { code } => {
            let b = code.as_bytes();
            let len = b.len().min(64) as u8;
            out.push(InnerMsgType::KeyEvent as u8);
            out.push(1);
            out.push(len);
            out.extend_from_slice(&b[..len as usize]);
        }
        ViewerLocalMsg::KeyUp { code } => {
            let b = code.as_bytes();
            let len = b.len().min(64) as u8;
            out.push(InnerMsgType::KeyEvent as u8);
            out.push(0);
            out.push(len);
            out.extend_from_slice(&b[..len as usize]);
        }
        ViewerLocalMsg::Shortcut { name } => {
            let id = match name.as_str() {
                "win-d" => 1,
                "alt-tab" => 2,
                "ctrl-alt-del" => 3,
                "lock-screen" => 4,
                "cmd-tab" => 5,
                _ => return None,
            };
            out.push(InnerMsgType::Shortcut as u8);
            out.push(id);
        }
        ViewerLocalMsg::SwitchDisplay { display_index } => {
            out.push(InnerMsgType::SwitchDisplay as u8);
            out.push(display_index);
        }
        ViewerLocalMsg::ClipboardSync { text } => {
            let b = text.as_bytes();
            if b.is_empty() {
                return None;
            }
            // Keep within single UDP datagram MTU alongside encryption overhead
            let mut end = b.len().min(1200);
            while end > 0 && !text.is_char_boundary(end) {
                end -= 1;
            }
            if end == 0 {
                return None;
            }
            out.push(InnerMsgType::ClipboardText as u8);
            out.extend_from_slice(&b[..end]);
        }
        ViewerLocalMsg::ClipboardFileOffer { .. } | ViewerLocalMsg::SubscribeDisplay { .. } => return None,
        ViewerLocalMsg::Bitrate { kbps, fps, scale_pct } => {
            out.push(InnerMsgType::BitrateHint as u8);
            out.extend_from_slice(&kbps.to_le_bytes());
            out.push(fps.unwrap_or(60));
            out.push(scale_pct.unwrap_or(100));
        }
        ViewerLocalMsg::Keyframe => {
            out.push(InnerMsgType::KeyframeReq as u8);
        }
    }
    Some(out)
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
