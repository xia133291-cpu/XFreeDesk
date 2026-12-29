import type {
  AppSettings,
  DisplaySourceInfo,
  QualityPresetId,
  RemoteInputEvent,
  SavedDevice,
  SignalingMessage,
  ThemeColorId,
  ThemeModeId,
} from '../shared/types';

interface DirEntry {
  name: string;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
  fullPath: string;
}

interface RemoteApi {
  platform: string;
  getPlatformInfo: () => Promise<{
    platform: string;
    screenPermission: string;
    deviceModel?: string;
    appVersion?: string;
    osVersion?: string;
  }>;
  getDisplays: () => Promise<DisplaySourceInfo[]>;
  getSettings: () => Promise<AppSettings>;
  updateSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  refreshPassword: () => Promise<string>;
  upsertSavedDevice: (device: SavedDevice) => Promise<SavedDevice[]>;
  removeSavedDevice: (deviceId: string) => Promise<SavedDevice[]>;
  startLocalSignaling: (port: number) => Promise<{ port: number; urls: string[] }>;
  stopLocalSignaling: () => Promise<void>;
  startInputController: (displayId: string) => Promise<void>;
  stopInputController: () => Promise<void>;
  sendInputEvent: (event: RemoteInputEvent) => void;
  readClipboard: () => Promise<string>;
  writeClipboard: (text: string) => Promise<void>;
  saveReceivedFile: (fileName: string, bytes: Uint8Array, relativePath?: string, targetDir?: string) => Promise<string>;
  listDirRecursive: (dirPath: string) => Promise<Array<{ fullPath: string; relativePath: string; size: number }>>;
  showItemInFolder: (filePath: string) => Promise<void>;
  deleteLocalPaths: (paths: string[]) => Promise<{ deleted: number }>;
  listLocalDir: (dirPath?: string) => Promise<{
    currentPath: string;
    parentPath: string | null;
    drives?: string[];
    entries: DirEntry[];
  }>;
  readLocalFile: (filePath: string) => Promise<{ name: string; size: number; bytes: Uint8Array }>;
  openExternal: (url: string) => Promise<void>;
  minimizeWindow: () => void;
  toggleMaximizeWindow: () => void;
  closeWindow: () => void;
  sendWol: (macAddress: string) => Promise<void>;
  getAppVersion: () => Promise<string>;
  checkForUpdates: () => Promise<{ ok: boolean; devMode?: boolean; message?: string }>;
  downloadUpdate: () => Promise<{ ok: boolean; devMode?: boolean; message?: string }>;
  installUpdate: () => void;
  onUpdateStatus: (cb: (status: { state: string; version?: string; percent?: number; message?: string }) => void) => void;
  showHostHud: (info: { viewerName: string; viewerId: string }) => Promise<void>;
  hideHostHud: () => Promise<void>;
  onHostForceDisconnect: (cb: () => void) => void;
  openSessionWindow: (info: {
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
    quality: string;
    viewOnly: boolean;
    nativeWsPort?: number;
    turnServer?: { urls: string; username?: string; credential?: string };
  }) => Promise<void>;
  focusMainWindow: () => void;
  closeSessionWindow: () => void;
  openDetachedDisplayWindow: (opts: {
    displayId: string;
    displayIndex: number;
    name: string;
    res: string;
    hostName: string;
    wsPort: number;
    screenX: number;
    screenY: number;
  }) => Promise<boolean>;
  sendToSessionWindow: (msg: unknown) => void;
  onSessionSignal: (cb: (msg: any) => void) => void;
  sendFromSessionWindow: (msg: unknown) => void;
  onSessionSignalOut: (cb: (msg: SignalingMessage) => void) => void;
  notifySessionEnded: (record: any) => void;
  onSessionEndedNotify: (cb: (record: any) => void) => void;
  readClipboardFileMeta: () => Promise<Array<{ name: string; size: number; path: string }>>;
  readClipboardFiles: () => Promise<Array<{ name: string; size: number; bytes: Uint8Array }>>;
  savePasteTempFile: (fileName: string, bytes: Uint8Array) => Promise<string>;
  writeClipboardFiles: (filePaths: string[]) => Promise<boolean>;
  startNativeCapture: (opts: { displayId: string; maxFrameRate: number }) => Promise<{ ok: boolean; port?: number; width?: number; height?: number }>;
  stopNativeCapture: () => Promise<void>;
  onHostCursorShape: (cb: (shape: string) => void) => void;
  startNativeCore: (opts: {
    mode: 'host' | 'viewer';
    sessionId: string;
    secret: string;
    relayWsUrl: string;
    udpRelay?: string;
    stunAddr?: string;
    displayIndex?: number;
    displayIds?: string[];
    maxFps?: number;
    bitrateKbps?: number;
  }) => Promise<{ ok: boolean; localWsPort?: number; error?: string }>;
  sendNativeCoreCmd: (cmd: unknown) => void;
  stopNativeCore: () => Promise<void>;
  onNativeCoreEndpoints: (cb: (endpoints: string[]) => void) => void;
  showPrivacyScreen: (opts: { style?: string; customText?: string; customImage?: string }) => Promise<void>;
  hidePrivacyScreen: () => Promise<void>;
  pickPrivacyImage: () => Promise<string | null>;
}

declare global {
  interface Window {
    remoteApi: RemoteApi;
  }
}

const PRESETS: Record<
  QualityPresetId,
  { maxBitrateKbps: number; maxFramerate: number; preferredCodec: 'VP9' | 'H264'; scaleDown: number; degradation: RTCDegradationPreference }
> = {
  'native-ultra': { maxBitrateKbps: 50000, maxFramerate: 60, preferredCodec: 'H264', scaleDown: 1.0, degradation: 'maintain-resolution' },
  'balanced-60': { maxBitrateKbps: 20000, maxFramerate: 60, preferredCodec: 'H264', scaleDown: 1.0, degradation: 'maintain-framerate' },
  'crisp-30': { maxBitrateKbps: 10000, maxFramerate: 50, preferredCodec: 'H264', scaleDown: 1.0, degradation: 'maintain-framerate' },
  'smooth-low': { maxBitrateKbps: 4000, maxFramerate: 30, preferredCodec: 'H264', scaleDown: 1.33, degradation: 'maintain-framerate' },
  auto: { maxBitrateKbps: 16000, maxFramerate: 60, preferredCodec: 'H264', scaleDown: 1.0, degradation: 'balanced' },
};

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:39.97.175.255:3478' },
  { urls: 'stun:stun.qq.com:3478' },
];

const DEFAULT_TURN_SERVERS: RTCIceServer[] = [
  {
    urls: ['turn:39.97.175.255:3478?transport=udp', 'turn:39.97.175.255:3478?transport=tcp'],
    username: 'xfreedesk',
    credential: 'xfreedesk2026',
  },
];

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let settings: AppSettings;
let platform = 'win32';
let localDeviceModel = 'Windows PC';
let localAppVersion = '0.4.63';
let localOsVersion = 'Windows';
let displays: DisplaySourceInfo[] = [];
let showSettingsPwd = false;
let ws: WebSocket | null = null;
let onlineStatusMap: Record<string, { online: boolean; allowControl?: boolean; name?: string; platform?: string; deviceModel?: string }> = {};
let accountBoundDevices: Array<{ deviceId: string; deviceName: string; platform: string; boundAt: number; online?: boolean }> = [];
let activeFilter: 'all' | 'online' | 'offline' | 'fav' = 'all';
let connectFilesOnlyMode = false;
let connectViewOnlyMode = false;
let pendingConnectQuality: QualityPresetId = 'native-ultra';

// Host state
let hostPc: RTCPeerConnection | null = null;
let hostStream: MediaStream | null = null;
let hostVideoSender: RTCRtpSender | null = null;
const extraHostSenders: Array<{ displayId: string; sender: RTCRtpSender; stream: MediaStream }> = [];
let hostControlChannel: RTCDataChannel | null = null;
let nativeCaptureWs: WebSocket | null = null;
let activeViewerId: string | null = null;
let activeHostDisplayId: string | null = null;
let hostSessionCreatedAt = 0;
let hostDisconnectTimer: number | null = null;
let pendingHostIce: RTCIceCandidateInit[] = [];
let pendingViewerIce: RTCIceCandidateInit[] = [];
let viewerConnectTimer: number | null = null;

// Viewer state
let viewerPc: RTCPeerConnection | null = null;
let activeHostId: string | null = null;
let activeHostName = '远程设备';
let controlChannel: RTCDataChannel | null = null;
let mouseChannel: RTCDataChannel | null = null;
let fileChannel: RTCDataChannel | null = null;
const fileDataChannels: RTCDataChannel[] = [];
let onMultiDataChunk: ((buf: Uint8Array) => void) | null = null;

function registerFileDataLane(ch: RTCDataChannel): void {
  ch.binaryType = 'arraybuffer';
  const idx = fileDataChannels.indexOf(ch);
  if (idx === -1) fileDataChannels.push(ch);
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
let statsTimer: number | null = null;
let durationTimer: number | null = null;
let sessionStartMs = 0;
let lastBytes = 0;
let lastTs = 0;

// File browser state
let localCurrentPath = '';
let localParentPath: string | null = null;
let localEntries: DirEntry[] = [];
let selectedLocalEntry: DirEntry | null = null;
const selectedLocalPaths = new Set<string>();

let remoteCurrentPath = '';
let remoteParentPath: string | null = null;
let remoteEntries: DirEntry[] = [];
let selectedRemoteEntry: DirEntry | null = null;
const selectedRemotePaths = new Set<string>();

interface QueueTask {
  id: string;
  name: string;
  direction: 'upload' | 'download';
  percent: number;
  done: boolean;
  detail: string;
  sizeBytes?: number;
  speedBps?: number;
  paused?: boolean;
  cancelled?: boolean;
}
const queueTasks: QueueTask[] = [];

function showToast(message: string, type: 'info' | 'success' | 'error' = 'info'): void {
  const container = $('toastContainer');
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
  txt.textContent = message;
  el.append(ico, txt);
  container.appendChild(el);
  setTimeout(() => el.classList.add('toast-leave'), 2350);
  setTimeout(() => el.remove(), 2600);
}

function formatIdInputValue(input: HTMLInputElement): void {
  const digits = input.value.replace(/\D/g, '').slice(0, 9);
  input.value = digits.replace(/(\d{3})(?=\d)/g, '$1 ');
}

function refreshIcons(): void {
  const w = window as unknown as { lucide?: { createIcons: () => void } };
  w.lucide?.createIcons();
}

function getAuthBaseUrl(): string {
  const raw = (settings?.signalingUrl || 'ws://39.97.175.255:9420').trim();
  return raw.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://').replace(/\/+$/, '');
}

async function apiPost<T = Record<string, unknown>>(path: string, body: unknown): Promise<T & { ok: boolean; error?: string }> {
  const payload =
    (path === '/api/auth/login' || path === '/api/auth/register') && typeof body === 'object' && body !== null
      ? {
          ...(body as Record<string, unknown>),
          clientDevice: settings?.deviceName ? `${settings.deviceName} (${localDeviceModel})` : localDeviceModel,
        }
      : body;
  const res = await fetch(`${getAuthBaseUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return (await res.json()) as T & { ok: boolean; error?: string };
}

function showInfoModal(title: string, bodyHtml: string): void {
  $('infoModalTitle').textContent = title;
  $('infoModalBody').innerHTML = bodyHtml;
  $('infoModal').classList.remove('hidden');
}

function formatId(id: string): string {
  return id.replace(/\s+/g, '').replace(/(\d{3})(?=\d)/g, '$1 ');
}

function cleanId(id: string): string {
  return id.replace(/\s+/g, '').trim();
}

function formatBytes(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getIceServers(): RTCIceServer[] {
  const list = [...DEFAULT_STUN_SERVERS];
  if (settings.turnServer?.urls?.trim()) {
    const turn: RTCIceServer = { urls: settings.turnServer.urls.trim() };
    if (settings.turnServer.username) turn.username = settings.turnServer.username;
    if (settings.turnServer.credential) turn.credential = settings.turnServer.credential;
    list.push(turn);
  } else {
    list.push(...DEFAULT_TURN_SERVERS);
  }
  return list;
}

function sendSignal(msg: SignalingMessage): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function formatMtime(mtimeMs: number): string {
  if (!mtimeMs) return '—';
  const d = new Date(mtimeMs);
  const now = new Date();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hhmm}`;
  const yesterday = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hhmm}`;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

// ==================== 页面切换 ====================
function switchWorkspacePage(page: 'devices' | 'recent' | 'files' | 'favorites' | 'settings' | 'help'): void {
  for (const el of Array.from(document.querySelectorAll('.ws-page'))) {
    el.classList.toggle('active', el.id === `page-${page}`);
  }
  for (const el of Array.from(document.querySelectorAll('.sb-btn'))) {
    el.classList.toggle('active', el.getAttribute('data-page') === page);
  }
  for (const el of Array.from(document.querySelectorAll('.tn-btn'))) {
    el.classList.toggle('active', el.getAttribute('data-page') === page);
  }
  if (page === 'files') {
    loadLocalDirectory(localCurrentPath || undefined);
    if (fileChannel && fileChannel.readyState === 'open') {
      requestRemoteDir(remoteCurrentPath || undefined);
    }
  } else if (page === 'recent') {
    renderRecentSessions();
  } else if (page === 'favorites') {
    renderFavoritesPage();
  }
}

function isDeviceBoundToMe(deviceId: string): boolean {
  const cid = cleanId(deviceId);
  return Boolean(
    cid &&
      settings.userAccount?.loggedIn &&
      accountBoundDevices.some((b) => cleanId(b.deviceId) === cid)
  );
}

function openConnectOverlay(prefillId = ''): void {
  $('connectOverlay').classList.remove('hidden');
  const pwdInput = $<HTMLInputElement>('coTargetPwd');
  if (prefillId) {
    const cid = cleanId(prefillId);
    $<HTMLInputElement>('coTargetId').value = formatId(cid);
    $('coIdFormatBadge').classList.toggle('hidden', cid.length !== 9);
    const saved = settings.savedDevices.find((d) => d.deviceId === cid);
    pwdInput.value = saved?.savedPassword || '';
    pwdInput.placeholder = isDeviceBoundToMe(cid)
      ? '同账号已绑定，可留空免密直连'
      : '输入 6 位临时密码或固定密码';
  } else {
    pwdInput.placeholder = '输入 6 位临时密码或固定密码';
  }
  renderCoRecentChips();
  resetConnectProgressUI();
}

let connectTimeoutTimer: number | null = null;

function clearConnectTimeout(): void {
  if (connectTimeoutTimer !== null) {
    clearTimeout(connectTimeoutTimer);
    connectTimeoutTimer = null;
  }
}

function closeConnectOverlay(): void {
  clearConnectTimeout();
  $('connectOverlay').classList.add('hidden');
}

function resetConnectProgressUI(): void {
  $('coStatePill').textContent = '● 准备就绪';
  $('coProgressRing').classList.remove('spinning');
  $('coProgressTitle').textContent = '等待发起连接';
  $('coProgressSub').textContent = '输入设备代码与密码后点击左侧「连接此设备」';
  $('coErrorMsg').textContent = '';
  for (const id of ['stepVerify', 'stepKey', 'stepRelay', 'stepEnter']) {
    $(id).className = 'step-node';
  }
}

function setStepperStep(step: 1 | 2 | 3 | 4): void {
  const ids = ['stepVerify', 'stepKey', 'stepRelay', 'stepEnter'];
  ids.forEach((id, idx) => {
    const el = $(id);
    if (idx + 1 < step) el.className = 'step-node done';
    else if (idx + 1 === step) el.className = 'step-node active';
    else el.className = 'step-node';
  });
}

// ==================== 渲染设备卡片 ====================
async function ensureAuthToken(forceRefresh = false): Promise<string | null> {
  if (!settings.userAccount?.loggedIn) return null;
  if (!forceRefresh && settings.userAccount.authToken) return settings.userAccount.authToken;
  const saved = (settings.recentAccounts || []).find(
    (a) => a.identifier === settings.userAccount?.identifier && a.savedPassword
  );
  if (!saved?.savedPassword || settings.userAccount.authMethod !== 'email') {
    return forceRefresh ? null : (settings.userAccount.authToken || null);
  }
  try {
    const res = await apiPost<{ token?: string; user: { id?: string; displayName: string; identifier: string } }>(
      '/api/auth/login',
      { method: 'email', identifier: saved.identifier, password: saved.savedPassword }
    );
    if (res.ok && res.token) {
      settings = await window.remoteApi.updateSettings({
        userAccount: {
          ...settings.userAccount,
          userId: res.user.id || settings.userAccount.userId,
          authToken: res.token,
        },
      });
      return res.token;
    }
  } catch {
    // ignore network failure
  }
  return null;
}

async function syncAccountBoundDevices(): Promise<void> {
  let token = await ensureAuthToken();
  if (!token) {
    accountBoundDevices = [];
    updateBindSelfButton();
    return;
  }
  try {
    let res = await fetch(`${getAuthBaseUrl()}/api/devices/mine`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) {
      const refreshed = await ensureAuthToken(true);
      if (refreshed) {
        token = refreshed;
        res = await fetch(`${getAuthBaseUrl()}/api/devices/mine`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
    const data = (await res.json()) as { ok?: boolean; devices?: typeof accountBoundDevices };
    if (data.ok && Array.isArray(data.devices)) {
      accountBoundDevices = data.devices;
      renderDeviceCards();
    }
  } catch {
    // ignore transient network error
  }
  updateBindSelfButton();
}

function updateBindSelfButton(): void {
  const btn = document.getElementById('btnBindSelfDevice') as HTMLButtonElement | null;
  if (!btn) return;
  const isBound = accountBoundDevices.some((d) => d.deviceId === settings.deviceId);
  btn.classList.toggle('bound', isBound);
  btn.innerHTML = isBound
    ? '<i data-lucide="check-circle-2" class="ico-xs"></i> 已绑定账号'
    : '<i data-lucide="link" class="ico-xs"></i> 绑定账号';
  refreshIcons();
}

async function bindCurrentDeviceToAccount(silent = true): Promise<boolean> {
  if (!settings.userAccount?.loggedIn) {
    if (!silent) showToast('请先登录账号后再绑定设备', 'error');
    return false;
  }
  let token = await ensureAuthToken();
  if (!token) {
    if (!silent) showToast('当前登录会话缺少绑定凭证，请退出后重新登录一次即可绑定', 'error');
    return false;
  }
  try {
    const postBind = (t: string) =>
      fetch(`${getAuthBaseUrl()}/api/devices/bind`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${t}`,
        },
        body: JSON.stringify({
          deviceId: settings.deviceId,
          deviceName: settings.deviceName,
          platform,
        }),
      });
    let res = await postBind(token);
    if (res.status === 401) {
      const refreshed = await ensureAuthToken(true);
      if (refreshed) {
        token = refreshed;
        res = await postBind(token);
      }
    }
    const data = (await res.json()) as { ok?: boolean; error?: string };
    if (data.ok) {
      if (!silent) showToast('本机已绑定到当前账号，其他设备登录同账号可免密直连', 'success');
      await syncAccountBoundDevices();
      return true;
    }
    if (!silent) showToast(data.error || '绑定失败', 'error');
  } catch {
    if (!silent) showToast('无法连接服务器完成绑定', 'error');
  }
  return false;
}

async function quickConnectBoundDevice(targetId: string, targetName: string): Promise<void> {
  const token = await ensureAuthToken();
  if (!token) {
    showToast('账号登录凭证已过期，请重新登录后使用免密直连', 'error');
    openConnectOverlay(targetId);
    return;
  }
  openConnectOverlay(targetId);
  $<HTMLInputElement>('coTargetId').value = formatId(targetId);
  $<HTMLInputElement>('coTargetPwd').value = '';
  connectFilesOnlyMode = false;
  connectViewOnlyMode = false;
  $('coErrorMsg').textContent = '';
  $('coStatePill').textContent = '● 连接中';
  $('coProgressRing').classList.add('spinning');
  $('coProgressTitle').textContent = '正在建立同账号免密连接';
  $('coProgressSub').textContent = `${targetName} (${formatId(targetId)}) · 账号授权验证`;
  $('coSessionId').textContent = `会话 ID FD-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
  setStepperStep(1);

  clearConnectTimeout();
  connectTimeoutTimer = window.setTimeout(() => {
    $('coProgressRing').classList.remove('spinning');
    $('coStatePill').textContent = '● 连接超时';
    $('coErrorMsg').textContent = '对方设备未响应，请确认对方已打开最新版 XFreeDesk 并已登录在线';
  }, 15000);

  lastRequestedPassword = '';
  sendSignal({
    type: 'connect-request',
    targetDeviceId: targetId,
    fromDeviceId: settings.deviceId,
    fromDeviceName: settings.deviceName,
    password: '',
    authToken: token,
  });
}

const THEME_PALETTES: Record<string, { color: string; hover: string; soft: string; shadow: string }> = {
  blue: { color: '#007aff', hover: '#0066d6', soft: 'rgba(0, 122, 255, 0.12)', shadow: '0 2px 8px rgba(0, 122, 255, 0.28)' },
  purple: { color: '#5856d6', hover: '#4745b8', soft: 'rgba(88, 86, 214, 0.12)', shadow: '0 2px 8px rgba(88, 86, 214, 0.28)' },
  green: { color: '#10b981', hover: '#059669', soft: 'rgba(16, 185, 129, 0.13)', shadow: '0 2px 8px rgba(16, 185, 129, 0.28)' },
  orange: { color: '#f97316', hover: '#ea580c', soft: 'rgba(249, 115, 22, 0.13)', shadow: '0 2px 8px rgba(249, 115, 22, 0.28)' },
  pink: { color: '#ec4899', hover: '#db2777', soft: 'rgba(236, 72, 153, 0.13)', shadow: '0 2px 8px rgba(236, 72, 153, 0.28)' },
};

function deriveHexPalette(hex: string): { color: string; hover: string; soft: string; shadow: string } | null {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const dr = Math.max(0, Math.round(r * 0.86));
  const dg = Math.max(0, Math.round(g * 0.86));
  const db = Math.max(0, Math.round(b * 0.86));
  const hover = `#${((1 << 24) + (dr << 16) + (dg << 8) + db).toString(16).slice(1)}`;
  return {
    color: hex.trim(),
    hover,
    soft: `rgba(${r}, ${g}, ${b}, 0.13)`,
    shadow: `0 2px 8px rgba(${r}, ${g}, ${b}, 0.28)`,
  };
}

function applyTheme(color: ThemeColorId = 'blue', mode: ThemeModeId = 'light'): void {
  const custom = typeof color === 'string' && color.startsWith('#') ? deriveHexPalette(color) : null;
  const p = custom || THEME_PALETTES[color] || THEME_PALETTES.blue;
  const root = document.documentElement;
  root.style.setProperty('--blue', p.color);
  root.style.setProperty('--blue-hover', p.hover);
  root.style.setProperty('--blue-soft', p.soft);
  root.style.setProperty('--shadow-btn-primary', `${p.shadow}, inset 0 1px 0 rgba(255, 255, 255, 0.28)`);
  document.body.setAttribute('data-theme-mode', mode);
  for (const dot of Array.from(document.querySelectorAll('.theme-dot'))) {
    if (dot.id === 'themeCustomDot') {
      dot.classList.toggle('active', Boolean(custom));
    } else {
      dot.classList.toggle('active', !custom && dot.getAttribute('data-theme-color') === color);
    }
  }
  const picker = document.getElementById('themeCustomPicker') as HTMLInputElement | null;
  if (picker && custom) picker.value = custom.color;
  const modeSel = document.getElementById('themeModeSelect') as HTMLSelectElement | null;
  if (modeSel) modeSel.value = mode;
}

