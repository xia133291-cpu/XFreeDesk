import { spawn, execFile, ChildProcess } from 'child_process';
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  shell,
  systemPreferences,
  Tray,
} from 'electron';
import { autoUpdater } from 'electron-updater';
import * as dgram from 'dgram';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { startSignalingServer, SignalingServerHandle } from '../server/signaling';
import { ConfigStore } from './configStore';
import { InputController } from './inputController';
import type { AppSettings, DisplaySourceInfo, RemoteInputEvent, SavedDevice } from '../shared/types';

let mainWindow: BrowserWindow | null = null;
let sessionWindow: BrowserWindow | null = null;
const detachedDisplayWindows = new Map<string, BrowserWindow>();
let hostHudWindow: BrowserWindow | null = null;
let privacyScreenWindows: BrowserWindow[] = [];
let captureProc: ChildProcess | null = null;
let tray: Tray | null = null;
let signalingHandle: SignalingServerHandle | null = null;
let configStore: ConfigStore;
const inputController = new InputController();
inputController.onCursorShape = (shape) => {
  mainWindow?.webContents.send('host-cursor-shape', shape);
};

function getLanIpv4Addresses(): string[] {
  const nets = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(nets)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        ips.push(entry.address);
      }
    }
  }
  return ips.length > 0 ? ips : ['127.0.0.1'];
}

