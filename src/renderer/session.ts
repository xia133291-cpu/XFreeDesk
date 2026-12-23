import type { QualityPresetId, RemoteInputEvent } from '../shared/types';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:121.41.198.211:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  {
    urls: ['turn:121.41.198.211:3478?transport=udp', 'turn:121.41.198.211:3478?transport=tcp'],
    username: 'xfreedesk',
    credential: 'xfreedesk2026',
  },
];

let config: {
  hostId: string;
  hostName: string;
  hostPlatform: string;
  deviceId: string;
  quality: QualityPresetId;
  viewOnly: boolean;
  turnServer?: { urls: string; username?: string; credential?: string };
} | null = null;

let viewerPc: RTCPeerConnection | null = null;
let controlChannel: RTCDataChannel | null = null;
let mouseChannel: RTCDataChannel | null = null;
let fileChannel: RTCDataChannel | null = null;
const fileDataChannels: RTCDataChannel[] = [];
let onMultiDataChunk: ((buf: Uint8Array) => void) | null = null;

function registerFileDataLane(ch: RTCDataChannel): void {
  ch.binaryType = 'arraybuffer';
  if (!fileDataChannels.includes(ch)) fileDataChannels.push(ch);
  ch.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer && onMultiDataChunk) {
      onMultiDataChunk(new Uint8Array(ev.data));
    }
  };
  ch.onclose = () => {
    const i = fileDataChannels.indexOf(ch);
    if (i !== -1) fileDataChannels.splice(i, 1);
  };
}
let pendingIce: RTCIceCandidateInit[] = [];
let statsTimer: number | null = null;
let durationTimer: number | null = null;
let sessionStartMs = 0;
let lastBytes = 0;
let lastTs = 0;

function formatId(id: string): string {
  return id.replace(/\s+/g, '').replace(/(\d{3})(?=\d)/g, '$1 ');
}