const RECENT_CHANGELOGS: Array<{ version: string; date: string; notes: string }> = [
  { version: 'v0.4.63', date: '12-28', notes: '修复键鼠与滚轮卡顿问题：在控制端与被控端输入通道同时增加滚轮 delta 合并（MouseWheel Coalescing）与 10ms 聚合节流，将鼠标节流缩短至 5ms 并修复 macOS 微小滚轮增量被整除归零的问题。' },
  { version: 'v0.4.62', date: '12-27', notes: '修复设备离线后仍误显示在线的 bug：服务端新增 15s WebSocket Ping/Pong 心跳踢除僵尸连接，客户端修复绑定设备在线状态覆盖逻辑并新增 10s 自动轮询刷新；全面升级 Apple Bento 风格工作台布局与等高设备卡片，移除侧边栏冗余按钮并优化长型号单行截断。' },
  { version: 'v0.4.61', date: '12-25', notes: '修复 macOS 被控端无法控制键鼠的问题：在 native core 与主进程启动 host 模式时主动调用 AXIsProcessTrustedWithOptions / isTrustedAccessibilityClient(true) 触发辅助功能权限授权，补全 macOS 拖拽事件（LeftMouseDragged/RightMouseDragged）与 CGEventSource 多级回退。' },
  { version: 'v0.4.60', date: '12-25', notes: '紧急修复 v0.4.59 隐私屏窗口在远端画面中可见的 bug：在 showInactive() 显示窗口后重新应用 setContentProtection(true)（WDA_EXCLUDEFROMCAPTURE），确保远端控制画面正常可见且物理屏幕 100% 全黑遮蔽。' },
  { version: 'v0.4.59', date: '12-25', notes: '重构隐私屏全屏遮蔽机制：修复多屏/高分屏下未完整覆盖任务栏与菜单栏的问题，通过 enableLargerThanScreen、二次 setBounds 校准、display-metrics-changed 自适应重铺与 screen-saver 顶层置顶实现 100% 物理屏幕黑屏遮蔽。' },
  { version: 'v0.4.58', date: '12-25', notes: '修复 Windows 连接 macOS 被控端时首帧卡死（0fps）的问题：为 macOS VideoToolbox 硬编器补全 ForceKeyFrame 强制 IDR 关键帧参数与无输出自动回退 OpenH264 保护，并增加屏幕录制权限主动校验与引导。' },
  { version: 'v0.4.57', date: '12-25', notes: '彻底根治丢包后画面卡死在 0fps 的问题：修复 CODECAPI_AVEncVideoForceKeyFrame 参数类型错误（由 VT_BOOL 改为规范的 VT_UI4=1），确保控制端请求 KeyframeReq 时被控端 GPU 硬编器 100% 立即输出 IDR 关键帧恢复画面。' },
  { version: 'v0.4.56', date: '12-25', notes: '大幅降低端到端操作与画面延迟：1) DXGI 采集去除每帧 8.3MB 的冗余 BGRA 内存拷贝，仅在静止 180ms 触发 4:4:4 QOI 时直接按需读取 GPU 暂存帧；2) GPU 硬编调优为 UnconstrainedVBR + Quality 82 消除动态大帧网络拥塞（静止文字仍由 4:4:4 QOI 保证 100% 锐利）；3) 发送队列上限由 64 帧收紧至 4 帧、WebCodecs 解码队列上限收紧至 2 帧，并缩短 MFT 轮询间隔至 400μs。' },
  { version: 'v0.4.55', date: '12-25', notes: '彻底修复画面操作几秒后卡死在 0fps 的 3 个隐患：1) 修复硬编回退至 OpenH264 时 configured_dims 未重置导致无法配置与缺少 IDR 关键帧的问题；2) 将 QOI 静态无损帧改为低延迟非阻塞 UDP 通道发送（限制 <=280KB），避免阻塞视频发送循环；3) 缩短异步 MFT GetEvent 超时避免线程卡顿。' },
  { version: 'v0.4.54', date: '12-25', notes: '文字锐度追平网易UU真彩 4:4:4 模式：1) 新增纯 Rust 高速 QOI 4:4:4 无损静态帧补偿（桌面停止变化 180ms 后自动补发一帧原像素 BGRA 无损画面，ClearType 字体、彩色小字与 Excel 细线 100% 像素级锐利无模糊）；2) 提升 GPU 硬编动态质量参数（Quality 94），兼顾动态流畅与静态真彩锐利。' },
  { version: 'v0.4.53', date: '12-25', notes: '修复 GPU 硬件编码在操作几下后卡死在 0fps 的问题：将 MediaFoundation 码率控制从 CBR 填充模式（每帧强行填充 83KB 导致 40Mbps 网络拥塞丢包卡死）改为 UnconstrainedVBR + Quality 88 动态高质量模式，静止/小幅度画面仅 76B–数KB，彻底消除网络拥塞与卡死并兼顾极速响应。' },
  { version: 'v0.4.52', date: '12-25', notes: '修复 Windows MediaFoundation 异步硬编 MFT 首帧卡住问题（通过 IMFMediaEventGenerator 正确处理 METransformNeedInput/METransformHaveOutput 并避免提前释放 MFT 对象），并经本地硬件编码冒烟测试验证首帧 IDR 与连续帧秒出。' },
  { version: 'v0.4.51', date: '12-25', notes: 'GPU 硬件编码 + 极速键鼠响应升级：1) Windows 接入 MediaFoundation 硬件 H.264 编码（支持 NVENC / Intel QSV / AMD AMF），macOS 接入 Apple VideoToolbox 硬件编码（无硬编环境自动回退 OpenH264 LOW_COMPLEXITY），大幅降低 CPU 占用并提升高分屏文字与动态画面清晰度；2) 恢复极速低延迟键鼠响应，消除高码率拥塞导致的拖尾延迟。' },
  { version: 'v0.4.50', date: '12-25', notes: '桌面文字锐度与色彩终极对齐网易UU：1) OpenH264 强制锁定低 QP 上限（原画 iMaxQp=20 / iMinQp=8）、开启长参考帧（LTR）与背景检测，并将码率分配基准帧率从 144fps 调整为 60fps 以使单帧分配码率提升 2.4 倍，彻底消除文字发糊；2) 升级为高清标准 BT.709 色彩矩阵与 2×2 色度均值采样；3) Canvas 绘制关闭平滑重采样（imageSmoothingEnabled=false）。' },
  { version: 'v0.4.49', date: '12-25', notes: '修复 macOS 顶部菜单栏托盘图标过大裁切的问题：在 macOS 上将托盘图标规范缩放为 18×18 像素清晰显示。' },
  { version: 'v0.4.48', date: '12-24', notes: '桌面画质锐度全面对齐网易UU：1) Rust OpenH264 切换为 ScreenContentRealTime 桌面内容专用编码模式，开启自适应量化（AdaptiveQuant）与中复杂度编码，大幅提升文字与 UI 边缘锐度；2) 优化 BGRA→I420 为 2×2 色度均值采样，消除彩色文字边缘毛刺；3) 原画档位码率提升至 50Mbps（最高 100Mbps 峰值），高清档位保持 100% 原分辨率不降采样。' },
  { version: 'v0.4.47', date: '12-24', notes: '浏览器式多屏标签拖拽拆窗 + 双路原生硬件流：1) 顶栏支持像浏览器标签页一样直接将屏幕标签拖出主窗口外，实时拆分为独立原生 Electron 窗口；2) Rust 原生核心新增 VideoChunkEx/ExtraDisplayReq 多路并发硬件编码通道，拖出的副屏窗口同样走 60–144fps 原生 P2P 通道，零黑边、无双重鼠标，关闭副窗自动合回主窗标签栏。' },
  { version: 'v0.4.46', date: '12-24', notes: '精简多屏交互：移除独立多窗口控制功能，保留顶栏多屏标签秒切与工具栏分屏浏览。' },
  { version: 'v0.4.45', date: '12-24', notes: '纯净扩展屏窗口体验：1) 去除独立窗口顶部冗余栏，直接全屏铺满展示扩展屏画面；2) 使用 object-fit: fill 并匹配 16:9 初始比例，彻底消除左右/上下黑边；3) 独立窗口与分屏隐藏本地叠加鼠标，消除双重鼠标。' },
  { version: 'v0.4.44', date: '12-24', notes: '独立窗口键鼠操作与主窗完全对齐：1) 恢复独立窗口与主窗一致的实时系统鼠标指针形态显示；2) 独立窗口完整复用主窗的键盘、Ctrl+V 剪贴板文件/文本同步、获焦同步及失焦自动释放修饰键逻辑。' },
  { version: 'v0.4.43', date: '12-24', notes: '多屏即开即用升级：1) 多屏设备连接成功后在后台自动预热扩展屏流，点击“多窗口”或“分屏”直接弹出实时画面，告别黑屏与等待连接；2) 独立窗口跨窗口视频流使用独立 MediaStream 包装并监听 unmute 自动续播，彻底消除黑屏；3) 去除独立窗口“正在连接画面...”等冗余连接提示。' },
  { version: 'v0.4.42', date: '12-24', notes: '工具栏精简与多窗口流畅度优化：1) 工具栏移除“剪贴板”和“粘贴传文件”按钮；2) 独立窗口与分屏复用主屏直连键鼠通道并优化扩展屏帧率优先编码策略，消除高延迟与卡顿；3) 去除“独立窗口控制”字样。' },
  { version: 'v0.4.41', date: '12-24', notes: '多屏控制与界面细节升级：1) 独立多窗口升级为与主控窗一致的浅色现代顶栏与控制栏，支持同步键鼠开关、全屏与多屏精准独立控制；2) 修复分屏与独立窗口的双重鼠标残影；3) 顶栏移除“工作台”按钮，将“分屏”与“多窗口”收纳进工具栏。' },
  { version: 'v0.4.40', date: '12-24', notes: '大幅优化多屏多标签页、分屏与独立多窗口体验：1) 顶栏屏幕标签改用高对比度清晰配色并支持 Ctrl+Alt+←/→ 快捷键秒切屏幕；2) 为扩展屏流设置 12Mbps / 60fps 满分辨率编码参数，解决分屏模糊与 3fps 卡顿；3) 分屏与独立窗口加入加载提示并消除白底顶栏对比度问题。' },
  { version: 'v0.4.39', date: '12-24', notes: '彻底修复多屏分屏、独立多窗口及切回单屏的显示与控制 bug：分屏时正确隐藏原生画布避免分屏栏被挤出画面、切回单屏自动恢复原生画布；原生内核模式下支持按需下发全屏流与 display-streams 映射解决独立窗口黑屏，并支持分屏/独立窗口直接走高速通道控制对应显示器。' },
  { version: 'v0.4.38', date: '12-24', notes: '修复被控端多显示器扩展屏未识别问题：改用系统 screen.getAllDisplays() 全量枚举显示器，并在建立连接握手阶段即同步全部显示器列表至控制端顶栏，连接成功瞬间即可直接切换屏幕与分屏浏览。' },
  { version: 'v0.4.37', date: '12-24', notes: '解除 1080P 与 120Hz 限制，全面支持最高 4K（3840px）与 144Hz 原画极速高帧传输；上调高清（85% / 50fps / 6.5Mbps）与流畅（65% / 30fps / 2.5Mbps）画质表现，并在切换画质时立即触发可靠 IDR 关键帧，实现毫秒级瞬时生效。' },
  { version: 'v0.4.36', date: '12-24', notes: '画质档位与策略全面对齐网易 UU 远程（原画 1:1 60fps 20Mbps / 超清 100% 60fps 10Mbps / 高清 75% 45fps 4.5Mbps / 流畅 50% 25fps 1.2Mbps / 自适应按 RTT 与丢包率实时升降档）；精简网络详情浮窗，移除“连接通道”和“信令节点”显示。' },
  { version: 'v0.4.35', date: '12-24', notes: '统一发起连接页与主界面顶栏网络胶囊样式并支持点击查看网络详情浮窗；回调超清码率至 12Mbps（避免高码率突发拥塞中继/弱网通道引起控制卡顿），并跳过同参数下的冗余编码器重建。' },
  { version: 'v0.4.34', date: '12-24', notes: '全面优化界面细节与画质控制：1) 修复已绑定账号设备在“最近连接”中误显示“账号已绑定”（改为“暂未连接”）；2) 升级毛玻璃质感系统提示气泡（含状态图标与防遮挡边距）；3) 连接后自动同步被控端已开启的隐私屏保护状态；4) 重构原生内核画质档位（超清 1:1 60fps 25Mbps / 高清 75% 45fps 6Mbps / 流畅 50% 25fps 1.5Mbps / 自动 85% 45fps），切换画质立竿见影；5) 主题强调色新增自定义色盘；6) 客户端顶栏网络状态改为与控制界面一致的信号格胶囊样式。' },
  { version: 'v0.4.33', date: '12-24', notes: '全面上线向日葵同款「虚拟剪贴板延迟渲染」架构（OleSetClipboard + FileGroupDescriptorW + FileContents IStream）：本地复制文件后 50ms 内仅传轻量元数据，远端右键菜单立即出现「粘贴」且不再提前卡死；仅在点击粘贴/Ctrl+V 时由原生加密通道按需高速拉取文件流，支持大文件及多文件直接粘贴并显示系统原生复制进度。' },
  { version: 'v0.4.32', date: '12-24', notes: '彻底修复较大剪贴板文件（如 .doc/.docx）同步卡在“正在同步剪贴板文件”的问题：修复 WebRTC 发送通道水线等待仅 25ms 即返回导致缓冲区溢出静默中断的 bug、剪贴板文件改用单有序通道消除跨流竞争与版本兼容问题。' },
  { version: 'v0.4.31', date: '12-24', notes: '修复本地复制文件后远端未出现右键“粘贴”的问题：修复多通道并行文件分片可能早于 file-start 到达导致的剪贴板文件丢失、新增会话后台剪贴板主动监听（本地刚点击复制即提前预传至远端）、补全原生画布悬停/右键及文件通道就绪触发，并支持多文件批量剪贴板写入。' },
  { version: 'v0.4.30', date: '12-24', notes: '重构剪贴板与粘贴同步引擎（改用原生 Win32 CF_HDROP/Unicode 剪贴板读写与 P2P/中继同通道保序传输，剪贴板文件启用 4 通道并行并消除重复上传与 PowerShell 启动卡顿，实现毫秒级文本/文件粘贴同步）；精简顶部信号胶囊显示，去除“中继”后缀文字。' },
  { version: 'v0.4.29', date: '12-23', notes: '新增顶部信号图标点击弹出「网络详情」面板（实时网络延时、帧延时、帧率、带宽、丢包率、加密通道、双端 IP、客户端版本/系统及编解码采集方式）；彻底修复单向 NAT 下 P2P 误判定导致的控制失灵与会话时长跳变 bug。' },
  { version: 'v0.4.28', date: '12-23', notes: '彻底修复 P2P 场景 0fps 假死与无法响应：移除 Windows 低精度微秒休眠对大关键帧的 187ms 阻塞、静态桌面收到 KeyframeReq 时立即重发最近帧唤醒编码器、P2P 大关键帧超时自动切入 TCP_NODELAY 可靠恢复通道，以及切窗自动释放修饰键。' },
  { version: 'v0.4.27', date: '12-23', notes: '修复高速滚动/大帧场景下的花屏与卡顿：升级双线程采集编码流水线、多线程并行像素转码与 OpenH264 多切片实时编码、4MB UDP 收发缓冲 + XOR FEC 零延迟丢包恢复、6ms 主动 NACK 与断链自动 IDR 重置。' },
  { version: 'v0.4.26', date: '12-23', notes: '全面上线自研 Rust 原生低延迟内核：DXGI 硬件级桌面上屏、OpenH264 实时编码、STUN UDP P2P 打洞 + TCP_NODELAY 中继与丢包 NACK 重传、WebCodecs 零抖动硬件解码及原生 SendInput 毫秒级键鼠控制。' },
  { version: 'v0.4.25', date: '12-23', notes: '多屏标签页/分屏/多窗口集成至会话顶栏、macOS 全面适配原生红绿灯与安全边距、服务端持久化 TOKEN_SECRET 实现更新免重新登录、修复建立桌面阶段闪退及被控端鼠标可见与控制恢复。' },
  { version: 'v0.4.24', date: '12-23', notes: '新增 macOS DMG 原生自更新流程（彻底解决 ShipIt 签名校验失败）、修复 Mac 连接 Windows 闪退与剪贴板路径容错、修复同账号已绑定设备免密直连、放行扩展屏独立多窗口权限。' },
  { version: 'v0.4.23', date: '12-23', notes: '切换为原生鼠标控制模式（被控端可见鼠标，彻底消除 Excel 等应用双光标）、多屏混合 DPI 物理坐标精准映射、支持扩展屏多标签页切换/分屏浏览/独立多窗口控制、超清画质改用硬件低延迟 H264 与 120Hz 鼠标采样。' },
  { version: 'v0.4.22', date: '12-23', notes: '升级 4 通道并行 WebRTC 文件传输与零拷贝分片加速、新增实时传输速率与文件大小显示、支持多选文件与文件夹传输并保存至指定目标目录、支持勾选删除本机/远程文件、修复文件列表点击卡顿与传输队列排版问题。' },
  { version: 'v0.4.21', date: '12-23', notes: '新增隐私屏保护与自定义隐私画面、超清画质升级至 150Mbps 与 AV1/VP9 优先、重构四档画质与智能自适应逻辑、连接界面默认选中超清画质、升级端到端加密与帮助中心阅读弹窗。' },
  { version: 'v0.4.20', date: '12-23', notes: '优化大文件 P2P 分片流控防止传输卡顿、增强剪贴板文件识别与复制粘贴直传、升级《服务条款》与《隐私政策》文档阅读器。' },
  { version: 'v0.4.19', date: '12-23', notes: '重塑主题色系、修复设置页排版与已登录账号绑定凭证自动续签、全面升级官网设计与功能介绍。' },
  { version: 'v0.4.18', date: '12-23', notes: '修复原画质码率与清晰度策略、无保存设备时误显信令未连接、文件传输弹窗毛玻璃重塑与复制粘贴中文文件识别，优化后台登录设备展示与设置页排版。' },
  { version: 'v0.4.17', date: '12-23', notes: '全新 XFreeDesk Logo、账号下拉切换、账号绑定免密直连、主题色与深浅模式切换、通知更新日志浮窗、登录页动态极光背景与记住密码。' },
  { version: 'v0.4.16', date: '12-22', notes: '文件传输新增盘符下拉切换与路径回车定位；最近会话按设备码去重仅保留最近一次。' },
  { version: 'v0.4.15', date: '12-22', notes: '修复输入控制器 C# 编译问题并实测通过点击与手指/输入指针同步。' },
  { version: 'v0.4.14', date: '12-22', notes: '消除透明光标残影黑点，增加 40ms 指针形状（pointer / text / resize）实时同步。' },
  { version: 'v0.4.13', date: '12-22', notes: '新增输入进程异常自愈重建与会话结束自动恢复系统光标保护。' },
];

function renderDeviceCards(): void {
  const query = $<HTMLInputElement>('deviceSearchInput').value.trim().toLowerCase();
  const grid = $('deviceCardsGrid');
  grid.innerHTML = '';
  const signalingConnected = Boolean(ws && ws.readyState === WebSocket.OPEN);

  const boundMap = new Map(accountBoundDevices.map((d) => [d.deviceId, d]));
  const mergedRemoteIds = new Set<string>();
  const remoteList: Array<{
    isLocal: boolean;
    isBound: boolean;
    allowControl: boolean;
    deviceId: string;
    name: string;
    subtitle: string;
    online: boolean;
    lastText: string;
    platform: string;
  }> = [];

  for (const b of accountBoundDevices) {
    if (b.deviceId === settings.deviceId) continue;
    mergedRemoteIds.add(b.deviceId);
    const st = onlineStatusMap[b.deviceId];
    const savedObj = settings.savedDevices.find((d) => d.deviceId === b.deviceId);
    const modelStr = st?.deviceModel || (b.platform === 'darwin' ? 'macOS' : 'Windows');
    remoteList.push({
      isLocal: false,
      isBound: true,
      allowControl: st?.allowControl !== false,
      deviceId: b.deviceId,
      name: savedObj?.alias || st?.name || b.deviceName || formatId(b.deviceId),
      subtitle: `${modelStr} · 我的账号设备`,
      online: st ? Boolean(st.online) : Boolean(b.online),
      lastText: savedObj?.lastConnectedAt ? new Date(savedObj.lastConnectedAt).toLocaleDateString() : '暂未连接',
      platform: b.platform,
    });
  }

  for (const d of settings.savedDevices) {
    if (mergedRemoteIds.has(d.deviceId) || d.deviceId === settings.deviceId) continue;
    const st = onlineStatusMap[d.deviceId];
    const modelStr = st?.deviceModel || (d.platform === 'darwin' ? 'macOS' : 'Windows');
    remoteList.push({
      isLocal: false,
      isBound: boundMap.has(d.deviceId),
      allowControl: st?.allowControl !== false,
      deviceId: d.deviceId,
      name: d.alias || st?.name || formatId(d.deviceId),
      subtitle: `${modelStr} · 远程设备`,
      online: Boolean(st?.online),
      lastText: d.lastConnectedAt ? new Date(d.lastConnectedAt).toLocaleDateString() : '暂未连接',
      platform: d.platform,
    });
  }

  const allItems: Array<{
    isLocal: boolean;
    isBound: boolean;
    allowControl: boolean;
    deviceId: string;
    name: string;
    subtitle: string;
    online: boolean;
    lastText: string;
    platform: string;
  }> = [
    {
      isLocal: true,
      isBound: boundMap.has(settings.deviceId),
      allowControl: settings.allowRemoteControl,
      deviceId: settings.deviceId,
      name: settings.deviceName,
      subtitle: `${localDeviceModel} · 本机设备`,
      online: true,
      lastText: localDeviceModel,
      platform,
    },
    ...remoteList,
  ];

  $('countAll').textContent = String(allItems.length);
  $('countOnline').textContent = String(allItems.filter((i) => i.online).length);
  $('countOffline').textContent = String(allItems.filter((i) => !i.online).length);
  $('countFav').textContent = String(settings.savedDevices.filter((d) => d.favorite).length);

  const filtered = allItems.filter((item) => {
    if (activeFilter === 'online' && !item.online) return false;
    if (activeFilter === 'offline' && item.online) return false;
    if (activeFilter === 'fav') {
      const saved = settings.savedDevices.find((d) => d.deviceId === item.deviceId);
      if (!saved?.favorite) return false;
    }
    if (query) {
      const matchName = item.name.toLowerCase().includes(query);
      const matchId = item.deviceId.includes(cleanId(query));
      if (!matchName && !matchId) return false;
    }
    return true;
  });

  const sortMode = $<HTMLSelectElement>('deviceSortSelect')?.value || 'recent';
  filtered.sort((a, b) => {
    if (sortMode === 'name') return a.name.localeCompare(b.name);
    if (sortMode === 'online') return Number(b.online) - Number(a.online);
    return 0;
  });

  for (const item of filtered) {
    const savedObj = settings.savedDevices.find((d) => d.deviceId === item.deviceId);
    const isFav = Boolean(savedObj?.favorite);
    const card = document.createElement('div');
    card.className = 'dev-card';
    card.innerHTML = `
      <div class="dc-top">
        <div class="dc-title-wrap">
          <div class="dc-icon"><i data-lucide="${item.platform === 'darwin' ? 'laptop' : 'monitor'}" class="ico-md"></i></div>
          <div class="dc-title-text">
            <strong title="${item.name}">${item.name}</strong>
            <span title="${item.subtitle}">${item.subtitle}</span>
          </div>
        </div>
        <span class="status-badge ${item.online ? 'on' : 'off'}">${item.online ? '在线' : '离线'}</span>
      </div>
      <div class="dc-mid">
        <div><span>设备代码</span><strong>${formatId(item.deviceId)}</strong></div>
        <div><span>${item.isLocal ? '设备型号' : '最近连接'}</span><strong class="dc-val-ellipsis" title="${item.lastText}">${item.lastText}</strong></div>
      </div>
      <div class="dc-bottom">
        ${(() => {
          const isReady = item.isLocal
            ? signalingConnected && settings.allowRemoteControl
            : signalingConnected && item.online && item.allowControl;
          const statusLabel = item.isLocal
            ? isReady
              ? '端到端加密已就绪'
              : !settings.allowRemoteControl
                ? '未开启允许远控'
                : '信令未连接'
            : isReady
              ? item.isBound
                ? '账号已绑定 · 端到端加密已就绪'
                : '端到端加密已就绪'
              : item.online && !item.allowControl
                ? '对方未开启允许被控'
                : !signalingConnected
                  ? '信令未连接 · 暂不可控'
                  : '设备离线 · 暂不可控';
          const iconName = isReady ? (item.isBound && !item.isLocal ? 'link' : 'shield-check') : 'shield-alert';
          return `<span class="dc-sec ${isReady ? 'is-ready' : ''}"><i data-lucide="${iconName}" class="ico-xs"></i> ${statusLabel}</span>`;
        })()}
        <div class="dc-actions">
          ${
            item.isLocal
              ? `<button class="btn-primary-sm btn-local-settings"><i data-lucide="settings" class="ico-xs"></i> 本机设置</button>`
              : `<button class="icon-mini btn-dev-fav ${isFav ? 'is-fav' : ''}" title="${isFav ? '取消收藏' : '收藏设备'}"><i data-lucide="star" class="ico-xs"></i></button>
                 <button class="icon-mini btn-dev-files" title="文件传输"><i data-lucide="folder" class="ico-xs"></i></button>
                 ${!item.online && savedObj?.macAddress ? `<button class="icon-mini btn-dev-wol" title="网络唤醒 (WOL)"><i data-lucide="power" class="ico-xs"></i></button>` : ''}
                 <button class="icon-mini btn-dev-del" title="移除设备"><i data-lucide="trash-2" class="ico-xs"></i></button>
                 <button class="btn-primary-sm btn-dev-connect"><i data-lucide="arrow-up-right" class="ico-xs"></i> 远程控制</button>`
          }
        </div>
      </div>
    `;

    if (item.isLocal) {
      (card.querySelector('.btn-local-settings') as HTMLButtonElement).onclick = () => {
        switchWorkspacePage('settings');
      };
    } else {
      (card.querySelector('.btn-dev-fav') as HTMLButtonElement).onclick = async () => {
        if (savedObj) {
          savedObj.favorite = !savedObj.favorite;
          settings = await window.remoteApi.updateSettings({ savedDevices: settings.savedDevices });
          renderDeviceCards();
        }
      };
      (card.querySelector('.btn-dev-connect') as HTMLButtonElement).onclick = () => {
        if (activeHostId === item.deviceId && !$('viewerActiveBanner').classList.contains('hidden')) {
          window.remoteApi.sendToSessionWindow({ type: 'focus-session' });
          return;
        }
        if (item.isBound && settings.userAccount?.loggedIn) {
          void quickConnectBoundDevice(item.deviceId, item.name);
        } else {
          openConnectOverlay(item.deviceId);
        }
      };
      (card.querySelector('.btn-dev-files') as HTMLButtonElement).onclick = () => {
        if (activeHostId === item.deviceId && !$('viewerActiveBanner').classList.contains('hidden')) {
          window.remoteApi.sendToSessionWindow({ type: 'open-file-drawer' });
          if (fileChannel && fileChannel.readyState === 'open') {
            switchWorkspacePage('files');
          }
          return;
        }
        openConnectOverlay(item.deviceId);
      };
      const wolBtn = card.querySelector('.btn-dev-wol') as HTMLButtonElement | null;
      if (wolBtn && savedObj?.macAddress) {
        wolBtn.onclick = async () => {
          try {
            await window.remoteApi.sendWol(savedObj.macAddress!);
            showToast(`已发送唤醒包至 ${savedObj.macAddress}`, 'success');
          } catch (err) {
            showToast((err as Error).message, 'error');
          }
        };
      }
      (card.querySelector('.btn-dev-del') as HTMLButtonElement).onclick = async () => {
        settings.savedDevices = await window.remoteApi.removeSavedDevice(item.deviceId);
        renderDeviceCards();
      };
    }

    grid.appendChild(card);
  }
  refreshIcons();
}