function createWindow(): void {
  const appIconPath = path.join(__dirname, '..', '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#f5f5f7',
    title: 'XFreeDesk — 超清远程控制',
    icon: appIconPath,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { frame: false }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.webContents.on('render-process-gone', (_ev, details) => {
    console.error('[mainWindow] render-process-gone:', details.reason, details.exitCode);
    if (mainWindow && !mainWindow.isDestroyed() && details.reason !== 'clean-exit') {
      mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
    }
  });
}

app.setName('XFreeDesk');
if (process.platform === 'win32') {
  app.setAppUserModelId('cn.xfreedesk.app');
}
process.on('uncaughtException', (err) => {
  console.error('[main] uncaughtException:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[main] unhandledRejection:', reason);
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

app.whenReady().then(async () => {
  configStore = new ConfigStore();
  const cfg = configStore.get();
  if (cfg.signalingUrl.includes('127.0.0.1:9420') || cfg.signalingUrl.includes('localhost:9420')) {
    try {
      signalingHandle = await startSignalingServer(9420);
    } catch {
      // Port may already be in use by a standalone signaling server; safe to ignore
    }
  }
  createWindow();
  setupAutoUpdater();
  if (process.platform === 'win32') {
    setTimeout(() => inputController.start(), 1500);
  }

  try {
    const trayIcon = path.join(__dirname, '..', '..', 'assets', 'icon.png');
    const rawTray = nativeImage.createFromPath(trayIcon);
    const finalTray = process.platform === 'darwin'
      ? rawTray.resize({ width: 18, height: 18, quality: 'best' })
      : rawTray;
    tray = new Tray(finalTray);
    tray.setToolTip('XFreeDesk — 超清远程控制');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示 XFreeDesk', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ])
    );
    tray.on('double-click', () => {
      mainWindow?.show();
      mainWindow?.focus();
    });
  } catch {
    // ignore tray init failure on headless environments
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

function showHostHud(viewerName: string, viewerId: string): void {
  const wa = screen.getPrimaryDisplay().workArea;
  const width = 376;
  const height = 72;
  const x = wa.x + wa.width - width - 14;
  const y = wa.y + 46;

  if (hostHudWindow && !hostHudWindow.isDestroyed()) {
    hostHudWindow.close();
    hostHudWindow = null;
  }

  hostHudWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    focusable: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  hostHudWindow.setAlwaysOnTop(true, 'screen-saver');

  const safeName = viewerName.replace(/[<>&"']/g, '');
  const safeId = viewerId.replace(/[<>&"']/g, '');
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:100%;height:100%;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;background:transparent;overflow:hidden;user-select:none;padding:6px}
    .hud{width:100%;height:100%;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 12px;border-radius:14px;border:1px solid rgba(15,23,42,0.09);background:rgba(255,255,255,0.96);box-shadow:0 8px 24px rgba(15,23,42,0.14)}
    .left{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
    .shield-badge{width:30px;height:30px;border-radius:9px;background:rgba(52,199,89,0.14);color:#16a34a;display:flex;align-items:center;justify-content:center;flex-shrink:0;position:relative}
    .shield-badge::after{content:"";position:absolute;top:-2px;right:-2px;width:8px;height:8px;border-radius:50%;background:#34c759;border:2px solid #fff}
    .title{font-size:12.5px;font-weight:600;color:#1d1d1f;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .sub{font-size:11px;color:#6e6e73;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .actions{display:flex;align-items:center;gap:6px;flex-shrink:0}
    .btn-kick{background:#ff3b30;color:#fff;border:none;border-radius:999px;padding:5px 12px;font-size:11px;font-weight:600;cursor:pointer;transition:background 0.15s}
    .btn-kick:hover{background:#e03126}
    .btn-close{width:24px;height:24px;border-radius:999px;border:none;background:rgba(118,118,128,0.11);color:#6e6e73;font-size:14px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}
    .btn-close:hover{background:rgba(118,118,128,0.22);color:#1d1d1f}
  </style></head><body>
    <div class="hud">
      <div class="left">
        <div class="shield-badge">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>
        </div>
        <div style="min-width:0">
          <div class="title">正在被 ${safeName} 远程控制</div>
          <div class="sub">识别码 ${safeId} · 端到端加密</div>
        </div>
      </div>
      <div class="actions">
        <button class="btn-kick" id="btnKick">断开</button>
        <button class="btn-close" id="btnCloseHud" title="隐藏提示">×</button>
      </div>
    </div>
    <script>
      document.getElementById('btnKick').onclick = () => {
        window.remoteApi && window.remoteApi.hudDisconnectHost && window.remoteApi.hudDisconnectHost();
      };
      document.getElementById('btnCloseHud').onclick = () => {
        window.remoteApi && window.remoteApi.hideHostHud && window.remoteApi.hideHostHud();
      };
    </script>
  </body></html>`;

  hostHudWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  hostHudWindow.on('closed', () => { hostHudWindow = null; });
}

function hideHostHud(): void {
  if (hostHudWindow && !hostHudWindow.isDestroyed()) {
    hostHudWindow.close();
  }
  hostHudWindow = null;
}

let lastPrivacyOpts: { style?: string; customText?: string; customImage?: string } | null = null;
let privacyResizeListenerBound = false;

function hidePrivacyScreen(): void {
  lastPrivacyOpts = null;
  try {
    globalShortcut.unregister('CommandOrControl+Alt+Shift+P');
  } catch {
    // ignore
  }
  for (const w of privacyScreenWindows) {
    if (w && !w.isDestroyed()) {
      try { w.close(); } catch { /* ignore */ }
    }
  }
  privacyScreenWindows = [];
}

function showPrivacyScreen(opts: { style?: string; customText?: string; customImage?: string }): void {
  hidePrivacyScreen();
  lastPrivacyOpts = { ...opts };
  if (!privacyResizeListenerBound) {
    privacyResizeListenerBound = true;
    const refit = () => {
      if (lastPrivacyOpts) showPrivacyScreen(lastPrivacyOpts);
    };
    screen.on('display-metrics-changed', refit);
    screen.on('display-added', refit);
    screen.on('display-removed', refit);
  }
  const style = opts.style || 'dark-shield';
  const safeText = (opts.customText || '远程维护中，已开启隐私屏保护').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c] || ''));
  const imgUrl = opts.customImage && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(opts.customImage) ? opts.customImage : '';

  const bgCss =
    style === 'custom-image' && imgUrl
      ? `background:#05070b url("${imgUrl}") center/cover no-repeat;`
      : style === 'aurora-blur'
        ? `background:radial-gradient(circle at 20% 20%, rgba(0,122,255,0.34), transparent 45%), radial-gradient(circle at 80% 75%, rgba(56,189,248,0.24), transparent 48%), #05070b;`
        : `background:#05070b;`;

  const cardHtml =
    style === 'custom-image' && imgUrl
      ? `<div class="corner-pill">🔒 隐私屏保护中 · 本机按 Ctrl+Alt+Shift+P 退出</div>`
      : `<div class="card">
          <div class="shield"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg></div>
          <h1>${style === 'custom-text' ? safeText : '正在被远端安全控制 · 隐私屏已开启'}</h1>
          <p>${style === 'custom-text' ? '当前设备正在安全远程维护中，物理屏幕已遮蔽' : '本机物理屏幕已完全隐藏，防止周围人员窥视操作内容'}</p>
          <span class="hint">本机按 Ctrl + Alt + Shift + P 可随时退出隐私屏</span>
        </div>`;

  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    html,body{width:100vw;height:100vh;${bgCss}font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","PingFang SC",sans-serif;color:#f5f5f7;overflow:hidden;user-select:none;display:flex;align-items:center;justify-content:center}
    .card{text-align:center;padding:42px 52px;border-radius:24px;background:rgba(16,20,28,0.78);backdrop-filter:blur(24px);border:1px solid rgba(255,255,255,0.08);box-shadow:0 24px 64px rgba(0,0,0,0.65);max-width:580px}
    .shield{width:72px;height:72px;border-radius:20px;background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.26);display:inline-flex;align-items:center;justify-content:center;margin-bottom:22px}
    h1{font-size:24px;font-weight:700;letter-spacing:-0.02em;margin-bottom:10px}
    p{font-size:14px;color:#94a3b8;line-height:1.65;margin-bottom:20px}
    .hint{display:inline-block;font-size:12px;color:#93c5fd;background:rgba(59,130,246,0.14);border:1px solid rgba(59,130,246,0.24);padding:7px 16px;border-radius:999px}
    .corner-pill{position:fixed;right:24px;bottom:24px;padding:8px 14px;border-radius:999px;background:rgba(10,12,18,0.84);backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.14);font-size:12px;color:#e5e7eb}
  </style></head><body>${cardHtml}</body></html>`;

  const dataUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
  for (const disp of screen.getAllDisplays()) {
    const b = {
      x: Math.round(disp.bounds.x),
      y: Math.round(disp.bounds.y),
      width: Math.round(disp.bounds.width),
      height: Math.round(disp.bounds.height),
    };
    const win = new BrowserWindow({
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      show: false,
      frame: false,
      transparent: false,
      backgroundColor: '#05070b',
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      hasShadow: false,
      enableLargerThanScreen: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    win.setContentProtection(true);
    win.setIgnoreMouseEvents(true);
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setBounds(b);
    win.setAlwaysOnTop(true, 'screen-saver', 1);
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setBounds(b);
      win.setAlwaysOnTop(true, 'screen-saver', 1);
      win.showInactive();
      // Re-apply content protection & bounds after show so DWM WDA_EXCLUDEFROMCAPTURE
      // takes effect on the visible HWND and overrides Windows workArea/taskbar clamping.
      win.setContentProtection(true);
      setTimeout(() => {
        if (!win.isDestroyed()) {
          win.setContentProtection(true);
          win.setBounds(b);
          win.setAlwaysOnTop(true, 'screen-saver', 1);
        }
      }, 60);
    });
    win.loadURL(dataUrl);
    privacyScreenWindows.push(win);
  }
  try {
    globalShortcut.register('CommandOrControl+Alt+Shift+P', () => hidePrivacyScreen());
  } catch {
    // ignore shortcut conflict
  }
}

let autoUpdaterInitialized = false;
let pendingAutoDownload = false;
let lastAvailableVersion: string | null = null;
let macDownloadedDmgPath: string | null = null;

function isNewerSemver(remoteVer: string, currentVer: string): boolean {
  const a = remoteVer.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const b = currentVer.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av > bv) return true;
    if (av < bv) return false;
  }
  return false;
}

function sendUpdateStatus(payload: Record<string, unknown>): void {
  mainWindow?.webContents.send('update-status', payload);
}

async function checkMacUpdate(): Promise<void> {
  sendUpdateStatus({ state: 'checking' });
  try {
    const res = await fetch('http://39.97.175.255:9420/updates/latest-mac.yml');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const m = text.match(/^version:\s*([^\r\n]+)/m);
    const remoteVer = m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
    if (!remoteVer) throw new Error('无法解析 macOS 版本信息');
    if (isNewerSemver(remoteVer, app.getVersion())) {
      lastAvailableVersion = remoteVer;
      sendUpdateStatus({ state: 'available', version: remoteVer });
      if (pendingAutoDownload) {
        pendingAutoDownload = false;
        await downloadMacUpdate();
      }
    } else {
      lastAvailableVersion = null;
      pendingAutoDownload = false;
      sendUpdateStatus({ state: 'not-available', version: app.getVersion() });
    }
  } catch (err) {
    lastAvailableVersion = null;
    pendingAutoDownload = false;
    sendUpdateStatus({ state: 'error', message: (err as Error)?.message || '检查更新失败' });
  }
}

async function downloadMacUpdate(): Promise<void> {
  if (!lastAvailableVersion) return;
  const dmgName = process.arch === 'arm64'
    ? `XFreeDesk-${lastAvailableVersion}-arm64.dmg`
    : `XFreeDesk-${lastAvailableVersion}.dmg`;
  const url = `http://39.97.175.255:9420/updates/${encodeURIComponent(dmgName)}`;
  const dest = path.join(app.getPath('downloads'), dmgName);
  try {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`下载失败: HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length') || 0);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastPct = -1;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (total > 0) {
          const pct = Math.min(99, Math.round((received / total) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            sendUpdateStatus({ state: 'progress', percent: pct });
          }
        }
      }
    }
    fs.writeFileSync(dest, Buffer.concat(chunks.map((c) => Buffer.from(c))));
    macDownloadedDmgPath = dest;
    sendUpdateStatus({ state: 'downloaded', version: lastAvailableVersion });
  } catch (err) {
    sendUpdateStatus({ state: 'error', message: (err as Error)?.message || '下载更新失败' });
  }
}

function setupAutoUpdater(): void {
  if (autoUpdaterInitialized) return;
  autoUpdaterInitialized = true;
  if (process.platform === 'darwin') return;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => sendUpdateStatus({ state: 'checking' }));
  autoUpdater.on('update-available', (info) => {
    lastAvailableVersion = info.version;
    sendUpdateStatus({ state: 'available', version: info.version });
    if (pendingAutoDownload) {
      pendingAutoDownload = false;
      autoUpdater.downloadUpdate().catch((err) => {
        sendUpdateStatus({ state: 'error', message: err?.message || '下载更新失败' });
      });
    }
  });
  autoUpdater.on('update-not-available', (info) => {
    lastAvailableVersion = null;
    pendingAutoDownload = false;
    sendUpdateStatus({ state: 'not-available', version: info.version });
  });
  autoUpdater.on('download-progress', (p) => sendUpdateStatus({ state: 'progress', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => sendUpdateStatus({ state: 'downloaded', version: info.version }));
  autoUpdater.on('error', (err) => {
    lastAvailableVersion = null;
    pendingAutoDownload = false;
    sendUpdateStatus({ state: 'error', message: err?.message || '检查更新失败' });
  });
}

app.on('window-all-closed', async () => {
  inputController.stop();
  stopNativeCaptureProc();
  stopNativeCoreProc();
  if (signalingHandle) {
    await signalingHandle.close();
    signalingHandle = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

let cachedDeviceModel: string | null = null;
function getHardwareModel(): string {
  if (cachedDeviceModel) return cachedDeviceModel;
  const fallback = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows PC' : os.platform();
  try {
    const { execFileSync } = require('child_process') as typeof import('child_process');
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS'], {
        windowsHide: true,
        timeout: 1200,
        encoding: 'utf8',
      });
      const pick = (key: string): string => {
        const m = out.match(new RegExp(`${key}\\s+REG_SZ\\s+(.+)`));
        return m ? m[1].trim() : '';
      };
      const prod = pick('SystemProductName');
      const family = pick('SystemFamily');
      const ver = pick('SystemVersion');
      const mfg = pick('SystemManufacturer');
      const bad = /^(none|null|n\/a|unknown|0+|1\.0|to be filled|system product name|system version|default string|o\.e\.m\.)$/i;
      const isGood = (s: string) => Boolean(s) && !bad.test(s) && !/to be filled|default string|o\.e\.m\./i.test(s);
      let model = '';
      if (isGood(ver) && (ver.length > prod.length || /lenovo|thinkpad|xiaoxin|yoga|legion|rog|asus|hp|dell|mac|surface/i.test(ver))) {
        model = ver;
      } else if (isGood(family) && family.length > prod.length) {
        model = family;
      } else if (isGood(prod)) {
        model = prod;
      }
      if (model && isGood(mfg) && !model.toLowerCase().includes(mfg.split(' ')[0].toLowerCase())) {
        model = `${mfg.split(' ')[0]} ${model}`;
      }
      cachedDeviceModel = model || fallback;
      return cachedDeviceModel;
    }
    if (process.platform === 'darwin') {
      const out = execFileSync('sysctl', ['-n', 'hw.model'], { timeout: 1000, encoding: 'utf8' }).trim();
      cachedDeviceModel = out || fallback;
      return cachedDeviceModel;
    }
  } catch {
    // ignore hardware query failure
  }
  cachedDeviceModel = fallback;
  return cachedDeviceModel;
}

function getFriendlyOsVersion(): string {
  if (process.platform === 'win32') {
    const rel = os.release();
    const build = Number(rel.split('.')[2] || 0);
    return build >= 22000 ? `Windows 11 (Build ${build})` : `Windows 10 (${rel})`;
  }
  if (process.platform === 'darwin') {
    const sysVer = typeof (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion === 'function'
      ? (process as NodeJS.Process & { getSystemVersion: () => string }).getSystemVersion()
      : os.release();
    return `macOS ${sysVer}`;
  }
  return `${process.platform} ${os.release()}`;
}

ipcMain.handle('get-platform-info', () => {
  const screenPermission =
    process.platform === 'darwin'
      ? systemPreferences.getMediaAccessStatus('screen')
      : 'granted';
  return {
    platform: process.platform,
    screenPermission,
    deviceModel: getHardwareModel(),
    appVersion: app.getVersion(),
    osVersion: getFriendlyOsVersion(),
  };
});

ipcMain.handle('get-settings', () => configStore.get());
ipcMain.handle('update-settings', (_ev, partial: Partial<AppSettings>) => configStore.update(partial));
ipcMain.handle('refresh-password', () => configStore.refreshPassword());
ipcMain.handle('upsert-saved-device', (_ev, device: SavedDevice) => configStore.upsertSavedDevice(device));
ipcMain.handle('remove-saved-device', (_ev, deviceId: string) => configStore.removeSavedDevice(deviceId));

ipcMain.handle('get-displays', async (): Promise<DisplaySourceInfo[]> => {
  const displays = screen.getAllDisplays();
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 320, height: 180 },
  });

  // Always enumerate every OS display from screen.getAllDisplays() even if desktopCapturer
  // collapses multiple monitors into a single "Entire screen" source on some drivers.
  return displays.map((matched, index) => {
    const src =
      sources.find((s) => s.display_id && s.display_id === String(matched.id)) ||
      sources[index];
    const scaleFactor = matched.scaleFactor || 1;
    const width = matched.bounds.width;
    const height = matched.bounds.height;

    return {
      id: src?.id || `screen:${matched.id}:${index}`,
      name: (matched as { label?: string }).label || src?.name || `显示器 ${index + 1}`,
      displayId: String(matched.id),
      width,
      height,
      scaleFactor,
      physicalWidth: Math.round(width * scaleFactor),
      physicalHeight: Math.round(height * scaleFactor),
      thumbnailDataUrl: src ? src.thumbnail.toDataURL() : '',
    };
  });
});

ipcMain.handle('start-local-signaling', async (_event, port: number) => {
  if (signalingHandle) {
    await signalingHandle.close();
    signalingHandle = null;
  }
  signalingHandle = await startSignalingServer(port || 9420);
  const ips = getLanIpv4Addresses();
  return {
    port: signalingHandle.port,
    urls: ips.map((ip) => `ws://${ip}:${signalingHandle!.port}`),
  };
});

ipcMain.handle('open-external', (_ev, url: string) => {
  if (url.startsWith('http://') || url.startsWith('https://')) {
    shell.openExternal(url);
  }
});

ipcMain.on('window-minimize', (ev) => {
  BrowserWindow.fromWebContents(ev.sender)?.minimize();
});

ipcMain.on('window-maximize-toggle', (ev) => {
  const win = BrowserWindow.fromWebContents(ev.sender);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});

ipcMain.on('window-close', (ev) => {
  BrowserWindow.fromWebContents(ev.sender)?.close();
});

let pendingSessionConfig: Record<string, unknown> | null = null;
let pendingSessionSignals: unknown[] = [];

ipcMain.handle('open-session-window', (_ev, info: Record<string, unknown>) => {
  pendingSessionConfig = info;
  pendingSessionSignals = [];
  if (sessionWindow && !sessionWindow.isDestroyed()) {
    sessionWindow.focus();
    sessionWindow.webContents.send('session-signal', { type: 'session-init', config: info });
    return;
  }
  const appIcon = path.join(__dirname, '..', '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  sessionWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { frame: false }),
    backgroundColor: '#000000',
    icon: appIcon,
    title: `XFreeDesk — ${String(info.hostName || '远程桌面')}`,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  sessionWindow.webContents.on('render-process-gone', (_ev, details) => {
    console.error('[sessionWindow] render-process-gone:', details.reason, details.exitCode);
  });
  sessionWindow.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      backgroundColor: '#000000',
      autoHideMenuBar: true,
    },
  }));
  sessionWindow.loadFile(path.join(__dirname, '..', 'renderer', 'session.html'));
  sessionWindow.webContents.once('did-finish-load', () => {
    if (!sessionWindow || sessionWindow.isDestroyed()) return;
    if (pendingSessionConfig) {
      sessionWindow.webContents.send('session-signal', { type: 'session-init', config: pendingSessionConfig });
    }
    while (pendingSessionSignals.length > 0) {
      sessionWindow.webContents.send('session-signal', pendingSessionSignals.shift());
    }
  });

  // Proactively watch local clipboard for copied files even before user switches back to session window,
  // using zero-spawn C++ buffer inspection when clipboard only holds text or is empty.
  let lastClipFileHint = '';
  const clipWatchInterval = setInterval(() => {
    if (!sessionWindow || sessionWindow.isDestroyed()) return;
    try {
      const fmts = clipboard.availableFormats();
      const hasFileFmt =
        fmts.includes('text/uri-list') ||
        (process.platform === 'darwin' && fmts.includes('public.file-url'));
      let fnwHex = '';
      let shellIdLen = 0;
      if (process.platform === 'win32') {
        try {
          const fnw = clipboard.readBuffer('FileNameW');
          if (fnw && fnw.length >= 4) fnwHex = fnw.toString('hex');
        } catch {
          /* ignore */
        }
        try {
          const sid = clipboard.readBuffer('Shell IDList Array');
          if (sid) shellIdLen = sid.length;
        } catch {
          /* ignore */
        }
      }
      if (!hasFileFmt && !fnwHex) {
        lastClipFileHint = '';
        return;
      }
      const nextHint = `${fmts.join(',')}|${fnwHex}|${shellIdLen}`;
      if (nextHint !== lastClipFileHint) {
        lastClipFileHint = nextHint;
        if (!sessionWindow.webContents.isLoading()) {
          sessionWindow.webContents.send('session-signal', { type: 'local-clipboard-files-changed' });
        }
      }
    } catch {
      /* ignore */
    }
  }, 350);

  sessionWindow.on('closed', () => {
    clearInterval(clipWatchInterval);
    for (const dw of detachedDisplayWindows.values()) {
      try { if (!dw.isDestroyed()) dw.close(); } catch { /* ignore */ }
    }
    detachedDisplayWindows.clear();
    sessionWindow = null;
    pendingSessionSignals = [];
    mainWindow?.webContents.send('session-ended-notify', null);
  });
});

ipcMain.handle('open-detached-display-window', (_ev, opts: {
  displayId: string;
  displayIndex: number;
  name: string;
  res: string;
  hostName: string;
  wsPort: number;
  screenX: number;
  screenY: number;
}) => {
  const existing = detachedDisplayWindows.get(opts.displayId);
  if (existing && !existing.isDestroyed()) {
    existing.focus();
    return true;
  }
  const winW = 1280;
  const winH = 720;
  const x = Math.round((opts.screenX || 200) - winW / 2);
  const y = Math.max(0, Math.round((opts.screenY || 120) - 24));
  const dw = new BrowserWindow({
    width: winW,
    height: winH,
    x,
    y,
    minWidth: 640,
    minHeight: 360,
    title: `${opts.hostName || '远程设备'} - ${opts.name} (${opts.res})`,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  dw.setMenuBarVisibility(false);
  detachedDisplayWindows.set(opts.displayId, dw);
  dw.loadFile(path.join(__dirname, '..', 'renderer', 'session-detached.html'), {
    query: {
      wsPort: String(opts.wsPort),
      displayIndex: String(opts.displayIndex),
      displayId: opts.displayId,
      name: opts.name,
      res: opts.res,
      hostName: opts.hostName || '远程设备',
    },
  });
  dw.on('closed', () => {
    detachedDisplayWindows.delete(opts.displayId);
    if (sessionWindow && !sessionWindow.isDestroyed()) {
      sessionWindow.webContents.send('session-signal', {
        type: 'detached-display-closed',
        displayId: opts.displayId,
      });
    }
  });
  return true;
});

ipcMain.on('focus-main-window', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

ipcMain.on('close-session-window', () => {
  if (sessionWindow && !sessionWindow.isDestroyed()) {
    sessionWindow.close();
  }
});

ipcMain.on('session-signal-to-viewer', (_ev, msg: any) => {
  if (sessionWindow && !sessionWindow.isDestroyed()) {
    if (msg?.type === 'open-file-drawer' || msg?.type === 'focus-session') {
      sessionWindow.show();
      sessionWindow.focus();
    }
    if (sessionWindow.webContents.isLoading()) {
      pendingSessionSignals.push(msg);
    } else {
      sessionWindow.webContents.send('session-signal', msg);
    }
  } else {
    pendingSessionSignals.push(msg);
  }
});

ipcMain.on('session-signal-to-host', (_ev, msg: unknown) => {
  mainWindow?.webContents.send('session-signal-out', msg);
});

ipcMain.on('session-ended', (_ev, record: unknown) => {
  mainWindow?.webContents.send('session-ended-notify', record);
});

ipcMain.handle('show-host-hud', (_ev, info: { viewerName: string; viewerId: string }) => {
  showHostHud(info?.viewerName || '远程设备', info?.viewerId || '');
});

ipcMain.handle('hide-host-hud', () => {
  hideHostHud();
});

ipcMain.handle('show-privacy-screen', (_ev, opts: { style?: string; customText?: string; customImage?: string }) => {
  showPrivacyScreen(opts || {});
});

ipcMain.handle('hide-privacy-screen', () => {
  hidePrivacyScreen();
});

ipcMain.handle('pick-privacy-image', async () => {
  const res = await dialog.showOpenDialog({
    title: '选择隐私屏背景图片',
    properties: ['openFile'],
    filters: [{ name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const fp = res.filePaths[0];
  try {
    const st = fs.statSync(fp);
    if (st.size > 8 * 1024 * 1024) return null;
    const ext = path.extname(fp).toLowerCase().replace('.', '') || 'png';
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    const b64 = fs.readFileSync(fp).toString('base64');
    return `data:image/${mime};base64,${b64}`;
  } catch {
    return null;
  }
});

ipcMain.on('hud-disconnect-host', () => {
  mainWindow?.webContents.send('host-force-disconnect');
  hideHostHud();
});

ipcMain.handle('get-app-version', () => app.getVersion());

ipcMain.handle('check-for-updates', async () => {
  if (!app.isPackaged) {
    return { ok: false, devMode: true, message: '开发模式下请使用打包后的客户端检查更新' };
  }
  pendingAutoDownload = false;
  if (process.platform === 'darwin') {
    await checkMacUpdate();
  } else {
    await autoUpdater.checkForUpdates();
  }
  return { ok: true };
});

ipcMain.handle('download-update', async () => {
  if (!app.isPackaged) {
    return { ok: false, devMode: true, message: '开发模式下请使用打包后的客户端在线更新' };
  }
  if (process.platform === 'darwin') {
    if (!lastAvailableVersion) {
      pendingAutoDownload = true;
      await checkMacUpdate();
    } else {
      await downloadMacUpdate();
    }
    return { ok: true };
  }
  if (!lastAvailableVersion) {
    pendingAutoDownload = true;
    await autoUpdater.checkForUpdates();
  } else {
    await autoUpdater.downloadUpdate();
  }
  return { ok: true };
});

ipcMain.handle('install-update', () => {
  if (process.platform === 'darwin' && macDownloadedDmgPath && fs.existsSync(macDownloadedDmgPath)) {
    const dmg = macDownloadedDmgPath;
    const mnt = `/tmp/xfreedesk_upd_${Date.now()}`;
    const sh = [
      'sleep 1',
      `mkdir -p "${mnt}"`,
      `if hdiutil attach "${dmg}" -nobrowse -quiet -mountpoint "${mnt}"; then`,
      `  if ditto "${mnt}/XFreeDesk.app" "/Applications/XFreeDesk.app"; then`,
      '    xattr -cr "/Applications/XFreeDesk.app" 2>/dev/null || true',
      `    hdiutil detach "${mnt}" -quiet || true`,
      '    open -a "/Applications/XFreeDesk.app"',
      '  else',
      `    hdiutil detach "${mnt}" -quiet || true`,
      `    open "${dmg}"`,
      '  fi',
      'else',
      `  open "${dmg}"`,
      'fi',
    ].join('; ');
    const child = spawn('/bin/sh', ['-c', sh], { detached: true, stdio: 'ignore' });
    child.unref();
    setImmediate(() => app.exit(0));
    return;
  }
  setImmediate(() => {
    autoUpdater.quitAndInstall(true, true);
  });
});

ipcMain.handle('send-wol', (_ev, macAddress: string) => {
  const cleanMac = macAddress.replace(/[^a-fA-F0-9]/g, '');
  if (cleanMac.length !== 12) {
    throw new Error('MAC 地址格式无效（需 12 位十六进制字符）');
  }
  const macBytes = Buffer.from(cleanMac, 'hex');
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return new Promise<void>((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    socket.once('error', (err) => {
      socket.close();
      reject(err);
    });
    socket.bind(() => {
      socket.setBroadcast(true);
      socket.send(packet, 0, packet.length, 9, '255.255.255.255', (err) => {
        socket.close();
        if (err) reject(err);
        else resolve();
      });
    });
  });
});

ipcMain.handle('stop-local-signaling', async () => {
  if (signalingHandle) {
    await signalingHandle.close();
    signalingHandle = null;
  }
});

function stopNativeCaptureProc(): void {
  if (captureProc) {
    const p = captureProc;
    captureProc = null;
    try { p.stdin?.end(); } catch { /* ignore */ }
    setTimeout(() => {
      try { if (!p.killed) p.kill(); } catch { /* ignore */ }
    }, 300);
  }
}

ipcMain.handle('start-native-capture', async (_ev, opts: { displayId: string; maxFrameRate: number }) => {
  stopNativeCaptureProc();
  if (process.platform !== 'win32') return { ok: false };
  const unpacked = path.join(__dirname, '..', '..', 'assets', 'bin', 'win32', 'XFreeDeskCapture.exe').replace('app.asar', 'app.asar.unpacked');
  if (!fs.existsSync(unpacked)) return { ok: false };

  const displays = screen.getAllDisplays();
  const target = displays.find((d) => String(d.id) === opts.displayId) || screen.getPrimaryDisplay();
  const physRect = screen.dipToScreenRect(null, target.bounds);
  const monX = physRect.x;
  const monY = physRect.y;
  const port = 19500 + Math.floor(Math.random() * 400);

  return new Promise((resolve) => {
    let settled = false;
    const proc = spawn(
      unpacked,
      ['--port', String(port), '--x', String(monX), '--y', String(monY), '--fps', String(opts.maxFrameRate || 60)],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
    );
    captureProc = proc;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        stopNativeCaptureProc();
        resolve({ ok: false });
      }
    }, 6000);

    proc.stdout?.on('data', (d) => {
      const line = d.toString();
      const m = line.match(/READY:(\d+):(\d+):(\d+)/);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: true, port: Number(m[1]), width: Number(m[2]), height: Number(m[3]) });
      }
    });
    proc.on('exit', () => {
      if (captureProc === proc) captureProc = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false });
      }
    });
  });
});

ipcMain.handle('stop-native-capture', () => {
  stopNativeCaptureProc();
});

let nativeCoreProc: ChildProcess | null = null;

function stopNativeCoreProc(): void {
  if (nativeCoreProc) {
    const p = nativeCoreProc;
    nativeCoreProc = null;
    try {
      p.stdin?.write(`${JSON.stringify({ type: 'quit' })}\n`);
      p.stdin?.end();
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      try { if (!p.killed) p.kill(); } catch { /* ignore */ }
    }, 300);
  }
}

function resolveNativeCoreBinary(): string | null {
  const plat = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const exe = process.platform === 'win32' ? 'xfreedesk-core.exe' : 'xfreedesk-core';
  const candidates = [
    path.join(__dirname, '..', '..', 'assets', 'bin', plat, exe).replace('app.asar', 'app.asar.unpacked'),
    path.join(__dirname, '..', '..', 'native', 'rust-core', 'target', 'release', exe),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      if (process.platform !== 'win32') {
        try { fs.chmodSync(c, 0o755); } catch { /* ignore */ }
      }
      return c;
    }
  }
  return null;
}

ipcMain.handle('start-native-core', async (_ev, opts: {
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
}) => {
  stopNativeCoreProc();
  const binPath = resolveNativeCoreBinary();
  if (!binPath) return { ok: false, error: 'binary-not-found' };

  const args = [
    '--mode', opts.mode,
    '--session', opts.sessionId,
    '--secret', opts.secret,
    '--relay-ws', opts.relayWsUrl,
    '--udp-relay', opts.udpRelay || '39.97.175.255:9421',
    '--stun', opts.stunAddr || '39.97.175.255:3478',
    '--display', String(opts.displayIndex ?? 0),
    '--fps', String(opts.maxFps || 60),
    '--bitrate', String(opts.bitrateKbps || 16000),
  ];

  return new Promise<{ ok: boolean; localWsPort?: number; error?: string }>((resolve) => {
    let settled = false;
    const proc = spawn(binPath, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    nativeCoreProc = proc;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        stopNativeCoreProc();
        resolve({ ok: false, error: 'timeout' });
      }
    }, 6000);

    if (opts.mode === 'host') {
      if (process.platform === 'darwin') {
        try { systemPreferences.isTrustedAccessibilityClient(true); } catch { /* ignore */ }
      }
      const allDisplays = screen.getAllDisplays();
      const ordered = (opts.displayIds && opts.displayIds.length > 0)
        ? opts.displayIds.map((id) => allDisplays.find((d) => String(d.id) === id)).filter((d): d is Electron.Display => Boolean(d))
        : allDisplays;
      const list = ordered.length > 0 ? ordered : allDisplays;
      const rects = list.map((d) => {
        if (process.platform === 'win32') {
          const r = screen.dipToScreenRect(null, d.bounds);
          return [r.x, r.y, r.width, r.height];
        }
        return [d.bounds.x, d.bounds.y, d.bounds.width, d.bounds.height];
      });
      try {
        proc.stdin?.write(`${JSON.stringify({ type: 'display-rects', rects })}\n`);
      } catch {
        /* ignore */
      }
    }

    let stdoutBuf = '';
    proc.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8');
      let nl = stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).trim();
        stdoutBuf = stdoutBuf.slice(nl + 1);
        if (line.startsWith('READY:')) {
          const port = Number(line.slice(6).trim());
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ ok: true, localWsPort: port });
          }
        } else if (line.startsWith('ENDPOINTS:')) {
          try {
            const parsed = JSON.parse(line.slice(10));
            if (Array.isArray(parsed) && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('native-core-endpoints', parsed);
            }
          } catch {
            /* ignore */
          }
        } else if (line.startsWith('CLIPBOARD_TEXT:')) {
          try {
            const text = JSON.parse(line.slice(15));
            if (typeof text === 'string' && text.length > 0) clipboard.writeText(text);
          } catch {
            /* ignore */
          }
        }
        nl = stdoutBuf.indexOf('\n');
      }
    });

    proc.stderr?.on('data', (d: Buffer) => {
      console.error('[xfreedesk-core]', d.toString('utf8').trim());
    });

    proc.on('exit', () => {
      if (nativeCoreProc === proc) nativeCoreProc = null;
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: 'exited' });
      }
    });
  });
});

