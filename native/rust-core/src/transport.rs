use crate::protocol::{
    build_stun_binding_request, parse_stun_mapped_addr, OuterPacketType, SessionCipher, WIRE_MAGIC,
};
use futures_util::{SinkExt, StreamExt};
use std::net::{SocketAddr, UdpSocket as StdUdpSocket};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tokio_tungstenite::{connect_async, tungstenite::Message};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum LinkMode {
    Connecting,
    P2pUdp,
    RelayWs,
    RelayUdp,
}

impl LinkMode {
    pub fn as_str(self) -> &'static str {
        match self {
            LinkMode::Connecting => "connecting",
            LinkMode::P2pUdp => "p2p",
            LinkMode::RelayWs => "relay-ws",
            LinkMode::RelayUdp => "relay-udp",
        }
    }
}

pub struct Transport {
    cipher: Arc<SessionCipher>,
    session_id_bytes: [u8; 16],
    role: u8, // 1 = host, 2 = viewer
    udp: Arc<UdpSocket>,
    p2p_peer: Arc<Mutex<Option<SocketAddr>>>,
    p2p_ready: Arc<AtomicBool>,
    udp_relay_addr: Option<SocketAddr>,
    udp_relay_ready: Arc<AtomicBool>,
    ws_tx: mpsc::Sender<Vec<u8>>,
    ws_ready: Arc<AtomicBool>,
    send_seq: AtomicU64,
    peer_candidates: Arc<Mutex<Vec<SocketAddr>>>,
    self_public_ip: Arc<Mutex<Option<String>>>,
    peer_ip_hint: Arc<Mutex<Option<String>>>,
}

impl Transport {
    pub async fn start(
        session_id: &str,
        secret: &str,
        is_host: bool,
        relay_ws_url: &str,
        udp_relay: Option<SocketAddr>,
        stun_addr: Option<SocketAddr>,
        on_inner: impl Fn(Vec<u8>) + Send + Sync + 'static,
        on_endpoints: impl Fn(Vec<String>) + Send + Sync + 'static,
    ) -> Result<Arc<Self>, String> {
        let mut sid_bytes = [0u8; 16];
        let src = session_id.as_bytes();
        let copy_len = src.len().min(16);
        sid_bytes[..copy_len].copy_from_slice(&src[..copy_len]);

        let bind_addr: SocketAddr = "0.0.0.0:0".parse().unwrap();
        let sock = socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::DGRAM, Some(socket2::Protocol::UDP))
            .map_err(|e| format!("create udp socket: {e}"))?;
        let _ = sock.set_recv_buffer_size(4 * 1024 * 1024);
        let _ = sock.set_send_buffer_size(4 * 1024 * 1024);
        sock.set_nonblocking(true).map_err(|e| format!("set_nonblocking: {e}"))?;
        sock.bind(&socket2::SockAddr::from(bind_addr))
            .map_err(|e| format!("bind udp: {e}"))?;
        let std_udp: StdUdpSocket = sock.into();
        let udp = Arc::new(UdpSocket::from_std(std_udp).map_err(|e| format!("tokio udp: {e}"))?);
        let local_port = udp.local_addr().map(|a| a.port()).unwrap_or(0);

        let (ws_tx, mut ws_rx) = mpsc::channel::<Vec<u8>>(4096);
        let cipher = Arc::new(SessionCipher::from_secret(secret));
        let p2p_peer = Arc::new(Mutex::new(None));
        let p2p_ready = Arc::new(AtomicBool::new(false));
        let last_udp_rx_ms = Arc::new(AtomicU64::new(0));
        let udp_relay_ready = Arc::new(AtomicBool::new(false));
        let ws_ready = Arc::new(AtomicBool::new(false));
        let peer_candidates = Arc::new(Mutex::new(Vec::new()));
        let self_public_ip = Arc::new(Mutex::new(None));
        let peer_ip_hint = Arc::new(Mutex::new(None));

        let transport = Arc::new(Self {
            cipher: cipher.clone(),
            session_id_bytes: sid_bytes,
            role: if is_host { 1 } else { 2 },
            udp: udp.clone(),
            p2p_peer: p2p_peer.clone(),
            p2p_ready: p2p_ready.clone(),
            udp_relay_addr: udp_relay,
            udp_relay_ready: udp_relay_ready.clone(),
            ws_tx,
            ws_ready: ws_ready.clone(),
            send_seq: AtomicU64::new(1),
            peer_candidates: peer_candidates.clone(),
            self_public_ip: self_public_ip.clone(),
            peer_ip_hint: peer_ip_hint.clone(),
        });

