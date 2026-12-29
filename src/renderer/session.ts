import type { QualityPresetId, RemoteInputEvent } from '../shared/types';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:39.97.175.255:3478' },
  { urls: 'stun:stun.qq.com:3478' },
  {
    urls: ['turn:39.97.175.255:3478?transport=udp', 'turn:39.97.175.255:3478?transport=tcp'],
    username: 'xfreedesk',
    credential: 'xfreedesk2026',
  },
];

let config: {
  hostId: string;
  hostName: string;
  hostPlatform: string;
  hostVersion?: string;
  hostOs?: string;
  viewerVersion?: string;
  viewerOs?: string;
  privacyScreenEnabled?: boolean;
  displays?: Array<{ id: string; displayId?: string; name: string; res: string }>;
  activeDisplayId?: string;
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
  const iconSvg =
    type === 'success'
      ? '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3.5 8.5 6.5 11.5 12.5 4.5"/></svg>'
      : type === 'error'
        ? '<svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="5" y1="5" x2="11" y2="11"/><line x1="11" y1="5" x2="5" y2="11"/></svg>'
        : '<svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="8" r="3"/></svg>';
  const ico = document.createElement('span');
  ico.className = 'toast-ico';
  ico.innerHTML = iconSvg;
  const txt = document.createElement('span');
  txt.textContent = text;
  el.append(ico, txt);
  $('toastContainer').appendChild(el);
  setTimeout(() => el.classList.add('toast-leave'), 2350);
  setTimeout(() => el.remove(), 2600);
}

function optimizeMediaSdp(sdp: string): string {
  let out = sdp.replace(/a=fmtp:(\d+) (.*)/g, (match, pt, params) => {
    if (params.includes('minptime') || params.includes('useinbandfec')) {
      return `a=fmtp:${pt} ${params};stereo=1;maxaveragebitrate=510000;ptime=10;minptime=10`;
    }
    return match;
  });
  out = out.replace(/(m=video .*?\r\n(?:c=.*\r\n)?)/g, '$1b=AS:25000\r\n');
  const videoPts: string[] = [];
  out.replace(/a=rtpmap:(\d+) (?:VP9|VP8|H264|AV1)\/90000\r\n/g, (_m, pt) => {
    videoPts.push(pt);
    return _m;
  });
  const bitrateFmtp = 'x-google-min-bitrate=2000;x-google-start-bitrate=8000;x-google-max-bitrate=60000';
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
  if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
    if (ev.type === 'key-down' || ev.type === 'key-up' || ev.type === 'shortcut') {
      nativeWs.send(JSON.stringify(ev));
      return;
    }
    if (ev.type === 'mouse-move' || ev.type === 'mouse-down' || ev.type === 'mouse-up' || ev.type === 'mouse-wheel') {
      const dIdx = ev.displayId
        ? Math.max(0, remoteDisplays.findIndex((d) => (d.displayId || d.id) === ev.displayId || d.id === ev.displayId))
        : getActiveNativeDisplayIdx();
      if (ev.type === 'mouse-wheel') {
        nativeWs.send(JSON.stringify({ type: 'mouse-wheel', deltaY: ev.deltaY }));
      } else {
        nativeWs.send(JSON.stringify({ ...ev, display_idx: dIdx }));
      }
      return;
    }
    if (ev.type === 'clipboard-sync') {
      const utf8Bytes = new TextEncoder().encode(ev.text).byteLength;
      if (utf8Bytes > 0 && utf8Bytes <= 1200) {
        nativeWs.send(JSON.stringify(ev));
        return;
      }
    }
  }
  if (controlChannel && controlChannel.readyState === 'open') {
    controlChannel.send(JSON.stringify(ev));
  }
}

const NATIVE_QUALITY_MAP: Record<string, { kbps: number; fps: number; scalePct: number; label: string }> = {
  'native-ultra': { kbps: 28000, fps: 144, scalePct: 100, label: '原画 (最高4K / 144Hz / 28Mbps)' },
  'balanced-60': { kbps: 16000, fps: 60, scalePct: 100, label: '超清 (60fps / 100% / 16Mbps)' },
  'crisp-30': { kbps: 8500, fps: 50, scalePct: 100, label: '高清 (50fps / 100% / 8.5Mbps)' },
  'smooth-low': { kbps: 3500, fps: 30, scalePct: 75, label: '流畅 (30fps / 75% / 3.5Mbps)' },
  auto: { kbps: 14000, fps: 60, scalePct: 100, label: '自适应 (智能动态调节)' },
};

let autoAdaptiveTier: 'balanced-60' | 'crisp-30' | 'smooth-low' = 'balanced-60';
let autoGoodStreak = 0;

function applyAutoAdaptiveStep(rttMs: number, lossPct: number): void {
  const activePreset = ($<HTMLSelectElement>('tbQualitySelect')?.value || config?.quality || 'native-ultra') as string;
  if (activePreset !== 'auto' || !nativeWs || nativeWs.readyState !== WebSocket.OPEN) return;

  let desired: 'balanced-60' | 'crisp-30' | 'smooth-low' = autoAdaptiveTier;
  if (rttMs > 120 || lossPct >= 2.0) {
    autoGoodStreak = 0;
    desired = 'smooth-low';
  } else if (rttMs > 60 || lossPct >= 0.5) {
    autoGoodStreak = 0;
    desired = 'crisp-30';
  } else {
    autoGoodStreak += 1;
    if (autoAdaptiveTier === 'balanced-60' || autoGoodStreak >= 3) {
      desired = 'balanced-60';
    }
  }

  if (desired !== autoAdaptiveTier) {
    autoAdaptiveTier = desired;
    const q = NATIVE_QUALITY_MAP[desired];
    nativeWs.send(JSON.stringify({ type: 'bitrate', kbps: q.kbps, fps: q.fps, scalePct: q.scalePct }));
  }
}

function sendSessionCommand(ev: RemoteInputEvent): void {
  if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
    if (ev.type === 'switch-display') {
      const idx = Math.max(0, remoteDisplays.findIndex((d) => d.id === ev.displayId));
      nativeWs.send(JSON.stringify({ type: 'switch-display', displayIndex: idx }));
      return;
    }
    if (ev.type === 'quality-change') {
      const q = NATIVE_QUALITY_MAP[ev.preset] || NATIVE_QUALITY_MAP['native-ultra'];
      nativeWs.send(JSON.stringify({ type: 'bitrate', kbps: q.kbps, fps: q.fps, scalePct: q.scalePct }));
      nativeWs.send(JSON.stringify({ type: 'keyframe' }));
    }
  }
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
  ch.bufferedAmountLowThreshold = Math.min(512 * 1024, Math.floor(highWaterBytes / 2));
  const deadline = performance.now() + 30000;
  while (ch.readyState === 'open' && ch.bufferedAmount > highWaterBytes) {
    if (performance.now() > deadline) return false;
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        ch.removeEventListener('bufferedamountlow', finish);
        clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, 40);
      ch.addEventListener('bufferedamountlow', finish, { once: true });
    });
  }
  return ch.readyState === 'open';
}