function showToast(text: string, type: 'info' | 'success' | 'error' = 'info'): void {
  const el = document.createElement('div');
  el.className = `toast-item ${type}`;
  el.textContent = text;
  $('toastContainer').appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function optimizeMediaSdp(sdp: string): string {
  let out = sdp.replace(/a=fmtp:(\d+) (.*)/g, (match, pt, params) => {
    if (params.includes('minptime') || params.includes('useinbandfec')) {
      return `a=fmtp:${pt} ${params};stereo=1;maxaveragebitrate=510000;ptime=10;minptime=10`;
    }
    return match;
  });
  out = out.replace(/(m=video .*?\r\n(?:c=.*\r\n)?)/, '$1b=AS:150000\r\n');
  const videoPts: string[] = [];
  out.replace(/a=rtpmap:(\d+) (?:VP9|VP8|H264|AV1)\/90000\r\n/g, (_m, pt) => {
    videoPts.push(pt);
    return _m;
  });
  const bitrateFmtp = 'x-google-min-bitrate=6000;x-google-start-bitrate=25000;x-google-max-bitrate=150000';
  for (const pt of videoPts) {
    const fmtpRe = new RegExp(`(a=fmtp:${pt} )([^\\r\\n]+)(\\r\\n)`);
    if (fmtpRe.test(out)) {
      out = out.replace(fmtpRe, `$1$2;${bitrateFmtp}$3`);
    } else {
      const rtpmapRe = new RegExp(`(a=rtpmap:${pt} [^\\r\\n]+\\r\\n)`);
      out = out.replace(rtpmapRe, `$1a=fmtp:${pt} ${bitrateFmtp}\r\n`);
    }
  }
  return out;
}

let privacyActive = false;

function syncPrivacyButtonUi(enabled: boolean): void {
  privacyActive = enabled;
  const btn = document.getElementById('tbPrivacyScreen');
  if (btn) {
    btn.classList.toggle('privacy-on', enabled);
    btn.innerHTML = enabled
      ? '<i data-lucide="eye-off" class="ico-xs"></i> 隐私屏: 已开启'
      : '<i data-lucide="eye" class="ico-xs"></i> 隐私屏: 关';
  }
  const badge = document.getElementById('sessPrivacyBadge');
  if (badge) badge.classList.toggle('hidden', !enabled);
  (window as any).lucide?.createIcons();
}

function sendControl(ev: RemoteInputEvent): void {
  if (!$<HTMLInputElement>('tbEnableControl').checked) return;
  if (controlChannel && controlChannel.readyState === 'open') {
    controlChannel.send(JSON.stringify(ev));
  }
}

function sendSessionCommand(ev: RemoteInputEvent): void {
  if (controlChannel && controlChannel.readyState === 'open') {
    controlChannel.send(JSON.stringify(ev));
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

let activeFileCtrl: { name: string; sent: number; total: number; speedBps?: number; paused: boolean; cancelled: boolean } | null = null;

function updateFileTransferUi(name: string, sent: number, total: number, savedPath?: string, speedBps?: number): void {
  const box = $('fileTransferStatus');
  box.classList.remove('hidden');
  const pct = total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 100;
  const isTransferring = !savedPath && activeFileCtrl && !activeFileCtrl.cancelled && sent < total;
  const rateStr = speedBps && speedBps > 0 ? ` · ${formatSpeed(speedBps)}` : '';
  const statusLabel = activeFileCtrl?.cancelled
    ? '已取消'
    : savedPath
      ? `已完成 · ${formatFileSize(total)}`
      : activeFileCtrl?.paused
        ? `已暂停 · ${pct}%`
        : `${pct}% · ${formatFileSize(sent)} / ${formatFileSize(total)}${rateStr}`;
  box.innerHTML = `
    <div class="sfd-status-row">
      <strong title="${name}">${name}</strong>
      <span>${statusLabel}</span>
    </div>
    <div class="sfd-progress-track"><div class="sfd-progress-bar" style="width:${pct}%"></div></div>
    ${
      isTransferring
        ? `<div class="tq-actions" style="margin-top:4px;justify-content:flex-end;">
             <button type="button" id="btnDrawerPause" class="tq-btn">${activeFileCtrl?.paused ? '继续' : '暂停'}</button>
             <button type="button" id="btnDrawerCancel" class="tq-btn danger">取消</button>
           </div>`
        : ''
    }
    ${savedPath ? `<div class="sfd-status-path">已保存至: ${savedPath}</div>` : ''}
  `;
  const pBtn = document.getElementById('btnDrawerPause');
  if (pBtn && activeFileCtrl) {
    pBtn.onclick = () => {
      if (!activeFileCtrl) return;
      activeFileCtrl.paused = !activeFileCtrl.paused;
      updateFileTransferUi(activeFileCtrl.name, activeFileCtrl.sent, activeFileCtrl.total);
    };
  }
  const cBtn = document.getElementById('btnDrawerCancel');
  if (cBtn && activeFileCtrl) {
    cBtn.onclick = () => {
      if (!activeFileCtrl) return;
      activeFileCtrl.cancelled = true;
      activeFileCtrl.paused = false;
      if (fileChannel && fileChannel.readyState === 'open') {
        try { fileChannel.send(JSON.stringify({ type: 'file-cancel', name: activeFileCtrl.name })); } catch { /* ignore */ }
      }
      updateFileTransferUi(activeFileCtrl.name, activeFileCtrl.sent, activeFileCtrl.total);
    };
  }
}

function fastYield(): Promise<void> {
  return new Promise<void>((resolve) => {
    const mc = new MessageChannel();
    mc.port1.onmessage = () => resolve();
    mc.port2.postMessage(null);
  });
}

async function waitChannelDrain(ch: RTCDataChannel, highWaterBytes: number): Promise<boolean> {
  if (ch.readyState !== 'open') return false;
  if (ch.bufferedAmount <= highWaterBytes) return true;
  ch.bufferedAmountLowThreshold = Math.min(2 * 1024 * 1024, Math.floor(highWaterBytes / 2));
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      ch.removeEventListener('bufferedamountlow', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, 25);
    ch.addEventListener('bufferedamountlow', finish, { once: true });
  });
  return ch.readyState === 'open';
}

async function streamFileToRemote(name: string, bytes: Uint8Array, clipboardPaste = false, clipboardPreload = false, relativePath?: string): Promise<void> {
  if (!fileChannel || fileChannel.readyState !== 'open') {
    if (!clipboardPreload) showToast('文件通道尚未就绪', 'error');
    return;
  }
  if (!clipboardPreload) {
    showToast(clipboardPaste ? `正在传输粘贴文件：${name}` : `正在传输文件：${name}`, 'info');
  }
  if (!clipboardPaste && !clipboardPreload) {
    activeFileCtrl = { name, sent: 0, total: bytes.byteLength, speedBps: 0, paused: false, cancelled: false };
    updateFileTransferUi(name, 0, bytes.byteLength);
  }
  const openLanes = fileDataChannels.filter((c) => c.readyState === 'open');
  const useMulti = !clipboardPaste && !clipboardPreload && openLanes.length >= 2 && bytes.byteLength >= 256 * 1024;
  fileChannel.send(JSON.stringify({ type: 'file-start', name, size: bytes.byteLength, multi: useMulti, clipboardPaste, clipboardPreload, relativePath }));
  if (useMulti) {
    const chunkSize = 56 * 1024;
    const laneHighWater = 1024 * 1024;
    let nextOffset = 0;
    let completedBytes = 0;
    let lastUiUpdate = 0;
    let lastSpeedMs = performance.now();
    let lastSpeedBytes = 0;
    let aborted = false;

    const runLane = async (lane: RTCDataChannel) => {
      lane.bufferedAmountLowThreshold = 512 * 1024;
      let lastYield = performance.now();
      let failCount = 0;
      while (!aborted) {
        if (activeFileCtrl?.cancelled) { aborted = true; return; }
        while (activeFileCtrl?.paused && !activeFileCtrl?.cancelled) {
          if (lane.readyState !== 'open') { aborted = true; return; }
          await new Promise((r) => setTimeout(r, 120));
          lastSpeedMs = performance.now();
          lastSpeedBytes = completedBytes;
        }
        if (activeFileCtrl?.cancelled || aborted) { aborted = true; return; }
        if (lane.readyState !== 'open' || !fileChannel || fileChannel.readyState !== 'open') { aborted = true; return; }
        const myOffset = nextOffset;
        if (myOffset >= bytes.byteLength) return;
        const myEnd = Math.min(bytes.byteLength, myOffset + chunkSize);
        nextOffset = myEnd;

        const frame = new Uint8Array(8 + (myEnd - myOffset));
        new DataView(frame.buffer).setFloat64(0, myOffset, true);
        frame.set(bytes.subarray(myOffset, myEnd), 8);

        while (!aborted && lane.bufferedAmount > laneHighWater) {
          if (lane.readyState !== 'open') { aborted = true; return; }
          await new Promise<void>((resolve) => {
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              lane.removeEventListener('bufferedamountlow', finish);
              clearTimeout(timer);
              resolve();
            };
            const timer = window.setTimeout(finish, 25);
            lane.addEventListener('bufferedamountlow', finish, { once: true });
          });
        }
        if (aborted) return;

        let sent = false;
        while (!sent && !aborted) {
          try {
            lane.send(frame as unknown as ArrayBuffer);
            sent = true;
            failCount = 0;
          } catch {
            failCount += 1;
            if (failCount >= 50) { aborted = true; return; }
            await new Promise((r) => setTimeout(r, 20));
          }
        }
        completedBytes += myEnd - myOffset;
        if (activeFileCtrl) activeFileCtrl.sent = completedBytes;
        const now = performance.now();
        if (now - lastUiUpdate >= 200 || completedBytes >= bytes.byteLength) {
          const dt = (now - lastSpeedMs) / 1000;
          if (dt >= 0.2 && activeFileCtrl) {
            activeFileCtrl.speedBps = (completedBytes - lastSpeedBytes) / dt;
            lastSpeedMs = now;
            lastSpeedBytes = completedBytes;
          }
          lastUiUpdate = now;
          updateFileTransferUi(name, completedBytes, bytes.byteLength, undefined, activeFileCtrl?.speedBps);
        }
        if (now - lastYield >= 80) {
          lastYield = now;
          await fastYield();
        }
      }
    };

    await Promise.all(openLanes.map((l) => runLane(l)));
    if (aborted || activeFileCtrl?.cancelled) {
      if (!activeFileCtrl?.cancelled) showToast(`文件传输中断：${name}`, 'error');
      return;
    }
    if (fileChannel.readyState === 'open') {
      fileChannel.send(JSON.stringify({ type: 'file-end' }));
    }
    activeFileCtrl = null;
    return;
  }
  const chunkSize = 60 * 1024;
  let offset = 0;
  let lastUiUpdate = 0;
  let lastSpeedMs = performance.now();
  let lastSpeedBytes = 0;
  let lastYield = lastSpeedMs;
  let failCount = 0;
  while (offset < bytes.byteLength) {
    if (!clipboardPaste && !clipboardPreload && activeFileCtrl?.cancelled) {
      return;
    }
    while (!clipboardPaste && !clipboardPreload && activeFileCtrl?.paused && !activeFileCtrl?.cancelled) {
      if (fileChannel.readyState !== 'open') return;
      await new Promise((r) => setTimeout(r, 120));
      lastSpeedMs = performance.now();
      lastSpeedBytes = offset;
    }
    if (!clipboardPaste && !clipboardPreload && activeFileCtrl?.cancelled) return;
    if (!(await waitChannelDrain(fileChannel, 4 * 1024 * 1024))) {
      if (!clipboardPreload) showToast(`文件传输中断：${name}`, 'error');
      return;
    }
    const end = Math.min(bytes.byteLength, offset + chunkSize);
    try {
      fileChannel.send(bytes.subarray(offset, end) as unknown as ArrayBuffer);
      failCount = 0;
    } catch {
      failCount += 1;
      if (failCount >= 50) {
        if (!clipboardPreload) showToast(`文件发送失败：${name}`, 'error');
        return;
      }
      await new Promise((r) => setTimeout(r, 20));
      continue;
    }
    offset = end;
    if (!clipboardPaste && !clipboardPreload && activeFileCtrl) {
      activeFileCtrl.sent = offset;
    }
    const now = performance.now();
    if (!clipboardPaste && !clipboardPreload && (now - lastUiUpdate >= 200 || offset >= bytes.byteLength)) {
      const dt = (now - lastSpeedMs) / 1000;
      if (dt >= 0.2 && activeFileCtrl) {
        activeFileCtrl.speedBps = (offset - lastSpeedBytes) / dt;
        lastSpeedMs = now;
        lastSpeedBytes = offset;
      }
      lastUiUpdate = now;
      updateFileTransferUi(name, offset, bytes.byteLength, undefined, activeFileCtrl?.speedBps);
    }
    if (now - lastYield >= 100) {
      lastYield = now;
      await fastYield();
    }
  }
  if (fileChannel.readyState === 'open') {
    fileChannel.send(JSON.stringify({ type: 'file-end' }));
  }
  if (!clipboardPaste && !clipboardPreload) activeFileCtrl = null;
}

