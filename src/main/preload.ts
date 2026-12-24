import { contextBridge, ipcRenderer } from 'electron';
import type { AppSettings, DisplaySourceInfo, RemoteInputEvent, SavedDevice } from '../shared/types';

contextBridge.exposeInMainWorld('remoteApi', {
  platform: process.platform,
  getPlatformInfo: (): Promise<{
    platform: string;
    screenPermission: string;
    deviceModel?: string;
    appVersion?: string;
    osVersion?: string;
  }> =>
    ipcRenderer.invoke('get-platform-info'),
  getDisplays: (): Promise<DisplaySourceInfo[]> =>
    ipcRenderer.invoke('get-displays'),
  getSettings: (): Promise<AppSettings> =>
    ipcRenderer.invoke('get-settings'),
  updateSettings: (partial: Partial<AppSettings>): Promise<AppSettings> =>
    ipcRenderer.invoke('update-settings', partial),
  refreshPassword: (): Promise<string> =>
    ipcRenderer.invoke('refresh-password'),
  upsertSavedDevice: (device: SavedDevice): Promise<SavedDevice[]> =>
    ipcRenderer.invoke('upsert-saved-device', device),
  removeSavedDevice: (deviceId: string): Promise<SavedDevice[]> =>
    ipcRenderer.invoke('remove-saved-device', deviceId),
  startLocalSignaling: (port: number): Promise<{ port: number; urls: string[] }> =>
    ipcRenderer.invoke('start-local-signaling', port),
  stopLocalSignaling: (): Promise<void> =>
    ipcRenderer.invoke('stop-local-signaling'),
  startInputController: (displayId: string): Promise<void> =>
    ipcRenderer.invoke('input-start', displayId),
  stopInputController: (): Promise<void> =>
    ipcRenderer.invoke('input-stop'),
  sendInputEvent: (event: RemoteInputEvent): void => {
    ipcRenderer.send('input-event', event);
  },
  readClipboard: (): Promise<string> =>
    ipcRenderer.invoke('read-clipboard'),
  writeClipboard: (text: string): Promise<void> =>
    ipcRenderer.invoke('write-clipboard', text),
  saveReceivedFile: (fileName: string, bytes: Uint8Array, relativePath?: string, targetDir?: string): Promise<string> =>
    ipcRenderer.invoke('save-received-file', fileName, bytes, relativePath, targetDir),
  listDirRecursive: (dirPath: string): Promise<Array<{ fullPath: string; relativePath: string; size: number }>> =>
    ipcRenderer.invoke('list-dir-recursive', dirPath),
  showItemInFolder: (filePath: string): Promise<void> =>
    ipcRenderer.invoke('show-item-in-folder', filePath),
  deleteLocalPaths: (paths: string[]): Promise<{ deleted: number }> =>
    ipcRenderer.invoke('delete-local-paths', paths),
  listLocalDir: (dirPath?: string): Promise<{
    currentPath: string;
    parentPath: string | null;
    entries: Array<{ name: string; isDirectory: boolean; size: number; mtimeMs: number; fullPath: string }>;
  }> => ipcRenderer.invoke('list-local-dir', dirPath),
  readLocalFile: (filePath: string): Promise<{ name: string; size: number; bytes: Uint8Array }> =>
    ipcRenderer.invoke('read-local-file', filePath),
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke('open-external', url),
  minimizeWindow: (): void => ipcRenderer.send('window-minimize'),
  toggleMaximizeWindow: (): void => ipcRenderer.send('window-maximize-toggle'),
  closeWindow: (): void => ipcRenderer.send('window-close'),
  sendWol: (macAddress: string): Promise<void> => ipcRenderer.invoke('send-wol', macAddress),
  getAppVersion: (): Promise<string> => ipcRenderer.invoke('get-app-version'),
  checkForUpdates: (): Promise<{ ok: boolean; devMode?: boolean; message?: string }> =>
    ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('download-update'),
  installUpdate: (): void => ipcRenderer.invoke('install-update') as unknown as void,
  onUpdateStatus: (cb: (status: { state: string; version?: string; percent?: number; message?: string }) => void): void => {
    ipcRenderer.on('update-status', (_ev, data) => cb(data));
  },
  showHostHud: (info: { viewerName: string; viewerId: string }): Promise<void> =>
    ipcRenderer.invoke('show-host-hud', info),
  hideHostHud: (): Promise<void> => ipcRenderer.invoke('hide-host-hud'),
  hudDisconnectHost: (): void => ipcRenderer.send('hud-disconnect-host'),
  onHostForceDisconnect: (cb: () => void): void => {
    ipcRenderer.on('host-force-disconnect', () => cb());
  },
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
  }): Promise<void> => ipcRenderer.invoke('open-session-window', info),
  focusMainWindow: (): void => ipcRenderer.send('focus-main-window'),
  closeSessionWindow: (): void => ipcRenderer.send('close-session-window'),
  openDetachedDisplayWindow: (opts: {
    displayId: string;
    displayIndex: number;
    name: string;
    res: string;
    hostName: string;
    wsPort: number;
    screenX: number;
    screenY: number;
  }): Promise<boolean> => ipcRenderer.invoke('open-detached-display-window', opts),
  sendToSessionWindow: (msg: unknown): void => ipcRenderer.send('session-signal-to-viewer', msg),
  onSessionSignal: (cb: (msg: unknown) => void): void => {
    ipcRenderer.on('session-signal', (_ev, data) => cb(data));
  },
  sendFromSessionWindow: (msg: unknown): void => ipcRenderer.send('session-signal-to-host', msg),
  onSessionSignalOut: (cb: (msg: unknown) => void): void => {
    ipcRenderer.on('session-signal-out', (_ev, data) => cb(data));
  },
  notifySessionEnded: (record: unknown): void => ipcRenderer.send('session-ended', record),
  onSessionEndedNotify: (cb: (record: unknown) => void): void => {
    ipcRenderer.on('session-ended-notify', (_ev, data) => cb(data));
  },
  readClipboardFileMeta: (): Promise<Array<{ name: string; size: number; path: string }>> =>
    ipcRenderer.invoke('read-clipboard-file-meta'),
  readClipboardFiles: (): Promise<Array<{ name: string; size: number; bytes: Uint8Array }>> =>
    ipcRenderer.invoke('read-clipboard-files'),
  savePasteTempFile: (fileName: string, bytes: Uint8Array): Promise<string> =>
    ipcRenderer.invoke('save-paste-temp-file', fileName, bytes),
  writeClipboardFiles: (filePaths: string[]): Promise<boolean> =>
    ipcRenderer.invoke('write-clipboard-files', filePaths),
  startNativeCapture: (opts: { displayId: string; maxFrameRate: number }): Promise<{ ok: boolean; port?: number; width?: number; height?: number }> =>
    ipcRenderer.invoke('start-native-capture', opts),
  stopNativeCapture: (): Promise<void> => ipcRenderer.invoke('stop-native-capture'),
  onHostCursorShape: (cb: (shape: string) => void): void => {
    ipcRenderer.on('host-cursor-shape', (_ev, shape) => cb(shape));
  },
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
  }): Promise<{ ok: boolean; localWsPort?: number; error?: string }> =>
    ipcRenderer.invoke('start-native-core', opts),
  sendNativeCoreCmd: (cmd: unknown): void => ipcRenderer.send('send-native-core-cmd', cmd),
  stopNativeCore: (): Promise<void> => ipcRenderer.invoke('stop-native-core'),
  onNativeCoreEndpoints: (cb: (endpoints: string[]) => void): void => {
    ipcRenderer.on('native-core-endpoints', (_ev, endpoints) => cb(endpoints));
  },
  showPrivacyScreen: (opts: { style?: string; customText?: string; customImage?: string }): Promise<void> =>
    ipcRenderer.invoke('show-privacy-screen', opts),
  hidePrivacyScreen: (): Promise<void> => ipcRenderer.invoke('hide-privacy-screen'),
  pickPrivacyImage: (): Promise<string | null> => ipcRenderer.invoke('pick-privacy-image'),
});