function renderRecentSessions(): void {
  const grid = $('recentHistoryGrid');
  grid.innerHTML = '';
  const rawList = settings.sessionHistory || [];
  const seen = new Set<string>();
  const list = rawList.filter((s) => {
    if (seen.has(s.deviceId)) return false;
    seen.add(s.deviceId);
    return true;
  });
  if (list.length === 0) {
    grid.innerHTML = '<div class="info-callout">暂无远程会话记录，建立连接后将自动记录会话时长。</div>';
    return;
  }
  for (const s of list) {
    const mins = Math.max(1, Math.round(s.durationSec / 60));
    const card = document.createElement('div');
    card.className = 'dev-card';
    card.innerHTML = `
      <div class="dc-top">
        <div class="dc-title-wrap">
          <div class="dc-icon"><i data-lucide="${s.platform === 'darwin' ? 'laptop' : 'monitor'}" class="ico-md"></i></div>
          <div>
            <strong>${s.deviceName}</strong>
            <span>${formatId(s.deviceId)} · ${s.mode}</span>
          </div>
        </div>
        <span class="status-badge off">${mins} 分钟</span>
      </div>
      <div class="dc-bottom">
        <span class="dc-sec">${new Date(s.startedAt).toLocaleString()}</span>
        <button class="btn-primary-sm btn-reconn"><i data-lucide="arrow-up-right" class="ico-xs"></i> 再次连接</button>
      </div>
    `;
    (card.querySelector('.btn-reconn') as HTMLButtonElement).onclick = () => {
      if (isDeviceBoundToMe(s.deviceId)) void quickConnectBoundDevice(s.deviceId, s.deviceName);
      else openConnectOverlay(s.deviceId);
    };
    grid.appendChild(card);
  }
  refreshIcons();
}

function renderFavoritesPage(): void {
  const grid = $('favoritesGrid');
  grid.innerHTML = '';
  const favs = settings.savedDevices.filter((d) => d.favorite);
  if (favs.length === 0) {
    grid.innerHTML = '<div class="info-callout">暂无收藏设备，可在「设备列表」中点击星标收藏常用设备。</div>';
    return;
  }
  for (const d of favs) {
    const st = onlineStatusMap[d.deviceId];
    const card = document.createElement('div');
    card.className = 'dev-card';
    card.innerHTML = `
      <div class="dc-top">
        <div class="dc-title-wrap">
          <div class="dc-icon"><i data-lucide="${d.platform === 'darwin' ? 'laptop' : 'monitor'}" class="ico-md"></i></div>
          <div><strong>${d.alias || formatId(d.deviceId)}</strong><span>${formatId(d.deviceId)}</span></div>
        </div>
        <span class="status-badge ${st?.online ? 'on' : 'off'}">${st?.online ? '在线' : '离线'}</span>
      </div>
      <div class="dc-bottom">
        <span class="dc-sec"><i data-lucide="star" class="ico-xs"></i> 已收藏</span>
        <button class="btn-primary-sm btn-fav-conn"><i data-lucide="arrow-up-right" class="ico-xs"></i> 远程控制</button>
      </div>
    `;
    (card.querySelector('.btn-fav-conn') as HTMLButtonElement).onclick = () => {
      if (isDeviceBoundToMe(d.deviceId)) void quickConnectBoundDevice(d.deviceId, d.alias);
      else openConnectOverlay(d.deviceId);
    };
    grid.appendChild(card);
  }
  refreshIcons();
}

function renderCoRecentChips(): void {
  const box = $('coRecentChips');
  box.innerHTML = '';
  for (const d of settings.savedDevices.slice(0, 4)) {
    const btn = document.createElement('button');
    btn.className = 'chip-btn';
    btn.innerHTML = `<i data-lucide="monitor" class="ico-xs"></i> ${d.alias || formatId(d.deviceId)}`;
    btn.onclick = () => {
      $<HTMLInputElement>('coTargetId').value = formatId(d.deviceId);
      $('coIdFormatBadge').classList.remove('hidden');
    };
    box.appendChild(btn);
  }
  refreshIcons();
}

// ==================== 信令与 WebRTC ====================
let latencyTimer: number | null = null;
let lastLatencyMs: number | null = null;

function updateClientNetPopover(online: boolean, label: string, ms: number | null, pillTone: string): void {
  const bars = document.getElementById('cndBars');
  if (bars) bars.setAttribute('class', `net-bars ${pillTone}`);
  const rttEl = document.getElementById('cndRttVal');
  if (rttEl) rttEl.textContent = online && ms !== null ? `${ms} ms` : '-';
  const stateEl = document.getElementById('cndState');
  if (stateEl) stateEl.textContent = online ? label : '信令未连接';
  const devEl = document.getElementById('cndDeviceId');
  if (devEl) devEl.textContent = settings?.deviceId ? formatId(settings.deviceId) : '-';
  const verEl = document.getElementById('cndVersion');
  if (verEl) verEl.textContent = `${platform === 'darwin' ? 'macOS' : 'Windows'} v${localAppVersion}`;
  const osEl = document.getElementById('cndOs');
  if (osEl) osEl.textContent = localOsVersion || (platform === 'darwin' ? 'macOS' : 'Windows');
}

function updateNetworkBadges(online: boolean, text: string, rttMs?: number): void {
  const topPill = $('topNetStatus');
  const topRttVal = document.getElementById('topNetRttVal');
  const coPill = $('coNetStatus');
  const coRttVal = document.getElementById('coNetRttVal');

  if (!online) {
    topPill.className = 'net-pill-btn net-poor';
    if (topRttVal) topRttVal.textContent = text || '未连接';
    coPill.className = 'net-pill-btn net-poor';
    if (coRttVal) coRttVal.textContent = text || '未连接';
    updateClientNetPopover(false, text || '未连接', null, 'net-poor');
    return;
  }

  const ms = rttMs ?? lastLatencyMs;
  let pillTone = 'net-good';
  let label = '网络良好';
  if (ms !== null && ms > 300) {
    pillTone = 'net-poor';
    label = '延迟较高';
  } else if (ms !== null && ms > 150) {
    pillTone = 'net-warn';
    label = '网络波动';
  }

  const displayText = ms !== null ? `${ms} ms` : '在线';
  topPill.className = `net-pill-btn ${pillTone}`;
  if (topRttVal) topRttVal.textContent = displayText;
  coPill.className = `net-pill-btn ${pillTone}`;
  if (coRttVal) coRttVal.textContent = displayText;
  updateClientNetPopover(true, label, ms, pillTone);
}

async function measureSignalingLatency(): Promise<void> {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const t0 = performance.now();
  try {
    const res = await fetch(`${getAuthBaseUrl()}/health`, { cache: 'no-store' });
    if (res.ok) {
      lastLatencyMs = Math.max(1, Math.round(performance.now() - t0));
      updateNetworkBadges(true, '网络良好', lastLatencyMs);
    }
  } catch {
    // ignore transient error
  }
}

let statusPollTimer: number | null = null;
function startLatencyMonitor(): void {
  if (latencyTimer !== null) clearInterval(latencyTimer);
  if (statusPollTimer !== null) clearInterval(statusPollTimer);
  measureSignalingLatency();
  latencyTimer = window.setInterval(measureSignalingLatency, 5000);
  statusPollTimer = window.setInterval(querySavedDevicesStatus, 10000);
}

let wsReconnectTimer: number | null = null;
let wsKeepaliveTimer: number | null = null;
let wsReconnectAttempt = 0;
let lastRequestedPassword = '';

function scheduleSignalingReconnect(): void {
  if (wsReconnectTimer !== null) return;
  wsReconnectAttempt += 1;
  const delay = Math.min(8000, 1500 * wsReconnectAttempt);
  updateNetworkBadges(false, '信令重连中...');
  renderDeviceCards();
  wsReconnectTimer = window.setTimeout(() => {
    wsReconnectTimer = null;
    connectSignaling();
  }, delay);
}

function connectSignaling(): void {
  if (wsReconnectTimer !== null) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (wsKeepaliveTimer !== null) {
    clearInterval(wsKeepaliveTimer);
    wsKeepaliveTimer = null;
  }
  if (ws) {
    ws.onclose = null;
    ws.onerror = null;
    ws.close();
    ws = null;
  }

  updateNetworkBadges(false, '信令连接中...');
  try {
    ws = new WebSocket(settings.signalingUrl);
  } catch {
    updateNetworkBadges(false, '信令地址无效');
    return;
  }

  ws.onopen = () => {
    wsReconnectAttempt = 0;
    sendSignal({
      type: 'register',
      deviceId: settings.deviceId,
      deviceName: settings.deviceName,
      platform,
      deviceModel: localDeviceModel,
      allowControl: settings.allowRemoteControl,
    });
    wsKeepaliveTimer = window.setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        querySavedDevicesStatus();
      }
    }, 20000);
  };
  ws.onclose = (ev) => {
    if (wsKeepaliveTimer !== null) {
      clearInterval(wsKeepaliveTimer);
      wsKeepaliveTimer = null;
    }
    if (ev.code === 4001) {
      updateNetworkBadges(false, '设备已在另一实例上线');
      return;
    }
    scheduleSignalingReconnect();
  };
  ws.onerror = () => {
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      try { ws.close(); } catch { /* ignore */ }
    }
  };

  ws.onmessage = async (ev) => {
    const msg = JSON.parse(ev.data) as SignalingMessage;

    if (msg.type === 'registered') {
      updateNetworkBadges(true, '网络良好');
      renderDeviceCards();
      startLatencyMonitor();
      querySavedDevicesStatus();
      if (msg.latestVersion) {
        window.dispatchEvent(new CustomEvent('xfreedesk-push-update', { detail: { version: msg.latestVersion } }));
      }
      return;
    }

    if (msg.type === 'app-update-available') {
      window.dispatchEvent(new CustomEvent('xfreedesk-push-update', { detail: { version: msg.version } }));
      return;
    }

    if (msg.type === 'status-result') {
      onlineStatusMap = msg.online;
      for (const b of accountBoundDevices) {
        const st = onlineStatusMap[b.deviceId];
        if (st) b.online = Boolean(st.online);
      }
      renderDeviceCards();
      return;
    }

    if (msg.type === 'connect-request') {
      await handleIncomingConnectRequest(msg);
      return;
    }

    if (msg.type === 'connect-rejected') {
      clearConnectTimeout();
      $('coProgressRing').classList.remove('spinning');
      $('coStatePill').textContent = '● 连接失败';
      $('coErrorMsg').textContent = msg.reason || '连接被拒绝';
      return;
    }

    if (msg.type === 'connect-accepted') {
      clearConnectTimeout();
      activeHostName = msg.hostName;
      setStepperStep(2);
      $('coProgressTitle').textContent = '正在协商加密密钥';
      $('coProgressSub').textContent = `${msg.hostName} · ${formatId(msg.fromDeviceId)}`;
      const prevSaved = settings.savedDevices.find((d) => d.deviceId === msg.fromDeviceId);
      settings.savedDevices = await window.remoteApi.upsertSavedDevice({
        deviceId: msg.fromDeviceId,
        alias: msg.hostName,
        platform: msg.hostPlatform,
        lastConnectedAt: Date.now(),
        favorite: prevSaved?.favorite,
        macAddress: prevSaved?.macAddress,
        savedPassword: lastRequestedPassword || prevSaved?.savedPassword,
      });
      renderDeviceCards();
      if (!connectFilesOnlyMode) {
        let nativeWsPort: number | undefined;
        if (msg.nativeCore) {
          try {
            nativeCorePeerId = msg.fromDeviceId;
            const nRes = await window.remoteApi.startNativeCore({
              mode: 'viewer',
              sessionId: msg.nativeCore.sessionId,
              secret: msg.nativeCore.secret,
              relayWsUrl: msg.nativeCore.relayWsUrl,
              udpRelay: msg.nativeCore.udpRelay,
              stunAddr: msg.nativeCore.stunAddr,
              displayIndex: msg.nativeCore.displayIndex ?? 0,
            });
            if (nRes.ok && nRes.localWsPort) {
              nativeCoreRole = 'viewer';
              nativeWsPort = nRes.localWsPort;
              if (pendingRemoteNativeEndpoints.length > 0) {
                window.remoteApi.sendNativeCoreCmd({ type: 'peer-endpoints', endpoints: pendingRemoteNativeEndpoints });
              }
            } else {
              nativeCorePeerId = null;
            }
          } catch {
            nativeCorePeerId = null;
          }
        }
        await window.remoteApi.openSessionWindow({
          hostId: msg.fromDeviceId,
          hostName: msg.hostName,
          hostPlatform: msg.hostPlatform,
          hostVersion: msg.hostVersion,
          hostOs: msg.hostOs,
          viewerVersion: localAppVersion,
          viewerOs: localOsVersion,
          privacyScreenEnabled: Boolean(msg.privacyScreenEnabled),
          displays: msg.displays,
          activeDisplayId: msg.activeDisplayId,
          deviceId: settings.deviceId,
          quality: pendingConnectQuality,
          viewOnly: connectViewOnlyMode,
          nativeWsPort,
          turnServer: settings.turnServer,
        });
        activeHostId = msg.fromDeviceId;
        closeConnectOverlay();
        $('viewerBannerText').textContent = `正在独立窗口控制 ${msg.hostName} (${formatId(msg.fromDeviceId)})`;
        $('viewerActiveBanner').classList.remove('hidden');
      }
      return;
    }

    if (msg.type === 'native-signal') {
      const payload = msg.payload as { kind?: string; endpoints?: string[] } | undefined;
      if (payload?.kind === 'endpoints' && Array.isArray(payload.endpoints)) {
        pendingRemoteNativeEndpoints = Array.from(new Set([...pendingRemoteNativeEndpoints, ...payload.endpoints]));
        if (nativeCoreRole) {
          window.remoteApi.sendNativeCoreCmd({ type: 'peer-endpoints', endpoints: pendingRemoteNativeEndpoints });
        }
      }
      return;
    }

    if (msg.type === 'offer') {
      if (!connectFilesOnlyMode) {
        window.remoteApi.sendToSessionWindow(msg);
        return;
      }
      setStepperStep(3);
      $('coProgressTitle').textContent = '正在建立 P2P 通道';
      await handleViewerOffer(msg.fromDeviceId, msg.sdp);
      return;
    }

    if (msg.type === 'answer' && hostPc) {
      await hostPc.setRemoteDescription({ type: 'answer', sdp: msg.sdp });
      while (pendingHostIce.length > 0) {
        const cand = pendingHostIce.shift()!;
        try {
          await hostPc.addIceCandidate(cand);
        } catch {
          // ignore stale candidate
        }
      }
      return;
    }

    if (msg.type === 'ice-candidate') {
      if (msg.fromDeviceId === activeViewerId && hostPc) {
        if (hostPc.remoteDescription) {
          try { await hostPc.addIceCandidate(msg.candidate); } catch { /* ignore */ }
        } else {
          pendingHostIce.push(msg.candidate);
        }
      } else if (msg.fromDeviceId === activeHostId) {
        if (!connectFilesOnlyMode && !viewerPc) {
          window.remoteApi.sendToSessionWindow(msg);
        } else if (viewerPc) {
          if (viewerPc.remoteDescription) {
            try { await viewerPc.addIceCandidate(msg.candidate); } catch { /* ignore */ }
          } else {
            pendingViewerIce.push(msg.candidate);
          }
        }
      }
      return;
    }

    if (msg.type === 'disconnect-peer') {
      if (msg.fromDeviceId === activeViewerId) await cleanupHostSession();
      else if (msg.fromDeviceId === activeHostId) {
        window.remoteApi.sendToSessionWindow(msg);
        cleanupViewerSession();
      }
    }
  };
}

let nativeCoreRole: 'host' | 'viewer' | null = null;
let nativeCorePeerId: string | null = null;
let pendingRemoteNativeEndpoints: string[] = [];

function querySavedDevicesStatus(): void {
  const ids = Array.from(
    new Set([
      ...settings.savedDevices.map((d) => d.deviceId),
      ...accountBoundDevices.map((d) => d.deviceId).filter((id) => id !== settings.deviceId),
    ])
  );
  if (!ids.length) return;
  sendSignal({ type: 'query-status', deviceIds: ids });
}

function optimizeOpusSdp(sdp: string): string {
  let out = sdp.replace(/a=fmtp:(\d+) (.*)/g, (match, pt, params) => {
    if (params.includes('minptime') || params.includes('useinbandfec')) {
      return `a=fmtp:${pt} ${params};stereo=1;maxaveragebitrate=510000;ptime=10;minptime=10`;
    }
    return match;
  });
  out = out.replace(/(m=video .*?\r\n(?:c=.*\r\n)?)/, '$1b=AS:60000\r\n');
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

function preferCodec(pc: RTCPeerConnection, codec: 'VP9' | 'H264'): void {
  const senderCaps = RTCRtpSender.getCapabilities?.('video');
  if (!senderCaps) return;
  const recvCaps = RTCRtpReceiver.getCapabilities?.('video');
  const recvKeys = recvCaps
    ? new Set(recvCaps.codecs.map((c) => `${c.mimeType.toLowerCase()}|${c.sdpFmtpLine || ''}`))
    : null;

  const isSupportedBoth = (c: { mimeType: string; sdpFmtpLine?: string }) =>
    !recvKeys || recvKeys.has(`${c.mimeType.toLowerCase()}|${c.sdpFmtpLine || ''}`);

  const av1 = codec === 'VP9' ? senderCaps.codecs.filter((c) => c.mimeType.toLowerCase().includes('av1')) : [];
  const preferredAll = senderCaps.codecs.filter((c) => c.mimeType.toLowerCase().includes(codec.toLowerCase()));
  const preferred =
    codec === 'H264'
      ? [
          ...preferredAll.filter((c) => (c.sdpFmtpLine || '').toLowerCase().includes('profile-level-id=42e0')),
          ...preferredAll.filter((c) => !(c.sdpFmtpLine || '').toLowerCase().includes('profile-level-id=42e0')),
        ]
      : preferredAll;
  const rest = senderCaps.codecs.filter(
    (c) => !c.mimeType.toLowerCase().includes(codec.toLowerCase()) && (codec !== 'VP9' || !c.mimeType.toLowerCase().includes('av1'))
  );

  for (const t of pc.getTransceivers()) {
    if (t.sender.track?.kind === 'video' && t.setCodecPreferences) {
      const ordered = [...av1, ...preferred, ...rest];
      const candidates = t.direction === 'sendonly' ? ordered : ordered.filter(isSupportedBoth);
      if (candidates.length === 0) continue;
      try {
        t.setCodecPreferences(candidates);
      } catch (err) {
        console.warn('setCodecPreferences skipped:', err);
      }
    }
  }
}

async function captureDisplayStream(display: DisplaySourceInfo, maxFrameRate: number): Promise<MediaStream> {
  const videoMandatory = {
    chromeMediaSource: 'desktop',
    chromeMediaSourceId: display.id,
    maxWidth: display.physicalWidth,
    maxHeight: display.physicalHeight,
    maxFrameRate,
  };
  if (settings.enableAudio && platform === 'win32') {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'desktop',
            chromeMediaSourceId: display.id,
          },
        } as MediaTrackConstraints,
        video: { mandatory: videoMandatory } as MediaTrackConstraints,
      });
    } catch {
      // Fallback to video-only if desktop audio capture fails
    }
  }
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: videoMandatory } as MediaTrackConstraints,
  });
}

function waitForHostConfirmation(fromName: string, fromId: string): Promise<boolean> {
  return new Promise((resolve) => {
    $('incomingConfirmText').innerHTML = `设备 <b>${fromName}</b> (${formatId(fromId)}) 请求远程控制本机，是否允许？`;
    $('incomingConfirmModal').classList.remove('hidden');
    $('btnAcceptIncoming').onclick = () => {
      $('incomingConfirmModal').classList.add('hidden');
      resolve(true);
    };
    $('btnRejectIncoming').onclick = () => {
      $('incomingConfirmModal').classList.add('hidden');
      resolve(false);
    };
  });
}