let lastPreloadedFileSig = '';
let preloadInFlight = false;

async function syncLocalClipboardFilesToRemote(): Promise<void> {
  if (preloadInFlight || !fileChannel || fileChannel.readyState !== 'open') return;
  preloadInFlight = true;
  try {
    const files = await window.remoteApi.readClipboardFiles();
    if (!files || files.length === 0) return;
    const sig = files.map((f) => `${f.name}:${f.size}`).join('|');
    if (sig === lastPreloadedFileSig) return;
    for (const f of files) {
      await streamFileToRemote(f.name, f.bytes, false, true);
    }
    lastPreloadedFileSig = sig;
  } finally {
    preloadInFlight = false;
  }
}

async function pasteClipboardFilesOrText(): Promise<boolean> {
  const files = await window.remoteApi.readClipboardFiles();
  if (files && files.length > 0) {
    const sig = files.map((f) => `${f.name}:${f.size}`).join('|');
    if (sig === lastPreloadedFileSig) {
      sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
      sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
      sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
      sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
      showToast(`已粘贴文件：${files[0].name}`, 'success');
      return true;
    }
    for (const f of files) {
      await streamFileToRemote(f.name, f.bytes, true, false);
    }
    lastPreloadedFileSig = sig;
    return true;
  }
  return false;
}

function getIceServers(): RTCIceServer[] {
  const list = [...DEFAULT_ICE_SERVERS];
  if (config?.turnServer?.urls?.trim()) {
    list.push({
      urls: config.turnServer.urls.trim(),
      username: config.turnServer.username,
      credential: config.turnServer.credential,
    });
  }
  return list;
}

