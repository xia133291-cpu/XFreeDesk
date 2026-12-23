export const QUALITY_PRESETS = {
    'native-ultra': {
        id: 'native-ultra',
        label: '超清画质 (60fps / 150Mbps)',
        maxBitrateKbps: 150000,
        maxFramerate: 60,
        nativeResolution: true,
        preferredCodec: 'VP9',
    },
    'balanced-60': {
        id: 'balanced-60',
        label: '高清 (60fps / 40Mbps)',
        maxBitrateKbps: 40000,
        maxFramerate: 60,
        nativeResolution: true,
        preferredCodec: 'H264',
    },
    'smooth-low': {
        id: 'smooth-low',
        label: '流畅 (30fps / 12Mbps)',
        maxBitrateKbps: 12000,
        maxFramerate: 30,
        nativeResolution: false,
        preferredCodec: 'H264',
    },
    auto: {
        id: 'auto',
        label: '自动 (智能适配)',
        maxBitrateKbps: 60000,
        maxFramerate: 60,
        nativeResolution: true,
        preferredCodec: 'H264',
    },
};
