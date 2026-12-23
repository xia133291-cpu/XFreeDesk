# NativeRemote — 原画质跨平台远程桌面 (Windows & macOS)

基于 **Electron + WebRTC + WebSocket** 构建的跨平台远程连接工具，支持 **Windows** 与 **macOS** 互相控制。

## 核心特性

- **原画质传输**：按显示器物理像素分辨率采集（含 HiDPI / Retina `scaleFactor`），默认 `contentHint = 'detail'` 保持文字锐利，支持最高 **50 Mbps / 60fps** 与 `1:1 原像素` 查看模式。
- **跨平台键鼠控制**：
  - **Windows**：通过内置持久化 PowerShell + `user32.dll` (`SetProcessDPIAware` / `SetCursorPos` / `mouse_event` / `keybd_event`) 注入键鼠事件，无需额外编译 C++ 原生模块。
  - **macOS**：通过内置持久化 JXA (`osascript -l JavaScript`) 调用 `CGEvent` 注入键鼠事件。
- **开箱即用信令**：被控端可直接一键启动本机 WebSocket 信令服务（默认端口 `9420`），也可独立部署 `npm run signal`。

## 快速开始

```bash
npm install
npm run start
```

### 独立运行信令服务器（可选，用于公网/中转机）

```bash
npm run compile
npm run signal
```

## macOS 权限说明

首次在 macOS 作为**被控端**使用时，需在 `系统设置 -> 隐私与安全性` 中为终端/应用授予：
1. **屏幕录制 (Screen Recording)**：用于采集桌面画面。
2. **辅助功能 (Accessibility)**：用于接收远程鼠标与键盘控制。