ipcMain.on('send-native-core-cmd', (_ev, cmd: unknown) => {
  if (nativeCoreProc && nativeCoreProc.stdin && !nativeCoreProc.stdin.destroyed) {
    try {
      nativeCoreProc.stdin.write(`${JSON.stringify(cmd)}\n`);
    } catch {
      /* ignore */
    }
  }
});

ipcMain.handle('stop-native-core', () => {
  stopNativeCoreProc();
});

ipcMain.handle('input-start', (_event, displayId: string) => {
  if (process.platform === 'darwin') {
    try { systemPreferences.isTrustedAccessibilityClient(true); } catch { /* ignore */ }
  }
  const displays = screen.getAllDisplays();
  const toBounds = (d: Electron.Display) => {
    if (process.platform === 'win32') {
      const r = screen.dipToScreenRect(null, d.bounds);
      return { x: r.x, y: r.y, width: r.width, height: r.height, scaleFactor: 1 };
    }
    return { x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height, scaleFactor: d.scaleFactor || 1 };
  };
  const allMap = new Map<string, { x: number; y: number; width: number; height: number; scaleFactor: number }>();
  for (const d of displays) {
    allMap.set(String(d.id), toBounds(d));
  }
  inputController.setAllDisplayBounds(allMap);
  const target = displays.find((d) => String(d.id) === displayId) || screen.getPrimaryDisplay();
  inputController.setTargetBounds(toBounds(target));
  inputController.start();
  inputController.setCursorHidden(true);
});