async function streamFileToRemote(
  name: string,
  bytes: Uint8Array,
  clipboardPaste = false,
  clipboardPreload = false,
  relativePath?: string,
  clipboardBatch?: { idx: number; count: number }
): Promise<boolean> {
  if (!fileChannel || fileChannel.readyState !== 'open') {
    if (!clipboardPreload) showToast('文件通道尚未就绪', 'error');
    return false;
  }
  if (!clipboardPreload) {
    showToast(clipboardPaste ? `正在传输粘贴文件：${name}` : `正在传输文件：${name}`, 'info');
  }
  if (!clipboardPaste && !clipboardPreload) {
    activeFileCtrl = { name, sent: 0, total: bytes.byteLength, speedBps: 0, paused: false, cancelled: false };
    updateFileTransferUi(name, 0, bytes.byteLength);
  }
  const openLanes = fileDataChannels.filter((c) => c.readyState === 'open');
  // Keep clipboard paste/preload on single ordered fileChannel for 100% reliability across all host versions
  const useMulti = !clipboardPaste && !clipboardPreload && openLanes.length >= 2 && bytes.byteLength >= 512 * 1024;
  fileChannel.send(JSON.stringify({
    type: 'file-start',
    name,
    size: bytes.byteLength,
    multi: useMulti,
    clipboardPaste,
    clipboardPreload,
    relativePath,
    ...(clipboardBatch ? { clipboardBatchIdx: clipboardBatch.idx, clipboardBatchCount: clipboardBatch.count } : {}),
  }));
  if (useMulti) {
    // Allow file-start on control SCTP stream to reach older hosts before secondary data lanes send
    await new Promise((r) => setTimeout(r, 20));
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
        if (!clipboardPaste && !clipboardPreload && activeFileCtrl?.cancelled) { aborted = true; return; }
        while (!clipboardPaste && !clipboardPreload && activeFileCtrl?.paused && !activeFileCtrl?.cancelled) {
          if (lane.readyState !== 'open') { aborted = true; return; }
          await new Promise((r) => setTimeout(r, 120));
          lastSpeedMs = performance.now();
          lastSpeedBytes = completedBytes;
        }
        if (!clipboardPaste && !clipboardPreload && activeFileCtrl?.cancelled) { aborted = true; return; }
        if (aborted || lane.readyState !== 'open' || !fileChannel || fileChannel.readyState !== 'open') { aborted = true; return; }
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
        if (!clipboardPaste && !clipboardPreload && activeFileCtrl) activeFileCtrl.sent = completedBytes;
        const now = performance.now();
        if (!clipboardPaste && !clipboardPreload && (now - lastUiUpdate >= 200 || completedBytes >= bytes.byteLength)) {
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
    if (aborted || (!clipboardPaste && !clipboardPreload && activeFileCtrl?.cancelled)) {
      if (!clipboardPreload && (!activeFileCtrl?.cancelled || clipboardPaste)) showToast(`文件传输中断：${name}`, 'error');
      return false;
    }
    if (fileChannel.readyState === 'open') {
      fileChannel.send(JSON.stringify({ type: 'file-end' }));
    }
    if (!clipboardPaste && !clipboardPreload) activeFileCtrl = null;
    return true;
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
      return false;
    }
    while (!clipboardPaste && !clipboardPreload && activeFileCtrl?.paused && !activeFileCtrl?.cancelled) {
      if (fileChannel.readyState !== 'open') return false;
      await new Promise((r) => setTimeout(r, 120));
      lastSpeedMs = performance.now();
      lastSpeedBytes = offset;
    }
    if (!clipboardPaste && !clipboardPreload && activeFileCtrl?.cancelled) return false;
    if (!(await waitChannelDrain(fileChannel, 1024 * 1024))) {
      if (!clipboardPreload) showToast(`文件传输中断：${name}`, 'error');
      return false;
    }
    const end = Math.min(bytes.byteLength, offset + chunkSize);
    try {
      fileChannel.send(bytes.subarray(offset, end) as unknown as ArrayBuffer);
      failCount = 0;
    } catch {
      failCount += 1;
      if (failCount >= 50) {
        if (!clipboardPreload) showToast(`文件发送失败：${name}`, 'error');
        return false;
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
  if (fileChannel.readyState !== 'open') return false;
  fileChannel.send(JSON.stringify({ type: 'file-end' }));
  if (!clipboardPaste && !clipboardPreload) activeFileCtrl = null;
  return true;
}

let lastSyncedClipText = '';
let lastPreloadedFileSig = '';
let inFlightPreloadSig = '';
let metaCheckInFlight = false;
let queuedFileResync = false;
let preloadPromise: Promise<void> | null = null;
let pendingPasteSig = '';
let pendingPreloadResolve: (() => void) | null = null;

function dispatchClipboardText(text: string): void {
  lastSyncedClipText = text;
  // Writing text onto remote clipboard empties remote CF_HDROP, so allow file re-sync next time
  lastPreloadedFileSig = '';
  sendControl({ type: 'clipboard-sync', text });
}

async function syncLocalClipboardTextToRemote(): Promise<void> {
  if (!$<HTMLInputElement>('tbEnableControl').checked) return;
  const text = await window.remoteApi.readClipboard();
  if (!text || text === lastSyncedClipText) return;
  dispatchClipboardText(text);
}

async function syncLocalClipboardFilesToRemote(): Promise<void> {
  const nativeReady = Boolean(nativeWs && nativeWs.readyState === WebSocket.OPEN);
  if (!nativeReady && (!fileChannel || fileChannel.readyState !== 'open')) return;
  if (metaCheckInFlight || preloadPromise) {
    queuedFileResync = true;
    return;
  }
  metaCheckInFlight = true;
  let meta: Array<{ name: string; size: number; path: string }> = [];
  let sig = '';
  try {
    meta = await window.remoteApi.readClipboardFileMeta();
    if (!meta || meta.length === 0) return;
    sig = meta.map((f) => `${f.name}:${f.size}`).join('|');
  } finally {
    metaCheckInFlight = false;
  }
  if (!sig || sig === lastPreloadedFileSig || sig === inFlightPreloadSig) return;

  // Sunlogin-style virtual clipboard: send lightweight metadata (<1ms) immediately;
  // remote Explorer pulls bytes on-demand via IStream only when user clicks Paste / Ctrl+V.
  if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
    nativeWs.send(JSON.stringify({ type: 'clipboard-file-offer', files: meta }));
    lastPreloadedFileSig = sig;
    const label = meta.length > 1 ? `${meta[0].name} 等 ${meta.length} 个文件` : meta[0].name;
    showToast(`已同步剪贴板文件：${label}（可直接右键或 Ctrl+V 粘贴）`, 'success');
    return;
  }

  inFlightPreloadSig = sig;
  const waiter = new Promise<void>((res) => {
    pendingPreloadResolve = res;
    setTimeout(res, 15000);
  });
  preloadPromise = (async () => {
    try {
      const files = await window.remoteApi.readClipboardFiles();
      if (!files || files.length === 0) return;
      let allSent = true;
      for (let i = 0; i < files.length; i++) {
        const sentOk = await streamFileToRemote(files[i].name, files[i].bytes, false, true, undefined, { idx: i, count: files.length });
        if (!sentOk) { allSent = false; break; }
      }
      if (allSent) await waiter;
    } finally {
      inFlightPreloadSig = '';
      pendingPreloadResolve = null;
      preloadPromise = null;
      if (queuedFileResync) {
        queuedFileResync = false;
        queueMicrotask(() => {
          void syncLocalClipboardFilesToRemote();
        });
      }
    }
  })();
  await preloadPromise;
}

async function pasteClipboardFilesOrText(): Promise<boolean> {
  const meta = await window.remoteApi.readClipboardFileMeta();
  if (!meta || meta.length === 0) return false;
  const sig = meta.map((f) => `${f.name}:${f.size}`).join('|');
  if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
    if (sig !== lastPreloadedFileSig) {
      nativeWs.send(JSON.stringify({ type: 'clipboard-file-offer', files: meta }));
      lastPreloadedFileSig = sig;
      await new Promise((r) => setTimeout(r, 60));
    }
    sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
    sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
    sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
    sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
    showToast(`已粘贴文件：${meta[0].name}`, 'success');
    return true;
  }
  if (sig === lastPreloadedFileSig) {
    sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
    sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
    sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
    sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
    showToast(`已粘贴文件：${meta[0].name}`, 'success');
    return true;
  }
  if (sig === inFlightPreloadSig && preloadPromise) {
    pendingPasteSig = sig;
    showToast(`正在同步剪贴板文件：${meta[0].name}`, 'info');
    await preloadPromise;
    return true;
  }
  const files = await window.remoteApi.readClipboardFiles();
  if (!files || files.length === 0) return false;
  for (let i = 0; i < files.length; i++) {
    await streamFileToRemote(files[i].name, files[i].bytes, true, false, undefined, { idx: i, count: files.length });
  }
  lastPreloadedFileSig = sig;
  return true;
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
  let pendingMultiFrames: Uint8Array[] = [];
  let received = 0;
  let endRequested = false;
  let finalizing = false;

  const triggerInitialClipboardSync = () => {
    void syncLocalClipboardFilesToRemote();
    void syncLocalClipboardTextToRemote();
  };
  if (ch.readyState === 'open') triggerInitialClipboardSync();
  else ch.addEventListener('open', triggerInitialClipboardSync);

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
    pendingMultiFrames = [];
    chunks = [];
    endRequested = false;
    finalizing = false;
    const savedPath = await window.remoteApi.saveReceivedFile(meta.name, merged, meta.relativePath);
    ch.send(JSON.stringify({ type: 'file-saved', path: savedPath, name: meta.name }));
    showToast(`已接收文件至下载目录：${meta.name}`, 'success');
  };

  const applyMultiFrame = (frame: Uint8Array) => {
    if (!incomingMeta || !multiBuffer || frame.byteLength <= 8) return;
    const offset = new DataView(frame.buffer, frame.byteOffset, 8).getFloat64(0, true);
    const payload = frame.subarray(8);
    if (offset >= 0 && offset + payload.byteLength <= multiBuffer.byteLength) {
      multiBuffer.set(payload, offset);
    }
    received += payload.byteLength;
  };

  onMultiDataChunk = (frame: Uint8Array) => {
    if (!incomingMeta || !multiBuffer) {
      if (pendingMultiFrames.length < 256) pendingMultiFrames.push(frame);
      return;
    }
    if (frame.byteLength <= 8) return;
    applyMultiFrame(frame);
    if (endRequested && received >= incomingMeta.size) {
      void finalizeIncoming();
    }
  };

  ch.onmessage = async (ev) => {
    if (typeof ev.data === 'string') {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'clipboard-file-ready') {
        if (inFlightPreloadSig) lastPreloadedFileSig = inFlightPreloadSig;
        if (pendingPreloadResolve) {
          pendingPreloadResolve();
          pendingPreloadResolve = null;
        }
        if (pendingPasteSig && pendingPasteSig === lastPreloadedFileSig) {
          pendingPasteSig = '';
          sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
          sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
          sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
          sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
          showToast(`已粘贴文件到当前焦点窗口：${msg.name}`, 'success');
        } else {
          showToast(`已同步剪贴板文件至远端：${msg.name}（可直接右键粘贴）`, 'success');
        }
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
        if (multiBuffer && pendingMultiFrames.length > 0) {
          const queued = pendingMultiFrames.splice(0);
          for (const qf of queued) applyMultiFrame(qf);
        } else {
          pendingMultiFrames = [];
        }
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
let currentNativeWsPort = 0;
const detachedDisplayIds = new Set<string>();
const streamToSysDisplayId = new Map<string, string>();
const sysDisplayStreams = new Map<string, MediaStream>();

function getNormalizedCoordsForVideo(video: HTMLVideoElement, e: MouseEvent): { xNorm: number; yNorm: number } | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const rect = video.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const view = video.ownerDocument?.defaultView || window;
  const fitObj = view.getComputedStyle(video).objectFit;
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

let currentRemoteCursorShape = 'default';

function applyViewerCursorMode(shape?: string): void {
  if (typeof shape === 'string' && shape) {
    currentRemoteCursorShape = shape;
  }
  const controlOn = $<HTMLInputElement>('tbEnableControl').checked;
  const cursorVal = controlOn ? currentRemoteCursorShape : 'default';
  $<HTMLVideoElement>('remoteVideo').style.cursor = cursorVal;
  $<HTMLCanvasElement>('nativeCanvas').style.cursor = cursorVal;
  // Split-screen shows multiple monitors side-by-side; hide local CSS cursor on split tiles to prevent double cursor.
  const splitCursorVal = controlOn ? 'none' : 'default';
  for (const v of Array.from(document.querySelectorAll('#splitStage video'))) {
    (v as HTMLVideoElement).style.cursor = splitCursorVal;
  }
}

function attachRemoteKeyboardAndFocusHandlers(targetWin: Window): void {
  const isTextInputFocused = () => {
    const activeEl = targetWin.document.activeElement as HTMLInputElement | null;
    const tag = (activeEl?.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && activeEl?.type !== 'checkbox');
  };
  targetWin.addEventListener('focus', () => {
    void syncLocalClipboardTextToRemote();
    void syncLocalClipboardFilesToRemote();
  });
  targetWin.addEventListener('keydown', async (e) => {
    if (isTextInputFocused()) return;
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    if (targetWin === window && (e.ctrlKey && e.altKey) && (e.code === 'ArrowLeft' || e.code === 'ArrowRight') && remoteDisplays.length > 1) {
      if (e.repeat) return;
      const curIdx = Math.max(0, remoteDisplays.findIndex((d) => d.id === activeDisplaySrcId));
      const nextIdx = (curIdx + (e.code === 'ArrowRight' ? 1 : -1) + remoteDisplays.length) % remoteDisplays.length;
      const nextDisp = remoteDisplays[nextIdx];
      if (nextDisp) {
        if (splitScreenMode) {
          splitScreenMode = false;
          sendSessionCommand({ type: 'multi-stream-mode', enabled: false });
          renderSplitTiles();
        }
        activeDisplaySrcId = nextDisp.id;
        $<HTMLSelectElement>('tbDisplaySelect').value = nextDisp.id;
        sendSessionCommand({ type: 'switch-display', displayId: nextDisp.id });
        renderDisplayBar();
        showToast(`已切换至 ${nextDisp.name}`, 'info');
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyV') {
      if (e.repeat) return;
      // Only sync local clipboard to remote if local clipboard actually changed;
      // otherwise preserve the remote computer's own clipboard (e.g. remote CF_HDROP files copied for WeChat / Codex).
      await syncLocalClipboardFilesToRemote();
      await syncLocalClipboardTextToRemote();
      sendControl({ type: 'key-down', code: e.code, key: e.key });
      return;
    }
    sendControl({ type: 'key-down', code: e.code, key: e.key });
  });
  targetWin.addEventListener('blur', () => {
    if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
      for (const code of ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']) {
        nativeWs.send(JSON.stringify({ type: 'key-up', code }));
      }
    }
  });
  targetWin.addEventListener('keyup', (e) => {
    if (isTextInputFocused()) return;
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    sendControl({ type: 'key-up', code: e.code, key: e.key });
  });
}

function sendSurfacePointerEvent(
  type: 'mouse-move' | 'mouse-down' | 'mouse-up',
  displayIdx: number,
  displayId: string | undefined,
  xNorm: number,
  yNorm: number,
  button?: 'left' | 'right' | 'middle'
): void {
  if (!$<HTMLInputElement>('tbEnableControl').checked) return;
  if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
    nativeWs.send(JSON.stringify(button ? { type, display_idx: displayIdx, button, xNorm, yNorm } : { type, display_idx: displayIdx, xNorm, yNorm }));
    return;
  }
  const payload = button
    ? { type, button, xNorm, yNorm, ...(displayId ? { displayId } : {}) }
    : { type, xNorm, yNorm, ...(displayId ? { displayId } : {}) };
  if (type === 'mouse-move' && mouseChannel && mouseChannel.readyState === 'open') {
    mouseChannel.send(JSON.stringify(payload));
  } else if (controlChannel && controlChannel.readyState === 'open') {
    controlChannel.send(JSON.stringify(payload));
  }
}

function bindVideoSurfaceEvents(videoEl: HTMLVideoElement, getSysDisplayId: () => string | undefined): void {
  let lastMove = 0;
  const controlOn = $<HTMLInputElement>('tbEnableControl').checked;
  const isSplitTile = Boolean(videoEl.closest('#splitStage'));
  videoEl.style.cursor = controlOn ? (isSplitTile ? 'none' : currentRemoteCursorShape) : 'default';
  const resolveDisplayIdx = (displayId?: string) => {
    if (!displayId) return getActiveNativeDisplayIdx();
    const idx = remoteDisplays.findIndex((d) => (d.displayId || d.id) === displayId || d.id === displayId);
    return idx >= 0 ? idx : 0;
  };
  videoEl.addEventListener('mousemove', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    const now = performance.now();
    if (now - lastMove < 8) return;
    const c = getNormalizedCoordsForVideo(videoEl, e);
    if (!c) return;
    lastMove = now;
    const displayId = getSysDisplayId();
    sendSurfacePointerEvent('mouse-move', resolveDisplayIdx(displayId), displayId, c.xNorm, c.yNorm);
  });
  videoEl.addEventListener('mouseenter', () => {
    void syncLocalClipboardFilesToRemote();
  });
  videoEl.addEventListener('mousedown', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    videoEl.focus();
    const c = getNormalizedCoordsForVideo(videoEl, e);
    if (!c) return;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    if (btn === 'right') {
      void syncLocalClipboardFilesToRemote();
    }
    const displayId = getSysDisplayId();
    sendSurfacePointerEvent('mouse-down', resolveDisplayIdx(displayId), displayId, c.xNorm, c.yNorm, btn);
  });
  videoEl.addEventListener('mouseup', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    const c = getNormalizedCoordsForVideo(videoEl, e);
    if (!c) return;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    const displayId = getSysDisplayId();
    sendSurfacePointerEvent('mouse-up', resolveDisplayIdx(displayId), displayId, c.xNorm, c.yNorm, btn);
  });
  videoEl.addEventListener('contextmenu', (e) => e.preventDefault());
  videoEl.addEventListener('wheel', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    const displayId = getSysDisplayId();
    if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
      nativeWs.send(JSON.stringify({ type: 'mouse-wheel', deltaY: e.deltaY }));
    } else if (controlChannel && controlChannel.readyState === 'open') {
      controlChannel.send(JSON.stringify({ type: 'mouse-wheel', deltaX: e.deltaX, deltaY: e.deltaY, ...(displayId ? { displayId } : {}) }));
    }
  }, { passive: false });
}