function setupFileChannel(ch: RTCDataChannel): void {
  ch.binaryType = 'arraybuffer';
  fileChannel = ch;
  let incomingMeta: { name: string; size: number; multi?: boolean; relativePath?: string } | null = null;
  let chunks: Uint8Array[] = [];
  let multiBuffer: Uint8Array | null = null;
  let received = 0;
  let endRequested = false;
  let finalizing = false;

  const finalizeIncoming = async () => {
    if (!incomingMeta || finalizing) return;
    finalizing = true;
    const meta = incomingMeta;
    let merged: Uint8Array;
    if (multiBuffer) {
      merged = multiBuffer;
    } else {
      merged = new Uint8Array(received);
      let offset = 0;
      for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
    }
    incomingMeta = null;
    multiBuffer = null;
    chunks = [];
    endRequested = false;
    finalizing = false;
    const savedPath = await window.remoteApi.saveReceivedFile(meta.name, merged, meta.relativePath);
    ch.send(JSON.stringify({ type: 'file-saved', path: savedPath, name: meta.name }));
    showToast(`已接收文件至下载目录：${meta.name}`, 'success');
  };

  onMultiDataChunk = (frame: Uint8Array) => {
    if (!incomingMeta || !multiBuffer || frame.byteLength <= 8) return;
    const offset = new DataView(frame.buffer, frame.byteOffset, 8).getFloat64(0, true);
    const payload = frame.subarray(8);
    if (offset >= 0 && offset + payload.byteLength <= multiBuffer.byteLength) {
      multiBuffer.set(payload, offset);
    }
    received += payload.byteLength;
    if (endRequested && received >= incomingMeta.size) {
      void finalizeIncoming();
    }
  };

  ch.onmessage = async (ev) => {
    if (typeof ev.data === 'string') {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'clipboard-file-ready') {
        showToast(`已同步剪贴板文件至远端：${msg.name}（可直接右键粘贴）`, 'success');
      } else if (msg.type === 'paste-ready') {
        sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
        sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
        sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
        sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
        showToast(`已粘贴文件到当前焦点窗口：${msg.name}`, 'success');
      } else if (msg.type === 'file-saved') {
        updateFileTransferUi(msg.name || '文件', 1, 1, msg.path);
        showToast(`对方已保存文件：${msg.name}`, 'success');
      } else if (msg.type === 'file-start') {
        incomingMeta = { name: msg.name, size: msg.size, multi: Boolean(msg.multi), relativePath: typeof msg.relativePath === 'string' ? msg.relativePath : undefined };
        chunks = [];
        multiBuffer = incomingMeta.multi && msg.size > 0 ? new Uint8Array(msg.size) : null;
        received = 0;
        endRequested = false;
        finalizing = false;
      } else if (msg.type === 'file-end' && incomingMeta) {
        endRequested = true;
        if (!multiBuffer || received >= incomingMeta.size) {
          await finalizeIncoming();
        }
      }
      return;
    }
    const buf = new Uint8Array(ev.data as ArrayBuffer);
    chunks.push(buf);
    received += buf.byteLength;
  };
}

let activeDisplaySrcId = '';
let remoteDisplays: Array<{ id: string; displayId?: string; name: string; res: string }> = [];
let splitScreenMode = false;
let multiWindowPending = false;
const streamToSysDisplayId = new Map<string, string>();
const sysDisplayStreams = new Map<string, MediaStream>();
const popoutWindows = new Map<string, Window>();

function getNormalizedCoordsForVideo(video: HTMLVideoElement, e: MouseEvent): { xNorm: number; yNorm: number } | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const rect = video.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const fitObj = getComputedStyle(video).objectFit;
  let renderW = rect.width, renderH = rect.height, offsetX = 0, offsetY = 0;
  if (fitObj === 'contain') {
    const videoAspect = video.videoWidth / video.videoHeight;
    const elemAspect = rect.width / rect.height;
    if (elemAspect > videoAspect) {
      renderW = rect.height * videoAspect;
      offsetX = (rect.width - renderW) / 2;
    } else {
      renderH = rect.width / videoAspect;
      offsetY = (rect.height - renderH) / 2;
    }
  }
  const x = (e.clientX - rect.left - offsetX) / renderW;
  const y = (e.clientY - rect.top - offsetY) / renderH;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { xNorm: x, yNorm: y };
}

function applyViewerCursorMode(): void {
  const controlOn = $<HTMLInputElement>('tbEnableControl').checked;
  const cursorVal = controlOn ? 'none' : 'default';
  $<HTMLVideoElement>('remoteVideo').style.cursor = cursorVal;
  for (const v of Array.from(document.querySelectorAll('#splitStage video'))) {
    (v as HTMLVideoElement).style.cursor = cursorVal;
  }
  for (const w of popoutWindows.values()) {
    if (!w.closed) {
      const pv = w.document.getElementById('popVideo') as HTMLVideoElement | null;
      if (pv) pv.style.cursor = cursorVal;
    }
  }
}

function bindVideoSurfaceEvents(videoEl: HTMLVideoElement, getSysDisplayId: () => string | undefined): void {
  let lastMove = 0;
  let lastNormX = -1;
  let lastNormY = -1;
  videoEl.style.cursor = $<HTMLInputElement>('tbEnableControl').checked ? 'none' : 'default';
  videoEl.addEventListener('mousemove', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    const now = performance.now();
    if (now - lastMove < 8) return;
    const c = getNormalizedCoordsForVideo(videoEl, e);
    if (!c) return;
    if (Math.abs(c.xNorm - lastNormX) < 0.0001 && Math.abs(c.yNorm - lastNormY) < 0.0001) return;
    lastMove = now;
    lastNormX = c.xNorm;
    lastNormY = c.yNorm;
    const displayId = getSysDisplayId();
    const payload = JSON.stringify({ type: 'mouse-move', ...c, ...(displayId ? { displayId } : {}) });
    if (mouseChannel && mouseChannel.readyState === 'open') mouseChannel.send(payload);
    else if (controlChannel && controlChannel.readyState === 'open') controlChannel.send(payload);
  });
  videoEl.addEventListener('mouseenter', () => {
    void syncLocalClipboardFilesToRemote();
  });
  videoEl.addEventListener('mousedown', (e) => {
    videoEl.focus();
    const c = getNormalizedCoordsForVideo(videoEl, e);
    if (!c) return;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    if (btn === 'right') {
      void syncLocalClipboardFilesToRemote();
    }
    const displayId = getSysDisplayId();
    sendControl({ type: 'mouse-down', button: btn, ...c, ...(displayId ? { displayId } : {}) });
  });
  videoEl.addEventListener('mouseup', (e) => {
    const c = getNormalizedCoordsForVideo(videoEl, e);
    if (!c) return;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    const displayId = getSysDisplayId();
    sendControl({ type: 'mouse-up', button: btn, ...c, ...(displayId ? { displayId } : {}) });
  });
  videoEl.addEventListener('contextmenu', (e) => e.preventDefault());
  videoEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const displayId = getSysDisplayId();
    sendControl({ type: 'mouse-wheel', deltaX: e.deltaX, deltaY: e.deltaY, ...(displayId ? { displayId } : {}) });
  });
}