ipcMain.handle('input-stop', () => {
  inputController.setCursorHidden(false);
});

ipcMain.on('input-event', (_event, payload: RemoteInputEvent) => {
  if (payload.type === 'clipboard-sync') {
    clipboard.writeText(payload.text);
    return;
  }
  inputController.handleEvent(payload);
});

ipcMain.handle('read-clipboard', () => clipboard.readText());
ipcMain.handle('write-clipboard', (_ev, text: string) => {
  clipboard.writeText(text);
});

async function readClipboardFilePathsFast(): Promise<string[]> {
  if (process.platform === 'win32') {
    const directPaths: string[] = [];
    try {
      const buf = clipboard.readBuffer('FileNameW');
      if (buf && buf.length >= 4) {
        const decoded = buf.toString('utf16le').replace(/\0+$/, '').trim();
        if (decoded && fs.existsSync(decoded)) directPaths.push(decoded);
      }
    } catch {
      // ignore
    }
    let hasUriList = false;
    try {
      hasUriList = clipboard.availableFormats().includes('text/uri-list');
    } catch {
      // ignore
    }
    // Instant 0ms fast-exit when clipboard only holds plain text / image (no explorer file drop)
    if (!hasUriList && directPaths.length === 0) {
      return [];
    }
    const binPath = resolveNativeCoreBinary();
    if (binPath) {
      return new Promise((resolve) => {
        execFile(binPath, ['--read-clipboard-files'], { windowsHide: true, timeout: 2000 }, (err, stdout) => {
          if (!err && stdout && stdout.trim()) {
            try {
              const parsed = JSON.parse(stdout.trim());
              if (Array.isArray(parsed)) {
                return resolve(
                  Array.from(new Set([...parsed.filter((s): s is string => typeof s === 'string' && Boolean(s.trim())), ...directPaths]))
                );
              }
            } catch {
              // fallback
            }
          }
          resolve(directPaths);
        });
      });
    }
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$f = [System.Windows.Forms.Clipboard]::GetFileDropList()',
      '$list = if ($f -and $f.Count -gt 0) { @($f | ForEach-Object { [string]$_ }) } else { @() }',
      'if ($list.Count -gt 0) {',
      '  $json = $list | ConvertTo-Json -Compress',
      '  if ($list.Count -eq 1) { $json = "[" + $json + "]" }',
      '  [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))',
      '}',
    ].join('; ');
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
        if (!err && stdout && stdout.trim()) {
          try {
            const parsed = JSON.parse(Buffer.from(stdout.trim(), 'base64').toString('utf8'));
            if (Array.isArray(parsed)) {
              return resolve(Array.from(new Set([...parsed.filter((s) => typeof s === 'string' && s.trim()), ...directPaths])));
            }
          } catch {
            // fallback
          }
        }
        resolve(directPaths);
      });
    });
  }
  if (process.platform === 'darwin') {
    try {
      const raw = clipboard.read('public.file-url');
      if (!raw) return [];
      return raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const stripped = line.replace(/^file:\/\//, '');
          try { return decodeURIComponent(stripped); } catch { return stripped; }
        });
    } catch {
      return [];
    }
  }
  return [];
}