function renderSplitTiles(): void {
  const splitEl = $('splitStage');
  const mainVideo = $<HTMLVideoElement>('remoteVideo');
  const nativeCanvas = $<HTMLCanvasElement>('nativeCanvas');
  const nativeActive = Boolean(nativeWs && nativeWs.readyState === WebSocket.OPEN);

  if (!splitScreenMode || remoteDisplays.length <= 1) {
    splitEl.classList.add('hidden');
    splitEl.innerHTML = '';
    $('btnSplitScreen').classList.remove('active');
    if (nativeActive) {
      mainVideo.classList.add('hidden');
      nativeCanvas.classList.remove('hidden');
    } else {
      nativeCanvas.classList.add('hidden');
      mainVideo.classList.remove('hidden');
    }
    return;
  }
  mainVideo.classList.add('hidden');
  nativeCanvas.classList.add('hidden');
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
      </div>
      <video autoplay playsinline muted tabindex="0"></video>
      <div class="split-tile-loading">正在建立画面...</div>
    `;
    const v = tile.querySelector('video') as HTMLVideoElement;
    const loadingEl = tile.querySelector('.split-tile-loading') as HTMLElement;
    const hideTileMask = () => loadingEl.classList.add('hidden');
    v.addEventListener('loadeddata', hideTileMask);
    v.addEventListener('playing', hideTileMask);
    const st = sysDisplayStreams.get(sysId);
    if (st) {
      v.srcObject = st;
      v.play().catch(() => {});
      if (v.readyState >= 2) hideTileMask();
    }
    bindVideoSurfaceEvents(v, () => sysId);
    splitEl.appendChild(tile);
  }
}

function renderDisplayBar(): void {
  const bar = $('displayBar');
  const tabs = $('displayTabs');
  const splitBtn = document.getElementById('btnSplitScreen');
  const visibleDisplays = remoteDisplays.filter((d) => !detachedDisplayIds.has(d.displayId || d.id));
  if (remoteDisplays.length <= 1) {
    bar.classList.add('hidden');
    splitBtn?.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  splitBtn?.classList.remove('hidden');
  tabs.innerHTML = '';
  for (const disp of visibleDisplays) {
    const dispIdx = Math.max(0, remoteDisplays.findIndex((d) => d.id === disp.id));
    const sysId = disp.displayId || disp.id;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `display-tab ${!splitScreenMode && activeDisplaySrcId === disp.id ? 'active' : ''}`;
    btn.textContent = `${disp.name} (${disp.res})`;
    btn.title = '点击切换屏幕，或向下拖出标签栏拆分为独立窗口';

    let dragStartX = 0;
    let dragStartY = 0;
    let draggedOut = false;
    let suppressNextClick = false;
    let ghostEl: HTMLDivElement | null = null;

    const cleanupDrag = () => {
      if (ghostEl) {
        ghostEl.remove();
        ghostEl = null;
      }
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };

    const onPointerMove = (pe: PointerEvent) => {
      const dx = pe.clientX - dragStartX;
      const dy = pe.clientY - dragStartY;
      if (!draggedOut && (dy > 26 || Math.abs(dx) > 48 && Math.abs(dy) > 16)) {
        draggedOut = true;
        suppressNextClick = true;
        ghostEl = document.createElement('div');
        ghostEl.textContent = `拖出独立窗口: ${disp.name}`;
        ghostEl.style.cssText = 'position:fixed;z-index:9999;pointer-events:none;padding:5px 10px;border-radius:8px;background:#007aff;color:#fff;font-size:12px;font-weight:600;box-shadow:0 8px 20px rgba(0,122,255,0.35);';
        document.body.appendChild(ghostEl);
      }
      if (ghostEl) {
        ghostEl.style.left = `${pe.clientX + 10}px`;
        ghostEl.style.top = `${pe.clientY + 10}px`;
      }
    };

    const onPointerUp = (pe: PointerEvent) => {
      const wasDragged = draggedOut;
      cleanupDrag();
      if (!wasDragged) return;
      if (visibleDisplays.length <= 1) {
        showToast('至少保留一个主窗口屏幕', 'info');
        return;
      }
      if (!currentNativeWsPort) {
        showToast('原生通道尚未就绪，暂不支持拖拽拆窗', 'info');
        return;
      }
      detachedDisplayIds.add(sysId);
      if (activeDisplaySrcId === disp.id) {
        const fallback = visibleDisplays.find((d) => d.id !== disp.id);
        if (fallback) {
          activeDisplaySrcId = fallback.id;
          $<HTMLSelectElement>('tbDisplaySelect').value = fallback.id;
          sendSessionCommand({ type: 'switch-display', displayId: fallback.id });
        }
      }
      renderDisplayBar();
      void window.remoteApi.openDetachedDisplayWindow({
        displayId: sysId,
        displayIndex: dispIdx,
        name: disp.name,
        res: disp.res,
        hostName: config?.hostName || '远程设备',
        wsPort: currentNativeWsPort,
        screenX: pe.screenX,
        screenY: pe.screenY,
      });
    };

    btn.addEventListener('pointerdown', (pe) => {
      if (pe.button !== 0 || visibleDisplays.length <= 1) return;
      dragStartX = pe.clientX;
      dragStartY = pe.clientY;
      draggedOut = false;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
    });

    btn.onclick = () => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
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
            applyViewerCursorMode(msg.shape || 'default');
          } else if (msg.type === 'privacy-screen-state') {
            syncPrivacyButtonUi(Boolean(msg.enabled));
          } else if (msg.type === 'display-streams' && Array.isArray(msg.map)) {
            streamToSysDisplayId.clear();
            for (const item of msg.map) {
              if (item.streamId && item.displayId) {
                streamToSysDisplayId.set(item.streamId, item.displayId);
              }
            }
            for (const [sid, did] of streamToSysDisplayId.entries()) {
              const matched = sysDisplayStreams.get(sid);
              if (matched) {
                sysDisplayStreams.set(did, matched);
              }
            }
            if (splitScreenMode) renderSplitTiles();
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
      } else {
        sysDisplayStreams.set(stream.id, stream);
        const activeDisp = remoteDisplays.find((d) => d.id === activeDisplaySrcId);
        if (activeDisp) {
          sysDisplayStreams.set(activeDisp.displayId || activeDisp.id, stream);
        }
      }

      const video = $<HTMLVideoElement>('remoteVideo');
      const nativeActive = Boolean(nativeWs && nativeWs.readyState === WebSocket.OPEN);
      if (!nativeActive && (!video.srcObject || !splitScreenMode)) {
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
  const updateDuration = () => {
    const sec = Math.max(0, Math.floor((Date.now() - sessionStartMs) / 1000));
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    $('sessDuration').textContent = `${h}:${m}:${s}`;
  };
  updateDuration();
  if (durationTimer) clearInterval(durationTimer);
  durationTimer = window.setInterval(updateDuration, 1000);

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
    let linkMode = '';
    const candTypes = new Map<string, string>();
    stats.forEach((r) => {
      if ((r.type === 'local-candidate' || r.type === 'remote-candidate') && r.id && r.candidateType) {
        candTypes.set(r.id, r.candidateType);
      }
    });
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
      if (r.type === 'candidate-pair' && r.nominated) {
        if (r.currentRoundTripTime !== undefined) {
          rtt = `${Math.round(r.currentRoundTripTime * 1000)}`;
        }
        const lt = candTypes.get(r.localCandidateId || '');
        const rt = candTypes.get(r.remoteCandidateId || '');
        if (lt === 'relay' || rt === 'relay') linkMode = '中继';
        else if (lt || rt) linkMode = 'P2P直连';
      }
    });
    if (nativeWs) return;
    $('sessRttVal').textContent = `${rtt} ms`;
    $('sessFpsVal').textContent = `${fps} fps`;
    $('sessRes').textContent = `${res} · ${mbps} Mbps`;
    const rttNum = Number(rtt);
    const bwBps = Number(mbps) * 1_000_000;
    updateNetworkDetailsPanel({
      rttMs: Number.isFinite(rttNum) ? rttNum : 0,
      frameDelayMs: Number.isFinite(rttNum) ? Math.max(1, Math.round(rttNum / 2 + 12)) : 0,
      fps: fps === '-' ? 0 : Number(fps) || 0,
      bandwidthBps: Number.isFinite(bwBps) ? bwBps : 0,
      lossPct: 0,
      hostIp: '-',
      viewerIp: '-',
      codecLabel: '软编/硬解',
      encodeMode: 'VP9/H264',
      captureMode: 'WebRTC',
    });
  }, 1000);
}

function formatBandwidth(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0.0 Kbps';
  if (bps < 1_000_000) return `${(bps / 1000).toFixed(1)} Kbps`;
  return `${(bps / 1_000_000).toFixed(1)} Mbps`;
}

function updateNetworkDetailsPanel(data: {
  rttMs: number;
  frameDelayMs: number;
  fps: number;
  bandwidthBps: number;
  lossPct: number;
  hostIp: string;
  viewerIp: string;
  codecLabel: string;
  encodeMode: string;
  captureMode: string;
}): void {
  const levelClass = data.rttMs <= 150 ? 'net-good' : data.rttMs <= 300 ? 'net-warn' : 'net-poor';
  const pill = document.getElementById('btnNetDetails');
  const bars = document.getElementById('ndSignalBars');
  if (pill) {
    pill.classList.remove('net-good', 'net-warn', 'net-poor');
    pill.classList.add(levelClass);
  }
  if (bars) {
    bars.setAttribute('class', `net-bars ${levelClass}`);
  }
  const setTxt = (id: string, val: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setTxt('ndRtt', `${data.rttMs} ms`);
  setTxt('ndFrameDelay', `${data.frameDelayMs} ms`);
  setTxt('ndFps', `${data.fps}`);
  setTxt('ndBandwidth', formatBandwidth(data.bandwidthBps));
  setTxt('ndLoss', `${data.lossPct.toFixed(1)}%`);
  setTxt('ndHostIp', data.hostIp || '-');
  setTxt('ndViewerIp', data.viewerIp || '-');
  const ver = config?.hostVersion
    ? `v${config.hostVersion}`
    : config?.viewerVersion
      ? `v${config.viewerVersion}`
      : '-';
  const osName = config?.hostOs || (config?.hostPlatform === 'darwin' ? 'macOS' : config?.hostPlatform === 'win32' ? 'Windows' : '-');
  setTxt('ndClientVer', ver);
  setTxt('ndClientOs', osName);
  setTxt('ndCodec', data.codecLabel);
  setTxt('ndEncodeMode', data.encodeMode);
  setTxt('ndCaptureMode', data.captureMode);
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
  if (nativeWs) { try { nativeWs.close(); } catch { /* ignore */ } nativeWs = null; }
  if (nativeDecoder) { try { nativeDecoder.close(); } catch { /* ignore */ } nativeDecoder = null; }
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
  const netBtn = document.getElementById('btnNetDetails');
  const netPop = document.getElementById('netDetailsPopover');
  if (netBtn && netPop) {
    netBtn.onclick = (e) => {
      e.stopPropagation();
      const willShow = netPop.classList.contains('hidden');
      netPop.classList.toggle('hidden', !willShow);
      netBtn.classList.toggle('active', willShow);
    };
    netPop.onclick = (e) => e.stopPropagation();
    document.addEventListener('click', () => {
      if (!netPop.classList.contains('hidden')) {
        netPop.classList.add('hidden');
        netBtn.classList.remove('active');
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !netPop.classList.contains('hidden')) {
        netPop.classList.add('hidden');
        netBtn.classList.remove('active');
      }
    });
  }
  const backWorkspaceBtn = document.getElementById('tbBackToWorkspace');
  if (backWorkspaceBtn) backWorkspaceBtn.onclick = () => window.remoteApi.focusMainWindow();
  $('tbDisconnect').onclick = () => endSessionAndClose();

  $<HTMLInputElement>('tbEnableControl').onchange = (e) => {
    $('stageContainer').classList.toggle('control-active', (e.target as HTMLInputElement).checked);
    applyViewerCursorMode();
  };
  let currentScaleMode = 'fit';
  function applySessionScaleMode(mode: string): void {
    currentScaleMode = mode;
    const stage = $('stageContainer');
    const v = $<HTMLVideoElement>('remoteVideo');
    const c = $<HTMLCanvasElement>('nativeCanvas');
    stage.classList.remove('contain-mode', 'fit-mode', 'zoom-mode', 'pixel-mode');
    if (mode === 'fit') {
      stage.classList.add('contain-mode');
      v.style.width = '';
      v.style.height = '';
      c.style.width = '';
      c.style.height = '';
    } else if (mode === 'fill') {
      stage.classList.add('fit-mode');
      v.style.width = '';
      v.style.height = '';
      c.style.width = '';
      c.style.height = '';
    } else {
      const z = parseFloat(mode) || 1;
      const dpr = window.devicePixelRatio || 1;
      stage.classList.add('zoom-mode');
      if (v.videoWidth > 0) {
        v.style.width = `${Math.round((v.videoWidth / dpr) * z)}px`;
        v.style.height = `${Math.round((v.videoHeight / dpr) * z)}px`;
      }
      if (c.width > 0) {
        c.style.width = `${Math.round((c.width / dpr) * z)}px`;
        c.style.height = `${Math.round((c.height / dpr) * z)}px`;
      }
    }
  }
  const scaleSelect = document.getElementById('tbScaleSelect') as HTMLSelectElement | null;
  if (scaleSelect) {
    scaleSelect.onchange = () => applySessionScaleMode(scaleSelect.value);
  }
  $<HTMLVideoElement>('remoteVideo').addEventListener('loadedmetadata', () => {
    applySessionScaleMode(currentScaleMode);
  });
  $('stageContainer').addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const steps = ['0.5', '0.75', '1', '1.25', '1.5', '2'];
    let idx = steps.indexOf(currentScaleMode);
    if (idx === -1) idx = 2;
    idx = e.deltaY < 0 ? Math.min(steps.length - 1, idx + 1) : Math.max(0, idx - 1);
    const next = steps[idx];
    if (scaleSelect) scaleSelect.value = next;
    applySessionScaleMode(next);
    showToast(`画面缩放: ${Math.round(parseFloat(next) * 100)}%`, 'info');
  }, { passive: false });

  function sendSessionResolution(val: string): void {
    const stage = $('stageContainer');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    let mode: 'native' | 'fit-window' | 'fixed' = 'native';
    let width = 0;
    let height = 0;
    if (val === 'fit-window') {
      mode = 'fit-window';
      width = Math.max(640, Math.round(stage.clientWidth * dpr));
      height = Math.max(360, Math.round(stage.clientHeight * dpr));
    } else if (val !== 'native') {
      mode = 'fixed';
      const [wStr, hStr] = val.split('x');
      width = parseInt(wStr, 10) || 0;
      height = parseInt(hStr, 10) || 0;
    }

    if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
      const activePreset = ($<HTMLSelectElement>('tbQualitySelect')?.value || config?.quality || 'native-ultra') as string;
      const q = NATIVE_QUALITY_MAP[activePreset] || NATIVE_QUALITY_MAP['native-ultra'];
      let scalePct = q.scalePct;
      if (mode !== 'native' && width > 0) {
        const baseW = nativeVideoSize.width || 1920;
        scalePct = Math.max(30, Math.min(100, Math.round((width / baseW) * 100)));
      }
      nativeWs.send(JSON.stringify({ type: 'bitrate', kbps: q.kbps, fps: q.fps, scalePct }));
      nativeWs.send(JSON.stringify({ type: 'keyframe' }));
    }
    if (controlChannel && controlChannel.readyState === 'open') {
      controlChannel.send(JSON.stringify(mode === 'native' ? { type: 'set-resolution', mode: 'native' } : { type: 'set-resolution', mode, width, height }));
    }
  }
  const resSelect = document.getElementById('tbResolutionSelect') as HTMLSelectElement | null;
  let resResizeTimer: number | null = null;
  if (resSelect) {
    resSelect.onchange = () => {
      sendSessionResolution(resSelect.value);
      showToast(`已切换分辨率: ${resSelect.options[resSelect.selectedIndex]?.text || resSelect.value}`, 'info');
    };
  }
  window.addEventListener('resize', () => {
    if (resSelect?.value !== 'fit-window') return;
    if (resResizeTimer !== null) clearTimeout(resResizeTimer);
    resResizeTimer = window.setTimeout(() => sendSessionResolution('fit-window'), 300);
  });

  $<HTMLInputElement>('tbPixelPerfect').onchange = (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    applySessionScaleMode(checked ? '1' : 'fit');
    if (scaleSelect) scaleSelect.value = checked ? '1' : 'fit';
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
  $<HTMLSelectElement>('tbQualitySelect').onchange = (e) => {
    const preset = (e.target as HTMLSelectElement).value as QualityPresetId;
    sendSessionCommand({ type: 'quality-change', preset });
    const q = NATIVE_QUALITY_MAP[preset];
    if (q) showToast(`已切换画质：${q.label}`, 'info');
  };
  $('tbPrivacyScreen').onclick = () => {
    const next = !privacyActive;
    syncPrivacyButtonUi(next);
    sendSessionCommand({ type: 'privacy-screen-toggle', enabled: next });
    showToast(next ? '已为远端开启隐私屏保护' : '已关闭远端隐私屏保护', 'info');
  };
  const syncClipBtn = document.getElementById('tbSyncClipboard');
  if (syncClipBtn) {
    syncClipBtn.onclick = async () => {
      const text = await window.remoteApi.readClipboard();
      if (text) {
        dispatchClipboardText(text);
        showToast('已同步剪贴板文本至远端', 'success');
      } else {
        showToast('本机剪贴板为空', 'info');
      }
    };
  }
  const pasteFileBtn = document.getElementById('tbPasteFile');
  if (pasteFileBtn) {
    pasteFileBtn.onclick = async () => {
      const sent = await pasteClipboardFilesOrText();
      if (!sent) showToast('剪贴板中未检测到已复制(Ctrl+C)的文件', 'info');
    };
  }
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
    const nc = $<HTMLCanvasElement>('nativeCanvas');
    if (!nc.classList.contains('hidden') && nc.width > 0) {
      const a = document.createElement('a');
      a.href = nc.toDataURL('image/png');
      a.download = `XFreeDesk_${Date.now()}.png`;
      a.click();
      return;
    }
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
  let fsHideTimer: number | null = null;
  const fsHandle = document.getElementById('fsTopHandle');
  const fsDrawer = $('sessionToolbarDrawer');
  function showFsToolbarTemporarily(): void {
    if (!document.fullscreenElement) return;
    fsDrawer.classList.remove('hidden');
    fsHandle?.classList.add('hidden');
    if (fsHideTimer !== null) {
      clearTimeout(fsHideTimer);
      fsHideTimer = null;
    }
  }
  function scheduleHideFsToolbar(): void {
    if (!document.fullscreenElement) return;
    if (fsHideTimer !== null) clearTimeout(fsHideTimer);
    fsHideTimer = window.setTimeout(() => {
      if (!document.fullscreenElement) return;
      fsDrawer.classList.add('hidden');
      fsHandle?.classList.remove('hidden');
    }, 1000);
  }
  if (fsHandle) {
    fsHandle.addEventListener('mouseenter', showFsToolbarTemporarily);
    fsHandle.addEventListener('click', showFsToolbarTemporarily);
  }
  fsDrawer.addEventListener('mouseenter', () => {
    if (fsHideTimer !== null) {
      clearTimeout(fsHideTimer);
      fsHideTimer = null;
    }
  });
  fsDrawer.addEventListener('mouseleave', scheduleHideFsToolbar);
  document.addEventListener('mousemove', (e) => {
    if (!document.fullscreenElement) return;
    if (e.clientY <= 8) showFsToolbarTemporarily();
  });
  document.addEventListener('fullscreenchange', () => {
    const isFs = Boolean(document.fullscreenElement);
    $('sessionOverlay').classList.toggle('is-fullscreen', isFs);
    const fsBtn = $('tbFullscreen');
    fsBtn.innerHTML = isFs
      ? '<i data-lucide="minimize-2" class="ico-xs"></i> 退出全屏'
      : '<i data-lucide="maximize-2" class="ico-xs"></i> 全屏';
    (window as any).lucide?.createIcons();
    if (isFs) {
      fsDrawer.classList.add('hidden');
      fsHandle?.classList.remove('hidden');
    } else {
      if (fsHideTimer !== null) clearTimeout(fsHideTimer);
      fsDrawer.classList.remove('hidden');
      fsHandle?.classList.add('hidden');
    }
  });

  $('tbFullscreen').onclick = () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(() => {});
  };

  const video = $<HTMLVideoElement>('remoteVideo');
  bindVideoSurfaceEvents(video, () => {
    const d = remoteDisplays.find((x) => x.id === activeDisplaySrcId);
    return d?.displayId || d?.id || undefined;
  });
  const clipWatchTimer = window.setInterval(() => {
    if (document.hasFocus()) {
      void syncLocalClipboardTextToRemote();
    }
  }, 300);
  window.addEventListener('beforeunload', () => clearInterval(clipWatchTimer));
  attachRemoteKeyboardAndFocusHandlers(window);
}

let nativeWs: WebSocket | null = null;
let nativeDecoder: VideoDecoder | null = null;
let nativeCanvasBound = false;
let nativeVideoSize = { width: 0, height: 0 };
let nativeFrameCounter = 0;
let nativeByteCounter = 0;
let nativeLastFrameTimestampUs = 0;

function getNormalizedCanvasCoords(canvas: HTMLCanvasElement, e: MouseEvent): { xNorm: number; yNorm: number } | null {
  const vw = canvas.width || nativeVideoSize.width;
  const vh = canvas.height || nativeVideoSize.height;
  if (!vw || !vh) return null;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const fitObj = getComputedStyle(canvas).objectFit;
  let renderW = rect.width;
  let renderH = rect.height;
  let offsetX = 0;
  let offsetY = 0;
  if (fitObj === 'contain') {
    const videoAspect = vw / vh;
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

function getActiveNativeDisplayIdx(): number {
  const idx = remoteDisplays.findIndex((d) => d.id === activeDisplaySrcId);
  return idx >= 0 ? idx : 0;
}

function bindNativeCanvasEvents(canvas: HTMLCanvasElement): void {
  if (nativeCanvasBound) return;
  nativeCanvasBound = true;
  let lastMoveAt = 0;
  let pendingMoveCoords: { xNorm: number; yNorm: number } | null = null;
  let pendingMoveTimer: number | null = null;

  const flushPendingMove = () => {
    pendingMoveTimer = null;
    if (!pendingMoveCoords) return;
    if (!nativeWs || nativeWs.readyState !== WebSocket.OPEN) {
      pendingMoveCoords = null;
      return;
    }
    const coords = pendingMoveCoords;
    pendingMoveCoords = null;
    lastMoveAt = performance.now();
    nativeWs.send(JSON.stringify({
      type: 'mouse-move',
      display_idx: getActiveNativeDisplayIdx(),
      xNorm: coords.xNorm,
      yNorm: coords.yNorm,
    }));
  };

  canvas.addEventListener('mousemove', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    if (!nativeWs || nativeWs.readyState !== WebSocket.OPEN) return;
    const coords = getNormalizedCanvasCoords(canvas, e);
    if (!coords) return;
    const now = performance.now();
    const elapsed = now - lastMoveAt;
    if (elapsed < 5) {
      pendingMoveCoords = coords;
      if (pendingMoveTimer === null) {
        pendingMoveTimer = window.setTimeout(flushPendingMove, Math.max(1, 5 - elapsed));
      }
      return;
    }
    if (pendingMoveTimer !== null) {
      clearTimeout(pendingMoveTimer);
      pendingMoveTimer = null;
    }
    pendingMoveCoords = null;
    lastMoveAt = now;
    nativeWs.send(JSON.stringify({
      type: 'mouse-move',
      display_idx: getActiveNativeDisplayIdx(),
      xNorm: coords.xNorm,
      yNorm: coords.yNorm,
    }));
  });

  canvas.addEventListener('mouseenter', () => {
    void syncLocalClipboardFilesToRemote();
  });

  canvas.addEventListener('mousedown', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    canvas.focus();
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    if (button === 'right') {
      void syncLocalClipboardFilesToRemote();
    }
    if (!nativeWs || nativeWs.readyState !== WebSocket.OPEN) return;
    const coords = getNormalizedCanvasCoords(canvas, e);
    if (!coords) return;
    nativeWs.send(JSON.stringify({
      type: 'mouse-down',
      display_idx: getActiveNativeDisplayIdx(),
      button,
      xNorm: coords.xNorm,
      yNorm: coords.yNorm,
    }));
  });

  canvas.addEventListener('mouseup', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    if (!nativeWs || nativeWs.readyState !== WebSocket.OPEN) return;
    const coords = getNormalizedCanvasCoords(canvas, e);
    if (!coords) return;
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    nativeWs.send(JSON.stringify({
      type: 'mouse-up',
      display_idx: getActiveNativeDisplayIdx(),
      button,
      xNorm: coords.xNorm,
      yNorm: coords.yNorm,
    }));
  });

  let pendingWheelY = 0;
  let pendingWheelTimer: number | null = null;
  const flushWheel = () => {
    pendingWheelTimer = null;
    if (!pendingWheelY) return;
    const dy = Math.round(pendingWheelY);
    pendingWheelY = 0;
    if (dy !== 0 && nativeWs && nativeWs.readyState === WebSocket.OPEN) {
      nativeWs.send(JSON.stringify({ type: 'mouse-wheel', deltaY: dy }));
    }
  };

  canvas.addEventListener('wheel', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    if (!nativeWs || nativeWs.readyState !== WebSocket.OPEN) return;
    e.preventDefault();
    pendingWheelY += e.deltaY;
    if (pendingWheelTimer === null) {
      pendingWheelTimer = window.setTimeout(flushWheel, 10);
    }
  }, { passive: false });

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
}

function renderLosslessQoiToCanvas(
  qoi: Uint8Array,
  w: number,
  h: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D | null
): void {
  if (!ctx || w <= 0 || h <= 0 || qoi.length < 22) return;
  if (qoi[0] !== 0x71 || qoi[1] !== 0x6f || qoi[2] !== 0x69 || qoi[3] !== 0x66) return; // "qoif"
  const totalPixels = w * h;
  const rgba = new Uint8ClampedArray(totalPixels * 4);
  const index = new Uint8Array(64 * 4);
  let pr = 0, pg = 0, pb = 0, pa = 255;
  let run = 0;
  let p = 14;
  const end = qoi.length - 8;
  for (let px = 0; px < totalPixels; px++) {
    if (run > 0) {
      run--;
    } else if (p < end) {
      const b1 = qoi[p++];
      if (b1 === 0xfe) {
        pr = qoi[p++]; pg = qoi[p++]; pb = qoi[p++];
      } else if (b1 === 0xff) {
        pr = qoi[p++]; pg = qoi[p++]; pb = qoi[p++]; pa = qoi[p++];
      } else if ((b1 & 0xc0) === 0x00) {
        const idx = b1 * 4;
        pr = index[idx]; pg = index[idx + 1]; pb = index[idx + 2]; pa = index[idx + 3];
      } else if ((b1 & 0xc0) === 0x40) {
        pr = (pr + ((b1 >> 4) & 0x03) - 2) & 0xff;
        pg = (pg + ((b1 >> 2) & 0x03) - 2) & 0xff;
        pb = (pb + (b1 & 0x03) - 2) & 0xff;
      } else if ((b1 & 0xc0) === 0x80) {
        const b2 = qoi[p++];
        const vg = (b1 & 0x3f) - 32;
        pr = (pr + vg - 8 + ((b2 >> 4) & 0x0f)) & 0xff;
        pg = (pg + vg) & 0xff;
        pb = (pb + vg - 8 + (b2 & 0x0f)) & 0xff;
      } else {
        run = b1 & 0x3f;
      }
      const idx = ((pr * 3 + pg * 5 + pb * 7 + pa * 11) & 63) * 4;
      index[idx] = pr; index[idx + 1] = pg; index[idx + 2] = pb; index[idx + 3] = pa;
    }
    const out = px * 4;
    rgba[out] = pr;
    rgba[out + 1] = pg;
    rgba[out + 2] = pb;
    rgba[out + 3] = pa;
  }
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    nativeVideoSize = { width: w, height: h };
  }
  ctx.putImageData(new ImageData(rgba, w, h), 0, 0);
}

async function startNativeViewer(wsPort: number): Promise<void> {
  currentNativeWsPort = wsPort;
  if (nativeWs) { try { nativeWs.close(); } catch { /* ignore */ } nativeWs = null; }
  if (nativeDecoder) { try { nativeDecoder.close(); } catch { /* ignore */ } nativeDecoder = null; }

  const canvas = $<HTMLCanvasElement>('nativeCanvas');
  const video = $<HTMLVideoElement>('remoteVideo');
  video.classList.add('hidden');
  canvas.classList.remove('hidden');
  bindNativeCanvasEvents(canvas);

  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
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
      // try next codec profile
    }
  }

  let awaitingKey = true;
  let configured = false;
  let hwErrors = 0;
  let nativeFirstFrameDone = false;
  let lastDecodeMs = 2;

  const ensureConfigured = () => {
    if (!nativeDecoder || nativeDecoder.state === 'closed') {
      nativeDecoder = new VideoDecoder({
        output: (frame) => {
          hwErrors = 0;
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
            canvas.width = frame.displayWidth;
            canvas.height = frame.displayHeight;
            nativeVideoSize = { width: frame.displayWidth, height: frame.displayHeight };
            if ($<HTMLInputElement>('tbPixelPerfect').checked) {
              const dpr = window.devicePixelRatio || 1;
              canvas.style.width = `${Math.round(frame.displayWidth / dpr)}px`;
              canvas.style.height = `${Math.round(frame.displayHeight / dpr)}px`;
            }
          }
          const tDraw = performance.now();
          if (ctx) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
          }
          frame.close();
          lastDecodeMs = Math.max(1, Math.round(performance.now() - tDraw + 2));
          nativeFrameCounter += 1;
          $('sessionLoadingMask').classList.add('hidden');
          if (!nativeFirstFrameDone) {
            nativeFirstFrameDone = true;
            canvas.focus();
            startSessionTimers();
          }
        },
        error: () => {
          hwErrors += 1;
          awaitingKey = true;
          if (nativeWs && nativeWs.readyState === WebSocket.OPEN) {
            nativeWs.send(JSON.stringify({ type: 'keyframe' }));
          }
        },
      });
      configured = false;
    }
    if (!configured || nativeDecoder.state === 'unconfigured') {
      nativeDecoder.configure({
        codec: selectedCodec,
        hardwareAcceleration: hwErrors >= 2 ? 'no-preference' : 'prefer-hardware',
        optimizeForLatency: true,
      });
      configured = true;
    }
  };

  ensureConfigured();
  const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`);
  ws.binaryType = 'arraybuffer';
  nativeWs = ws;

  ws.onopen = () => {
    const preset = ($<HTMLSelectElement>('tbQualitySelect').value || config?.quality || 'native-ultra') as string;
    const q = NATIVE_QUALITY_MAP[preset] || NATIVE_QUALITY_MAP['native-ultra'];
    ws.send(JSON.stringify({ type: 'bitrate', kbps: q.kbps, fps: q.fps, scalePct: q.scalePct }));
    ws.send(JSON.stringify({ type: 'keyframe' }));
    void syncLocalClipboardFilesToRemote();
    void syncLocalClipboardTextToRemote();
  };

  ws.onmessage = (ev) => {
    if (typeof ev.data === 'string') {
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          shape?: string;
          rttMs?: number;
          hostProcMs?: number;
          lossPct?: number;
          mode?: string;
          hostIp?: string;
          viewerIp?: string;
          captureMode?: string;
        };
        if (msg.type === 'cursor') {
          const shape = msg.shape || 'default';
          const enabled = $<HTMLInputElement>('tbEnableControl').checked;
          canvas.style.cursor = enabled ? shape : 'default';
          $('stageContainer').style.cursor = enabled ? shape : 'default';
        } else if (msg.type === 'stats') {
          const fps = nativeFrameCounter;
          const bps = nativeByteCounter * 8;
          const mbps = bps / 1_000_000;
          nativeFrameCounter = 0;
          nativeByteCounter = 0;
          const rtt = Number(msg.rttMs ?? 0);
          const hostProc = Number(msg.hostProcMs ?? 0);
          const lossPct = Number(msg.lossPct ?? 0);
          const frameDelayMs = Math.max(1, Math.round(rtt / 2 + hostProc + lastDecodeMs));
          const resStr = nativeVideoSize.width > 0 ? `${nativeVideoSize.width}×${nativeVideoSize.height}` : '-×-';
          $('sessRttVal').textContent = `${rtt} ms`;
          $('sessFpsVal').textContent = `${fps} fps`;
          $('sessRes').textContent = `${resStr} · ${mbps.toFixed(1)} Mbps`;
          applyAutoAdaptiveStep(rtt, lossPct);
          updateNetworkDetailsPanel({
            rttMs: rtt,
            frameDelayMs,
            fps,
            bandwidthBps: bps,
            lossPct,
            hostIp: msg.hostIp || '-',
            viewerIp: msg.viewerIp || '-',
            codecLabel: hwErrors >= 2 ? '软编/软解' : '软编/硬解',
            encodeMode: 'H264',
            captureMode: msg.captureMode || 'DXGI',
          });
        }
      } catch {
        // ignore invalid json
      }
      return;
    }

    const buf = new Uint8Array(ev.data as ArrayBuffer);
    if (buf.byteLength >= 19 && buf[0] === 0x02) {
      const w = buf[1] | (buf[2] << 8);
      const h = buf[3] | (buf[4] << 8);
      renderLosslessQoiToCanvas(buf.subarray(5), w, h, canvas, ctx);
      return;
    }
    if (buf.byteLength <= 9 || buf[0] !== 0x01) return;
    const isKey = buf[1] !== 0;
    const payload = buf.subarray(9);
    nativeByteCounter += payload.byteLength;

    if (awaitingKey && !isKey) return;
    if (!isKey && nativeDecoder && nativeDecoder.decodeQueueSize > 2) {
      awaitingKey = true;
      ws.send(JSON.stringify({ type: 'keyframe' }));
      return;
    }
    if (isKey) awaitingKey = false;

    try {
      ensureConfigured();
      nativeLastFrameTimestampUs = Math.max(nativeLastFrameTimestampUs + 16667, Math.round(performance.now() * 1000));
      nativeDecoder?.decode(new EncodedVideoChunk({
        type: isKey ? 'key' : 'delta',
        timestamp: nativeLastFrameTimestampUs,
        data: payload,
      }));
    } catch {
      awaitingKey = true;
      ws.send(JSON.stringify({ type: 'keyframe' }));
    }
  };
}

