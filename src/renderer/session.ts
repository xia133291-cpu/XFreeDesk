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

function updateFileTransferUi(name: string, sent: number, total: number, savedPath?: string): void {
  const box = $('fileTransferStatus');
  box.classList.remove('hidden');
  const pct = total > 0 ? Math.min(100, Math.round((sent / total) * 100)) : 100;
  box.innerHTML = `
    <div class="sfd-status-row">
      <strong title="${name}">${name}</strong>
      <span>${savedPath ? '已完成' : `${pct}% · ${formatFileSize(total)}`}</span>
    </div>
    <div class="sfd-progress-track"><div class="sfd-progress-bar" style="width:${pct}%"></div></div>
    ${savedPath ? `<div class="sfd-status-path">已保存至: ${savedPath}</div>` : ''}
  `;
}

async function waitChannelDrain(ch: RTCDataChannel, highWaterBytes: number): Promise<boolean> {
  if (ch.readyState !== 'open') return false;
  if (ch.bufferedAmount <= highWaterBytes) return true;
  ch.bufferedAmountLowThreshold = Math.min(256 * 1024, Math.floor(highWaterBytes / 2));
  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      ch.removeEventListener('bufferedamountlow', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(finish, 120);
    ch.addEventListener('bufferedamountlow', finish, { once: true });
  });
  return ch.readyState === 'open';
}

async function streamFileToRemote(name: string, bytes: Uint8Array, clipboardPaste = false): Promise<void> {
  if (!fileChannel || fileChannel.readyState !== 'open') {
    showToast('文件通道尚未就绪', 'error');
    return;
  }
  showToast(clipboardPaste ? `正在传输粘贴文件：${name}` : `正在传输文件：${name}`, 'info');
  if (!clipboardPaste) updateFileTransferUi(name, 0, bytes.byteLength);
  fileChannel.send(JSON.stringify({ type: 'file-start', name, size: bytes.byteLength, clipboardPaste }));
  const chunkSize = 16 * 1024;
  let offset = 0;
  let lastUiUpdate = 0;
  let chunkCount = 0;
  while (offset < bytes.byteLength) {
    if (!(await waitChannelDrain(fileChannel, 1024 * 1024))) {
      showToast(`文件传输中断：${name}`, 'error');
      return;
    }
    const end = Math.min(bytes.byteLength, offset + chunkSize);
    fileChannel.send(bytes.slice(offset, end).buffer);
    offset = end;
    chunkCount += 1;
    const now = performance.now();
    if (!clipboardPaste && (now - lastUiUpdate >= 80 || offset >= bytes.byteLength)) {
      lastUiUpdate = now;
      updateFileTransferUi(name, offset, bytes.byteLength);
    }
    if (chunkCount % 16 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  if (fileChannel.readyState === 'open') {
    fileChannel.send(JSON.stringify({ type: 'file-end' }));
  }
}

async function pasteClipboardFilesOrText(): Promise<boolean> {
  const files = await window.remoteApi.readClipboardFiles();
  if (files && files.length > 0) {
    for (const f of files) {
      await streamFileToRemote(f.name, f.bytes, true);
    }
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
  let incomingMeta: { name: string; size: number } | null = null;
  let chunks: Uint8Array[] = [];
  let received = 0;

  ch.onmessage = async (ev) => {
    if (typeof ev.data === 'string') {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'paste-ready') {
        sendControl({ type: 'key-down', code: 'ControlLeft', key: 'Control' });
        sendControl({ type: 'key-down', code: 'KeyV', key: 'v' });
        sendControl({ type: 'key-up', code: 'KeyV', key: 'v' });
        sendControl({ type: 'key-up', code: 'ControlLeft', key: 'Control' });
        showToast(`已粘贴文件到当前焦点窗口：${msg.name}`, 'success');
      } else if (msg.type === 'file-saved') {
        updateFileTransferUi(msg.name || '文件', 1, 1, msg.path);
        showToast(`对方已保存文件：${msg.name}`, 'success');
      } else if (msg.type === 'file-start') {
        incomingMeta = { name: msg.name, size: msg.size };
        chunks = [];
        received = 0;
      } else if (msg.type === 'file-end' && incomingMeta) {
        const merged = new Uint8Array(received);
        let offset = 0;
        for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
        const savedPath = await window.remoteApi.saveReceivedFile(incomingMeta.name, merged);
        ch.send(JSON.stringify({ type: 'file-saved', path: savedPath, name: incomingMeta.name }));
        showToast(`已接收文件至下载目录：${incomingMeta.name}`, 'success');
        incomingMeta = null;
        chunks = [];
      }
      return;
    }
    const buf = new Uint8Array(ev.data as ArrayBuffer);
    chunks.push(buf);
    received += buf.byteLength;
  };
}

async function handleOffer(sdp: string): Promise<void> {
  if (!config) return;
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
          $<HTMLVideoElement>('remoteVideo').style.cursor = msg.shape || 'default';
        } else if (msg.type === 'displays-info') {
          const sel = $<HTMLSelectElement>('tbDisplaySelect');
          if (msg.displays.length > 1) {
            sel.innerHTML = msg.displays.map((d: any) => `<option value="${d.id}">${d.name} (${d.res})</option>`).join('');
            sel.value = msg.activeId;
            sel.classList.remove('hidden');
          } else {
            sel.classList.add('hidden');
          }
        }
      };
    } else if (ev.channel.label === 'mouse-move') {
      mouseChannel = ev.channel;
    } else if (ev.channel.label === 'file-transfer') {
      setupFileChannel(ev.channel);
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
    const video = $<HTMLVideoElement>('remoteVideo');
    video.srcObject = ev.streams[0];
    video.muted = !$<HTMLInputElement>('tbAudioToggle').checked;
    video.style.cursor = 'default';
    const hideMask = () => $('sessionLoadingMask').classList.add('hidden');
    video.onloadeddata = hideMask;
    video.onplaying = hideMask;
    if (video.readyState >= 2 || video.videoWidth > 0) hideMask();
    video.play().catch(() => {});
    video.focus();
  };

  viewerPc.onconnectionstatechange = () => {
    if (!viewerPc) return;
    if (viewerPc.connectionState === 'connected') {
      startSessionTimers();
    } else if (viewerPc.connectionState === 'failed' || viewerPc.connectionState === 'closed') {
      endSessionAndClose();
    }
  };

  await viewerPc.setRemoteDescription({ type: 'offer', sdp });
  while (pendingIce.length > 0) {
    const cand = pendingIce.shift()!;
    try { await viewerPc.addIceCandidate(cand); } catch { /* ignore */ }
  }
  const answer = await viewerPc.createAnswer();
  const tunedAns = optimizeMediaSdp(answer.sdp || '');
  await viewerPc.setLocalDescription({ type: 'answer', sdp: tunedAns });
  window.remoteApi.sendFromSessionWindow({
    type: 'answer',
    targetDeviceId: config.hostId,
    fromDeviceId: config.deviceId,
    sdp: tunedAns,
  });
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
  const videoAspect = video.videoWidth / video.videoHeight;
  const elemAspect = rect.width / rect.height;
  let renderW = rect.width, renderH = rect.height, offsetX = 0, offsetY = 0;
  if (elemAspect > videoAspect) {
    renderW = rect.height * videoAspect;
    offsetX = (rect.width - renderW) / 2;
  } else {
    renderH = rect.width / videoAspect;
    offsetY = (rect.height - renderH) / 2;
  }
  const x = (e.clientX - rect.left - offsetX) / renderW;
  const y = (e.clientY - rect.top - offsetY) / renderH;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { xNorm: x, yNorm: y };
}