function openDisplayPopoutWindow(disp: { id: string; displayId?: string; name: string; res: string }): void {
  const sysId = disp.displayId || disp.id;
  const existing = popoutWindows.get(sysId);
  if (existing && !existing.closed) {
    existing.focus();
    return;
  }
  const win = window.open('', `xfreedesk-disp-${sysId}`, 'width=1200,height=740');
  if (!win) {
    showToast('无法打开独立窗口，请检查弹窗拦截设置', 'error');
    return;
  }
  win.document.title = `${config?.hostName || '远程设备'} - ${disp.name} (${disp.res})`;
  win.document.body.style.cssText = 'margin:0;background:#000;overflow:hidden;display:flex;flex-direction:column;height:100vh;font-family:system-ui,sans-serif;';
  win.document.body.innerHTML = `
    <div style="padding:6px 12px;background:#141820;color:#e2e8f0;font-size:12px;display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid rgba(255,255,255,0.08);">
      <span>${disp.name} · ${disp.res}</span>
      <span style="color:#34c759;">独立窗口控制中</span>
    </div>
    <video id="popVideo" autoplay playsinline muted tabindex="0" style="width:100%;flex:1;min-height:0;object-fit:contain;background:#000;outline:none;"></video>
  `;
  const v = win.document.getElementById('popVideo') as HTMLVideoElement;
  const stream = sysDisplayStreams.get(sysId);
  if (stream) {
    v.srcObject = stream;
    v.play().catch(() => {});
  }
  bindVideoSurfaceEvents(v, () => sysId);
  win.addEventListener('keydown', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    sendControl({ type: 'key-down', code: e.code, key: e.key });
  });
  win.addEventListener('keyup', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    sendControl({ type: 'key-up', code: e.code, key: e.key });
  });
  win.addEventListener('beforeunload', () => {
    popoutWindows.delete(sysId);
  });
  popoutWindows.set(sysId, win);
}

function renderSplitTiles(): void {
  const splitEl = $('splitStage');
  const mainVideo = $<HTMLVideoElement>('remoteVideo');
  if (!splitScreenMode || remoteDisplays.length <= 1) {
    splitEl.classList.add('hidden');
    mainVideo.classList.remove('hidden');
    $('btnSplitScreen').classList.remove('active');
    return;
  }
  mainVideo.classList.add('hidden');
  splitEl.classList.remove('hidden');
  $('btnSplitScreen').classList.add('active');
  splitEl.innerHTML = '';
  for (const disp of remoteDisplays) {
    const sysId = disp.displayId || disp.id;
    const tile = document.createElement('div');
    tile.className = 'split-tile';
    tile.innerHTML = `
      <div class="split-tile-head">
        <span>${disp.name} (${disp.res})</span>
        <button type="button" class="split-tile-pop">独立窗口</button>
      </div>
      <video autoplay playsinline muted tabindex="0"></video>
    `;
    const v = tile.querySelector('video') as HTMLVideoElement;
    const st = sysDisplayStreams.get(sysId);
    if (st) {
      v.srcObject = st;
      v.play().catch(() => {});
    }
    bindVideoSurfaceEvents(v, () => sysId);
    (tile.querySelector('.split-tile-pop') as HTMLButtonElement).onclick = () => openDisplayPopoutWindow(disp);
    splitEl.appendChild(tile);
  }
}

function renderDisplayBar(): void {
  const bar = $('displayBar');
  const tabs = $('displayTabs');
  if (remoteDisplays.length <= 1) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  tabs.innerHTML = '';
  for (const disp of remoteDisplays) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `display-tab ${!splitScreenMode && activeDisplaySrcId === disp.id ? 'active' : ''}`;
    btn.textContent = `${disp.name} (${disp.res})`;
    btn.onclick = () => {
      if (splitScreenMode) {
        splitScreenMode = false;
        sendSessionCommand({ type: 'multi-stream-mode', enabled: false });
        renderSplitTiles();
      }
      if (activeDisplaySrcId !== disp.id) {
        activeDisplaySrcId = disp.id;
        $<HTMLSelectElement>('tbDisplaySelect').value = disp.id;
        sendSessionCommand({ type: 'switch-display', displayId: disp.id });
      }
      renderDisplayBar();
    };
    tabs.appendChild(btn);
  }
}