        // Gather local LAN endpoints + STUN public endpoint
        let on_inner = Arc::new(on_inner);
        let on_ep = Arc::new(on_endpoints);

        // Emit LAN candidates right away
        {
            let mut eps = collect_lan_ips()
                .into_iter()
                .map(|ip| format!("{ip}:{local_port}"))
                .collect::<Vec<_>>();
            if let Some(stun) = stun_addr {
                let mut tx_id = [0u8; 12];
                for (i, b) in sid_bytes[..12].iter().enumerate() {
                    tx_id[i] = *b;
                }
                let req = build_stun_binding_request(tx_id);
                let _ = udp.send_to(&req, stun).await;
            }
            if !eps.is_empty() {
                on_ep(eps.split_off(0));
            }
        }

        // UDP receive loop (STUN responses, Punch/PunchAck, EncryptedDirect, RelayEnvelope)
        {
            let udp_rx = udp.clone();
            let cipher_rx = cipher.clone();
            let p2p_peer_rx = p2p_peer.clone();
            let p2p_ready_rx = p2p_ready.clone();
            let last_udp_rx_cb = last_udp_rx_ms.clone();
            let udp_relay_ready_rx = udp_relay_ready.clone();
            let self_pub_rx = self_public_ip.clone();
            let on_inner_udp = on_inner.clone();
            let on_ep_udp = on_ep.clone();

            tokio::spawn(async move {
                let mut buf = vec![0u8; 4096];
                loop {
                    let Ok((n, from)) = udp_rx.recv_from(&mut buf).await else {
                        break;
                    };
                    let pkt = &buf[..n];

                    // STUN Binding Response
                    if let Some(mapped) = parse_stun_mapped_addr(pkt) {
                        if let Ok(mut g) = self_pub_rx.lock() {
                            *g = Some(mapped.ip().to_string());
                        }
                        on_ep_udp(vec![mapped.to_string()]);
                        continue;
                    }

                    if n < 4 || pkt[0..2] != WIRE_MAGIC {
                        continue;
                    }
                    let ptype = pkt[2];

                    if ptype == OuterPacketType::UdpPeerAddr as u8 && n >= 26 {
                        udp_relay_ready_rx.store(true, Ordering::Relaxed);
                        if n >= 32 && (pkt[26] != 0 || pkt[27] != 0) {
                            let port = u16::from_be_bytes([pkt[30], pkt[31]]);
                            if port > 0 {
                                let p_addr = SocketAddr::new(
                                    std::net::Ipv4Addr::new(pkt[26], pkt[27], pkt[28], pkt[29]).into(),
                                    port,
                                );
                                let _ = udp_rx.send_to(&build_punch(sid_bytes, false), p_addr).await;
                            }
                        }
                        continue;
                    }

                    if ptype == OuterPacketType::UdpPunch as u8 && n >= 20 && pkt[4..20] == sid_bytes {
                        // Receiving UdpPunch only proves inbound peer->self; reply with Ack and wait for
                        // bidirectional confirmation (UdpPunchAck or EncryptedDirect) before flipping p2p_ready.
                        if let Ok(mut g) = p2p_peer_rx.lock() {
                            if g.is_none() {
                                *g = Some(from);
                            }
                        }
                        let ack = build_punch(sid_bytes, true);
                        let _ = udp_rx.send_to(&ack, from).await;
                        continue;
                    }

                    if ptype == OuterPacketType::UdpPunchAck as u8 && n >= 20 && pkt[4..20] == sid_bytes {
                        if let Ok(mut g) = p2p_peer_rx.lock() {
                            *g = Some(from);
                        }
                        last_udp_rx_cb.store(now_ms(), Ordering::Relaxed);
                        p2p_ready_rx.store(true, Ordering::Relaxed);
                        continue;
                    }

                    if ptype == OuterPacketType::EncryptedDirect as u8 && n > 4 {
                        if let Ok(mut g) = p2p_peer_rx.lock() {
                            *g = Some(from);
                        }
                        last_udp_rx_cb.store(now_ms(), Ordering::Relaxed);
                        p2p_ready_rx.store(true, Ordering::Relaxed);
                        if let Some(plain) = cipher_rx.decrypt(&pkt[4..]) {
                            on_inner_udp(plain);
                        }
                        continue;
                    }

                    if ptype == OuterPacketType::RelayEnvelope as u8 && n > 20 {
                        udp_relay_ready_rx.store(true, Ordering::Relaxed);
                        if let Some(plain) = cipher_rx.decrypt(&pkt[20..]) {
                            on_inner_udp(plain);
                        }
                    }
                }
            });
        }

