export const QUALITY_PRESETS = {
    'native-ultra': {
        id: 'native-ultra',
        label: '原画质 (Native 60fps / 50Mbps)',
        maxBitrateKbps: 50000,
        maxFramerate: 60,
        nativeResolution: true,
        preferredCodec: 'VP9',
    },
    'balanced-60': {
        id: 'balanced-60',
        label: '高清流畅 (60fps / 20Mbps)',
        maxBitrateKbps: 20000,
        maxFramerate: 60,
        nativeResolution: true,
        preferredCodec: 'H264',
    },
    'crisp-30': {
        id: 'crisp-30',
        label: '清晰办公 (30fps / 10Mbps)',
        maxBitrateKbps: 10000,
        maxFramerate: 30,
        nativeResolution: true,
        preferredCodec: 'VP9',
    },
};
