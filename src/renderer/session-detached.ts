const params = new URLSearchParams(window.location.search);
const wsPort = Number(params.get('wsPort') || 0);
const displayIndex = Number(params.get('displayIndex') || 0);
const dispName = params.get('name') || `屏幕 ${displayIndex + 1}`;
const dispRes = params.get('res') || '';
const hostName = params.get('hostName') || '远程设备';

document.title = `${hostName} - ${dispName}${dispRes ? ` (${dispRes})` : ''}`;

const canvas = document.getElementById('nativeCanvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

let ws: WebSocket | null = null;
let decoder: VideoDecoder | null = null;
let awaitingKey = true;
let configured = false;
let hwErrors = 0;

function getNormalizedCoords(e: MouseEvent): { xNorm: number; yNorm: number } | null {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const x = (e.clientX - rect.left) / rect.width;
  const y = (e.clientY - rect.top) / rect.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { xNorm: x, yNorm: y };
}

async function startDetachedStream(): Promise<void> {
  if (!wsPort) return;
  let selectedCodec = 'avc1.42C032';
  for (const cand of ['avc1.640033', 'avc1.640032', 'avc1.42C033', 'avc1.42C032', 'avc1.42E02A', 'avc1.42002A', 'avc1.420028', 'avc1.4D002A']) {
    try {
      const sup = await VideoDecoder.isConfigSupported({
        codec: cand,
        hardwareAcceleration: 'prefer-hardware',
        optimizeForLatency: true,
      });
      if (sup.supported) {
        selectedCodec = cand;
        break;
      }
    } catch {
      // try next
    }
  }

  const ensureConfigured = () => {
    if (!decoder || decoder.state === 'closed') {
      decoder = new VideoDecoder({
        output: (frame) => {
          hwErrors = 0;
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
          }
          if (ctx) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
          }
          frame.close();
        },
        error: () => {
          hwErrors += 1;
          try { decoder?.close(); } catch { /* ignore */ }
          decoder = null;
          configured = false;
          awaitingKey = true;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'subscribe-display', displayIndex }));
          }
        },
      });
    }
    if (!configured && decoder.state === 'unconfigured') {
      decoder.configure({
        codec: selectedCodec,
        hardwareAcceleration: hwErrors >= 2 ? 'prefer-software' : 'prefer-hardware',
        optimizeForLatency: true,
      });
      configured = true;
    }
  };

  ws = new WebSocket(`ws://127.0.0.1:${wsPort}`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    ws?.send(JSON.stringify({ type: 'subscribe-display', displayIndex }));
    canvas.focus();
  };
  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'cursor' && typeof msg.shape === 'string') {
          canvas.style.cursor = msg.shape || 'default';
        }
      } catch {
        /* ignore */
      }
      return;
    }
    const buf = new Uint8Array(ev.data as ArrayBuffer);
    if (buf.length < 10 || buf[0] !== 0x01) return;
    const isKey = buf[1] === 1;
    const fid = buf[6] | (buf[7] << 8) | (buf[8] << 16) | (buf[9] << 24);
    const nalu = buf.subarray(10);
    if (awaitingKey && !isKey) return;
    if (isKey) awaitingKey = false;
    ensureConfigured();
    if (!decoder || decoder.state !== 'configured') return;
    if (decoder.decodeQueueSize > 2 && !isKey) return;
    try {
      decoder.decode(new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: fid * 16667,
        data: nalu,
      }));
    } catch {
      awaitingKey = true;
    }
  };
}

let lastMoveAt = 0;
canvas.addEventListener('mousemove', (e) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const now = performance.now();
  if (now - lastMoveAt < 8) return;
  lastMoveAt = now;
  const c = getNormalizedCoords(e);
  if (!c) return;
  ws.send(JSON.stringify({ type: 'mouse-move', display_idx: displayIndex, xNorm: c.xNorm, yNorm: c.yNorm }));
});
canvas.addEventListener('mousedown', (e) => {
  canvas.focus();
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const c = getNormalizedCoords(e);
  if (!c) return;
  const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
  ws.send(JSON.stringify({ type: 'mouse-down', display_idx: displayIndex, button, xNorm: c.xNorm, yNorm: c.yNorm }));
});
canvas.addEventListener('mouseup', (e) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const c = getNormalizedCoords(e);
  if (!c) return;
  const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
  ws.send(JSON.stringify({ type: 'mouse-up', display_idx: displayIndex, button, xNorm: c.xNorm, yNorm: c.yNorm }));
});
canvas.addEventListener('wheel', (e) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  e.preventDefault();
  ws.send(JSON.stringify({ type: 'mouse-wheel', deltaY: e.deltaY }));
}, { passive: false });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

window.addEventListener('keydown', (e) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  e.preventDefault();
  ws.send(JSON.stringify({ type: 'key-down', code: e.code }));
});
window.addEventListener('keyup', (e) => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  e.preventDefault();
  ws.send(JSON.stringify({ type: 'key-up', code: e.code }));
});
window.addEventListener('blur', () => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  for (const code of ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']) {
    ws.send(JSON.stringify({ type: 'key-up', code }));
  }
});
window.addEventListener('beforeunload', () => {
  try { ws?.close(); } catch { /* ignore */ }
  try { decoder?.close(); } catch { /* ignore */ }
});

void startDetachedStream();