async function collectClipboardFiles(includeBytes: true): Promise<Array<{ name: string; size: number; bytes: Uint8Array }>>;
async function collectClipboardFiles(includeBytes: false): Promise<Array<{ name: string; size: number; path: string }>>;
async function collectClipboardFiles(includeBytes: boolean): Promise<Array<any>> {
  const paths = await readClipboardFilePathsFast();
  const out: Array<any> = [];
  for (const p of paths.slice(0, 10)) {
    try {
      const st = fs.statSync(p);
      if (!st.isFile()) continue;
      if (includeBytes) {
        const buf = fs.readFileSync(p);
        out.push({ name: path.basename(p), size: buf.byteLength, bytes: new Uint8Array(buf) });
      } else {
        out.push({ name: path.basename(p), size: st.size, path: p });
      }
    } catch {
      // ignore inaccessible file
    }
  }
  return out;
}

ipcMain.handle('read-clipboard-file-meta', () => collectClipboardFiles(false));

ipcMain.handle('read-clipboard-files', () => collectClipboardFiles(true));

ipcMain.handle('save-paste-temp-file', (_ev, fileName: string, bytes: Uint8Array) => {
  const safeBase = path.basename(fileName) || 'pasted-file';
  const pasteDir = path.join(os.tmpdir(), 'xfreedesk-paste');
  fs.mkdirSync(pasteDir, { recursive: true });
  const targetPath = path.join(pasteDir, safeBase);
  fs.writeFileSync(targetPath, Buffer.from(bytes));
  return targetPath;
});