        // Hole-punch periodic task
        {
            let udp_p = udp.clone();
            let cands = peer_candidates.clone();
            let p2p_ok = p2p_ready.clone();
            let last_udp_p = last_udp_rx_ms.clone();
            let p2p_peer_p = p2p_peer.clone();
            let role = transport.role;
            tokio::spawn(async move {
                let mut tick = 0u32;
                loop {
                    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                    tick += 1;
                    if p2p_ok.load(Ordering::Relaxed) {
                        let last_rx = last_udp_p.load(Ordering::Relaxed);
                        if last_rx > 0 && now_ms().saturating_sub(last_rx) > 2500 {
                            // UDP path went silent (NAT timeout/firewall): downgrade cleanly to relay while re-punching
                            p2p_ok.store(false, Ordering::Relaxed);
                        } else if tick % 12 == 0 {
                            let target = p2p_peer_p.lock().ok().and_then(|g| *g);
                            if let Some(addr) = target {
                                let _ = udp_p.send_to(&build_punch(sid_bytes, false), addr).await;
                            }
                        }
                        if p2p_ok.load(Ordering::Relaxed) {
                            continue;
                        }
                    }
                    if let Some(ur) = udp_relay {
                        let mut reg = Vec::with_capacity(21);
                        reg.extend_from_slice(&WIRE_MAGIC);
                        reg.push(OuterPacketType::UdpRegister as u8);
                        reg.push(0);
                        reg.extend_from_slice(&sid_bytes);
                        reg.push(role);
                        let _ = udp_p.send_to(&reg, ur).await;
                    }
                    let list = cands.lock().map(|g| g.clone()).unwrap_or_default();
                    let punch = build_punch(sid_bytes, false);
                    for addr in list {
                        let _ = udp_p.send_to(&punch, addr).await;
                    }
                }
            });
        }

        // WebSocket /relay connection (zero-wait encrypted fallback over TCP_NODELAY)
        {
            let relay_url = format!(
                "{}?sid={}&role={}",
                relay_ws_url.trim_end_matches('/'),
                session_id,
                if is_host { "host" } else { "viewer" }
            );
            let ws_ready_c = ws_ready.clone();
            let cipher_ws = cipher.clone();
            let on_inner_ws = on_inner.clone();

            tokio::spawn(async move {
                loop {
                    if let Ok((ws_stream, _)) = connect_async(&relay_url).await {
                        ws_ready_c.store(true, Ordering::Relaxed);
                        let (mut sink, mut stream) = ws_stream.split();
                        loop {
                            tokio::select! {
                                Some(bin) = ws_rx.recv() => {
                                    if sink.send(Message::Binary(bin)).await.is_err() {
                                        break;
                                    }
                                }
                                msg = stream.next() => {
                                    match msg {
                                        Some(Ok(Message::Binary(bin))) => {
                                            if bin.len() > 20 && bin[0..2] == WIRE_MAGIC {
                                                if let Some(plain) = cipher_ws.decrypt(&bin[20..]) {
                                                    on_inner_ws(plain);
                                                }
                                            } else if let Some(plain) = cipher_ws.decrypt(&bin) {
                                                on_inner_ws(plain);
                                            }
                                        }
                                        Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                                        _ => {}
                                    }
                                }
                            }
                        }
                        ws_ready_c.store(false, Ordering::Relaxed);
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
                    while ws_rx.try_recv().is_ok() {}
                }
            });
        }

        Ok(transport)
    }

    pub fn add_peer_endpoints(&self, endpoints: &[String]) {
        if let Ok(mut g) = self.peer_candidates.lock() {
            for s in endpoints {
                if let Ok(addr) = s.parse::<SocketAddr>() {
                    if !g.contains(&addr) {
                        g.push(addr);
                    }
                    if let Ok(mut hint) = self.peer_ip_hint.lock() {
                        let ip_str = addr.ip().to_string();
                        let is_private = match addr.ip() {
                            std::net::IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local(),
                            std::net::IpAddr::V6(v6) => v6.is_loopback(),
                        };
                        if hint.is_none() || !is_private {
                            *hint = Some(ip_str);
                        }
                    }
                }
            }
        }
    }

