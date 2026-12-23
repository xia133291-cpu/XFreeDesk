export type QualityPresetId = 'native-ultra' | 'balanced-60' | 'crisp-30' | 'smooth-low' | 'auto';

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
    label: '超清画质 (60fps / 150Mbps)',
    shortLabel: '超清',
    maxBitrateKbps: 150000,
    maxFramerate: 60,
    preferredCodec: 'H264',
  },
  'balanced-60': {
    id: 'balanced-60',
    label: '高清 (60fps / 40Mbps)',
    shortLabel: '高清',
    maxBitrateKbps: 40000,
    maxFramerate: 60,
    preferredCodec: 'H264',
  },
  'crisp-30': {
    id: 'crisp-30',
    label: '高清 (60fps / 40Mbps)',
    shortLabel: '高清',
    maxBitrateKbps: 40000,
    maxFramerate: 60,
    preferredCodec: 'H264',
  },
  'smooth-low': {
    id: 'smooth-low',
    label: '流畅 (30fps / 12Mbps)',
    shortLabel: '流畅',
    maxBitrateKbps: 12000,
    maxFramerate: 30,
    preferredCodec: 'H264',
  },
  auto: {
    id: 'auto',
    label: '自动 (智能适配)',
    shortLabel: '自动',
    maxBitrateKbps: 60000,
    maxFramerate: 60,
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
export type PrivacyScreenStyle = 'dark-shield' | 'aurora-blur' | 'custom-text' | 'custom-image';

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
  enablePrivacyScreen?: boolean;
  privacyScreenStyle?: PrivacyScreenStyle;
  privacyScreenText?: string;
  privacyScreenImage?: string;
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
  | { type: 'mouse-move'; xNorm: number; yNorm: number; displayId?: string }
  | { type: 'mouse-down'; button: 'left' | 'right' | 'middle'; xNorm: number; yNorm: number; displayId?: string }
  | { type: 'mouse-up'; button: 'left' | 'right' | 'middle'; xNorm: number; yNorm: number; displayId?: string }
  | { type: 'mouse-wheel'; deltaX: number; deltaY: number; displayId?: string }
  | { type: 'key-down'; code: string; key: string }
  | { type: 'key-up'; code: string; key: string }
  | { type: 'shortcut'; name: 'win-d' | 'alt-tab' | 'ctrl-alt-del' | 'cmd-tab' | 'lock-screen' }
  | { type: 'clipboard-sync'; text: string }
  | { type: 'quality-change'; preset: QualityPresetId }
  | { type: 'switch-display'; displayId: string }
  | { type: 'multi-stream-mode'; enabled: boolean }
  | { type: 'display-streams'; map: Array<{ streamId: string; displayId: string }> }
  | { type: 'displays-info'; displays: Array<{ id: string; name: string; res: string }>; activeId: string }
  | { type: 'privacy-screen-toggle'; enabled: boolean };