ipcMain.handle('write-clipboard-files', async (_ev, filePaths: string[]) => {
  const valid = (filePaths || []).filter((p) => p && fs.existsSync(p));
  if (valid.length === 0) return false;
  if (process.platform === 'win32') {
    const binPath = resolveNativeCoreBinary();
    if (binPath) {
      return new Promise<boolean>((resolve) => {
        execFile(binPath, ['--write-clipboard-files', ...valid], { windowsHide: true, timeout: 2000 }, (err) => resolve(!err));
      });
    }
    const b64Paths = Buffer.from(JSON.stringify(valid), 'utf8').toString('base64');
    return new Promise<boolean>((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-STA',
          '-Command',
          `Add-Type -AssemblyName System.Windows.Forms; $arr = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64Paths}')) | ConvertFrom-Json; $col = New-Object System.Collections.Specialized.StringCollection; foreach ($p in $arr) { [void]$col.Add($p) }; [System.Windows.Forms.Clipboard]::SetFileDropList($col)`,
        ],
        { windowsHide: true, timeout: 3000 },
        (err) => resolve(!err)
      );
    });
  }
  return false;
});

ipcMain.handle('save-received-file', (_ev, fileName: string, bytes: Uint8Array, relativePath?: string, targetDir?: string) => {
  let baseDir = path.resolve(app.getPath('downloads'));
  if (targetDir && typeof targetDir === 'string') {
    const candidateBase = path.resolve(targetDir);
    try {
      if (fs.existsSync(candidateBase) && fs.statSync(candidateBase).isDirectory()) {
        baseDir = candidateBase;
      }
    } catch {
      // fallback to downloads
    }
  }
  const safeBase = path.basename(fileName) || 'received-file';
  let targetPath = path.join(baseDir, safeBase);

  if (relativePath && typeof relativePath === 'string') {
    const parts = relativePath
      .split(/[\\/]+/)
      .map((s) => s.trim())
      .filter((s) => s && s !== '.' && s !== '..');
    if (parts.length > 0) {
      const candidate = path.resolve(baseDir, ...parts);
      if (candidate.startsWith(baseDir + path.sep)) {
        targetPath = candidate;
      }
    }
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (fs.existsSync(targetPath)) {
    const ext = path.extname(targetPath);
    const stem = path.basename(targetPath, ext);
    targetPath = path.join(path.dirname(targetPath), `${stem}_${Date.now()}${ext}`);
  }
  fs.writeFileSync(targetPath, Buffer.from(bytes));
  return targetPath;
});

ipcMain.handle('list-dir-recursive', (_ev, dirPath: string) => {
  const rootDir = path.resolve(dirPath);
  if (!fs.existsSync(rootDir)) return [];
  const rootName = path.basename(rootDir) || 'folder';
  const results: Array<{ fullPath: string; relativePath: string; size: number }> = [];
  const maxFiles = 2000;

  const walk = (currentDir: string, relPrefix: string) => {
    if (results.length >= maxFiles) return;
    let items: fs.Dirent[] = [];
    try {
      items = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (results.length >= maxFiles) break;
      if (item.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, item.name);
      const relPath = `${relPrefix}/${item.name}`;
      if (item.isDirectory()) {
        walk(fullPath, relPath);
      } else if (item.isFile()) {
        let size = 0;
        try {
          size = fs.statSync(fullPath).size;
        } catch {
          // ignore
        }
        results.push({ fullPath, relativePath: relPath, size });
      }
    }
  };

  walk(rootDir, rootName);
  return results;
});

ipcMain.handle('show-item-in-folder', (_ev, filePath: string) => {
  shell.showItemInFolder(filePath);
});

ipcMain.handle('delete-local-paths', async (_ev, paths: string[]) => {
  if (!Array.isArray(paths)) return { deleted: 0 };
  let deleted = 0;
  for (const rawPath of paths) {
    if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
    const resolved = path.resolve(rawPath);
    if (resolved === path.parse(resolved).root) continue;
    if (!fs.existsSync(resolved)) continue;
    try {
      await shell.trashItem(resolved);
      deleted += 1;
    } catch {
      try {
        fs.rmSync(resolved, { recursive: true, force: true });
        deleted += 1;
      } catch {
        // ignore permission-denied
      }
    }
  }
  return { deleted };
});

ipcMain.handle('list-local-dir', (_ev, dirPath?: string) => {
  let drives: string[] = [];
  if (process.platform === 'win32') {
    for (let code = 65; code <= 90; code++) {
      const root = `${String.fromCharCode(code)}:\\`;
      try {
        if (fs.existsSync(root)) drives.push(root);
      } catch {
        // ignore inaccessible drive
      }
    }
  } else {
    drives = ['/'];
  }

  let normalizedInput = dirPath ? dirPath.trim() : '';
  if (process.platform === 'win32' && /^[A-Za-z]:$/.test(normalizedInput)) {
    normalizedInput += '\\';
  }

  const targetDir =
    normalizedInput && fs.existsSync(normalizedInput)
      ? path.resolve(normalizedInput)
      : app.getPath('documents');
  const parent = path.dirname(targetDir);
  const parentPath = parent !== targetDir ? parent : null;
  const rawNames = fs.readdirSync(targetDir, { withFileTypes: true });
  const entries = rawNames
    .filter((d) => !d.name.startsWith('.'))
    .map((d) => {
      const fullPath = path.join(targetDir, d.name);
      let size = 0;
      let mtimeMs = 0;
      try {
        const st = fs.statSync(fullPath);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        // ignore permission-restricted entries
      }
      return {
        name: d.name,
        isDirectory: d.isDirectory(),
        size,
        mtimeMs,
        fullPath,
      };
    })
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name))
    .slice(0, 200);

  return { currentPath: targetDir, parentPath, drives, entries };
});

ipcMain.handle('read-local-file', (_ev, filePath: string) => {
  const resolved = path.resolve(filePath);
  const buf = fs.readFileSync(resolved);
  return {
    name: path.basename(resolved),
    size: buf.byteLength,
    bytes: new Uint8Array(buf),
  };
});