async function handleIncomingConnectRequest(msg: Extract<SignalingMessage, { type: 'connect-request' }>): Promise<void> {
  if (!settings.allowRemoteControl) {
    sendSignal({ type: 'connect-rejected', targetDeviceId: msg.fromDeviceId, reason: '对方未开启允许远程控制' });
    return;
  }
  const hostUserId = settings.userAccount?.userId || settings.userAccount?.authToken?.split('.')[0];
  const isSameAccount = Boolean(
    msg.verifiedUserId &&
      settings.userAccount?.loggedIn &&
      hostUserId &&
      msg.verifiedUserId === hostUserId
  );
  if (!isSameAccount && msg.password !== settings.tempPassword) {
    sendSignal({ type: 'connect-rejected', targetDeviceId: msg.fromDeviceId, reason: '连接密码错误' });
    return;
  }
  if (activeViewerId) {
    const isSameViewer = activeViewerId === msg.fromDeviceId;
    const state = hostPc?.connectionState;
    const isDeadOrDisconnected = !hostPc || state === 'failed' || state === 'closed' || state === 'disconnected';
    const isStaleConnecting = state !== 'connected' && Date.now() - hostSessionCreatedAt > 15000;
    if (isSameViewer || isDeadOrDisconnected || isStaleConnecting) {
      await cleanupHostSession();
    } else {
      sendSignal({ type: 'connect-rejected', targetDeviceId: msg.fromDeviceId, reason: '对方正在被其他设备控制' });
      return;
    }
  }

  if (settings.requireConfirm) {
    const accepted = await waitForHostConfirmation(msg.fromDeviceName, msg.fromDeviceId);
    if (!accepted) {
      sendSignal({ type: 'connect-rejected', targetDeviceId: msg.fromDeviceId, reason: '对方拒绝了远程连接请求' });
      return;
    }
  }

  displays = await window.remoteApi.getDisplays();
  const displayId = $<HTMLSelectElement>('hostDisplaySelect').value;
  const display = displays.find((d) => d.id === displayId) || displays[0];
  if (!display) {
    sendSignal({ type: 'connect-rejected', targetDeviceId: msg.fromDeviceId, reason: '未检测到可用显示器' });
    return;
  }

  const preset = PRESETS[settings.defaultQuality || 'native-ultra'];
  try {
    let nativeCoreConfig: {
      sessionId: string;
      secret: string;
      relayWsUrl: string;
      udpRelay?: string;
      stunAddr?: string;
      displayIndex?: number;
    } | undefined;
    try {
      const hostDisplays = await window.remoteApi.getDisplays();
      const baseWs = (settings.signalingUrl || 'ws://39.97.175.255:9420').replace(/\/+$/, '');
      const relayWsUrl = `${baseWs}/relay`;
      let signalHost = '39.97.175.255';
      try {
        signalHost = new URL(baseWs).hostname || signalHost;
      } catch {
        // use default host
      }
      const udpRelay = `${signalHost}:9421`;
      const stunAddr = `${signalHost}:3478`;
      const sessionId = `${settings.deviceId}-${msg.fromDeviceId}-${Date.now()}`;
      const secret = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Math.random().toString(36).slice(2)}-${Date.now()}`;
      pendingRemoteNativeEndpoints = [];
      nativeCorePeerId = msg.fromDeviceId;
      const hostNativeRes = await window.remoteApi.startNativeCore({
        mode: 'host',
        sessionId,
        secret,
        relayWsUrl,
        udpRelay,
        stunAddr,
        displayIndex: 0,
        displayIds: hostDisplays.map((d) => d.displayId),
        maxFps: 60,
        bitrateKbps: 28000,
      });
      if (hostNativeRes.ok) {
        nativeCoreRole = 'host';
        nativeCoreConfig = { sessionId, secret, relayWsUrl, udpRelay, stunAddr, displayIndex: 0 };
      } else {
        nativeCorePeerId = null;
      }
    } catch {
      nativeCorePeerId = null;
    }

    hostStream = null;
    if (!nativeCoreConfig) {
      hostStream = await captureDisplayStream(display, preset.maxFramerate);
      activeHostDisplayId = display.id;
      const vTrack = hostStream.getVideoTracks()[0];
      if (vTrack && 'contentHint' in vTrack) vTrack.contentHint = 'motion';
      if (settings.allowRemoteInput) {
        window.remoteApi.startInputController(display.displayId).catch(() => {});
      }
    }

    activeViewerId = msg.fromDeviceId;
    hostSessionCreatedAt = Date.now();
    $('hostBannerText').textContent = `正在被 ${msg.fromDeviceName} (${formatId(msg.fromDeviceId)}) 远程控制`;
    $('hostActiveBanner').classList.remove('hidden');
    window.remoteApi.showHostHud({
      viewerName: msg.fromDeviceName || '远程设备',
      viewerId: formatId(msg.fromDeviceId),
    }).catch(() => {});
    if (settings.enablePrivacyScreen) {
      window.remoteApi.showPrivacyScreen({
        style: settings.privacyScreenStyle || 'dark-shield',
        customText: settings.privacyScreenText,
        customImage: settings.privacyScreenImage,
      }).catch(() => {});
    }

    sendSignal({
      type: 'connect-accepted',
      targetDeviceId: msg.fromDeviceId,
      fromDeviceId: settings.deviceId,
      hostPlatform: platform,
      hostName: settings.deviceName,
      hostVersion: localAppVersion,
      hostOs: localOsVersion,
      privacyScreenEnabled: Boolean(settings.enablePrivacyScreen),
      displays: displays.map((d) => ({
        id: d.id,
        displayId: d.displayId,
        name: d.name,
        res: `${d.physicalWidth}×${d.physicalHeight}`,
      })),
      activeDisplayId: display?.id || '',
      nativeCore: nativeCoreConfig,
    });

    let extraStreamsPrewarmed = false;
    const ensureExtraHostStreams = async (enabled: boolean) => {
      if (!hostPc || !activeViewerId) return;
      let changed = false;
      if (enabled) {
        for (const d of displays) {
          if (hostStream && d.id === activeHostDisplayId) continue;
          if (extraHostSenders.some((x) => x.displayId === d.id)) continue;
          try {
            const st = await captureDisplayStream(d, 60);
            const tr = st.getVideoTracks()[0];
            if (tr) {
              if ('contentHint' in tr) tr.contentHint = 'motion';
              const sender = hostPc.addTrack(tr, st);
              try {
                const params = sender.getParameters();
                if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
                params.encodings[0].maxBitrate = 12_000_000;
                params.encodings[0].maxFramerate = 60;
                params.encodings[0].scaleResolutionDownBy = 1.0;
                params.degradationPreference = 'maintain-framerate';
                await sender.setParameters(params);
              } catch {
                /* ignore if unsupported */
              }
              extraHostSenders.push({ displayId: d.id, sender, stream: st });
              changed = true;
            }
          } catch {
            // ignore unreachable display
          }
        }
      } else {
        while (extraHostSenders.length > 0) {
          const item = extraHostSenders.pop()!;
          try { hostPc.removeTrack(item.sender); } catch { /* ignore */ }
          for (const t of item.stream.getTracks()) t.stop();
          changed = true;
        }
      }
      if (!changed && enabled) return;
      const toSysId = (srcId: string) => displays.find((x) => x.id === srcId)?.displayId || srcId;
      const mapEntries = [
        ...(hostStream ? [{ streamId: hostStream.id, displayId: toSysId(activeHostDisplayId || display.id) }] : []),
        ...extraHostSenders.map((x) => ({ streamId: x.stream.id, displayId: toSysId(x.displayId) })),
      ];
      if (hostControlChannel && hostControlChannel.readyState === 'open') {
        hostControlChannel.send(JSON.stringify({ type: 'display-streams', map: mapEntries }));
      }
      try {
        preferCodec(hostPc, preset.preferredCodec);
        const offer = await hostPc.createOffer();
        const tunedOffer = optimizeOpusSdp(offer.sdp || '');
        await hostPc.setLocalDescription({ type: 'offer', sdp: tunedOffer });
        sendSignal({ type: 'offer', targetDeviceId: activeViewerId, fromDeviceId: settings.deviceId, sdp: tunedOffer });
      } catch {
        // ignore renegotiation error
      }
    };

    hostPc = new RTCPeerConnection({ iceServers: getIceServers(), iceCandidatePoolSize: 4 });
    pendingHostIce = [];
    const wireHostControlChannel = (ch: RTCDataChannel) => {
      hostControlChannel = ch;
      ch.onopen = () => {
        ch.send(
          JSON.stringify({
            type: 'displays-info',
            activeId: activeHostDisplayId || display.id,
            displays: displays.map((d) => ({
              id: d.id,
              displayId: d.displayId,
              name: d.name,
              res: `${d.physicalWidth}×${d.physicalHeight}`,
            })),
          })
        );
        ch.send(JSON.stringify({ type: 'privacy-screen-state', enabled: Boolean(settings.enablePrivacyScreen) }));
        if (hostStream) {
          const toSysId = (srcId: string) => displays.find((x) => x.id === srcId)?.displayId || srcId;
          ch.send(
            JSON.stringify({
              type: 'display-streams',
              map: [
                { streamId: hostStream.id, displayId: toSysId(activeHostDisplayId || display.id) },
                ...extraHostSenders.map((x) => ({ streamId: x.stream.id, displayId: toSysId(x.displayId) })),
              ],
            })
          );
        }
      };
      ch.onmessage = async (m) => {
        const parsed = JSON.parse(m.data) as RemoteInputEvent;
        if (parsed.type === 'quality-change' && hostVideoSender) {
          try {
            const p = PRESETS[parsed.preset] || PRESETS['native-ultra'];
            const params = hostVideoSender.getParameters();
            if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
            params.encodings[0].maxBitrate = p.maxBitrateKbps * 1000;
            params.encodings[0].maxFramerate = p.maxFramerate;
            params.encodings[0].scaleResolutionDownBy = p.scaleDown;
            params.degradationPreference = p.degradation;
            await hostVideoSender.setParameters(params);
          } catch {
            // ignore unsupported parameter changes
          }
          return;
        }
        if (parsed.type === 'switch-display' && hostVideoSender) {
          const nextDisp = displays.find((d) => d.id === parsed.displayId);
          if (!nextDisp) return;
          const oldStream = hostStream;
          const nextStream = await captureDisplayStream(nextDisp, preset.maxFramerate);
          const nextTrack = nextStream.getVideoTracks()[0];
          if (nextTrack) {
            if ('contentHint' in nextTrack) nextTrack.contentHint = 'motion';
            await hostVideoSender.replaceTrack(nextTrack);
            hostStream = nextStream;
            activeHostDisplayId = nextDisp.id;
            if (oldStream) {
              for (const t of oldStream.getTracks()) t.stop();
            }
            await window.remoteApi.startInputController(nextDisp.displayId);
            const toSysId = (srcId: string) => displays.find((x) => x.id === srcId)?.displayId || srcId;
            ch.send(
              JSON.stringify({
                type: 'display-streams',
                map: [
                  { streamId: nextStream.id, displayId: toSysId(nextDisp.id) },
                  ...extraHostSenders.map((x) => ({ streamId: x.stream.id, displayId: toSysId(x.displayId) })),
                ],
              })
            );
          }
          return;
        }
        if (parsed.type === 'multi-stream-mode' && hostPc && activeViewerId) {
          await ensureExtraHostStreams(Boolean(parsed.enabled));
          return;
        }
        if (parsed.type === 'set-resolution' && hostStream) {
          const track = hostStream.getVideoTracks()[0];
          if (track) {
            try {
              if (parsed.mode === 'native') {
                await track.applyConstraints({ width: { ideal: 3840 }, height: { ideal: 2160 } });
              } else if (parsed.width && parsed.height) {
                const w = Math.max(640, Math.min(3840, Number(parsed.width)));
                const h = Math.max(360, Math.min(2160, Number(parsed.height)));
                await track.applyConstraints({ width: { ideal: w, max: w }, height: { ideal: h, max: h } });
              }
            } catch (err) {
              console.warn('applyConstraints failed:', err);
            }
          }
          return;
        }
        if (parsed.type === 'privacy-screen-toggle') {
          if (parsed.enabled) {
            window.remoteApi.showPrivacyScreen({
              style: settings.privacyScreenStyle || 'dark-shield',
              customText: settings.privacyScreenText,
              customImage: settings.privacyScreenImage,
            }).catch(() => {});
          } else {
            window.remoteApi.hidePrivacyScreen().catch(() => {});
          }
          try {
            ch.send(JSON.stringify({ type: 'privacy-screen-state', enabled: Boolean(parsed.enabled) }));
          } catch {
            // ignore
          }
          return;
        }
        if (settings.allowRemoteInput) window.remoteApi.sendInputEvent(parsed);
      };
    };

    wireHostControlChannel(hostPc.createDataChannel('remote-control', { ordered: true }));
    const hostMouseCh = hostPc.createDataChannel('mouse-move', { ordered: false, maxRetransmits: 0 });
    hostMouseCh.onmessage = (m) => {
      if (settings.allowRemoteInput) {
        window.remoteApi.sendInputEvent(JSON.parse(m.data) as RemoteInputEvent);
      }
    };
    fileDataChannels.length = 0;
    const hostFileCh = hostPc.createDataChannel('file-transfer', { ordered: true });
    attachFileChannel(hostFileCh, msg.fromDeviceName || formatId(msg.fromDeviceId));
    for (let i = 0; i < 4; i++) {
      registerFileDataLane(hostPc.createDataChannel(`file-data-${i}`, { ordered: true }));
    }

    hostPc.onicecandidate = (ev) => {
      if (ev.candidate && activeViewerId) {
        sendSignal({ type: 'ice-candidate', targetDeviceId: activeViewerId, fromDeviceId: settings.deviceId, candidate: ev.candidate.toJSON() });
      }
    };
    hostPc.ondatachannel = (ev) => {
      if (ev.channel.label === 'remote-control') {
        wireHostControlChannel(ev.channel);
      } else if (ev.channel.label === 'mouse-move') {
        ev.channel.onmessage = (m) => {
          if (settings.allowRemoteInput) window.remoteApi.sendInputEvent(JSON.parse(m.data) as RemoteInputEvent);
        };
      } else if (ev.channel.label === 'file-transfer') {
        attachFileChannel(ev.channel, msg.fromDeviceName || formatId(msg.fromDeviceId));
      }
    };
    hostPc.onconnectionstatechange = () => {
      if (!hostPc) return;
      const st = hostPc.connectionState;
      if (st === 'connected') {
        pendingHostIce = [];
        if (hostDisconnectTimer !== null) {
          clearTimeout(hostDisconnectTimer);
          hostDisconnectTimer = null;
        }
        if (!extraStreamsPrewarmed && displays.length > 1) {
          extraStreamsPrewarmed = true;
          window.setTimeout(() => {
            if (hostPc && hostPc.connectionState === 'connected') {
              void ensureExtraHostStreams(true);
            }
          }, 400);
        }
        return;
      }
      if (st === 'failed' || st === 'closed') {
        cleanupHostSession();
        return;
      }
      if (st === 'disconnected' && hostDisconnectTimer === null) {
        hostDisconnectTimer = window.setTimeout(() => {
          hostDisconnectTimer = null;
          if (hostPc && hostPc.connectionState !== 'connected') {
            cleanupHostSession();
          }
        }, 4000);
      }
    };

    hostVideoSender = null;
    if (hostStream) {
      for (const track of hostStream.getTracks()) {
        const sender = hostPc.addTrack(track, hostStream);
        if (track.kind === 'video') hostVideoSender = sender;
      }
    }

    preferCodec(hostPc, preset.preferredCodec);
    const offer = await hostPc.createOffer();
    const tunedSdp = optimizeOpusSdp(offer.sdp || '');
    await hostPc.setLocalDescription({ type: 'offer', sdp: tunedSdp });
    if (hostVideoSender) {
      try {
        const params = hostVideoSender.getParameters();
        if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
        params.encodings[0].maxBitrate = preset.maxBitrateKbps * 1000;
        params.encodings[0].maxFramerate = preset.maxFramerate;
        params.encodings[0].scaleResolutionDownBy = preset.scaleDown;
        params.degradationPreference = preset.degradation;
        await hostVideoSender.setParameters(params);
      } catch {
        // ignore if codec rejects parameter tuning
      }
    }

    sendSignal({ type: 'offer', targetDeviceId: msg.fromDeviceId, fromDeviceId: settings.deviceId, sdp: tunedSdp });
  } catch (err) {
    await cleanupHostSession();
    sendSignal({ type: 'connect-rejected', targetDeviceId: msg.fromDeviceId, reason: `建立传输失败: ${(err as Error).message}` });
  }
}

async function cleanupHostSession(): Promise<void> {
  pendingHostIce = [];
  if (hostDisconnectTimer !== null) {
    clearTimeout(hostDisconnectTimer);
    hostDisconnectTimer = null;
  }
  hostSessionCreatedAt = 0;
  if (nativeCoreRole === 'host') {
    nativeCoreRole = null;
    nativeCorePeerId = null;
    pendingRemoteNativeEndpoints = [];
    window.remoteApi.stopNativeCore().catch(() => {});
  }
  if (nativeCaptureWs) {
    try { nativeCaptureWs.close(); } catch { /* ignore */ }
    nativeCaptureWs = null;
  }
  window.remoteApi.stopNativeCapture().catch(() => {});
  window.remoteApi.hidePrivacyScreen().catch(() => {});
  if (hostPc) { hostPc.close(); hostPc = null; }
  while (extraHostSenders.length > 0) {
    const item = extraHostSenders.pop()!;
    for (const t of item.stream.getTracks()) t.stop();
  }
  if (hostStream) { for (const t of hostStream.getTracks()) t.stop(); hostStream = null; }
  hostVideoSender = null;
  hostControlChannel = null;
  if (activeViewerId && settings.autoLockOnDisconnect) {
    window.remoteApi.sendInputEvent({ type: 'shortcut', name: 'lock-screen' });
  }
  activeViewerId = null;
  $('hostActiveBanner').classList.add('hidden');
  window.remoteApi.hideHostHud().catch(() => {});
  if (!viewerPc) {
    if (fileChannel) { fileChannel.close(); fileChannel = null; }
    $('remotePanePath').textContent = '未建立连接';
    const rInput = $<HTMLInputElement>('remotePathInput');
    rInput.value = '';
    rInput.placeholder = '未连接';
    rInput.disabled = true;
    const rSel = $<HTMLSelectElement>('remoteDriveSelect');
    rSel.innerHTML = '';
    rSel.disabled = true;
    $('remotePaneFooter').textContent = '未连接';
    $('remoteSelectedCount').textContent = '已选 0 项';
    renderRemoteDisconnectedHint();
  }
  await window.remoteApi.stopInputController();
}

async function handleViewerOffer(fromHostId: string, sdp: string): Promise<void> {
  activeHostId = fromHostId;
  pendingViewerIce = [];
  if (viewerConnectTimer !== null) {
    clearTimeout(viewerConnectTimer);
    viewerConnectTimer = null;
  }
  if (viewerPc) viewerPc.close();

  viewerPc = new RTCPeerConnection({ iceServers: getIceServers(), iceCandidatePoolSize: 4 });

  const wireViewerControlChannel = (ch: RTCDataChannel) => {
    controlChannel = ch;
    ch.onmessage = (ev) => {
      const msg = JSON.parse(ev.data) as RemoteInputEvent;
      if (msg.type === 'displays-info') {
        const sel = $<HTMLSelectElement>('tbDisplaySelect');
        if (msg.displays.length > 1) {
          sel.innerHTML = msg.displays.map((d) => `<option value="${d.id}">${d.name} (${d.res})</option>`).join('');
          sel.value = msg.activeId;
          sel.classList.remove('hidden');
        } else {
          sel.classList.add('hidden');
        }
      }
    };
  };

  viewerPc.ondatachannel = (ev) => {
    if (ev.channel.label === 'remote-control') {
      wireViewerControlChannel(ev.channel);
    } else if (ev.channel.label === 'mouse-move') {
      mouseChannel = ev.channel;
    } else if (ev.channel.label === 'file-transfer') {
      attachFileChannel(ev.channel, activeHostName);
    } else if (ev.channel.label.startsWith('file-data-')) {
      registerFileDataLane(ev.channel);
    }
  };

  viewerPc.onicecandidate = (ev) => {
    if (ev.candidate && activeHostId) {
      sendSignal({ type: 'ice-candidate', targetDeviceId: activeHostId, fromDeviceId: settings.deviceId, candidate: ev.candidate.toJSON() });
    }
  };
  viewerPc.ontrack = (ev) => {
    const video = $<HTMLVideoElement>('remoteVideo');
    video.srcObject = ev.streams[0];
    video.muted = !$<HTMLInputElement>('tbAudioToggle').checked;
  };
  viewerPc.oniceconnectionstatechange = () => {
    if (!viewerPc) return;
    const ice = viewerPc.iceConnectionState;
    if (ice === 'checking' || ice === 'new') {
      $('coProgressSub').textContent = `${activeHostName} · 正在协商网络通道 (${ice})`;
    }
  };
  viewerPc.onconnectionstatechange = () => {
    if (!viewerPc) return;
    if (viewerPc.connectionState === 'connected') {
      if (viewerConnectTimer !== null) {
        clearTimeout(viewerConnectTimer);
        viewerConnectTimer = null;
      }
      setStepperStep(4);
      closeConnectOverlay();
      if (connectFilesOnlyMode) {
        switchWorkspacePage('files');
      } else {
        openSessionOverlay(fromHostId);
      }
    } else if (viewerPc.connectionState === 'failed' || viewerPc.connectionState === 'closed') {
      $('coStatePill').textContent = '● 连接失败';
      $('coProgressRing').classList.remove('spinning');
      $('coErrorMsg').textContent = 'P2P/中继通道建立失败，请检查网络或确认阿里云安全组已放行 3478 端口';
      cleanupViewerSession();
    } else if (viewerPc.connectionState === 'disconnected' && sessionStartMs > 0) {
      cleanupViewerSession();
    }
  };

  viewerConnectTimer = window.setTimeout(() => {
    viewerConnectTimer = null;
    if (viewerPc && viewerPc.connectionState !== 'connected') {
      $('coStatePill').textContent = '● 连接超时';
      $('coProgressRing').classList.remove('spinning');
      $('coErrorMsg').textContent = '通道建立超时（18秒）：跨网段需开启阿里云安全组 3478 (TCP/UDP) TURN 中继端口';
      sendSignal({ type: 'disconnect-peer', targetDeviceId: fromHostId, fromDeviceId: settings.deviceId });
      cleanupViewerSession();
    }
  }, 18000);

  await viewerPc.setRemoteDescription({ type: 'offer', sdp });
  while (pendingViewerIce.length > 0) {
    const cand = pendingViewerIce.shift()!;
    try {
      await viewerPc.addIceCandidate(cand);
    } catch {
      // ignore stale candidate
    }
  }
  const answer = await viewerPc.createAnswer();
  const tunedAns = optimizeOpusSdp(answer.sdp || '');
  await viewerPc.setLocalDescription({ type: 'answer', sdp: tunedAns });
  sendSignal({ type: 'answer', targetDeviceId: fromHostId, fromDeviceId: settings.deviceId, sdp: tunedAns });
}

function openSessionOverlay(hostId: string): void {
  $('sessPartnerName').textContent = activeHostName;
  $('sessPartnerId').textContent = formatId(hostId);
  $('dockDeviceName').textContent = activeHostName;
  $<HTMLInputElement>('tbEnableControl').checked = !connectViewOnlyMode;
  $('stageContainer').classList.toggle('control-active', !connectViewOnlyMode);
  $('sessionToolbarDrawer').classList.remove('hidden');
  $('viewerBannerText').textContent = `正在远程控制 ${activeHostName} (${formatId(hostId)})`;
  $('viewerActiveBanner').classList.add('hidden');
  $('sessionOverlay').classList.remove('hidden');

  sessionStartMs = Date.now();
  if (durationTimer) clearInterval(durationTimer);
  durationTimer = window.setInterval(() => {
    const sec = Math.floor((Date.now() - sessionStartMs) / 1000);
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    $('sessDuration').textContent = `${h}:${m}:${s}`;
  }, 1000);

  startViewerStats();
}

function startViewerStats(): void {
  if (statsTimer) clearInterval(statsTimer);
  lastBytes = 0;
  lastTs = 0;
  statsTimer = window.setInterval(async () => {
    if (!viewerPc) return;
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
        lastBytes = r.bytesReceived ?? lastBytes;
        lastTs = r.timestamp;
      }
      if (r.type === 'candidate-pair' && r.state === 'succeeded' && r.currentRoundTripTime) {
        rtt = `${Math.round(r.currentRoundTripTime * 1000)}`;
      }
    });
    $('sessRtt').textContent = `${rtt} ms`;
    $('sessFps').textContent = `${fps} fps`;
    $('sessResBitrate').textContent = `${res} · ${mbps} Mbps`;
    $('dockStats').textContent = `${res} · ${fps}fps`;
  }, 1000);
}

function cleanupViewerSession(): void {
  pendingViewerIce = [];
  if (nativeCoreRole === 'viewer') {
    nativeCoreRole = null;
    nativeCorePeerId = null;
    pendingRemoteNativeEndpoints = [];
    window.remoteApi.stopNativeCore().catch(() => {});
  }
  if (viewerConnectTimer !== null) {
    clearTimeout(viewerConnectTimer);
    viewerConnectTimer = null;
  }
  if (activeHostId && sessionStartMs > 0) {
    const dur = Math.max(1, Math.floor((Date.now() - sessionStartMs) / 1000));
    const rec = {
      deviceId: activeHostId,
      deviceName: activeHostName,
      platform: 'win32',
      startedAt: sessionStartMs,
      durationSec: dur,
      mode: pendingConnectQuality === 'native-ultra' ? '超清画质' : '标准远程控制',
    };
    const nextHist = [rec, ...(settings.sessionHistory || []).filter((s) => s.deviceId !== rec.deviceId)].slice(0, 30);
    settings.sessionHistory = nextHist;
    window.remoteApi.updateSettings({ sessionHistory: nextHist });
  }
  sessionStartMs = 0;
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  if (durationTimer) { clearInterval(durationTimer); durationTimer = null; }
  if (controlChannel) { controlChannel.close(); controlChannel = null; }
  if (mouseChannel) { mouseChannel.close(); mouseChannel = null; }
  if (fileChannel) { fileChannel.close(); fileChannel = null; }
  if (viewerPc) { viewerPc.close(); viewerPc = null; }
  activeHostId = null;
  $<HTMLVideoElement>('remoteVideo').srcObject = null;
  $('sessionOverlay').classList.add('hidden');
  $('viewerActiveBanner').classList.add('hidden');
  $('fileDrawer').classList.add('hidden');
  $('remotePanePath').textContent = '未建立连接';
  const rInput = $<HTMLInputElement>('remotePathInput');
  rInput.value = '';
  rInput.placeholder = '未连接';
  rInput.disabled = true;
  const rSel = $<HTMLSelectElement>('remoteDriveSelect');
  rSel.innerHTML = '';
  rSel.disabled = true;
  $('remotePaneFooter').textContent = '未连接';
  $('remoteSelectedCount').textContent = '已选 0 项';
  renderRemoteDisconnectedHint();
}

function renderRemoteDisconnectedHint(): void {
  const list = $('remoteFileList');
  list.innerHTML = `
    <div class="empty-pane-state">
      <div class="empty-pane-icon"><i data-lucide="laptop" class="ico-md"></i></div>
      <div class="empty-pane-title">未连接远程设备</div>
      <div class="empty-pane-desc">从设备列表发起文件传输或远程控制后，即可在此浏览对方目录并互传文件</div>
      <button type="button" class="btn-outline-sm empty-pane-action" data-go-devices="1"><i data-lucide="monitor" class="ico-xs"></i> 前往设备列表</button>
    </div>
  `;
  const goBtn = list.querySelector('[data-go-devices]') as HTMLButtonElement | null;
  if (goBtn) goBtn.onclick = () => switchWorkspacePage('devices');
  refreshIcons();
}

// ==================== 文件浏览器与双向传输 ====================
function updateLocalSelectedBadge(): void {
  $('localSelectedCount').textContent = `已选 ${selectedLocalPaths.size} 项`;
}

function updateRemoteSelectedBadge(): void {
  $('remoteSelectedCount').textContent = `已选 ${selectedRemotePaths.size} 项`;
}

function renderLocalListFiltered(): void {
  const q = $<HTMLInputElement>('localSearchInput').value.trim().toLowerCase();
  const list = $('localFileList');
  list.innerHTML = '';
  const items = localEntries.filter((e) => !q || e.name.toLowerCase().includes(q));
  $('localPaneFooter').textContent = `${items.length} 个项目`;
  updateLocalSelectedBadge();

  const frag = document.createDocumentFragment();
  for (const entry of items) {
    const isSel = selectedLocalPaths.has(entry.fullPath);
    const row = document.createElement('div');
    row.className = `fp-row ${isSel ? 'selected' : ''}`;
    row.innerHTML = `
      <div class="fp-name-cell"><input type="checkbox" ${isSel ? 'checked' : ''} /><i data-lucide="${entry.isDirectory ? 'folder' : 'file'}" class="ico-xs ${entry.isDirectory ? 'fp-ico-folder' : 'fp-ico-file'}"></i><span></span></div>
      <span class="fp-muted">${entry.isDirectory ? '—' : formatBytes(entry.size)}</span>
      <span class="fp-muted">${formatMtime(entry.mtimeMs)}</span>
    `;
    const nameSpan = row.querySelector('.fp-name-cell span') as HTMLElement;
    nameSpan.textContent = entry.name;
    const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const toggle = (force?: boolean) => {
      const next = typeof force === 'boolean' ? force : !selectedLocalPaths.has(entry.fullPath);
      if (next) {
        selectedLocalPaths.add(entry.fullPath);
        selectedLocalEntry = entry;
      } else {
        selectedLocalPaths.delete(entry.fullPath);
        if (selectedLocalEntry?.fullPath === entry.fullPath) selectedLocalEntry = null;
      }
      cb.checked = next;
      row.classList.toggle('selected', next);
      updateLocalSelectedBadge();
    };
    cb.onclick = (e) => e.stopPropagation();
    cb.onchange = () => toggle(cb.checked);
    row.onclick = () => toggle();
    row.ondblclick = () => {
      if (entry.isDirectory) loadLocalDirectory(entry.fullPath);
    };
    frag.appendChild(row);
  }
  list.appendChild(frag);
  refreshIcons();
}

function syncDriveSelect(sel: HTMLSelectElement, currentPath: string, drives?: string[]): void {
  const list = drives && drives.length > 0
    ? drives
    : /^[A-Za-z]:/.test(currentPath)
      ? ['C:\\', 'D:\\', 'E:\\', 'F:\\']
      : ['/'];
  sel.innerHTML = list.map((d) => `<option value="${d}">${d.replace(/\\$/, '')}</option>`).join('');
  const curRoot = /^[A-Za-z]:/.test(currentPath) ? `${currentPath.slice(0, 2).toUpperCase()}\\` : '/';
  if (list.some((d) => d.toUpperCase() === curRoot)) {
    sel.value = list.find((d) => d.toUpperCase() === curRoot)!;
  }
  sel.disabled = false;
}

async function loadLocalDirectory(dirPath?: string): Promise<void> {
  const res = await window.remoteApi.listLocalDir(dirPath);
  localCurrentPath = res.currentPath;
  localParentPath = res.parentPath;
  localEntries = res.entries;
  selectedLocalEntry = null;
  selectedLocalPaths.clear();

  $('localPaneTitle').textContent = `本机 · ${settings.deviceName}`;
  $('localPanePath').textContent = localCurrentPath;
  $<HTMLInputElement>('localPathInput').value = localCurrentPath;
  syncDriveSelect($<HTMLSelectElement>('localDriveSelect'), localCurrentPath, res.drives);
  renderLocalListFiltered();
}

function requestRemoteDir(dirPath?: string): void {
  if (!fileChannel || fileChannel.readyState !== 'open') return;
  fileChannel.send(JSON.stringify({ type: 'dir-list-req', path: dirPath }));
}

let remoteDrives: string[] | undefined;

function renderRemoteDirectory(): void {
  const q = $<HTMLInputElement>('remoteSearchInput').value.trim().toLowerCase();
  $('remotePaneTitle').textContent = `远程 · ${activeHostName}`;
  $('remotePanePath').textContent = remoteCurrentPath || '远程目录';
  const rInput = $<HTMLInputElement>('remotePathInput');
  rInput.disabled = false;
  rInput.placeholder = '输入远程路径按回车跳转...';
  rInput.value = remoteCurrentPath || '';
  if (remoteCurrentPath) {
    syncDriveSelect($<HTMLSelectElement>('remoteDriveSelect'), remoteCurrentPath, remoteDrives);
  }

  const items = remoteEntries.filter((e) => !q || e.name.toLowerCase().includes(q));
  $('remotePaneFooter').textContent = `${items.length} 个项目`;
  updateRemoteSelectedBadge();

  const list = $('remoteFileList');
  list.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const entry of items) {
    const isSel = selectedRemotePaths.has(entry.fullPath);
    const row = document.createElement('div');
    row.className = `fp-row ${isSel ? 'selected' : ''}`;
    row.innerHTML = `
      <div class="fp-name-cell"><input type="checkbox" ${isSel ? 'checked' : ''} /><i data-lucide="${entry.isDirectory ? 'folder' : 'file'}" class="ico-xs ${entry.isDirectory ? 'fp-ico-folder' : 'fp-ico-file'}"></i><span></span></div>
      <span class="fp-muted">${entry.isDirectory ? '—' : formatBytes(entry.size)}</span>
      <span class="fp-muted">${formatMtime(entry.mtimeMs)}</span>
    `;
    const nameSpan = row.querySelector('.fp-name-cell span') as HTMLElement;
    nameSpan.textContent = entry.name;
    const cb = row.querySelector('input[type="checkbox"]') as HTMLInputElement;
    const toggle = (force?: boolean) => {
      const next = typeof force === 'boolean' ? force : !selectedRemotePaths.has(entry.fullPath);
      if (next) {
        selectedRemotePaths.add(entry.fullPath);
        selectedRemoteEntry = entry;
      } else {
        selectedRemotePaths.delete(entry.fullPath);
        if (selectedRemoteEntry?.fullPath === entry.fullPath) selectedRemoteEntry = null;
      }
      cb.checked = next;
      row.classList.toggle('selected', next);
      updateRemoteSelectedBadge();
    };
    cb.onclick = (e) => e.stopPropagation();
    cb.onchange = () => toggle(cb.checked);
    row.onclick = () => toggle();
    row.ondblclick = () => {
      if (entry.isDirectory) requestRemoteDir(entry.fullPath);
    };
    frag.appendChild(row);
  }
  list.appendChild(frag);
  refreshIcons();
}

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
}

function renderTransferQueue(): void {
  const list = $('transferQueueList');
  const card = $('transferQueueCard');
  const activeCount = queueTasks.filter((t) => !t.done).length;
  $('tqActiveBadge').textContent = `${activeCount} 个进行中`;
  card.classList.toggle('is-empty', queueTasks.length === 0);

  if (queueTasks.length === 0) {
    list.innerHTML = '<div class="empty-pane-hint">暂无传输任务</div>';
    return;
  }
  list.innerHTML = '';
  for (const t of queueTasks) {
    const row = document.createElement('div');
    row.className = 'tq-item';
    row.innerHTML = `
      <div class="fp-name-cell tq-name" title="${t.name}"><i data-lucide="${t.direction === 'upload' ? 'arrow-up' : 'arrow-down'}" class="ico-xs"></i> <strong>${t.name}</strong></div>
      <div class="tq-bar-bg"><div class="tq-bar-fill ${t.done ? 'done' : ''}" style="width:${t.percent}%"></div></div>
      <div class="tq-meta-row">
        <span>${t.percent}%${t.sizeBytes ? ` · ${formatBytes(t.sizeBytes)}` : ''}${!t.done && !t.paused && t.speedBps ? ` · ${formatSpeed(t.speedBps)}` : ''} · ${t.detail}</span>
        ${
          !t.done && !t.cancelled && t.direction === 'upload'
            ? `<div class="tq-actions">
                 <button type="button" class="tq-btn btn-tq-pause">${t.paused ? '继续' : '暂停'}</button>
                 <button type="button" class="tq-btn danger btn-tq-cancel">取消</button>
               </div>`
            : ''
        }
      </div>
    `;
    const pauseBtn = row.querySelector('.btn-tq-pause') as HTMLButtonElement | null;
    if (pauseBtn) {
      pauseBtn.onclick = () => {
        t.paused = !t.paused;
        t.detail = t.paused ? '已暂停' : '上传中';
        renderTransferQueue();
      };
    }
    const cancelBtn = row.querySelector('.btn-tq-cancel') as HTMLButtonElement | null;
    if (cancelBtn) {
      cancelBtn.onclick = () => {
        t.cancelled = true;
        t.paused = false;
        t.done = true;
        t.detail = '已取消';
        if (fileChannel && fileChannel.readyState === 'open') {
          try { fileChannel.send(JSON.stringify({ type: 'file-cancel', name: t.name })); } catch { /* ignore */ }
        }
        renderTransferQueue();
      };
    }
    list.appendChild(row);
  }
  refreshIcons();
}

function attachFileChannel(channel: RTCDataChannel, partnerName: string): void {
  channel.binaryType = 'arraybuffer';
  fileChannel = channel;
  activeHostName = partnerName || activeHostName;
  let incomingMeta: { name: string; size: number; multi?: boolean; relativePath?: string; targetDir?: string; clipboardPaste?: boolean; clipboardPreload?: boolean; clipboardBatchIdx?: number; clipboardBatchCount?: number } | null = null;
  let chunks: Uint8Array[] = [];
  let multiBuffer: Uint8Array | null = null;
  let pendingMultiFrames: Uint8Array[] = [];
  let received = 0;
  let endRequested = false;
  let finalizing = false;
  let dlTask: QueueTask | null = null;
  let lastDlRender = 0;
  let lastDlSpeedMs = 0;
  let lastDlSpeedBytes = 0;
  let clipboardBatchPaths: string[] = [];

  const finalizeIncomingFile = async () => {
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
    if (meta.clipboardPaste || meta.clipboardPreload) {
      try {
        const tempPath = await window.remoteApi.savePasteTempFile(meta.name, merged);
        const batchIdx = Number(meta.clipboardBatchIdx ?? 0);
        const batchCount = Number(meta.clipboardBatchCount ?? 1);
        if (batchCount > 1) {
          if (batchIdx === 0) clipboardBatchPaths = [];
          clipboardBatchPaths.push(tempPath);
          if (clipboardBatchPaths.length >= batchCount || batchIdx + 1 >= batchCount) {
            const all = clipboardBatchPaths.splice(0);
            await window.remoteApi.writeClipboardFiles(all);
            channel.send(JSON.stringify({ type: meta.clipboardPreload ? 'clipboard-file-ready' : 'paste-ready', name: all.length > 1 ? `${meta.name} 等 ${all.length} 个文件` : meta.name }));
          }
        } else {
          clipboardBatchPaths = [];
          await window.remoteApi.writeClipboardFiles([tempPath]);
          channel.send(JSON.stringify({ type: meta.clipboardPreload ? 'clipboard-file-ready' : 'paste-ready', name: meta.name }));
        }
      } catch (err) {
        console.error('[clipboard-paste] host finalize error:', err);
      }
    } else {
      const savedPath = await window.remoteApi.saveReceivedFile(meta.name, merged, meta.relativePath, meta.targetDir);
      channel.send(JSON.stringify({ type: 'file-saved', path: savedPath, name: meta.name }));
      if (dlTask) {
        dlTask.percent = 100;
        dlTask.done = true;
        dlTask.speedBps = 0;
        dlTask.detail = meta.targetDir ? '已保存至目标目录' : '已保存至下载';
        renderTransferQueue();
      }
      if (meta.targetDir && localCurrentPath) {
        void loadLocalDirectory(localCurrentPath);
      }
    }
  };

  const updateDlProgress = (addedBytes: number) => {
    received += addedBytes;
    if (dlTask && incomingMeta && incomingMeta.size > 0) {
      const nextPct = Math.min(99, Math.round((received / incomingMeta.size) * 100));
      const now = performance.now();
      if (now - lastDlRender >= 200) {
        const dt = (now - lastDlSpeedMs) / 1000;
        if (dt >= 0.2) {
          dlTask.speedBps = (received - lastDlSpeedBytes) / dt;
          lastDlSpeedMs = now;
          lastDlSpeedBytes = received;
        }
        dlTask.percent = nextPct;
        lastDlRender = now;
        renderTransferQueue();
      } else {
        dlTask.percent = nextPct;
      }
    }
  };

  const applyMultiFrame = (frame: Uint8Array) => {
    if (!incomingMeta || !multiBuffer || frame.byteLength <= 8) return;
    const view = new DataView(frame.buffer, frame.byteOffset, 8);
    const offset = view.getFloat64(0, true);
    const payload = frame.subarray(8);
    if (offset >= 0 && offset + payload.byteLength <= multiBuffer.byteLength) {
      multiBuffer.set(payload, offset);
    }
    updateDlProgress(payload.byteLength);
  };

  onMultiDataChunk = (frame: Uint8Array) => {
    if (!incomingMeta || !multiBuffer) {
      // Buffer frames arriving slightly ahead of file-start across separate SCTP streams
      if (pendingMultiFrames.length < 256) pendingMultiFrames.push(frame);
      return;
    }
    if (frame.byteLength <= 8) return;
    applyMultiFrame(frame);
    if (endRequested && received >= incomingMeta.size) {
      void finalizeIncomingFile();
    }
  };

  const onChannelOpen = () => {
    requestRemoteDir();
  };
  if (channel.readyState === 'open') {
    onChannelOpen();
  } else {
    channel.onopen = onChannelOpen;
  }

  channel.onmessage = async (ev) => {
    if (typeof ev.data === 'string') {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'dir-list-req') {
        const res = await window.remoteApi.listLocalDir(msg.path);
        channel.send(JSON.stringify({ type: 'dir-list-res', ...res }));
      } else if (msg.type === 'file-pull-req') {
        const pullTargetDir = typeof msg.targetDir === 'string' ? msg.targetDir : undefined;
        if (msg.isDirectory) {
          const files = await window.remoteApi.listDirRecursive(msg.path);
          for (const f of files) {
            const fileData = await window.remoteApi.readLocalFile(f.fullPath);
            await streamBytesOverChannel(channel, fileData.name, fileData.bytes, undefined, f.relativePath, pullTargetDir);
          }
        } else {
          const fileData = await window.remoteApi.readLocalFile(msg.path);
          await streamBytesOverChannel(channel, fileData.name, fileData.bytes, undefined, undefined, pullTargetDir);
        }
      } else if (msg.type === 'file-delete-req') {
        const res = await window.remoteApi.deleteLocalPaths(Array.isArray(msg.paths) ? msg.paths : []);
        channel.send(JSON.stringify({ type: 'file-delete-res', deleted: res.deleted }));
      } else if (msg.type === 'file-delete-res') {
        showToast(`已删除 ${msg.deleted || 0} 个远程项目`, 'success');
        requestRemoteDir(remoteCurrentPath || undefined);
      } else if (msg.type === 'dir-list-res') {
        remoteCurrentPath = msg.currentPath;
        remoteParentPath = msg.parentPath;
        remoteDrives = Array.isArray(msg.drives) ? msg.drives : undefined;
        remoteEntries = msg.entries;
        selectedRemoteEntry = null;
        selectedRemotePaths.clear();
        renderRemoteDirectory();
      } else if (msg.type === 'file-saved') {
        const box = $('fileTransferStatus');
        box.textContent = `发送完成！对方已保存至: ${msg.path}`;
        box.classList.remove('hidden');
        showToast(`对方已保存文件: ${msg.name}`, 'success');
      } else if (msg.type === 'file-start') {
        incomingMeta = {
          name: msg.name,
          size: msg.size,
          multi: Boolean(msg.multi),
          relativePath: typeof msg.relativePath === 'string' ? msg.relativePath : undefined,
          targetDir: typeof msg.targetDir === 'string' ? msg.targetDir : undefined,
          clipboardPaste: Boolean(msg.clipboardPaste),
          clipboardPreload: Boolean(msg.clipboardPreload),
          clipboardBatchIdx: typeof msg.clipboardBatchIdx === 'number' ? msg.clipboardBatchIdx : undefined,
          clipboardBatchCount: typeof msg.clipboardBatchCount === 'number' ? msg.clipboardBatchCount : undefined,
        };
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
        if (!incomingMeta.clipboardPaste && !incomingMeta.clipboardPreload) {
          lastDlSpeedMs = performance.now();
          lastDlSpeedBytes = 0;
          dlTask = { id: String(Date.now()), name: incomingMeta.relativePath || msg.name, direction: 'download', percent: 0, done: false, detail: '接收中', sizeBytes: msg.size, speedBps: 0 };
          queueTasks.unshift(dlTask);
          renderTransferQueue();
        }
      } else if (msg.type === 'file-cancel') {
        incomingMeta = null;
        multiBuffer = null;
        chunks = [];
        received = 0;
        endRequested = false;
        if (dlTask) {
          dlTask.done = true;
          dlTask.detail = '对方已取消';
          renderTransferQueue();
        }
      } else if (msg.type === 'file-end' && incomingMeta) {
        endRequested = true;
        if (!multiBuffer || received >= incomingMeta.size) {
          await finalizeIncomingFile();
        }
      }
      return;
    }
    const buf = new Uint8Array(ev.data as ArrayBuffer);
    chunks.push(buf);
    updateDlProgress(buf.byteLength);
  };
}

function fastYield(): Promise<void> {
  return new Promise<void>((resolve) => {
    const mc = new MessageChannel();
    mc.port1.onmessage = () => resolve();
    mc.port2.postMessage(null);
  });
}

async function streamBytesOverChannel(channel: RTCDataChannel, name: string, bytes: Uint8Array, task?: QueueTask, relativePath?: string, targetDir?: string): Promise<void> {
  const openLanes = fileDataChannels.filter((c) => c.readyState === 'open');
  const useMulti = openLanes.length >= 2 && bytes.byteLength >= 256 * 1024;
  channel.send(JSON.stringify({ type: 'file-start', name, size: bytes.byteLength, multi: useMulti, relativePath, targetDir }));
  if (task) {
    task.sizeBytes = bytes.byteLength;
    window.remoteApi.sendToSessionWindow({ type: 'throttle-video', active: true });
  }
  try {
    if (useMulti) {
      const chunkSize = 56 * 1024;
      const laneHighWater = 1024 * 1024;
      let nextOffset = 0;
      let completedBytes = 0;
      let lastRender = 0;
      let lastSpeedMs = performance.now();
      let lastSpeedBytes = 0;
      let aborted = false;

      const runLane = async (lane: RTCDataChannel) => {
        lane.bufferedAmountLowThreshold = 512 * 1024;
        let lastYield = performance.now();
        let failCount = 0;
        while (!aborted) {
          if (task?.cancelled) { aborted = true; return; }
          while (task?.paused && !task?.cancelled) {
            if (lane.readyState !== 'open') { aborted = true; return; }
            await new Promise((r) => setTimeout(r, 120));
            lastSpeedMs = performance.now();
            lastSpeedBytes = completedBytes;
          }
          if (task?.cancelled || aborted) { aborted = true; return; }
          if (lane.readyState !== 'open' || channel.readyState !== 'open') { aborted = true; return; }

          const myOffset = nextOffset;
          if (myOffset >= bytes.byteLength) return;
          const myEnd = Math.min(bytes.byteLength, myOffset + chunkSize);
          nextOffset = myEnd;

          const frameLen = 8 + (myEnd - myOffset);
          const frame = new Uint8Array(frameLen);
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
          const now = performance.now();
          if (task && (now - lastRender >= 200 || completedBytes >= bytes.byteLength)) {
            const dt = (now - lastSpeedMs) / 1000;
            if (dt >= 0.2) {
              task.speedBps = (completedBytes - lastSpeedBytes) / dt;
              lastSpeedMs = now;
              lastSpeedBytes = completedBytes;
            }
            lastRender = now;
            task.percent = Math.min(100, Math.round((completedBytes / bytes.byteLength) * 100));
            renderTransferQueue();
          }
          if (now - lastYield >= 80) {
            lastYield = now;
            await fastYield();
          }
        }
      };

      await Promise.all(openLanes.map((l) => runLane(l)));
      if (aborted || task?.cancelled) {
        if (task && !task.cancelled) {
          task.done = true;
          task.speedBps = 0;
          task.detail = channel.readyState !== 'open' ? '连接已断开' : '发送失败，通道阻塞';
          renderTransferQueue();
        }
        return;
      }
      if (channel.readyState === 'open') {
        channel.send(JSON.stringify({ type: 'file-end' }));
      }
      if (task) {
        task.percent = 100;
        task.done = true;
        task.speedBps = 0;
        task.detail = '已完成';
        renderTransferQueue();
      }
      return;
    }

    const chunkSize = 60 * 1024;
    const highWater = 4 * 1024 * 1024;
    channel.bufferedAmountLowThreshold = 2 * 1024 * 1024;
    let offset = 0;
    let lastRender = 0;
    let lastSpeedMs = performance.now();
    let lastSpeedBytes = 0;
    let lastYield = lastSpeedMs;
    let failCount = 0;
    while (offset < bytes.byteLength) {
      if (task?.cancelled) {
        return;
      }
      while (task?.paused && !task?.cancelled) {
        if (channel.readyState !== 'open') return;
        await new Promise((r) => setTimeout(r, 120));
        lastSpeedMs = performance.now();
        lastSpeedBytes = offset;
      }
      if (task?.cancelled) return;
      if (channel.readyState !== 'open') {
        if (task) {
          task.detail = '连接已断开';
          task.speedBps = 0;
          renderTransferQueue();
        }
        return;
      }
      if (channel.bufferedAmount > highWater) {
        await new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            channel.removeEventListener('bufferedamountlow', finish);
            clearTimeout(timer);
            resolve();
          };
          const timer = window.setTimeout(finish, 25);
          channel.addEventListener('bufferedamountlow', finish, { once: true });
        });
        continue;
      }
      const end = Math.min(bytes.byteLength, offset + chunkSize);
      try {
        channel.send(bytes.subarray(offset, end) as unknown as ArrayBuffer);
        failCount = 0;
      } catch {
        failCount += 1;
        if (failCount >= 50) {
          if (task) {
            task.done = true;
            task.speedBps = 0;
            task.detail = '发送失败，通道阻塞';
            renderTransferQueue();
          }
          return;
        }
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      offset = end;
      const now = performance.now();
      if (task && (now - lastRender >= 200 || offset >= bytes.byteLength)) {
        const dt = (now - lastSpeedMs) / 1000;
        if (dt >= 0.2) {
          task.speedBps = (offset - lastSpeedBytes) / dt;
          lastSpeedMs = now;
          lastSpeedBytes = offset;
        }
        lastRender = now;
        task.percent = Math.min(100, Math.round((offset / bytes.byteLength) * 100));
        renderTransferQueue();
      }
      if (now - lastYield >= 100) {
        lastYield = now;
        await fastYield();
      }
    }
    if (channel.readyState === 'open') {
      channel.send(JSON.stringify({ type: 'file-end' }));
    }
    if (task) {
      task.percent = 100;
      task.done = true;
      task.speedBps = 0;
      task.detail = '已完成';
      renderTransferQueue();
    }
  } finally {
    if (task) {
      window.remoteApi.sendToSessionWindow({ type: 'throttle-video', active: false });
    }
  }
}

async function sendLocalFileEntry(entry: DirEntry, refreshAfter = true): Promise<void> {
  if (!fileChannel || fileChannel.readyState !== 'open') {
    showToast('请先建立远程连接后再传输文件', 'error');
    return;
  }
  const targetDir = remoteCurrentPath || undefined;
  if (entry.isDirectory) {
    const items = await window.remoteApi.listDirRecursive(entry.fullPath);
    if (items.length === 0) {
      showToast(`文件夹为空: ${entry.name}`, 'info');
      return;
    }
    for (const item of items) {
      if (!fileChannel || fileChannel.readyState !== 'open') break;
      const data = await window.remoteApi.readLocalFile(item.fullPath);
      const task: QueueTask = { id: `${Date.now()}-${Math.random()}`, name: item.relativePath, direction: 'upload', percent: 0, done: false, detail: '上传中' };
      queueTasks.unshift(task);
      renderTransferQueue();
      await streamBytesOverChannel(fileChannel, data.name, data.bytes, task, item.relativePath, targetDir);
    }
  } else {
    const data = await window.remoteApi.readLocalFile(entry.fullPath);
    const task: QueueTask = { id: `${Date.now()}-${Math.random()}`, name: data.name, direction: 'upload', percent: 0, done: false, detail: '上传中' };
    queueTasks.unshift(task);
    renderTransferQueue();
    await streamBytesOverChannel(fileChannel, data.name, data.bytes, task, undefined, targetDir);
  }
  if (refreshAfter) requestRemoteDir(remoteCurrentPath || undefined);
}

async function sendLocalSelectedEntries(): Promise<void> {
  if (!fileChannel || fileChannel.readyState !== 'open') {
    showToast('请先建立远程连接后再传输文件', 'error');
    return;
  }
  const selected = localEntries.filter((e) => selectedLocalPaths.has(e.fullPath));
  if (selected.length === 0) {
    showToast('请先在左侧本机目录中选择文件或文件夹', 'error');
    return;
  }
  for (const entry of selected) {
    await sendLocalFileEntry(entry, false);
  }
  requestRemoteDir(remoteCurrentPath || undefined);
}

// ==================== 远程视频键鼠注入 ====================
function sendControl(ev: RemoteInputEvent): void {
  if (!$<HTMLInputElement>('tbEnableControl').checked) return;
  if (controlChannel && controlChannel.readyState === 'open') {
    controlChannel.send(JSON.stringify(ev));
  }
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

function bindVideoInputEvents(): void {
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
    if (Math.abs(c.xNorm - lastNormX) < 0.0005 && Math.abs(c.yNorm - lastNormY) < 0.0005) return;
    lastMove = now;
    lastNormX = c.xNorm;
    lastNormY = c.yNorm;
    const payload = JSON.stringify({ type: 'mouse-move', ...c });
    if (mouseChannel && mouseChannel.readyState === 'open') {
      mouseChannel.send(payload);
    } else if (controlChannel && controlChannel.readyState === 'open') {
      controlChannel.send(payload);
    }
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
  video.addEventListener('keydown', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    sendControl({ type: 'key-down', code: e.code, key: e.key });
  });
  video.addEventListener('keyup', (e) => {
    if (!$<HTMLInputElement>('tbEnableControl').checked) return;
    e.preventDefault();
    sendControl({ type: 'key-up', code: e.code, key: e.key });
  });
}

// ==================== 初始化 ====================
async function init(): Promise<void> {
  const info = await window.remoteApi.getPlatformInfo();
  platform = info.platform;
  document.body.classList.toggle('platform-darwin', platform === 'darwin');
  if (info.deviceModel) localDeviceModel = info.deviceModel;
  if (info.appVersion) localAppVersion = info.appVersion;
  if (info.osVersion) localOsVersion = info.osVersion;
  settings = await window.remoteApi.getSettings();
  applyTheme(settings.themeColor || 'blue', settings.themeMode || 'light');
  displays = await window.remoteApi.getDisplays();

  const modelBadge = document.getElementById('settingsDeviceModelBadge');
  if (modelBadge) {
    modelBadge.textContent = localDeviceModel || (platform === 'darwin' ? 'macOS 设备' : 'Windows 设备');
  }

  $('settingsDeviceIdDisplay').textContent = formatId(settings.deviceId);
  $('heroDeviceId').textContent = formatId(settings.deviceId);
  $('inputDeviceName').setAttribute('value', settings.deviceName);
  $<HTMLInputElement>('inputDeviceName').value = settings.deviceName;
  $<HTMLInputElement>('toggleAllowControl').checked = settings.allowRemoteControl;
  $<HTMLInputElement>('toggleAllowInput').checked = settings.allowRemoteInput;
  $<HTMLInputElement>('toggleEnableAudio').checked = settings.enableAudio ?? true;
  $<HTMLInputElement>('toggleRequireConfirm').checked = settings.requireConfirm ?? false;
  $<HTMLInputElement>('toggleAllowClipboard').checked = settings.allowClipboard ?? true;
  $<HTMLInputElement>('toggleAutoLock').checked = settings.autoLockOnDisconnect ?? false;
  $<HTMLInputElement>('togglePrivacyScreen').checked = settings.enablePrivacyScreen ?? false;
  $<HTMLSelectElement>('privacyStyleSelect').value = settings.privacyScreenStyle || 'dark-shield';
  $<HTMLInputElement>('inputPrivacyText').value = settings.privacyScreenText || '';
  const syncPrivacyUi = () => {
    const st = $<HTMLSelectElement>('privacyStyleSelect').value;
    $('privacyTextRow').classList.toggle('hidden', st !== 'custom-text');
    $('btnPickPrivacyImage').classList.toggle('hidden', st !== 'custom-image');
    const imgHint = $('privacyImageHint');
    imgHint.classList.toggle('hidden', st !== 'custom-image');
    if (st === 'custom-image') {
      imgHint.textContent = settings.privacyScreenImage ? '已配置自定义隐私屏图片' : '尚未选择图片（支持 PNG / JPG / WEBP，8MB 以内）';
    }
  };
  syncPrivacyUi();
  $<HTMLSelectElement>('hostQualitySelect').value =
    settings.defaultQuality || 'native-ultra';

  $<HTMLSelectElement>('hostDisplaySelect').innerHTML = displays
    .map((d) => `<option value="${d.id}">${d.name} (${d.physicalWidth}×${d.physicalHeight})</option>`)
    .join('');

  // 登录 / 注册 / 重置密码逻辑 (真实后端接口)
  let authMode: 'login' | 'register' | 'reset' = 'login';
  let authMethod: 'email' | 'phone' | 'wechat' = 'email';
  let wxPollTimer: number | null = null;
  let wxStateId: string | null = null;
  let smtpEnabled = false;

  const stopWxPolling = () => {
    if (wxPollTimer !== null) {
      clearInterval(wxPollTimer);
      wxPollTimer = null;
    }
  };

  const showAuthNotice = (msg?: string) => {
    const banner = $('authNoticeBanner');
    if (!msg) {
      banner.classList.add('hidden');
      return;
    }
    banner.textContent = msg;
    banner.classList.remove('hidden');
  };

  const refreshProviderCapabilities = async () => {
    try {
      const res = await (await fetch(`${getAuthBaseUrl()}/api/auth/capabilities`)).json() as {
        ok: boolean;
        status?: { smtp: boolean; wechat: boolean; sms: boolean };
      };
      smtpEnabled = Boolean(res.status?.smtp);
    } catch {
      smtpEnabled = false;
    }
  };
  refreshProviderCapabilities();

  const startWxQrSession = async () => {
    stopWxPolling();
    $('wxQrFrame').classList.add('hidden');
    $('btnRefreshWxQr').classList.add('hidden');
    $('wxScanStatus').textContent = '正在获取微信登录二维码...';
    try {
      const data = await apiPost<{ state: string; qrSvg: string; unconfigured?: boolean }>('/api/auth/wx-qr/create', {});
      if (!data.ok) {
        $('wxScanStatus').textContent = data.error || '服务端未开启微信扫码登录';
        return;
      }
      wxStateId = data.state;
      $('wxQrFrame').innerHTML = data.qrSvg;
      $('wxQrFrame').classList.remove('hidden');
      $('btnRefreshWxQr').classList.remove('hidden');
      $('wxScanStatus').innerHTML = '请使用 <b>微信</b> 扫一扫确认登录';

      wxPollTimer = window.setInterval(async () => {
        if (!wxStateId) return;
        try {
          const stRes = await fetch(`${getAuthBaseUrl()}/api/auth/wx-qr/status?id=${wxStateId}`);
          const st = (await stRes.json()) as {
            ok: boolean;
            status: string;
            displayName?: string;
            identifier?: string;
            token?: string;
            error?: string;
          };
          if (st.status === 'confirmed') {
            stopWxPolling();
            $('wxScanStatus').innerHTML = '<span style="color:#16a34a;font-weight:600">微信授权成功，正在登录...</span>';
            setTimeout(
              () => applyUserSession(st.displayName || '微信用户', st.identifier || '微信账号', 'wechat', undefined, st.token),
              300
            );
          } else if (st.status === 'expired') {
            stopWxPolling();
            $('wxScanStatus').textContent = '二维码已过期，请点击刷新';
          } else if (st.status === 'error') {
            stopWxPolling();
            $('wxScanStatus').textContent = st.error || '微信授权失败';
          }
        } catch {
          // ignore transient poll error
        }
      }, 1500);
    } catch {
      $('wxScanStatus').textContent = '无法连接认证服务器，请检查服务器设置';
    }
  };

  const syncAuthUI = async () => {
    $('loginErrorMsg').textContent = '';
    showAuthNotice(undefined);
    await refreshProviderCapabilities();

    if (authMode === 'reset') {
      $('loginCardTitle').textContent = '重置密码';
      $('loginCardSub').textContent = '通过已验证的邮箱或手机号重设登录密码';
      $('authPanelEmail').classList.add('hidden');
      $('authPanelPhone').classList.add('hidden');
      $('authPanelWechat').classList.add('hidden');
      $('authPanelReset').classList.remove('hidden');
      $('loginRememberRow').classList.add('hidden');
      $('btnLoginSubmit').classList.add('hidden');
      stopWxPolling();
      return;
    }

    $('authPanelReset').classList.add('hidden');
    $('loginCardTitle').textContent = authMode === 'login' ? '欢迎回来' : '创建 XFreeDesk 账号';
    $('loginCardSub').textContent =
      authMode === 'login'
        ? '选择邮箱、手机号或微信扫码登录 XFreeDesk'
        : '支持邮箱、手机号或微信扫码快速注册';

    $('authPanelEmail').classList.toggle('hidden', authMethod !== 'email');
    $('authPanelPhone').classList.toggle('hidden', authMethod !== 'phone');
    $('authPanelWechat').classList.toggle('hidden', authMethod !== 'wechat');

    $('emailRegCodeRow').classList.toggle('hidden', !(authMode === 'register' && authMethod === 'email'));
    $('phoneRegPwdRow').classList.toggle('hidden', !(authMode === 'register' && authMethod === 'phone'));
    $('emailPwdLabel').textContent = authMode === 'register' ? '设置密码' : '密码';

    $('loginRememberRow').classList.toggle('hidden', authMethod === 'wechat');
    $('btnLoginSubmit').classList.toggle('hidden', authMethod === 'wechat');
    $('btnLoginSubmit').textContent = authMode === 'login' ? '安全登录' : '立即注册并登录';
    $('linkRegisterToggle').textContent = authMode === 'login' ? '注册账号' : '返回登录';

    if (authMethod === 'wechat') {
      startWxQrSession();
    } else {
      stopWxPolling();
    }
  };

  const applyUserSession = (
    displayName: string,
    identifier: string,
    method: 'email' | 'phone' | 'wechat',
    userId?: string,
    authToken?: string,
    savedPassword?: string
  ) => {
    stopWxPolling();
    const remember = $<HTMLInputElement>('rememberDevice').checked;
    const finalUserId = userId || (authToken ? authToken.split('.')[0] : settings.userAccount.userId);
    const finalToken = authToken || settings.userAccount.authToken;
    settings.userAccount = {
      loggedIn: true,
      userId: finalUserId,
      authToken: finalToken,
      displayName,
      identifier,
      authMethod: method,
      remember,
    };

    const prevRec = (settings.recentAccounts || []).find((a) => a.identifier === identifier);
    const finalSavedPwd = remember ? (savedPassword ?? prevRec?.savedPassword) : undefined;
    const existingRecent = (settings.recentAccounts || []).filter((a) => a.identifier !== identifier);
    const nextRecent = [
      { userId: finalUserId, authToken: finalToken, displayName, identifier, authMethod: method, savedPassword: finalSavedPwd },
      ...existingRecent,
    ].slice(0, 5);
    settings.recentAccounts = nextRecent;
    window.remoteApi.updateSettings({ userAccount: settings.userAccount, recentAccounts: nextRecent });

    $('settingsUserIdentifier').textContent = identifier;
    $('userDisplayName').textContent = identifier;
    $('settingsUserName').textContent = displayName;
    $('profileAuthMethod').textContent =
      method === 'email' ? '邮箱账号' : method === 'phone' ? '手机号 (+86)' : '微信扫码';
    const initials = displayName.slice(0, 2).toUpperCase();
    $('userAvatarInitials').innerHTML = '<i data-lucide="user" class="ico-xs"></i>';
    $('settingsAvatar').textContent = initials;

    $('loginScreen').classList.add('hidden');
    $('mainApp').classList.remove('hidden');
    renderDeviceCards();
    refreshIcons();
    connectSignaling();
    void bindCurrentDeviceToAccount(true).then(() => syncAccountBoundDevices());
  };

  const prefillSavedLogin = () => {
    const emailAcc =
      (settings.recentAccounts || []).find((a) => a.authMethod === 'email' && a.identifier) ||
      (settings.userAccount?.authMethod === 'email' ? settings.userAccount : undefined);
    if (emailAcc?.identifier && !emailAcc.identifier.includes('@freedesk.cn')) {
      $<HTMLInputElement>('loginEmail').value = emailAcc.identifier;
      const savedPwd = (emailAcc as { savedPassword?: string }).savedPassword;
      if (savedPwd) $<HTMLInputElement>('loginEmailPwd').value = savedPwd;
    }
  };
  prefillSavedLogin();

  if (settings.userAccount?.loggedIn && settings.userAccount.remember) {
    applyUserSession(
      settings.userAccount.displayName,
      settings.userAccount.identifier,
      settings.userAccount.authMethod,
      settings.userAccount.userId,
      settings.userAccount.authToken
    );
  }

  $('linkRegisterToggle').onclick = () => {
    authMode = authMode === 'login' ? 'register' : 'login';
    syncAuthUI();
  };

  for (const btn of Array.from(document.querySelectorAll('.am-btn'))) {
    (btn as HTMLButtonElement).onclick = () => {
      for (const b of Array.from(document.querySelectorAll('.am-btn'))) b.classList.remove('active');
      btn.classList.add('active');
      authMethod = (btn.getAttribute('data-method') as typeof authMethod) || 'email';
      if (authMode === 'reset') authMode = 'login';
      syncAuthUI();
    };
  }

  $('btnEyeEmail').onclick = () => {
    const inp = $<HTMLInputElement>('loginEmailPwd');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  };

  const startCountdown = (btn: HTMLButtonElement, defaultText: string) => {
    let sec = 60;
    btn.disabled = true;
    btn.textContent = `${sec}s 后重发`;
    const t = window.setInterval(() => {
      sec -= 1;
      if (sec <= 0) {
        clearInterval(t);
        btn.disabled = false;
        btn.textContent = defaultText;
      } else {
        btn.textContent = `${sec}s 后重发`;
      }
    }, 1000);
  };

  const requestVerifyCode = async (method: 'email' | 'phone', target: string, btn: HTMLButtonElement, defaultText: string) => {
    try {
      const res = await apiPost('/api/auth/send-code', { method, target });
      if (!res.ok) {
        $('loginErrorMsg').textContent = res.error || '发送验证码失败';
        return;
      }
      $('loginErrorMsg').textContent = '';
      showAuthNotice(method === 'email' ? `验证码已发送至 ${target}，请查收邮件` : `短信验证码已发送至 ${target}`);
      startCountdown(btn, defaultText);
    } catch {
      $('loginErrorMsg').textContent = '无法连接认证服务器，请检查服务器设置';
    }
  };

  $('btnSendEmailCode').onclick = () => {
    const email = $<HTMLInputElement>('loginEmail').value.trim();
    if (!email.includes('@')) {
      $('loginErrorMsg').textContent = '请输入有效的邮箱地址';
      return;
    }
    requestVerifyCode('email', email, $<HTMLButtonElement>('btnSendEmailCode'), '发送验证码');
  };

  $('btnSendSmsCode').onclick = () => {
    const phone = $<HTMLInputElement>('loginPhone').value.trim();
    if (!/^1\d{10}$/.test(phone)) {
      $('loginErrorMsg').textContent = '请输入正确的 11 位中国大陆手机号';
      return;
    }
    requestVerifyCode('phone', phone, $<HTMLButtonElement>('btnSendSmsCode'), '获取验证码');
  };

  $('btnSendResetCode').onclick = () => {
    const target = $<HTMLInputElement>('resetIdentifier').value.trim();
    if (!target) {
      $('loginErrorMsg').textContent = '请输入已注册的邮箱或手机号';
      return;
    }
    requestVerifyCode(target.includes('@') ? 'email' : 'phone', target, $<HTMLButtonElement>('btnSendResetCode'), '获取验证码');
  };

  $('linkForgot').onclick = () => {
    authMode = 'reset';
    syncAuthUI();
  };
  $('btnCancelReset').onclick = () => {
    authMode = 'login';
    syncAuthUI();
  };
  $('btnSubmitReset').onclick = async () => {
    const identifier = $<HTMLInputElement>('resetIdentifier').value.trim();
    const code = $<HTMLInputElement>('resetCode').value.trim();
    const newPassword = $<HTMLInputElement>('resetNewPwd').value;
    try {
      const res = await apiPost('/api/auth/reset-password', { identifier, code, newPassword });
      if (!res.ok) {
        $('loginErrorMsg').textContent = res.error || '重置失败';
        return;
      }
      authMode = 'login';
      syncAuthUI();
      $('loginErrorMsg').textContent = '';
      showInfoModal('密码已重置', '新密码已生效，请使用新密码登录。');
    } catch {
      $('loginErrorMsg').textContent = '无法连接认证服务器';
    }
  };

  $('btnRefreshWxQr').onclick = startWxQrSession;

  $('btnLoginSubmit').onclick = async () => {
    $('loginErrorMsg').textContent = '';
    const submitBtn = $<HTMLButtonElement>('btnLoginSubmit');
    submitBtn.disabled = true;

    try {
      if (authMethod === 'email') {
        const email = $<HTMLInputElement>('loginEmail').value.trim();
        const password = $<HTMLInputElement>('loginEmailPwd').value;
        if (!email.includes('@')) {
          $('loginErrorMsg').textContent = '请输入有效的邮箱地址';
          return;
        }
        if (authMode === 'register') {
          const code = $<HTMLInputElement>('emailVerifyCode').value.trim();
          if (code.length < 4) {
            $('loginErrorMsg').textContent = '请先获取并输入邮箱验证码';
            return;
          }
          const res = await apiPost<{ token?: string; user: { id?: string; displayName: string; identifier: string } }>('/api/auth/register', {
            method: 'email',
            identifier: email,
            password,
            code,
          });
          if (!res.ok) {
            $('loginErrorMsg').textContent = res.error || '注册失败';
            return;
          }
          applyUserSession(res.user.displayName, res.user.identifier, 'email', res.user.id, res.token, password);
        } else {
          const res = await apiPost<{ token?: string; user: { id?: string; displayName: string; identifier: string } }>('/api/auth/login', {
            method: 'email',
            identifier: email,
            password,
          });
          if (!res.ok) {
            $('loginErrorMsg').textContent = res.error || '登录失败';
            return;
          }
          applyUserSession(res.user.displayName, res.user.identifier, 'email', res.user.id, res.token, password);
        }
      } else if (authMethod === 'phone') {
        const phone = $<HTMLInputElement>('loginPhone').value.trim();
        const code = $<HTMLInputElement>('phoneSmsCode').value.trim();
        if (!/^1\d{10}$/.test(phone)) {
          $('loginErrorMsg').textContent = '请输入正确的 11 位手机号';
          return;
        }
        if (authMode === 'register') {
          const password = $<HTMLInputElement>('phoneRegPwd').value;
          const res = await apiPost<{ token?: string; user: { id?: string; displayName: string; identifier: string } }>('/api/auth/register', {
            method: 'phone',
            identifier: phone,
            password,
            code,
          });
          if (!res.ok) {
            $('loginErrorMsg').textContent = res.error || '注册失败';
            return;
          }
          applyUserSession(res.user.displayName, `+86 ${res.user.identifier}`, 'phone', res.user.id, res.token);
        } else {
          const res = await apiPost<{ token?: string; user: { id?: string; displayName: string; identifier: string } }>('/api/auth/login', {
            method: 'phone',
            identifier: phone,
            code,
          });
          if (!res.ok) {
            $('loginErrorMsg').textContent = res.error || '登录失败';
            return;
          }
          applyUserSession(res.user.displayName, `+86 ${res.user.identifier}`, 'phone', res.user.id, res.token);
        }
      }
    } catch {
      $('loginErrorMsg').textContent = '无法连接认证服务器，请点击右上角「服务器设置」确认地址';
    } finally {
      submitBtn.disabled = false;
    }
  };

  // 登录页顶部弹窗与工作台通用弹窗
  const DOC_CONTENT: Record<'terms' | 'privacy' | 'e2ee' | 'help', { title: string; subtitle: string; icon: string; pair: ['terms' | 'privacy', string, 'terms' | 'privacy', string] | ['e2ee' | 'help', string, 'e2ee' | 'help', string]; html: string }> = {
    terms: {
      title: 'XFreeDesk 服务条款',
      subtitle: '生效日期：2026 年 12 月 23 日 · 跨平台远程桌面协议规范',
      icon: 'scroll-text',
      pair: ['terms', '服务条款', 'privacy', '隐私政策'],
      html: `
        <div class="doc-reader-callout"><strong>核心摘要：</strong>XFreeDesk 仅用于已获得明确授权的远程协助、个人跨设备办公与 IT 运维管理。任何未经设备所有者许可的接入均被严格禁止。</div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">01</span>服务内容与授权范围</h4><p>XFreeDesk 为您提供跨平台超清画质远程桌面控制、双向文件传输、剪贴板同步及音频转发服务。您在发起每一次远程连接前，须确保已获得目标设备所有者的明确知情与授权。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">02</span>账号安全与设备绑定</h4><p>您应妥善保管注册账号、设备代码及临时/自定义访问密码。开启「同账号绑定免密直连」后，仅您本人名下且通过身份校验的设备可免密接入，您可随时在设置中解绑或关闭允许远控。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">03</span>合规使用与禁止行为</h4><p>严禁利用本软件从事未经授权的渗透控制、恶意文件传播、干扰第三方系统运行或任何违反所在地区法律法规的行为。一经发现，我们有权立即中止相关账号与设备的信令服务。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">04</span>服务变更与免责说明</h4><p>我们将持续通过在线更新优化传输性能与安全性。因不可抗力、基础网络运营商故障或用户自身设备权限未正确开启导致的连接中断，XFreeDesk 将协助排查但不承担间接损失赔偿责任。</p></div>
      `,
    },
    privacy: {
      title: 'XFreeDesk 隐私政策',
      subtitle: '生效日期：2026 年 12 月 23 日 · 跨平台远程桌面协议规范',
      icon: 'shield-check',
      pair: ['terms', '服务条款', 'privacy', '隐私政策'],
      html: `
        <div class="doc-reader-callout"><strong>隐私承诺：</strong>所有远程桌面音视频流与文件传输均通过 DTLS / AES-256 端到端加密直传，XFreeDesk 服务端不录制、不存储、不解析您的屏幕画面、键鼠输入或文件内容。</div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">01</span>我们收集的必要信息</h4><p>为完成账号认证、设备在线状态同步与安全审计，我们仅收集您主动提供的邮箱/手机号、设备识别码、设备名称/硬件型号以及必要的登录 IP 与时间记录。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">02</span>端到端加密与本地存储</h4><p>您的连接密码、会话记录、收藏设备及记住密码配置均优先加密保存在本地客户端；P2P 通道建立后，媒体流与文件分片直接在通信双方之间传输，不经过服务端留存。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">03</span>被控端知情与权限控制</h4><p>当本机被远程控制时，系统会在桌面右上角常驻悬浮提示并支持一键断开；您也可开启「被控时需本机弹窗确认」及「断开自动锁屏」，充分保障办公隐私。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">04</span>您的权利与账号管理</h4><p>您可随时在客户端「设置与安全」中修改或清除自定义密码、关闭远程控制权限、退出或切换账号，或联系管理员注销账号并清理关联设备绑定记录。</p></div>
      `,
    },
    e2ee: {
      title: '端到端加密安全架构',
      subtitle: 'DTLS / SRTP + AES-256 · 零画面与文件留存',
      icon: 'shield-check',
      pair: ['e2ee', '端到端加密', 'help', '帮助中心'],
      html: `
        <div class="doc-reader-callout"><strong>零内容留存：</strong>XFreeDesk 所有远程桌面画面、键鼠指令与传输文件均基于 WebRTC DTLS / SRTP 与 AES-256 通道点对点加密传输，信令服务器与中继节点均无法解密会话内容。</div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">01</span>点对点会话密钥协商</h4><p>每次建立远程连接时，主控端与被控端直接完成 DTLS 握手与临时会话密钥协商，媒体流与控制指令全程密文传输，有效防范中间人窃听或篡改。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">02</span>双重鉴权与被控确认</h4><p>支持临时随机密码、固定安全密码与同账号绑定免密直连（基于签名 Token 校验）；开启「被控时需本机弹窗确认」后，未经本机同意的任何请求都会被直接拦截。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">03</span>全链路可控与隐私守护</h4><p>被控期间桌面右上角将常驻悬浮提醒并支持一键断开；会话结束后支持自动锁定本机屏幕，且历史会话与密码配置均优先保存在本地。</p></div>
      `,
    },
    help: {
      title: 'XFreeDesk 使用指南与帮助中心',
      subtitle: '快速上手 · 画质调节 · 文件传输 · 权限说明',
      icon: 'help-circle',
      pair: ['e2ee', '端到端加密', 'help', '帮助中心'],
      html: `
        <div class="doc-reader-callout"><strong>快速上手：</strong>3 步即可完成跨设备超清远程控制——登录账号、获取 9 位设备代码（或同账号绑定）、发起连接。</div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">01</span>注册登录与多账号切换</h4><p>点击「注册账号」输入邮箱并完成验证码校验即可登录；支持勾选「记住密码」，后续可在工作台右上角头像下拉菜单一键切换账号。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">02</span>发起连接与同账号免密</h4><p>在「设备列表」输入对方 9 位设备代码与密码即可连接；两台设备登录同一账号并点击「绑定账号」后，无需再手动输入密码即可一键直连。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">03</span>超清画质与文件传输</h4><p>控制窗口顶部工具栏支持随时切换「超清画质 (60fps / 150Mbps)」「1:1」像素模式与多显示器；点击「文件」或使用 Ctrl+V 即可高速发送文件至对方下载目录。</p></div>
        <div class="doc-reader-section"><h4><span class="doc-sec-num">04</span>macOS 被控权限设置</h4><p>当 macOS 作为被控端时，请在「系统设置 → 隐私与安全性」中为 XFreeDesk 勾选「屏幕录制」与「辅助功能」权限，即可正常显示桌面与响应键鼠操作。</p></div>
      `,
    },
  };
  let activeDocTab: 'terms' | 'privacy' | 'e2ee' | 'help' = 'terms';
  const openDocReader = (tab: 'terms' | 'privacy' | 'e2ee' | 'help') => {
    activeDocTab = tab;
    const item = DOC_CONTENT[tab];
    const [leftKey, leftLabel, rightKey, rightLabel] = item.pair;
    $('docReaderHeading').textContent = item.title;
    const subEl = document.querySelector('.doc-reader-title > div > span');
    if (subEl) subEl.textContent = item.subtitle;
    $('docReaderBody').innerHTML = item.html;
    $('docReaderBody').scrollTop = 0;
    const iconBox = $('docReaderIconBox');
    iconBox.innerHTML = `<i data-lucide="${item.icon}" class="ico-md"></i>`;
    $('docTabTerms').textContent = leftLabel;
    $('docTabPrivacy').textContent = rightLabel;
    $('docTabTerms').setAttribute('data-doc-key', leftKey);
    $('docTabPrivacy').setAttribute('data-doc-key', rightKey);
    $('docTabTerms').classList.toggle('active', tab === leftKey);
    $('docTabPrivacy').classList.toggle('active', tab === rightKey);
    $('docReaderModal').classList.remove('hidden');
    refreshIcons();
  };
  $('btnLoginE2ee').onclick = () => openDocReader('e2ee');
  $('btnLoginHelp').onclick = () => openDocReader('help');
  $('btnTermsLink').onclick = () => openDocReader('terms');
  $('btnPrivacyLink').onclick = () => openDocReader('privacy');
  $('docTabTerms').onclick = () => openDocReader(($('docTabTerms').getAttribute('data-doc-key') as any) || 'terms');
  $('docTabPrivacy').onclick = () => openDocReader(($('docTabPrivacy').getAttribute('data-doc-key') as any) || 'privacy');
  $('btnCloseDocReader').onclick = () => $('docReaderModal').classList.add('hidden');
  $('btnAckDocReader').onclick = () => $('docReaderModal').classList.add('hidden');
  $('btnCloseInfoModal').onclick = () => {
    $('infoModal').classList.add('hidden');
  };
  $('btnTopNotif').onclick = (ev) => {
    ev.stopPropagation();
    const menu = $('notifDropdownMenu');
    const userMenu = document.getElementById('userDropdownMenu');
    if (userMenu) userMenu.classList.add('hidden');
    const willOpen = menu.classList.contains('hidden');
    if (willOpen) {
      $('ndNetMeta').textContent = `${$('topNetStatus').textContent} · 设备码 ${formatId(settings.deviceId)}`;
      const curVer = $('appVersionBadge').textContent || 'XFreeDesk';
      $('ndVerBadge').textContent = curVer.replace(/^XFreeDesk\s*/i, '');
      const list = $('ndChangelogList');
      list.innerHTML = RECENT_CHANGELOGS.map(
        (c) => `
          <div class="nd-item">
            <div class="nd-item-top"><strong>${c.version}</strong><span>${c.date}</span></div>
            <p>${c.notes}</p>
          </div>
        `
      ).join('');
      const rect = $('btnTopNotif').getBoundingClientRect();
      menu.style.top = `${Math.round(rect.bottom + 6)}px`;
      menu.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right - 20))}px`;
      menu.classList.remove('hidden');
    } else {
      menu.classList.add('hidden');
    }
  };
  for (const dot of Array.from(document.querySelectorAll('.theme-dot'))) {
    if (dot.id === 'themeCustomDot') continue;
    (dot as HTMLButtonElement).onclick = () => {
      const color = (dot.getAttribute('data-theme-color') || 'blue') as ThemeColorId;
      applyTheme(color, settings.themeMode || 'light');
      settings.themeColor = color;
      window.remoteApi.updateSettings({ themeColor: color });
    };
  }
  const toggleClientNetPopover = (anchorBtn: HTMLElement) => {
    const pop = $('clientNetPopover');
    const willOpen = pop.classList.contains('hidden');
    if (willOpen) {
      const rect = anchorBtn.getBoundingClientRect();
      pop.style.top = `${Math.round(rect.bottom + 8)}px`;
      pop.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
      pop.classList.remove('hidden');
      $('topNetStatus').classList.toggle('active', anchorBtn.id === 'topNetStatus');
      $('coNetStatus').classList.toggle('active', anchorBtn.id === 'coNetStatus');
    } else {
      pop.classList.add('hidden');
      $('topNetStatus').classList.remove('active');
      $('coNetStatus').classList.remove('active');
    }
  };
  $('topNetStatus').onclick = (e) => {
    e.stopPropagation();
    toggleClientNetPopover($('topNetStatus'));
  };
  $('coNetStatus').onclick = (e) => {
    e.stopPropagation();
    toggleClientNetPopover($('coNetStatus'));
  };
  document.addEventListener('click', (e) => {
    const pop = document.getElementById('clientNetPopover');
    if (!pop || pop.classList.contains('hidden')) return;
    const t = e.target as Node;
    if (!pop.contains(t) && !$('topNetStatus').contains(t) && !$('coNetStatus').contains(t)) {
      pop.classList.add('hidden');
      $('topNetStatus').classList.remove('active');
      $('coNetStatus').classList.remove('active');
    }
  });
  const customPicker = document.getElementById('themeCustomPicker') as HTMLInputElement | null;
  if (customPicker) {
    customPicker.oninput = () => {
      const hex = customPicker.value as ThemeColorId;
      applyTheme(hex, settings.themeMode || 'light');
      settings.themeColor = hex;
    };
    customPicker.onchange = () => {
      const hex = customPicker.value as ThemeColorId;
      applyTheme(hex, settings.themeMode || 'light');
      settings.themeColor = hex;
      window.remoteApi.updateSettings({ themeColor: hex });
    };
  }
  $<HTMLSelectElement>('themeModeSelect').onchange = (e) => {
    const mode = ((e.target as HTMLSelectElement).value || 'light') as ThemeModeId;
    applyTheme(settings.themeColor || 'blue', mode);
    settings.themeMode = mode;
    window.remoteApi.updateSettings({ themeMode: mode });
  };
  $<HTMLSelectElement>('deviceSortSelect').onchange = renderDeviceCards;

  const signOutAction = () => {
    $('userDropdownMenu').classList.add('hidden');
    settings.userAccount.loggedIn = false;
    window.remoteApi.updateSettings({ userAccount: settings.userAccount });
    prefillSavedLogin();
    $('mainApp').classList.add('hidden');
    $('loginScreen').classList.remove('hidden');
  };

  const renderUserDropdown = () => {
    $('udCurrentEmail').textContent = settings.userAccount?.identifier || '未登录';
    $('udCurrentName').textContent = settings.userAccount?.displayName || '当前登录账号';
    const listWrap = $('udAccountsList');
    listWrap.innerHTML = '';
    const recents = settings.recentAccounts || [];
    for (const acc of recents) {
      const isCurrent = acc.identifier === settings.userAccount?.identifier;
      const item = document.createElement('button');
      item.className = `ud-acc-item ${isCurrent ? 'active' : ''}`;
      item.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${acc.identifier}</span>
        ${isCurrent ? '<i data-lucide="check" class="ico-xs"></i>' : ''}
      `;
      item.onclick = () => {
        $('userDropdownMenu').classList.add('hidden');
        if (isCurrent) return;
        if (acc.authToken && acc.userId) {
          applyUserSession(acc.displayName, acc.identifier, acc.authMethod, acc.userId, acc.authToken);
          showToast(`已切换账号：${acc.identifier}`, 'success');
        } else {
          $('mainApp').classList.add('hidden');
          $('loginScreen').classList.remove('hidden');
          if (acc.authMethod === 'email') {
            $<HTMLInputElement>('loginEmail').value = acc.identifier;
          }
        }
      };
      listWrap.appendChild(item);
    }
    refreshIcons();
  };

  $('userProfileBtn').onclick = (ev) => {
    ev.stopPropagation();
    const menu = $('userDropdownMenu');
    const willOpen = menu.classList.contains('hidden');
    if (willOpen) {
      renderUserDropdown();
      const rect = $('userProfileBtn').getBoundingClientRect();
      menu.style.top = `${Math.round(rect.bottom + 6)}px`;
      menu.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
      menu.classList.remove('hidden');
    } else {
      menu.classList.add('hidden');
    }
  };
  document.addEventListener('click', (ev) => {
    const menu = document.getElementById('userDropdownMenu');
    const pill = document.getElementById('userProfileBtn');
    if (menu && !menu.classList.contains('hidden')) {
      if (!menu.contains(ev.target as Node) && !pill?.contains(ev.target as Node)) {
        menu.classList.add('hidden');
      }
    }
    const notifMenu = document.getElementById('notifDropdownMenu');
    const notifBtn = document.getElementById('btnTopNotif');
    if (notifMenu && !notifMenu.classList.contains('hidden')) {
      if (!notifMenu.contains(ev.target as Node) && !notifBtn?.contains(ev.target as Node)) {
        notifMenu.classList.add('hidden');
      }
    }
  });
  $('btnUdSwitchAccount').onclick = () => {
    $('userDropdownMenu').classList.add('hidden');
    $('mainApp').classList.add('hidden');
    $('loginScreen').classList.remove('hidden');
  };
  $('btnUdSettings').onclick = () => {
    $('userDropdownMenu').classList.add('hidden');
    switchWorkspacePage('settings');
  };
  $('btnUdSignOut').onclick = signOutAction;
  $('btnSignOut').onclick = signOutAction;
  $('btnBindSelfDevice').onclick = async () => {
    const isBound = accountBoundDevices.some((d) => d.deviceId === settings.deviceId);
    if (isBound) {
      if (settings.userAccount?.authToken) {
        await fetch(`${getAuthBaseUrl()}/api/devices/unbind`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${settings.userAccount.authToken}`,
          },
          body: JSON.stringify({ deviceId: settings.deviceId }),
        }).catch(() => {});
        showToast('已解除本机与当前账号的绑定', 'info');
        await syncAccountBoundDevices();
      }
    } else {
      await bindCurrentDeviceToAccount(false);
    }
  };

  // 导航绑定
  for (const btn of Array.from(document.querySelectorAll('.sb-btn, .tn-btn'))) {
    const page = btn.getAttribute('data-page') as 'devices' | 'recent' | 'files' | 'favorites' | 'settings' | 'help' | null;
    if (!page) continue;
    (btn as HTMLButtonElement).onclick = () => switchWorkspacePage(page);
  }
  $('brandHomeBtn').onclick = () => switchWorkspacePage('devices');

  // 筛选与搜索
  $<HTMLInputElement>('deviceSearchInput').oninput = renderDeviceCards;
  for (const fp of Array.from(document.querySelectorAll('.fp-btn'))) {
    (fp as HTMLButtonElement).onclick = () => {
      for (const b of Array.from(document.querySelectorAll('.fp-btn'))) b.classList.remove('active');
      fp.classList.add('active');
      activeFilter = (fp.getAttribute('data-filter') as typeof activeFilter) || 'all';
      renderDeviceCards();
    };
  }
  $('btnRefreshDevices').onclick = querySavedDevicesStatus;

  // 添加设备弹窗
  $('btnAddDeviceModal').onclick = () => $('addDeviceModal').classList.remove('hidden');
  $('btnCancelAddDev').onclick = () => $('addDeviceModal').classList.add('hidden');
  $('btnConfirmAddDev').onclick = async () => {
    const alias = $<HTMLInputElement>('modalDevAlias').value.trim();
    const id = cleanId($<HTMLInputElement>('modalDevId').value);
    const plat = $<HTMLSelectElement>('modalDevPlatform').value;
    const macAddress = $<HTMLInputElement>('modalDevMac').value.trim();
    if (!id) return;
    settings.savedDevices = await window.remoteApi.upsertSavedDevice({
      deviceId: id,
      alias: alias || formatId(id),
      platform: plat,
      lastConnectedAt: Date.now(),
      ...(macAddress ? { macAddress } : {}),
    });
    $('addDeviceModal').classList.add('hidden');
    renderDeviceCards();
    querySavedDevicesStatus();
  };

  // 发起连接入口
  const sbConn = document.getElementById('btnSidebarConnect');
  if (sbConn) sbConn.onclick = () => openConnectOverlay();
  $('btnTopConnect').onclick = () => openConnectOverlay();
  $('btnQuickConnectGo').onclick = () => {
    const idVal = cleanId($<HTMLInputElement>('quickConnectId').value);
    const pwdVal = $<HTMLInputElement>('quickConnectPwd').value.trim();
    if (idVal && pwdVal) {
      openConnectOverlay(idVal);
      $<HTMLInputElement>('coTargetPwd').value = pwdVal;
      $('btnCoStartConnect').click();
    } else {
      openConnectOverlay(idVal);
    }
  };

  // Hero 卡片此设备快捷操作
  $('btnHeroCopyId').onclick = () => {
    window.remoteApi.writeClipboard(settings.deviceId);
    showToast('已复制本机设备代码', 'success');
  };
  $('btnHeroCopyPwd').onclick = () => {
    window.remoteApi.writeClipboard(settings.tempPassword);
    showToast('已复制临时密码', 'success');
  };
  $('btnHeroShowPwd').onclick = () => {
    showSettingsPwd = !showSettingsPwd;
    $('heroTempPwd').textContent = showSettingsPwd ? settings.tempPassword : '••••••';
    $('settingsTempPwd').textContent = showSettingsPwd ? settings.tempPassword : '••••••';
  };
  $('btnHeroRefreshPwd').onclick = async () => {
    settings.tempPassword = await window.remoteApi.refreshPassword();
    if (showSettingsPwd) {
      $('heroTempPwd').textContent = settings.tempPassword;
      $('settingsTempPwd').textContent = settings.tempPassword;
    }
    showToast('临时密码已刷新', 'success');
  };
  $('btnBackToDevices').onclick = closeConnectOverlay;
  $('connectOverlay').onclick = (e) => {
    if (e.target === $('connectOverlay')) closeConnectOverlay();
  };
  $('btnCoCancel').onclick = () => {
    const target = activeHostId || cleanId($<HTMLInputElement>('coTargetId').value);
    if (target) {
      sendSignal({ type: 'disconnect-peer', targetDeviceId: target, fromDeviceId: settings.deviceId });
    }
    cleanupViewerSession();
    closeConnectOverlay();
  };

  $<HTMLInputElement>('coTargetId').oninput = (e) => {
    const inp = e.target as HTMLInputElement;
    formatIdInputValue(inp);
    const clean = cleanId(inp.value);
    $('coIdFormatBadge').classList.toggle('hidden', clean.length !== 9);
    if (clean.length === 9) {
      const saved = settings.savedDevices.find((d) => d.deviceId === clean);
      if (saved?.savedPassword && !$<HTMLInputElement>('coTargetPwd').value) {
        $<HTMLInputElement>('coTargetPwd').value = saved.savedPassword;
      }
    }
  };
  $<HTMLInputElement>('quickConnectId').oninput = (e) => {
    const inp = e.target as HTMLInputElement;
    formatIdInputValue(inp);
    const clean = cleanId(inp.value);
    if (clean.length === 9) {
      const saved = settings.savedDevices.find((d) => d.deviceId === clean);
      if (saved?.savedPassword && !$<HTMLInputElement>('quickConnectPwd').value) {
        $<HTMLInputElement>('quickConnectPwd').value = saved.savedPassword;
      }
    }
  };
  $<HTMLInputElement>('modalDevId').oninput = (e) => formatIdInputValue(e.target as HTMLInputElement);

  $<HTMLInputElement>('quickConnectId').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') openConnectOverlay($<HTMLInputElement>('quickConnectId').value);
  });
  $<HTMLInputElement>('coTargetPwd').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnCoStartConnect').click();
  });
  $<HTMLInputElement>('loginEmailPwd').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnLoginSubmit').click();
  });
  $<HTMLInputElement>('phoneSmsCode').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btnLoginSubmit').click();
  });
  window.addEventListener('online', () => {
    if (settings.userAccount?.loggedIn && (!ws || ws.readyState !== WebSocket.OPEN)) {
      wsReconnectAttempt = 0;
      connectSignaling();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && settings.userAccount?.loggedIn && (!ws || ws.readyState !== WebSocket.OPEN)) {
      wsReconnectAttempt = 0;
      connectSignaling();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('infoModal').classList.add('hidden');
      $('addDeviceModal').classList.add('hidden');
      if (!$('connectOverlay').classList.contains('hidden')) closeConnectOverlay();
    }
  });

  for (const radio of Array.from(document.querySelectorAll('input[name="connectMode"]'))) {
    (radio as HTMLInputElement).onchange = (e) => {
      const val = (e.target as HTMLInputElement).value;
      for (const lbl of Array.from(document.querySelectorAll('.mode-radio'))) lbl.classList.remove('active');
      (e.target as HTMLInputElement).closest('.mode-radio')?.classList.add('active');
      connectFilesOnlyMode = val === 'files-only';
      connectViewOnlyMode = val === 'view-only';
      pendingConnectQuality = val === 'native-ultra' ? 'native-ultra' : 'balanced-60';
      $('coMetaMode').textContent =
        val === 'native-ultra'
          ? '超清画质'
          : val === 'files-only'
            ? '仅文件传输'
            : val === 'view-only'
              ? '只读观看'
              : '标准远程控制';
    };
  }

  $('btnCoStartConnect').onclick = async () => {
    const targetId = cleanId($<HTMLInputElement>('coTargetId').value);
    const pwd = $<HTMLInputElement>('coTargetPwd').value.trim();
    const isBound = isDeviceBoundToMe(targetId);
    if (!targetId || (!pwd && !isBound)) {
      $('coErrorMsg').textContent = '请输入 9 位设备代码和连接密码';
      return;
    }
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      $('coErrorMsg').textContent = '当前未连接信令服务器，请先在「设置与安全 → 网络与中继」中启动或配置信令';
      return;
    }
    let token: string | undefined;
    if (settings.userAccount?.loggedIn) {
      token = (await ensureAuthToken()) || settings.userAccount.authToken;
    }
    if (isBound && !pwd && !token) {
      $('coErrorMsg').textContent = '同账号凭证已过期，请重新登录或输入设备密码';
      return;
    }
    $('coErrorMsg').textContent = '';
    $('coStatePill').textContent = '● 连接中';
    $('coProgressRing').classList.add('spinning');
    $('coProgressTitle').textContent = isBound && !pwd ? '正在建立同账号免密连接' : '正在建立安全连接';
    $('coProgressSub').textContent = `${formatId(targetId)} · 正在验证设备`;
    $('coSessionId').textContent = `会话 ID FD-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
    setStepperStep(1);

    clearConnectTimeout();
    connectTimeoutTimer = window.setTimeout(() => {
      $('coProgressRing').classList.remove('spinning');
      $('coStatePill').textContent = '● 连接超时';
      $('coErrorMsg').textContent = '对方设备未响应，请确认对方已打开最新版 XFreeDesk 并已登录在线';
    }, 15000);

    lastRequestedPassword = pwd;
    sendSignal({
      type: 'connect-request',
      targetDeviceId: targetId,
      fromDeviceId: settings.deviceId,
      fromDeviceName: settings.deviceName,
      password: pwd,
      ...(token ? { authToken: token } : {}),
    });
  };

  // 自定义固定密码与认证配置入口
  $('btnSaveCustomPwd').onclick = async () => {
    const pwd = $<HTMLInputElement>('inputCustomPwd').value.trim();
    if (pwd.length < 6 || pwd.length > 16) {
      showToast('自定义密码长度需为 6~16 位', 'error');
      return;
    }
    settings = await window.remoteApi.updateSettings({ tempPassword: pwd });
    if (showSettingsPwd) {
      $('settingsTempPwd').textContent = pwd;
      $('heroTempPwd').textContent = pwd;
    }
    $<HTMLInputElement>('inputCustomPwd').value = '';
    showToast('访问密码已更新', 'success');
  };

  $('btnSettingsCopyId').onclick = () => {
    window.remoteApi.writeClipboard(settings.deviceId);
    showToast('已复制本机设备代码', 'success');
  };
  $('btnSettingsShowPwd').onclick = () => {
    showSettingsPwd = !showSettingsPwd;
    $('settingsTempPwd').textContent = showSettingsPwd ? settings.tempPassword : '••••••';
    $('btnSettingsShowPwd').textContent = showSettingsPwd ? '隐藏' : '显示';
  };
  $('btnSettingsRefreshPwd').onclick = async () => {
    settings.tempPassword = await window.remoteApi.refreshPassword();
    if (showSettingsPwd) $('settingsTempPwd').textContent = settings.tempPassword;
  };
  $('btnSaveDeviceName').onclick = async () => {
    const name = $<HTMLInputElement>('inputDeviceName').value.trim();
    if (!name) return;
    settings = await window.remoteApi.updateSettings({ deviceName: name });
    renderDeviceCards();
    connectSignaling();
  };

  $<HTMLInputElement>('toggleAllowControl').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ allowRemoteControl: (e.target as HTMLInputElement).checked });
    connectSignaling();
  };
  $<HTMLInputElement>('toggleAllowInput').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ allowRemoteInput: (e.target as HTMLInputElement).checked });
  };
  $<HTMLInputElement>('toggleEnableAudio').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ enableAudio: (e.target as HTMLInputElement).checked });
  };
  $<HTMLInputElement>('toggleRequireConfirm').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ requireConfirm: (e.target as HTMLInputElement).checked });
  };
  $<HTMLInputElement>('toggleAllowClipboard').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ allowClipboard: (e.target as HTMLInputElement).checked });
  };
  $<HTMLInputElement>('toggleAutoLock').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ autoLockOnDisconnect: (e.target as HTMLInputElement).checked });
  };
  $<HTMLInputElement>('togglePrivacyScreen').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ enablePrivacyScreen: (e.target as HTMLInputElement).checked });
  };
  $<HTMLSelectElement>('privacyStyleSelect').onchange = async (e) => {
    const style = (e.target as HTMLSelectElement).value as any;
    settings = await window.remoteApi.updateSettings({ privacyScreenStyle: style });
    $('privacyTextRow').classList.toggle('hidden', style !== 'custom-text');
    $('btnPickPrivacyImage').classList.toggle('hidden', style !== 'custom-image');
    $('privacyImageHint').classList.toggle('hidden', style !== 'custom-image');
    if (style === 'custom-image') {
      $('privacyImageHint').textContent = settings.privacyScreenImage ? '已配置自定义隐私屏图片' : '尚未选择图片（支持 PNG / JPG / WEBP，8MB 以内）';
    }
  };
  $('btnSavePrivacyText').onclick = async () => {
    const txt = $<HTMLInputElement>('inputPrivacyText').value.trim();
    settings = await window.remoteApi.updateSettings({ privacyScreenText: txt });
    showToast('已保存隐私屏提示文字', 'success');
  };
  $('btnPickPrivacyImage').onclick = async () => {
    const dataUrl = await window.remoteApi.pickPrivacyImage();
    if (!dataUrl) return;
    settings = await window.remoteApi.updateSettings({ privacyScreenImage: dataUrl, privacyScreenStyle: 'custom-image' });
    $('privacyImageHint').textContent = '已配置自定义隐私屏图片';
    $('privacyImageHint').classList.remove('hidden');
    showToast('已设置隐私屏背景图片', 'success');
  };
  $('btnPreviewPrivacyScreen').onclick = async () => {
    await window.remoteApi.showPrivacyScreen({
      style: settings.privacyScreenStyle || 'dark-shield',
      customText: $<HTMLInputElement>('inputPrivacyText').value.trim() || settings.privacyScreenText,
      customImage: settings.privacyScreenImage,
    });
    setTimeout(() => {
      window.remoteApi.hidePrivacyScreen().catch(() => {});
    }, 3000);
  };
  $<HTMLSelectElement>('hostQualitySelect').onchange = async (e) => {
    settings = await window.remoteApi.updateSettings({ defaultQuality: (e.target as HTMLSelectElement).value as QualityPresetId });
  };

  // 文件传输双栏按钮与筛选
  $('btnLocalRefresh').onclick = () => loadLocalDirectory(localCurrentPath || undefined);
  $('btnLocalUp').onclick = () => { if (localParentPath) loadLocalDirectory(localParentPath); };
  $<HTMLSelectElement>('localDriveSelect').onchange = (e) => {
    const drive = (e.target as HTMLSelectElement).value;
    if (drive) loadLocalDirectory(drive);
  };
  const localPathInput = $<HTMLInputElement>('localPathInput');
  localPathInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = localPathInput.value.trim();
      if (target) loadLocalDirectory(target);
      localPathInput.blur();
    }
  };
  localPathInput.onblur = () => {
    if (localCurrentPath) localPathInput.value = localCurrentPath;
  };
  $('btnRemoteRefresh').onclick = () => requestRemoteDir(remoteCurrentPath || undefined);
  $('btnRemoteUp').onclick = () => { if (remoteParentPath) requestRemoteDir(remoteParentPath); };
  $<HTMLSelectElement>('remoteDriveSelect').onchange = (e) => {
    const drive = (e.target as HTMLSelectElement).value;
    if (drive) requestRemoteDir(drive);
  };
  const remotePathInput = $<HTMLInputElement>('remotePathInput');
  remotePathInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = remotePathInput.value.trim();
      if (target) requestRemoteDir(target);
      remotePathInput.blur();
    }
  };
  remotePathInput.onblur = () => {
    if (remoteCurrentPath) remotePathInput.value = remoteCurrentPath;
  };
  $<HTMLInputElement>('localSearchInput').oninput = renderLocalListFiltered;
  $<HTMLInputElement>('remoteSearchInput').oninput = renderRemoteDirectory;
  $('btnScrollToQueue').onclick = () => $('transferQueueCard').scrollIntoView({ behavior: 'smooth' });
  $('btnClearSessionHistory').onclick = async () => {
    settings = await window.remoteApi.updateSettings({ sessionHistory: [] });
    renderRecentSessions();
  };

  const uploadSelected = () => {
    void sendLocalSelectedEntries();
  };
  $('btnSendMidArrow').onclick = uploadSelected;
  $('btnFileUploadSelected').onclick = uploadSelected;
  const downloadSelected = () => {
    const selected = remoteEntries.filter((e) => selectedRemotePaths.has(e.fullPath));
    if (selected.length === 0) {
      showToast('请先在右侧远程目录中选择文件或文件夹', 'error');
      return;
    }
    if (!fileChannel || fileChannel.readyState !== 'open') return;
    for (const entry of selected) {
      fileChannel.send(JSON.stringify({ type: 'file-pull-req', path: entry.fullPath, isDirectory: entry.isDirectory, targetDir: localCurrentPath || undefined }));
    }
  };
  $('btnFileDownloadSelected').onclick = downloadSelected;
  const recvMidBtn = document.getElementById('btnRecvMidArrow');
  if (recvMidBtn) recvMidBtn.onclick = downloadSelected;
  const initialEmptyGoDevices = document.querySelector('#remoteFileList [data-go-devices]') as HTMLButtonElement | null;
  if (initialEmptyGoDevices) initialEmptyGoDevices.onclick = () => switchWorkspacePage('devices');
  $('btnLocalDelete').onclick = async () => {
    const selected = localEntries.filter((e) => selectedLocalPaths.has(e.fullPath));
    if (selected.length === 0) {
      showToast('请先在左侧本机目录中选择要删除的文件或文件夹', 'error');
      return;
    }
    if (!window.confirm(`确定将选中的 ${selected.length} 个本机项目移入回收站吗？`)) return;
    const res = await window.remoteApi.deleteLocalPaths(selected.map((e) => e.fullPath));
    showToast(`已删除 ${res.deleted} 个本机项目`, 'success');
    await loadLocalDirectory(localCurrentPath || undefined);
  };
  $('btnRemoteDelete').onclick = () => {
    const selected = remoteEntries.filter((e) => selectedRemotePaths.has(e.fullPath));
    if (selected.length === 0) {
      showToast('请先在右侧远程目录中选择要删除的文件或文件夹', 'error');
      return;
    }
    if (!fileChannel || fileChannel.readyState !== 'open') {
      showToast('请先建立远程连接', 'error');
      return;
    }
    if (!window.confirm(`确定将选中的 ${selected.length} 个远程项目移入回收站吗？`)) return;
    fileChannel.send(JSON.stringify({ type: 'file-delete-req', paths: selected.map((e) => e.fullPath) }));
  };
  $('btnClearQueue').onclick = () => {
    for (let i = queueTasks.length - 1; i >= 0; i--) {
      if (queueTasks[i].done) queueTasks.splice(i, 1);
    }
    renderTransferQueue();
  };

  // 会话控制栏
  bindVideoInputEvents();
  $('btnHostKick').onclick = async () => {
    if (activeViewerId) sendSignal({ type: 'disconnect-peer', targetDeviceId: activeViewerId, fromDeviceId: settings.deviceId });
    await cleanupHostSession();
  };
  window.remoteApi.onHostForceDisconnect(async () => {
    if (activeViewerId) sendSignal({ type: 'disconnect-peer', targetDeviceId: activeViewerId, fromDeviceId: settings.deviceId });
    await cleanupHostSession();
    showToast('已断开远程控制', 'info');
  });
  window.remoteApi.onHostCursorShape((shape) => {
    if (hostControlChannel && hostControlChannel.readyState === 'open') {
      hostControlChannel.send(JSON.stringify({ type: 'cursor-shape', shape }));
    }
  });
  $<HTMLInputElement>('tbEnableControl').onchange = (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    $('stageContainer').classList.toggle('control-active', checked);
  };

  // 顶部工具栏展开/收起 & 切换工作台
  $('tbToggleToolbar').onclick = () => {
    $('sessionToolbarDrawer').classList.toggle('hidden');
  };
  $('tbBackToWorkspace').onclick = () => {
    $('sessionOverlay').classList.add('hidden');
    if (viewerPc) $('viewerActiveBanner').classList.remove('hidden');
  };
  $('btnReturnToSession').onclick = () => {
    if (activeHostId) {
      window.remoteApi.openSessionWindow({
        hostId: activeHostId,
        hostName: activeHostName,
        hostPlatform: 'win32',
        deviceId: settings.deviceId,
        quality: pendingConnectQuality,
        viewOnly: connectViewOnlyMode,
        turnServer: settings.turnServer,
      });
    }
  };
  $('btnViewerDisconnectBanner').onclick = () => {
    if (activeHostId) sendSignal({ type: 'disconnect-peer', targetDeviceId: activeHostId, fromDeviceId: settings.deviceId });
    window.remoteApi.closeSessionWindow();
    cleanupViewerSession();
  };

  window.remoteApi.onSessionSignalOut((msg) => {
    sendSignal(msg);
  });
  window.remoteApi.onNativeCoreEndpoints((endpoints) => {
    if (nativeCorePeerId) {
      sendSignal({
        type: 'native-signal',
        targetDeviceId: nativeCorePeerId,
        fromDeviceId: settings.deviceId,
        payload: { kind: 'endpoints', endpoints },
      });
    }
  });
  window.remoteApi.onSessionEndedNotify((rec) => {
    if (nativeCoreRole === 'viewer') {
      nativeCoreRole = null;
      nativeCorePeerId = null;
      pendingRemoteNativeEndpoints = [];
      window.remoteApi.stopNativeCore().catch(() => {});
    }
    if (rec) {
      const nextHist = [rec, ...(settings.sessionHistory || []).filter((s) => s.deviceId !== rec.deviceId)].slice(0, 30);
      settings.sessionHistory = nextHist;
      window.remoteApi.updateSettings({ sessionHistory: nextHist });
    }
    activeHostId = null;
    $('viewerActiveBanner').classList.add('hidden');
  });
  let currentScaleMode = 'fit';
  function applyVideoScaleMode(mode: string): void {
    currentScaleMode = mode;
    const stage = $('stageContainer');
    const video = $<HTMLVideoElement>('remoteVideo');
    stage.classList.remove('contain-mode', 'fit-mode', 'zoom-mode', 'pixel-mode');
    if (mode === 'fit') {
      stage.classList.add('contain-mode');
      video.style.width = '';
      video.style.height = '';
    } else if (mode === 'fill') {
      stage.classList.add('fit-mode');
      video.style.width = '';
      video.style.height = '';
    } else {
      const z = parseFloat(mode) || 1;
      stage.classList.add('zoom-mode');
      if (video.videoWidth && video.videoHeight) {
        video.style.width = `${Math.round(video.videoWidth * z)}px`;
        video.style.height = `${Math.round(video.videoHeight * z)}px`;
      }
    }
  }
  const scaleSelect = document.getElementById('tbScaleSelect') as HTMLSelectElement | null;
  if (scaleSelect) {
    scaleSelect.onchange = () => applyVideoScaleMode(scaleSelect.value);
  }
  $<HTMLVideoElement>('remoteVideo').addEventListener('loadedmetadata', () => {
    applyVideoScaleMode(currentScaleMode);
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
    applyVideoScaleMode(next);
    showToast(`画面缩放: ${Math.round(parseFloat(next) * 100)}%`, 'info');
  }, { passive: false });

  function sendResolutionSelection(val: string): void {
    if (!controlChannel || controlChannel.readyState !== 'open') return;
    if (val === 'native') {
      controlChannel.send(JSON.stringify({ type: 'set-resolution', mode: 'native' }));
      return;
    }
    if (val === 'fit-window') {
      const stage = $('stageContainer');
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(640, Math.round(stage.clientWidth * dpr));
      const h = Math.max(360, Math.round(stage.clientHeight * dpr));
      controlChannel.send(JSON.stringify({ type: 'set-resolution', mode: 'fit-window', width: w, height: h }));
      return;
    }
    const [wStr, hStr] = val.split('x');
    const width = parseInt(wStr, 10);
    const height = parseInt(hStr, 10);
    if (width && height) {
      controlChannel.send(JSON.stringify({ type: 'set-resolution', mode: 'fixed', width, height }));
    }
  }
  const resSelect = document.getElementById('tbResolutionSelect') as HTMLSelectElement | null;
  let resResizeTimer: number | null = null;
  if (resSelect) {
    resSelect.onchange = () => {
      sendResolutionSelection(resSelect.value);
      showToast(`已切换分辨率: ${resSelect.options[resSelect.selectedIndex]?.text || resSelect.value}`, 'info');
    };
  }
  window.addEventListener('resize', () => {
    if (resSelect?.value !== 'fit-window') return;
    if (resResizeTimer !== null) clearTimeout(resResizeTimer);
    resResizeTimer = window.setTimeout(() => sendResolutionSelection('fit-window'), 300);
  });

  $<HTMLInputElement>('tbPixelPerfect').onchange = (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    applyVideoScaleMode(checked ? '1' : 'fit');
    if (scaleSelect) scaleSelect.value = checked ? '1' : 'fit';
  };
  $<HTMLSelectElement>('tbShortcutSelect').onchange = (e) => {
    const val = (e.target as HTMLSelectElement).value as 'win-d' | 'alt-tab' | 'cmd-tab' | 'ctrl-alt-del' | 'lock-screen' | '';
    if (!val) return;
    sendControl({ type: 'shortcut', name: val });
    (e.target as HTMLSelectElement).value = '';
  };
  $<HTMLSelectElement>('tbDisplaySelect').onchange = (e) => {
    const displayId = (e.target as HTMLSelectElement).value;
    if (displayId && controlChannel && controlChannel.readyState === 'open') {
      controlChannel.send(JSON.stringify({ type: 'switch-display', displayId }));
    }
  };
  $<HTMLInputElement>('tbAudioToggle').onchange = (e) => {
    $<HTMLVideoElement>('remoteVideo').muted = !(e.target as HTMLInputElement).checked;
  };
  $('tbSyncClipboard').onclick = async () => {
    const text = await window.remoteApi.readClipboard();
    if (text && controlChannel && controlChannel.readyState === 'open') {
      controlChannel.send(JSON.stringify({ type: 'clipboard-sync', text }));
      showToast('已同步本地剪贴板到远程', 'success');
    }
  };
  $<HTMLSelectElement>('tbQualitySelect').onchange = (e) => {
    const preset = (e.target as HTMLSelectElement).value as QualityPresetId;
    if (controlChannel && controlChannel.readyState === 'open') {
      controlChannel.send(JSON.stringify({ type: 'quality-change', preset }));
      showToast(`已切换画质预设`, 'info');
    }
  };
  $<HTMLVideoElement>('remoteVideo').addEventListener('focus', async () => {
    if (!settings.allowClipboard || !controlChannel || controlChannel.readyState !== 'open') return;
    const text = await window.remoteApi.readClipboard();
    if (text) controlChannel.send(JSON.stringify({ type: 'clipboard-sync', text }));
  });
  $('tbFileTransfer').onclick = () => $('fileDrawer').classList.toggle('hidden');
  $('btnCloseFileDrawer').onclick = () => $('fileDrawer').classList.add('hidden');
  $<HTMLInputElement>('fileInput').onchange = async (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (!f || !fileChannel || fileChannel.readyState !== 'open') return;
    const buf = new Uint8Array(await f.arrayBuffer());
    await streamBytesOverChannel(fileChannel, f.name, buf);
  };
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
  $('sessionOverlay').addEventListener('mousemove', (e) => {
    if (!document.fullscreenElement) return;
    if (e.clientY <= 8) showFsToolbarTemporarily();
  });
  document.addEventListener('fullscreenchange', () => {
    const isFs = Boolean(document.fullscreenElement);
    const ov = $('sessionOverlay');
    ov.classList.toggle('is-fullscreen', isFs);
    const fsBtn = $('tbFullscreen');
    fsBtn.innerHTML = isFs
      ? '<i data-lucide="minimize-2" class="ico-xs"></i> 退出全屏'
      : '<i data-lucide="maximize-2" class="ico-xs"></i> 全屏';
    refreshIcons();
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
    const ov = $('sessionOverlay');
    if (document.fullscreenElement) document.exitFullscreen();
    else ov.requestFullscreen();
  };
  $('tbDisconnect').onclick = () => {
    if (activeHostId) sendSignal({ type: 'disconnect-peer', targetDeviceId: activeHostId, fromDeviceId: settings.deviceId });
    cleanupViewerSession();
  };

  for (const b of Array.from(document.querySelectorAll('.win-min'))) {
    (b as HTMLButtonElement).onclick = () => window.remoteApi.minimizeWindow();
  }
  for (const b of Array.from(document.querySelectorAll('.win-max'))) {
    (b as HTMLButtonElement).onclick = () => window.remoteApi.toggleMaximizeWindow();
  }
  for (const b of Array.from(document.querySelectorAll('.win-close'))) {
    (b as HTMLButtonElement).onclick = () => window.remoteApi.closeWindow();
  }

  const appVer = await window.remoteApi.getAppVersion();
  $('appVersionBadge').textContent = `XFreeDesk v${appVer}`;

  let updateState: 'idle' | 'available' | 'downloading' | 'downloaded' = 'idle';
  let promptedVersion = '';
  let dismissedVersion = '';
  let isManualUpdateCheck = false;
  const updateBox = $('updateStatusBox');
  const btnUpdate = $<HTMLButtonElement>('btnCheckUpdate');
  const updatePromptModal = $('updatePromptModal');
  const updatePromptTitle = $('updatePromptTitle');
  const updatePromptBody = $('updatePromptBody');
  const updateProgressWrap = $('updateProgressWrap');
  const updateProgressBar = $('updateProgressBar');
  const btnDismissUpdate = $<HTMLButtonElement>('btnDismissUpdate');
  const btnConfirmUpdate = $<HTMLButtonElement>('btnConfirmUpdate');

  function compareSemver(a: string, b: string): number {
    const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }

  function showUpdatePromptModal(version: string, force = false): void {
    if (!version || compareSemver(version, appVer) <= 0) return;
    if (!force && dismissedVersion === version) return;
    if (updateState === 'downloading') return;
    promptedVersion = version;
    updatePromptTitle.textContent = `发现新版本 v${version}`;
    updatePromptBody.innerHTML = `服务端已发布 <b>XFreeDesk v${version}</b>（当前版本 v${appVer}），是否立即在线升级并自动重启？`;
    updateProgressWrap.classList.add('hidden');
    updateProgressBar.style.width = '0%';
    btnDismissUpdate.disabled = false;
    btnConfirmUpdate.disabled = false;
    btnConfirmUpdate.textContent = '立即更新';
    updatePromptModal.classList.remove('hidden');
  }

  window.addEventListener('xfreedesk-push-update', (ev) => {
    const version = (ev as CustomEvent<{ version?: string }>).detail?.version;
    if (version) showUpdatePromptModal(version, false);
  });

  btnDismissUpdate.onclick = () => {
    dismissedVersion = promptedVersion;
    updatePromptModal.classList.add('hidden');
  };
  $('btnCloseUpdateBubble').onclick = () => {
    dismissedVersion = promptedVersion;
    updatePromptModal.classList.add('hidden');
  };

  btnConfirmUpdate.onclick = async () => {
    if (updateState === 'downloaded') {
      window.remoteApi.installUpdate();
      return;
    }
    updateState = 'downloading';
    btnDismissUpdate.disabled = true;
    btnConfirmUpdate.disabled = true;
    btnConfirmUpdate.textContent = '准备下载...';
    updateProgressWrap.classList.remove('hidden');
    updatePromptBody.textContent = '正在连接更新服务器并准备下载...';
    const res = await window.remoteApi.downloadUpdate();
    if (res && res.devMode) {
      updateState = 'idle';
      btnDismissUpdate.disabled = false;
      btnConfirmUpdate.disabled = false;
      btnConfirmUpdate.textContent = '立即更新';
      updateProgressWrap.classList.add('hidden');
      updatePromptBody.textContent = res.message || '开发模式下无法在线升级';
    }
  };

  window.remoteApi.onUpdateStatus((st) => {
    updateBox.classList.remove('hidden');
    if (st.state === 'checking') {
      updateBox.textContent = '正在检查云端最新版本...';
      btnUpdate.disabled = true;
    } else if (st.state === 'available') {
      updateState = 'available';
      btnUpdate.disabled = false;
      btnUpdate.textContent = `更新至 v${st.version}`;
      updateBox.innerHTML = `发现新版本 <b>v${st.version}</b>，可点击「更新至 v${st.version}」立即升级。`;
      if (isManualUpdateCheck && st.version) {
        isManualUpdateCheck = false;
        showUpdatePromptModal(st.version, true);
      }
    } else if (st.state === 'not-available') {
      isManualUpdateCheck = false;
      updateState = 'idle';
      btnUpdate.disabled = false;
      btnUpdate.textContent = '检查更新';
      updateBox.textContent = `当前已是最新版本 (v${appVer})`;
    } else if (st.state === 'progress') {
      updateState = 'downloading';
      const pct = st.percent || 0;
      btnUpdate.disabled = true;
      btnUpdate.textContent = `下载中 ${pct}%`;
      updateBox.textContent = `正在在线下载更新：${pct}%`;
      updateProgressWrap.classList.remove('hidden');
      updateProgressBar.style.width = `${pct}%`;
      btnConfirmUpdate.disabled = true;
      btnConfirmUpdate.textContent = `下载中 ${pct}%`;
      updatePromptBody.textContent = `正在在线下载新版本：${pct}%`;
    } else if (st.state === 'downloaded') {
      updateState = 'downloaded';
      btnUpdate.disabled = false;
      btnUpdate.textContent = '重启并升级';
      updateProgressBar.style.width = '100%';
      updateBox.innerHTML = `新版本 <b>v${st.version}</b> 已下载完成，正在自动重启完成升级...`;
      updatePromptBody.innerHTML = `新版本 <b>v${st.version}</b> 下载完成，正在自动静默重启升级...`;
      btnConfirmUpdate.textContent = '正在重启...';
      setTimeout(() => {
        window.remoteApi.installUpdate();
      }, 800);
    } else if (st.state === 'error') {
      isManualUpdateCheck = false;
      updateState = 'idle';
      btnUpdate.disabled = false;
      btnUpdate.textContent = '检查更新';
      updateBox.textContent = `更新检查失败：${st.message || '网络异常'}`;
      if (!updatePromptModal.classList.contains('hidden')) {
        btnDismissUpdate.disabled = false;
        btnConfirmUpdate.disabled = false;
        btnConfirmUpdate.textContent = '重试更新';
        updatePromptBody.textContent = `更新失败：${st.message || '网络异常'}`;
      }
    }
  });

  btnUpdate.onclick = async () => {
    if (updateState === 'available' && promptedVersion) {
      showUpdatePromptModal(promptedVersion, true);
      return;
    }
    if (updateState === 'downloaded') {
      window.remoteApi.installUpdate();
      return;
    }
    isManualUpdateCheck = true;
    const res = await window.remoteApi.checkForUpdates();
    if (res.devMode) {
      isManualUpdateCheck = false;
      updateBox.classList.remove('hidden');
      updateBox.textContent = res.message || '';
    }
  };

  refreshIcons();
}

init();
