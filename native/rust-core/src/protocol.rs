use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Nonce,
};
use sha2::{Digest, Sha256};

pub const WIRE_MAGIC: [u8; 2] = *b"XF";
pub const MAX_CHUNK_PAYLOAD: usize = 1150;
pub const FEC_GROUP_SIZE: usize = 8;

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OuterPacketType {
    UdpRegister = 0x01,
    UdpPeerAddr = 0x02,
    UdpPunch = 0x03,
    UdpPunchAck = 0x04,
    RelayEnvelope = 0x10,
    EncryptedDirect = 0x11,
}

#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InnerMsgType {
    VideoChunk = 0x20,
    VideoNack = 0x21,
    KeyframeReq = 0x22,
    BitrateHint = 0x23,
    VideoFec = 0x24,
    VideoChunkEx = 0x25,
    VideoFecEx = 0x26,
    KeyframeReqEx = 0x27,
    LosslessChunk = 0x28,
    MouseMove = 0x30,
    MouseBtn = 0x31,
    MouseWheel = 0x32,
    KeyEvent = 0x33,
    Shortcut = 0x34,
    SwitchDisplay = 0x35,
    ExtraDisplayReq = 0x36,
    CursorUpdate = 0x40,
    ClipboardText = 0x41,
    ClipboardFileOffer = 0x42,
    ClipboardFilePull = 0x43,
    ClipboardFileData = 0x44,
    Ping = 0x50,
    Pong = 0x51,
}

pub struct SessionCipher {
    cipher: ChaCha20Poly1305,
}

impl SessionCipher {
    pub fn from_secret(secret: &str) -> Self {
        let mut hasher = Sha256::new();
        hasher.update(b"xfreedesk-native-v1:");
        hasher.update(secret.as_bytes());
        let key_bytes = hasher.finalize();
        let cipher = ChaCha20Poly1305::new_from_slice(&key_bytes).expect("32-byte key");
        Self { cipher }
    }

    pub fn encrypt(&self, seq: u64, plaintext: &[u8]) -> Vec<u8> {
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes[4..12].copy_from_slice(&seq.to_le_bytes());
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ct = self.cipher.encrypt(nonce, plaintext).expect("aead encrypt");
        let mut out = Vec::with_capacity(8 + ct.len());
        out.extend_from_slice(&seq.to_le_bytes());
        out.extend_from_slice(&ct);
        out
    }

    pub fn decrypt(&self, packet: &[u8]) -> Option<Vec<u8>> {
        if packet.len() < 8 + 16 {
            return None;
        }
        let mut nonce_bytes = [0u8; 12];
        nonce_bytes[4..12].copy_from_slice(&packet[..8]);
        let nonce = Nonce::from_slice(&nonce_bytes);
        self.cipher.decrypt(nonce, &packet[8..]).ok()
    }
}

/// Parse RFC 5389 STUN Binding Response XOR-MAPPED-ADDRESS (0x0020) or MAPPED-ADDRESS (0x0001)
pub fn parse_stun_mapped_addr(buf: &[u8]) -> Option<std::net::SocketAddr> {
    if buf.len() < 20 {
        return None;
    }
    // Check Binding Success Response (0x0101) and magic cookie 0x2112A442
    if buf[0] != 0x01 || buf[1] != 0x01 || buf[4..8] != [0x21, 0x12, 0xa4, 0x42] {
        return None;
    }
    let msg_len = u16::from_be_bytes([buf[2], buf[3]]) as usize;
    let end = (20 + msg_len).min(buf.len());
    let mut pos = 20;
    let mut fallback: Option<std::net::SocketAddr> = None;

    while pos + 4 <= end {
        let attr_type = u16::from_be_bytes([buf[pos], buf[pos + 1]]);
        let attr_len = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]) as usize;
        pos += 4;
        if pos + attr_len > end {
            break;
        }
        let val = &buf[pos..pos + attr_len];
        if attr_type == 0x0020 && attr_len >= 8 && val[1] == 0x01 {
            let xport = u16::from_be_bytes([val[2], val[3]]) ^ 0x2112;
            let ip = std::net::Ipv4Addr::new(
                val[4] ^ 0x21,
                val[5] ^ 0x12,
                val[6] ^ 0xa4,
                val[7] ^ 0x42,
            );
            return Some(std::net::SocketAddr::new(ip.into(), xport));
        }
        if attr_type == 0x0001 && attr_len >= 8 && val[1] == 0x01 {
            let port = u16::from_be_bytes([val[2], val[3]]);
            let ip = std::net::Ipv4Addr::new(val[4], val[5], val[6], val[7]);
            fallback = Some(std::net::SocketAddr::new(ip.into(), port));
        }
        let padded = (attr_len + 3) & !3;
        pos += padded;
    }
    fallback
}

pub fn build_stun_binding_request(tx_id: [u8; 12]) -> [u8; 20] {
    let mut req = [0u8; 20];
    req[0] = 0x00;
    req[1] = 0x01; // Binding Request
    req[4..8].copy_from_slice(&[0x21, 0x12, 0xa4, 0x42]);
    req[8..20].copy_from_slice(&tx_id);
    req
}
