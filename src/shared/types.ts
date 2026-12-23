export type QualityPresetId = 'native-ultra' | 'balanced-60' | 'crisp-30' | 'smooth-low';

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  shortLabel: string;
  maxBitrateKbps: number;
  maxFramerate: number;
  preferredCodec: 'VP9' | 'H264';
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  'native-ultra': {
    id: 'native-ultra',
    label: '原画质 (Native 60fps / 50Mbps)',
    shortLabel: '原画',
    maxBitrateKbps: 50000,
    maxFramerate: 60,
    preferredCodec: 'VP9',
  },
  'balanced-60': {
    id: 'balanced-60',
    label: '超清高刷 (60fps / 20Mbps)',
    shortLabel: '超清',
    maxBitrateKbps: 20000,
    maxFramerate: 60,
    preferredCodec: 'H264',
  },
  'crisp-30': {
    id: 'crisp-30',
    label: '高清办公 (30fps / 10Mbps)',
    shortLabel: '高清',
    maxBitrateKbps: 10000,
    maxFramerate: 30,
    preferredCodec: 'VP9',
  },
  'smooth-low': {
    id: 'smooth-low',
    label: '流畅省流 (30fps / 4Mbps)',
    shortLabel: '流畅',
    maxBitrateKbps: 4000,
    maxFramerate: 30,
    preferredCodec: 'H264',
  },
};

export interface DisplaySourceInfo {
  id: string;
  name: string;
  displayId: string;
  width: number;
  height: number;
  scaleFactor: number;
  physicalWidth: number;
  physicalHeight: number;
  thumbnailDataUrl: string;
}

export interface IceServerConfig {
  urls: string;
  username?: string;
  credential?: string;
}

export interface SavedDevice {
  deviceId: string;
  alias: string;
  platform: string;
  lastConnectedAt: number;
  favorite?: boolean;
  macAddress?: string;
  savedPassword?: string;
}

export interface SessionRecord {
  deviceId: string;
  deviceName: string;
  platform: string;
  startedAt: number;
  durationSec: number;
  mode: string;
}

export interface UserAccount {
  loggedIn: boolean;
  userId?: string;
  authToken?: string;
  displayName: string;
  identifier: string;
  authMethod: 'email' | 'phone' | 'wechat';
  remember: boolean;
}

export interface RecentAccount {
  userId?: string;
  authToken?: string;
  displayName: string;
  identifier: string;
  authMethod: 'email' | 'phone' | 'wechat';
  savedPassword?: string;
}

export interface BoundDevice {
  deviceId: string;
  deviceName: string;
  platform: string;
  boundAt: number;
  online?: boolean;
}

export type ThemeColorId = 'blue' | 'purple' | 'green' | 'orange' | 'pink';
export type ThemeModeId = 'light' | 'dark';

export interface AppSettings {
  deviceId: string;
  deviceName: string;
  tempPassword: string;
  allowRemoteControl: boolean;
  allowRemoteInput: boolean;
  enableAudio: boolean;
  requireConfirm: boolean;
  allowClipboard: boolean;
  autoLockOnDisconnect: boolean;
  signalingUrl: string;
  turnServer: IceServerConfig;
  defaultQuality: QualityPresetId;
  savedDevices: SavedDevice[];
  sessionHistory: SessionRecord[];
  userAccount: UserAccount;
  recentAccounts?: RecentAccount[];
  themeColor?: ThemeColorId;
  themeMode?: ThemeModeId;
}

export type SignalingMessage =
  | {
      type: 'register';
      deviceId: string;
      deviceName: string;
      platform: string;
      deviceModel?: string;
      allowControl: boolean;
    }
  | { type: 'registered'; deviceId: string; latestVersion?: string }
  | { type: 'app-update-available'; version: string }
  | {
      type: 'connect-request';
      targetDeviceId: string;
      fromDeviceId: string;
      fromDeviceName: string;
      password: string;
      authToken?: string;
      verifiedUserId?: string;
    }
  | {
      type: 'connect-accepted';
      targetDeviceId: string;
      fromDeviceId: string;
      hostPlatform: string;
      hostName: string;
    }
  | { type: 'connect-rejected'; targetDeviceId: string; reason: string }
  | { type: 'query-status'; deviceIds: string[] }
  | {
      type: 'status-result';
      online: Record<string, { online: boolean; allowControl?: boolean; name?: string; platform?: string; deviceModel?: string }>;
    }
  | { type: 'offer'; targetDeviceId: string; fromDeviceId: string; sdp: string }
  | { type: 'answer'; targetDeviceId: string; fromDeviceId: string; sdp: string }
  | { type: 'ice-candidate'; targetDeviceId: string; fromDeviceId: string; candidate: RTCIceCandidateInit }
  | { type: 'disconnect-peer'; targetDeviceId: string; fromDeviceId: string }
  | { type: 'error'; message: string };

export type RemoteInputEvent =
  | { type: 'mouse-move'; xNorm: number; yNorm: number }
  | { type: 'mouse-down'; button: 'left' | 'right' | 'middle'; xNorm: number; yNorm: number }
  | { type: 'mouse-up'; button: 'left' | 'right' | 'middle'; xNorm: number; yNorm: number }
  | { type: 'mouse-wheel'; deltaX: number; deltaY: number }
  | { type: 'key-down'; code: string; key: string }
  | { type: 'key-up'; code: string; key: string }
  | { type: 'shortcut'; name: 'win-d' | 'alt-tab' | 'ctrl-alt-del' | 'cmd-tab' | 'lock-screen' }
  | { type: 'clipboard-sync'; text: string }
  | { type: 'quality-change'; preset: QualityPresetId }
  | { type: 'switch-display'; displayId: string }
  | { type: 'displays-info'; displays: Array<{ id: string; name: string; res: string }>; activeId: string };