    pub fn self_ip(&self) -> String {
        if let Ok(g) = self.self_public_ip.lock() {
            if let Some(ip) = g.as_ref() {
                return ip.clone();
            }
        }
        collect_lan_ips().into_iter().next().unwrap_or_else(|| "127.0.0.1".to_string())
    }

    pub fn peer_ip(&self) -> String {
        if self.p2p_ready.load(Ordering::Relaxed) {
            if let Ok(g) = self.p2p_peer.lock() {
                if let Some(addr) = *g {
                    return addr.ip().to_string();
                }
            }
        }
        if let Ok(g) = self.peer_ip_hint.lock() {
            if let Some(ip) = g.as_ref() {
                return ip.clone();
            }
        }
        String::new()
    }

    pub fn mode(&self) -> LinkMode {
        if self.p2p_ready.load(Ordering::Relaxed) {
            LinkMode::P2pUdp
        } else if self.udp_relay_ready.load(Ordering::Relaxed) {
            LinkMode::RelayUdp
        } else if self.ws_ready.load(Ordering::Relaxed) {
            LinkMode::RelayWs
        } else {
            LinkMode::Connecting
        }
    }

    pub async fn send_inner(&self, plain: &[u8]) {
        let seq = self.send_seq.fetch_add(1, Ordering::Relaxed);
        let enc = self.cipher.encrypt(seq, plain);

        if self.p2p_ready.load(Ordering::Relaxed) {
            let target = self.p2p_peer.lock().ok().and_then(|g| *g);
            if let Some(addr) = target {
                let mut pkt = Vec::with_capacity(4 + enc.len());
                pkt.extend_from_slice(&WIRE_MAGIC);
                pkt.push(OuterPacketType::EncryptedDirect as u8);
                pkt.push(0);
                pkt.extend_from_slice(&enc);
                if self.udp.send_to(&pkt, addr).await.is_ok() {
                    return;
                }
            }
        }

        let mut env = Vec::with_capacity(20 + enc.len());
        env.extend_from_slice(&WIRE_MAGIC);
        env.push(OuterPacketType::RelayEnvelope as u8);
        env.push(0);
        env.extend_from_slice(&self.session_id_bytes);
        env.extend_from_slice(&enc);

        if self.udp_relay_ready.load(Ordering::Relaxed) {
            if let Some(ur) = self.udp_relay_addr {
                if self.udp.send_to(&env, ur).await.is_ok() {
                    return;
                }
            }
        }

        if self.ws_ready.load(Ordering::Relaxed) {
            let _ = self.ws_tx.send(env).await;
        }
    }

    /// Reliable ordered send over TCP_NODELAY WebSocket relay (fallback to P2P UDP if relay unavailable)
    pub async fn send_reliable(&self, plain: &[u8]) {
        if self.ws_ready.load(Ordering::Relaxed) {
            let seq = self.send_seq.fetch_add(1, Ordering::Relaxed);
            let enc = self.cipher.encrypt(seq, plain);
            let mut env = Vec::with_capacity(20 + enc.len());
            env.extend_from_slice(&WIRE_MAGIC);
            env.push(OuterPacketType::RelayEnvelope as u8);
            env.push(0);
            env.extend_from_slice(&self.session_id_bytes);
            env.extend_from_slice(&enc);
            if self.ws_tx.send(env).await.is_ok() {
                return;
            }
        }
        self.send_inner(plain).await;
    }
}

fn build_punch(sid: [u8; 16], ack: bool) -> Vec<u8> {
    let mut pkt = Vec::with_capacity(20);
    pkt.extend_from_slice(&WIRE_MAGIC);
    pkt.push(if ack {
        OuterPacketType::UdpPunchAck as u8
    } else {
        OuterPacketType::UdpPunch as u8
    });
    pkt.push(0);
    pkt.extend_from_slice(&sid);
    pkt
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn collect_lan_ips() -> Vec<String> {
    let mut out = Vec::new();
    // Standard UDP connect trick discovers primary outbound LAN IP cleanly without OS-specific netlink code
    if let Ok(sock) = StdUdpSocket::bind("0.0.0.0:0") {
        if sock.connect("223.5.5.5:53").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                if !addr.ip().is_loopback() && addr.ip().is_ipv4() {
                    out.push(addr.ip().to_string());
                }
            }
        }
    }
    out
}
