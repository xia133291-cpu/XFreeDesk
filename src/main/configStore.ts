import { app } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { AppSettings, SavedDevice } from '../shared/types';

function randomNineDigitId(): string {
  return String(Math.floor(100000000 + Math.random() * 900000000));
}

export function generateTempPassword(length = 6): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < length; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export class ConfigStore {
  private filePath: string;
  private settings: AppSettings;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'native-remote-config.json');
    this.settings = this.load();
  }

  private getDefaults(): AppSettings {
    return {
      deviceId: randomNineDigitId(),
      deviceName: os.hostname(),
      tempPassword: generateTempPassword(),
      allowRemoteControl: true,
      allowRemoteInput: true,
      enableAudio: true,
      requireConfirm: false,
      allowClipboard: true,
      autoLockOnDisconnect: false,
      signalingUrl: 'ws://39.97.175.255:9420',
      turnServer: { urls: '', username: '', credential: '' },
      defaultQuality: 'native-ultra',
      savedDevices: [],
      sessionHistory: [],
      recentAccounts: [],
      themeColor: 'blue',
      themeMode: 'light',
      userAccount: {
        loggedIn: false,
        displayName: '林晨',
        identifier: 'lin.chen@freedesk.cn',
        authMethod: 'email',
        remember: true,
      },
    };
  }

  private load(): AppSettings {
    const defaults = this.getDefaults();
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as Partial<AppSettings>;
        const migratedUrl = raw.signalingUrl && raw.signalingUrl.includes('121.41.198.211')
          ? raw.signalingUrl.replace(/121\.41\.198\.211/g, '39.97.175.255')
          : raw.signalingUrl;
        return {
          ...defaults,
          ...raw,
          signalingUrl: migratedUrl || defaults.signalingUrl,
          tempPassword: raw.tempPassword || generateTempPassword(),
          turnServer: { ...defaults.turnServer, ...(raw.turnServer || {}) },
          savedDevices: Array.isArray(raw.savedDevices) ? raw.savedDevices : [],
          sessionHistory: Array.isArray(raw.sessionHistory) ? raw.sessionHistory : [],
          recentAccounts: Array.isArray(raw.recentAccounts) ? raw.recentAccounts : [],
          userAccount: { ...defaults.userAccount, ...(raw.userAccount || {}) },
        };
      }
    } catch {
      // Fallback to defaults if config file is corrupted
    }
    this.saveToDisk(defaults);
    return defaults;
  }

  private saveToDisk(data: AppSettings): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2), 'utf-8');
  }

  public get(): AppSettings {
    return this.settings;
  }

  public update(partial: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...partial,
      turnServer: partial.turnServer
        ? { ...this.settings.turnServer, ...partial.turnServer }
        : this.settings.turnServer,
    };
    this.saveToDisk(this.settings);
    return this.settings;
  }

  public refreshPassword(): string {
    const pwd = generateTempPassword();
    this.update({ tempPassword: pwd });
    return pwd;
  }

  public upsertSavedDevice(device: SavedDevice): SavedDevice[] {
    const existing = this.settings.savedDevices.filter((d) => d.deviceId !== device.deviceId);
    const updated = [device, ...existing].slice(0, 20);
    this.update({ savedDevices: updated });
    return updated;
  }

  public removeSavedDevice(deviceId: string): SavedDevice[] {
    const updated = this.settings.savedDevices.filter((d) => d.deviceId !== deviceId);
    this.update({ savedDevices: updated });
    return updated;
  }
}