async function handleOffer(sdp: string): Promise<void> {
  if (!config) return;
  const isRenegotiation = Boolean(viewerPc && viewerPc.connectionState !== 'closed' && viewerPc.signalingState !== 'closed');
  if (!isRenegotiation) {
    if (viewerPc) viewerPc.close();
    pendingIce = [];
    viewerPc = new RTCPeerConnection({ iceServers: getIceServers(), iceCandidatePoolSize: 4 });
    viewerPc.ondatachannel = (ev) => {
      if (ev.channel.label === 'remote-control') {
        controlChannel = ev.channel;
        ev.channel.onopen = () => {
          const preset = ($<HTMLSelectElement>('tbQualitySelect').value || config?.quality || 'native-ultra') as QualityPresetId;
          sendSessionCommand({ type: 'quality-change', preset });
        };
        ev.channel.onmessage = (m) => {
          const msg = JSON.parse(m.data);
          if (msg.type === 'cursor-shape') {
            applyViewerCursorMode();
          } else if (msg.type === 'privacy-screen-state') {
            syncPrivacyButtonUi(Boolean(msg.enabled));
          } else if (msg.type === 'display-streams' && Array.isArray(msg.map)) {
            streamToSysDisplayId.clear();
            for (const item of msg.map) {
              if (item.streamId && item.displayId) {
                streamToSysDisplayId.set(item.streamId, item.displayId);
              }
            }
            if (viewerPc) {
              for (const r of viewerPc.getReceivers()) {
                if (r.track?.kind === 'video') {
                  for (const [sid, did] of streamToSysDisplayId.entries()) {
                    const matched = sysDisplayStreams.get(sid);
                    if (matched) sysDisplayStreams.set(did, matched);
                  }
                }
              }
            }
          } else if (msg.type === 'displays-info') {
            remoteDisplays = Array.isArray(msg.displays) ? msg.displays : [];
            activeDisplaySrcId = msg.activeId || '';
            const sel = $<HTMLSelectElement>('tbDisplaySelect');
            if (remoteDisplays.length > 1) {
              sel.innerHTML = remoteDisplays.map((d) => `<option value="${d.id}">${d.name} (${d.res})</option>`).join('');
              sel.value = activeDisplaySrcId;
              sel.classList.remove('hidden');
            } else {
              sel.classList.add('hidden');
            }
            renderDisplayBar();
          }
        };
      } else if (ev.channel.label === 'mouse-move') {
        mouseChannel = ev.channel;
      } else if (ev.channel.label === 'file-transfer') {
        setupFileChannel(ev.channel);
      } else if (ev.channel.label.startsWith('file-data-')) {
        registerFileDataLane(ev.channel);
      }
    };

    viewerPc.onicecandidate = (ev) => {
      if (ev.candidate && config) {
        window.remoteApi.sendFromSessionWindow({
          type: 'ice-candidate',
          targetDeviceId: config.hostId,
          fromDeviceId: config.deviceId,
          candidate: ev.candidate.toJSON(),
        });
      }
    };

    viewerPc.ontrack = (ev) => {
      try {
        if ('playoutDelayHint' in ev.receiver) {
          (ev.receiver as any).playoutDelayHint = 0;
        }
        if ('jitterBufferTarget' in ev.receiver) {
          (ev.receiver as any).jitterBufferTarget = 0;
        }
      } catch {
        // ignore unsupported jitter buffer hints
      }
      const stream = ev.streams[0];
      if (!stream) return;
      const mappedSysId = streamToSysDisplayId.get(stream.id);
      if (mappedSysId) {
        sysDisplayStreams.set(mappedSysId, stream);
        const pop = popoutWindows.get(mappedSysId);
        if (pop && !pop.closed) {
          const pv = pop.document.getElementById('popVideo') as HTMLVideoElement | null;
          if (pv) { pv.srcObject = stream; pv.play().catch(() => {}); }
        }
      } else {
        sysDisplayStreams.set(stream.id, stream);
        const activeDisp = remoteDisplays.find((d) => d.id === activeDisplaySrcId);
        if (activeDisp) {
          sysDisplayStreams.set(activeDisp.displayId || activeDisp.id, stream);
        }
      }

      const video = $<HTMLVideoElement>('remoteVideo');
      if (!video.srcObject || !splitScreenMode) {
        if (!mappedSysId || mappedSysId === (remoteDisplays.find((d) => d.id === activeDisplaySrcId)?.displayId || mappedSysId)) {
          video.srcObject = stream;
          video.muted = !$<HTMLInputElement>('tbAudioToggle').checked;
          applyViewerCursorMode();
          const hideMask = () => $('sessionLoadingMask').classList.add('hidden');
          video.onloadeddata = hideMask;
          video.onplaying = hideMask;
          if (video.readyState >= 2 || video.videoWidth > 0) hideMask();
          video.play().catch(() => {});
          video.focus();
        }
      }
      if (splitScreenMode) renderSplitTiles();
      if (multiWindowPending) {
        multiWindowPending = false;
        for (const d of remoteDisplays) {
          if (d.id !== activeDisplaySrcId) openDisplayPopoutWindow(d);
        }
      }
    };

    viewerPc.onconnectionstatechange = () => {
      if (!viewerPc) return;
      if (viewerPc.connectionState === 'connected') {
        startSessionTimers();
      } else if (viewerPc.connectionState === 'failed') {
        showToast('P2P 视频通道连接失败，请检查网络后重试', 'error');
        const mask = $('sessionLoadingMask');
        if (!mask.classList.contains('hidden')) {
          const strong = mask.querySelector('strong');
          const span = mask.querySelector('span');
          if (strong) strong.textContent = 'P2P 连接失败';
          if (span) span.textContent = '请关闭窗口后重新发起连接';
        }
      } else if (viewerPc.connectionState === 'closed') {
        endSessionAndClose();
      }
    };
  }

  try {
    await viewerPc!.setRemoteDescription({ type: 'offer', sdp });
    while (pendingIce.length > 0) {
      const cand = pendingIce.shift()!;
      try { await viewerPc!.addIceCandidate(cand); } catch { /* ignore */ }
    }
    const answer = await viewerPc!.createAnswer();
    let finalAnsSdp = answer.sdp || '';
    try {
      const tunedAns = optimizeMediaSdp(finalAnsSdp);
      await viewerPc!.setLocalDescription({ type: 'answer', sdp: tunedAns });
      finalAnsSdp = tunedAns;
    } catch {
      await viewerPc!.setLocalDescription(answer);
    }
    window.remoteApi.sendFromSessionWindow({
      type: 'answer',
      targetDeviceId: config.hostId,
      fromDeviceId: config.deviceId,
      sdp: finalAnsSdp,
    });
  } catch (err) {
    showToast(`建立视频会话失败: ${(err as Error)?.message || '未知错误'}`, 'error');
  }
}