window.remoteApi.onSessionSignal(async (msg) => {
  if (msg.type === 'session-init') {
    config = msg.config;
    if (config) {
      sessionStartMs = 0;
      nativeFrameCounter = 0;
      nativeByteCounter = 0;
      if (durationTimer) { clearInterval(durationTimer); durationTimer = null; }
      $('sessDuration').textContent = '00:00:00';
      $('sessPartnerName').textContent = config.hostName || '远程设备';
      $('sessPartnerId').textContent = formatId(config.hostId);
      $<HTMLInputElement>('tbEnableControl').checked = !config.viewOnly;
      $('stageContainer').classList.toggle('control-active', !config.viewOnly);
      $<HTMLSelectElement>('tbQualitySelect').value = config.quality || 'native-ultra';
      syncPrivacyButtonUi(Boolean(config.privacyScreenEnabled));
      if (Array.isArray(config.displays) && config.displays.length > 0) {
        remoteDisplays = config.displays;
        activeDisplaySrcId = config.activeDisplayId || config.displays[0].id;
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
      const nPort = Number((msg.config as { nativeWsPort?: number }).nativeWsPort || 0);
      if (nPort > 0) {
        void startNativeViewer(nPort);
      }
    }
    return;
  }
  if (msg.type === 'detached-display-closed' && typeof msg.displayId === 'string') {
    detachedDisplayIds.delete(msg.displayId);
    renderDisplayBar();
    return;
  }
  if (msg.type === 'local-clipboard-files-changed') {
    void syncLocalClipboardFilesToRemote();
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