function bindEvents(): void {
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
    if (displayId) sendSessionCommand({ type: 'switch-display', displayId });
  };
  $<HTMLSelectElement>('tbQualitySelect').onchange = (e) => {
    sendSessionCommand({ type: 'quality-change', preset: (e.target as HTMLSelectElement).value as QualityPresetId });
  };
  let privacyActive = false;
  $('tbPrivacyScreen').onclick = () => {
    privacyActive = !privacyActive;
    $('tbPrivacyScreen').classList.toggle('active', privacyActive);
    sendSessionCommand({ type: 'privacy-screen-toggle', enabled: privacyActive });
    showToast(privacyActive ? '已为远端开启隐私屏保护' : '已关闭远端隐私屏保护', 'info');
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
      await streamFileToRemote(file.name, buf);
    }
  };
  $<HTMLInputElement>('fileInput').onchange = async (e) => {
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
  let lastMove = 0;
  let lastNormX = -1;
  let lastNormY = -1;
  video.addEventListener('mousemove', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    const now = performance.now();
    if (now - lastMove < 16) return;
    const c = getNormalizedVideoCoords(e);
    if (!c) return;
    if (Math.abs(c.xNorm - lastNormX) < 0.0004 && Math.abs(c.yNorm - lastNormY) < 0.0004) return;
    lastMove = now;
    lastNormX = c.xNorm;
    lastNormY = c.yNorm;
    const payload = JSON.stringify({ type: 'mouse-move', ...c });
    if (mouseChannel && mouseChannel.readyState === 'open') mouseChannel.send(payload);
    else if (controlChannel && controlChannel.readyState === 'open') controlChannel.send(payload);
  });
  video.addEventListener('mousedown', (e) => {
    video.focus();
    const c = getNormalizedVideoCoords(e);
    if (!c) return;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendControl({ type: 'mouse-down', button: btn, ...c });
  });
  video.addEventListener('mouseup', (e) => {
    const c = getNormalizedVideoCoords(e);
    if (!c) return;
    const btn = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendControl({ type: 'mouse-up', button: btn, ...c });
  });
  video.addEventListener('contextmenu', (e) => e.preventDefault());
  video.addEventListener('wheel', (e) => {
    e.preventDefault();
    sendControl({ type: 'mouse-wheel', deltaX: e.deltaX, deltaY: e.deltaY });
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
  if (msg.type === 'disconnect-peer') {
    endSessionAndClose();
  }
});

bindEvents();