function startSessionTimers(): void {
  if (sessionStartMs === 0) sessionStartMs = Date.now();
  if (durationTimer) clearInterval(durationTimer);
  durationTimer = window.setInterval(() => {
    const sec = Math.floor((Date.now() - sessionStartMs) / 1000);
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    $('sessDuration').textContent = `${h}:${m}:${s}`;
  }, 1000);

  if (statsTimer) clearInterval(statsTimer);
  lastBytes = 0;
  lastTs = 0;
  statsTimer = window.setInterval(async () => {
    if (!viewerPc) return;
    const video = $<HTMLVideoElement>('remoteVideo');
    if (video.videoWidth > 0 || video.readyState >= 2) {
      $('sessionLoadingMask').classList.add('hidden');
    }
    const stats = await viewerPc.getStats();
    let res = '-×-';
    let fps = '-';
    let mbps = '-';
    let rtt = '-';
    stats.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') {
        if (r.frameWidth && r.frameHeight) res = `${r.frameWidth}×${r.frameHeight}`;
        if (r.framesPerSecond) fps = `${Math.round(r.framesPerSecond)}`;
        if (lastTs > 0 && r.bytesReceived !== undefined) {
          const dt = (r.timestamp - lastTs) / 1000;
          if (dt > 0) mbps = (((r.bytesReceived - lastBytes) * 8) / (dt * 1_000_000)).toFixed(1);
        }
        lastBytes = r.bytesReceived || 0;
        lastTs = r.timestamp;
      }
      if (r.type === 'candidate-pair' && r.nominated && r.currentRoundTripTime !== undefined) {
        rtt = `${Math.round(r.currentRoundTripTime * 1000)}`;
      }
    });
    $('sessRtt').innerHTML = `<i data-lucide="zap" class="ico-xs"></i> ${rtt} ms`;
    $('sessFps').innerHTML = `<i data-lucide="activity" class="ico-xs"></i> ${fps} fps`;
    $('sessRes').textContent = `${res} · ${mbps} Mbps`;
    (window as any).lucide?.createIcons();
  }, 1000);
}

function endSessionAndClose(): void {
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  if (durationTimer) { clearInterval(durationTimer); durationTimer = null; }
  if (config) {
    window.remoteApi.sendFromSessionWindow({
      type: 'disconnect-peer',
      targetDeviceId: config.hostId,
      fromDeviceId: config.deviceId,
    });
    if (sessionStartMs > 0) {
      window.remoteApi.notifySessionEnded({
        deviceId: config.hostId,
        deviceName: config.hostName,
        platform: config.hostPlatform || 'win32',
        startedAt: sessionStartMs,
        durationSec: Math.max(1, Math.floor((Date.now() - sessionStartMs) / 1000)),
        mode: config.quality === 'native-ultra' ? '超清画质' : '标准远程控制',
      });
    }
  }
  for (const w of popoutWindows.values()) {
    try { if (!w.closed) w.close(); } catch { /* ignore */ }
  }
  popoutWindows.clear();
  if (controlChannel) { controlChannel.close(); controlChannel = null; }
  if (mouseChannel) { mouseChannel.close(); mouseChannel = null; }
  if (fileChannel) { fileChannel.close(); fileChannel = null; }
  if (viewerPc) { viewerPc.close(); viewerPc = null; }
  window.remoteApi.closeSessionWindow();
}

function getNormalizedVideoCoords(e: MouseEvent): { xNorm: number; yNorm: number } | null {
  const video = $<HTMLVideoElement>('remoteVideo');
  if (!video.videoWidth || !video.videoHeight) return null;
  const rect = video.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const fitObj = getComputedStyle(video).objectFit;
  let renderW = rect.width, renderH = rect.height, offsetX = 0, offsetY = 0;
  if (fitObj === 'contain') {
    const videoAspect = video.videoWidth / video.videoHeight;
    const elemAspect = rect.width / rect.height;
    if (elemAspect > videoAspect) {
      renderW = rect.height * videoAspect;
      offsetX = (rect.width - renderW) / 2;
    } else {
      renderH = rect.width / videoAspect;
      offsetY = (rect.height - renderH) / 2;
    }
  }
  const x = (e.clientX - rect.left - offsetX) / renderW;
  const y = (e.clientY - rect.top - offsetY) / renderH;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { xNorm: x, yNorm: y };
}

function bindEvents(): void {
  if (window.remoteApi.platform === 'darwin') {
    document.body.classList.add('platform-darwin');
  }
  (window as any).lucide?.createIcons();

  for (const b of Array.from(document.querySelectorAll('.win-min'))) {
    (b as HTMLButtonElement).onclick = () => window.remoteApi.minimizeWindow();
  }
  for (const b of Array.from(document.querySelectorAll('.win-max'))) {
    (b as HTMLButtonElement).onclick = () => window.remoteApi.toggleMaximizeWindow();
  }
  for (const b of Array.from(document.querySelectorAll('.win-close'))) {
    (b as HTMLButtonElement).onclick = () => endSessionAndClose();
  }

  $('tbToggleToolbar').onclick = () => $('sessionToolbarDrawer').classList.toggle('hidden');
  $('tbBackToWorkspace').onclick = () => window.remoteApi.focusMainWindow();
  $('tbDisconnect').onclick = () => endSessionAndClose();

  $<HTMLInputElement>('tbEnableControl').onchange = (e) => {
    $('stageContainer').classList.toggle('control-active', (e.target as HTMLInputElement).checked);
    applyViewerCursorMode();
  };
  $<HTMLInputElement>('tbPixelPerfect').onchange = (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    $('stageContainer').classList.toggle('pixel-mode', checked);
    $('stageContainer').classList.toggle('fit-mode', !checked);
    const v = $<HTMLVideoElement>('remoteVideo');
    if (checked && v.videoWidth > 0) {
      const dpr = window.devicePixelRatio || 1;
      v.style.width = `${Math.round(v.videoWidth / dpr)}px`;
      v.style.height = `${Math.round(v.videoHeight / dpr)}px`;
    } else {
      v.style.width = '';
      v.style.height = '';
    }
  };
  $<HTMLInputElement>('tbAudioToggle').onchange = (e) => {
    $<HTMLVideoElement>('remoteVideo').muted = !(e.target as HTMLInputElement).checked;
  };
  $<HTMLSelectElement>('tbShortcutSelect').onchange = (e) => {
    const val = (e.target as HTMLSelectElement).value as any;
    if (!val) return;
    sendControl({ type: 'shortcut', name: val });
    (e.target as HTMLSelectElement).value = '';
  };
  $<HTMLSelectElement>('tbDisplaySelect').onchange = (e) => {
    const displayId = (e.target as HTMLSelectElement).value;
    if (displayId) {
      activeDisplaySrcId = displayId;
      sendSessionCommand({ type: 'switch-display', displayId });
      renderDisplayBar();
    }
  };
  $('btnSplitScreen').onclick = () => {
    if (remoteDisplays.length <= 1) return;
    splitScreenMode = !splitScreenMode;
    sendSessionCommand({ type: 'multi-stream-mode', enabled: splitScreenMode });
    renderDisplayBar();
    renderSplitTiles();
  };
  $('btnMultiWindow').onclick = () => {
    if (remoteDisplays.length <= 1) return;
    const hasAll = remoteDisplays.every((d) => sysDisplayStreams.has(d.displayId || d.id));
    if (!hasAll) {
      multiWindowPending = true;
      sendSessionCommand({ type: 'multi-stream-mode', enabled: true });
      showToast('正在开启扩展屏独立窗口...', 'info');
      return;
    }
    for (const d of remoteDisplays) {
      if (d.id !== activeDisplaySrcId) openDisplayPopoutWindow(d);
    }
  };
  $<HTMLSelectElement>('tbQualitySelect').onchange = (e) => {
    sendSessionCommand({ type: 'quality-change', preset: (e.target as HTMLSelectElement).value as QualityPresetId });
  };
  $('tbPrivacyScreen').onclick = () => {
    const next = !privacyActive;
    syncPrivacyButtonUi(next);
    sendSessionCommand({ type: 'privacy-screen-toggle', enabled: next });
    showToast(next ? '已为远端开启隐私屏保护' : '已关闭远端隐私屏保护', 'info');
  };
  $('tbSyncClipboard').onclick = async () => {
    const text = await window.remoteApi.readClipboard();
    if (text) {
      sendControl({ type: 'clipboard-sync', text });
      showToast('已同步剪贴板文本至远端', 'success');
    } else {
      showToast('本机剪贴板为空', 'info');
    }
  };
  $('tbPasteFile').onclick = async () => {
    const sent = await pasteClipboardFilesOrText();
    if (!sent) showToast('剪贴板中未检测到已复制(Ctrl+C)的文件', 'info');
  };
  $('tbFileTransfer').onclick = () => $('fileDrawer').classList.toggle('hidden');
  $('btnCloseFileDrawer').onclick = () => $('fileDrawer').classList.add('hidden');
  const sendFileList = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    for (const file of Array.from(files)) {
      const buf = new Uint8Array(await file.arrayBuffer());
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined;
      await streamFileToRemote(file.name, buf, false, false, rel);
    }
  };
  $<HTMLInputElement>('fileInput').onchange = async (e) => {
    const input = e.target as HTMLInputElement;
    await sendFileList(input.files);
    input.value = '';
  };
  $<HTMLInputElement>('folderInput').onchange = async (e) => {
    const input = e.target as HTMLInputElement;
    await sendFileList(input.files);
    input.value = '';
  };
  const dropZone = $('fileDropZone');
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    await sendFileList(e.dataTransfer?.files || null);
  });
  $('tbScreenshot').onclick = () => {
    const video = $<HTMLVideoElement>('remoteVideo');
    if (!video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0);
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `XFreeDesk_${Date.now()}.png`;
    a.click();
  };
  $('tbFullscreen').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  };

  const video = $<HTMLVideoElement>('remoteVideo');
  bindVideoSurfaceEvents(video, () => {
    const d = remoteDisplays.find((x) => x.id === activeDisplaySrcId);
    return d?.displayId || d?.id || undefined;
  });
  window.addEventListener('focus', () => {
    void syncLocalClipboardFilesToRemote();
  });
  window.addEventListener('keydown', async (e) => {
    const activeEl = document.activeElement as HTMLInputElement | null;
    const tag = (activeEl?.tagName || '').toUpperCase();
    const isTextField = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && activeEl?.type !== 'checkbox');
    if (isTextField) return;
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') {
      if (e.repeat) return;
      const sentFiles = await pasteClipboardFilesOrText();
      if (sentFiles) return;
      const text = await window.remoteApi.readClipboard();
      if (text) sendControl({ type: 'clipboard-sync', text });
      sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
      sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
      sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
      sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
      return;
    }
    sendControl({ type: 'key-down', code: e.code, key: e.key });
  });
  window.addEventListener('keyup', (e) => {
    const activeEl = document.activeElement as HTMLInputElement | null;
    const tag = (activeEl?.tagName || '').toUpperCase();
    const isTextField = tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && activeEl?.type !== 'checkbox');
    if (isTextField) return;
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    sendControl({ type: 'key-up', code: e.code, key: e.key });
  });
}

window.remoteApi.onSessionSignal(async (msg) => {
  if (msg.type === 'session-init') {
    config = msg.config;
    if (config) {
      $('sessPartnerName').textContent = config.hostName || '远程设备';
      $('sessPartnerId').textContent = formatId(config.hostId);
      $<HTMLInputElement>('tbEnableControl').checked = !config.viewOnly;
      $('stageContainer').classList.toggle('control-active', !config.viewOnly);
      $<HTMLSelectElement>('tbQualitySelect').value = config.quality || 'native-ultra';
    }
    return;
  }
  if (msg.type === 'offer') {
    await handleOffer(msg.sdp);
    return;
  }
  if (msg.type === 'ice-candidate' && viewerPc) {
    if (viewerPc.remoteDescription) {
      try { await viewerPc.addIceCandidate(msg.candidate); } catch { /* ignore */ }
    } else {
      pendingIce.push(msg.candidate);
    }
    return;
  }
  if (msg.type === 'open-file-drawer') {
    $('fileDrawer').classList.remove('hidden');
    return;
  }
  if (msg.type === 'throttle-video') {
    if (controlChannel && controlChannel.readyState === 'open') {
      const preset = msg.active ? 'smooth-low' : ($<HTMLSelectElement>('tbQualitySelect').value || 'native-ultra');
      controlChannel.send(JSON.stringify({ type: 'quality-change', preset }));
    }
    return;
  }
  if (msg.type === 'disconnect-peer') {
    endSessionAndClose();
  }
});

bindEvents();
