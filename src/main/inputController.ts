import { spawn, ChildProcess } from 'child_process';
import type { RemoteInputEvent } from '../shared/types';

export interface TargetDisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
}

const WIN_VK_MAP: Record<string, number> = {
  Backspace: 0x08,
  Tab: 0x09,
  Enter: 0x0d,
  NumpadEnter: 0x0d,
  ShiftLeft: 0xa0,
  ShiftRight: 0xa1,
  ControlLeft: 0xa2,
  ControlRight: 0xa3,
  AltLeft: 0xa4,
  AltRight: 0xa5,
  CapsLock: 0x14,
  Escape: 0x1b,
  Space: 0x20,
  PageUp: 0x21,
  PageDown: 0x22,
  End: 0x23,
  Home: 0x24,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Insert: 0x2d,
  Delete: 0x2e,
  MetaLeft: 0x5b,
  MetaRight: 0x5c,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
  NumpadMultiply: 0x6a,
  NumpadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e,
  NumpadDivide: 0x6f,
  NumLock: 0x90,
  ScrollLock: 0x91,
  PrintScreen: 0x2c,
  Pause: 0x13,
  ContextMenu: 0x5d,
};

for (let i = 0; i < 26; i++) {
  const ch = String.fromCharCode(65 + i);
  WIN_VK_MAP[`Key${ch}`] = 65 + i;
}
for (let i = 0; i <= 9; i++) {
  WIN_VK_MAP[`Digit${i}`] = 48 + i;
  WIN_VK_MAP[`Numpad${i}`] = 0x60 + i;
}
for (let i = 1; i <= 12; i++) {
  WIN_VK_MAP[`F${i}`] = 0x6f + i;
}

const MAC_KEYCODE_MAP: Record<string, number> = {
  KeyA: 0x00, KeyS: 0x01, KeyD: 0x02, KeyF: 0x03, KeyH: 0x04, KeyG: 0x05,
  KeyZ: 0x06, KeyX: 0x07, KeyC: 0x08, KeyV: 0x09, KeyB: 0x0b, KeyQ: 0x0c,
  KeyW: 0x0d, KeyE: 0x0e, KeyR: 0x0f, KeyY: 0x10, KeyT: 0x11, Digit1: 0x12,
  Digit2: 0x13, Digit3: 0x14, Digit4: 0x15, Digit6: 0x16, Digit5: 0x17,
  Equal: 0x18, Digit9: 0x19, Digit7: 0x1a, Minus: 0x1b, Digit8: 0x1c,
  Digit0: 0x1d, BracketRight: 0x1e, KeyO: 0x1f, KeyU: 0x20, BracketLeft: 0x21,
  KeyI: 0x22, KeyP: 0x23, Enter: 0x24, KeyL: 0x25, KeyJ: 0x26, Quote: 0x27,
  KeyK: 0x28, Semicolon: 0x29, Backslash: 0x2a, Comma: 0x2b, Slash: 0x2c,
  KeyN: 0x2d, KeyM: 0x2e, Period: 0x2f, Tab: 0x30, Space: 0x31, Backquote: 0x32,
  Backspace: 0x33, Escape: 0x35, MetaRight: 0x36, MetaLeft: 0x37,
  ShiftLeft: 0x38, CapsLock: 0x39, AltLeft: 0x3a, ControlLeft: 0x3b,
  ShiftRight: 0x3c, AltRight: 0x3d, ControlRight: 0x3e,
  F1: 0x7a, F2: 0x78, F3: 0x63, F4: 0x76, F5: 0x60, F6: 0x61,
  F7: 0x62, F8: 0x64, F9: 0x65, F10: 0x6d, F11: 0x67, F12: 0x6f,
  Home: 0x73, PageUp: 0x74, Delete: 0x75, End: 0x77, PageDown: 0x79,
  ArrowLeft: 0x7b, ArrowRight: 0x7c, ArrowDown: 0x7d, ArrowUp: 0x7e,
};

const WINDOWS_WORKER_SCRIPT = `
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading;

public static class NativeInput {
    [StructLayout(LayoutKind.Sequential)]
    struct POINT {
        public int x;
        public int y;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct CURSORINFO {
        public int cbSize;
        public int flags;
        public IntPtr hCursor;
        public POINT ptScreenPos;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct INPUT {
        public uint type;
        public InputUnion u;
    }
    [StructLayout(LayoutKind.Explicit)]
    struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint uCode, uint uMapType);
    [DllImport("user32.dll")] private static extern IntPtr CreateCursor(IntPtr hInst, int xHotSpot, int yHotSpot, int nWidth, int nHeight, byte[] pvANDPlane, byte[] pvXORPlane);
    [DllImport("user32.dll")] private static extern IntPtr CopyIcon(IntPtr hIcon);
    [DllImport("user32.dll")] private static extern bool SetSystemCursor(IntPtr hcur, uint id);
    [DllImport("user32.dll")] private static extern bool DestroyCursor(IntPtr hCursor);
    [DllImport("user32.dll")] private static extern bool SystemParametersInfo(uint uiAction, uint uiParam, IntPtr pvParam, uint fWinIni);
    [DllImport("user32.dll", EntryPoint = "SystemParametersInfo")] private static extern bool SystemParametersInfoGetBool(uint uiAction, uint uiParam, out bool pvParam, uint fWinIni);
    [DllImport("user32.dll")] private static extern IntPtr LoadCursor(IntPtr hInstance, IntPtr lpCursorName);
    [DllImport("user32.dll")] private static extern bool GetCursorInfo(ref CURSORINFO pci);

    private static volatile bool cursorHidden = false;
    private static volatile bool loopRunning = true;
    private static bool prevShadow = true;

    private static void HideCursor() {
        if (cursorHidden) return;
        try { SystemParametersInfoGetBool(0x101A, 0, out prevShadow, 0); } catch { prevShadow = true; }
        SystemParametersInfo(0x101B, 0, IntPtr.Zero, 0);
        byte[] andMask = new byte[128];
        byte[] xorMask = new byte[128];
        for (int i = 0; i < 128; i++) andMask[i] = 0xFF;
        IntPtr blank = CreateCursor(IntPtr.Zero, 0, 0, 32, 32, andMask, xorMask);
        if (blank == IntPtr.Zero) return;
        uint[] ids = { 32512, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650, 32651 };
        foreach (uint id in ids) {
            IntPtr copy = CopyIcon(blank);
            if (copy != IntPtr.Zero) SetSystemCursor(copy, id);
        }
        DestroyCursor(blank);
        cursorHidden = true;
    }

    private static void RestoreCursor() {
        if (!cursorHidden) return;
        SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0);
        SystemParametersInfo(0x101B, 0, prevShadow ? new IntPtr(1) : IntPtr.Zero, 0);
        cursorHidden = false;
    }

    private static string ResolveCursorCss(IntPtr hCur) {
        if (hCur == IntPtr.Zero) return "default";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32512))) return "default";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32513))) return "text";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32649))) return "pointer";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32514))) return "wait";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32650))) return "progress";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32515))) return "crosshair";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32642))) return "nwse-resize";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32643))) return "nesw-resize";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32644))) return "ew-resize";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32645))) return "ns-resize";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32646))) return "move";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32648))) return "not-allowed";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32516))) return "default";
        if (hCur == LoadCursor(IntPtr.Zero, new IntPtr(32651))) return "default";
        // Custom app cursor (e.g. Excel cell cross / fill-handle): visible in video, hide viewer cursor to prevent double cursor
        return "none";
    }

    private static void SendMouse(int px, int py, uint flags, uint mouseData) {
        int vx = GetSystemMetrics(76); // SM_XVIRTUALSCREEN
        int vy = GetSystemMetrics(77); // SM_YVIRTUALSCREEN
        int vw = GetSystemMetrics(78); // SM_CXVIRTUALSCREEN
        int vh = GetSystemMetrics(79); // SM_CYVIRTUALSCREEN
        if (vw <= 1) vw = GetSystemMetrics(0);
        if (vh <= 1) vh = GetSystemMetrics(1);

        int absX = (int)Math.Round(((px - vx) * 65535.0) / Math.Max(1, vw - 1));
        int absY = (int)Math.Round(((py - vy) * 65535.0) / Math.Max(1, vh - 1));

        SetCursorPos(px, py);
        INPUT[] inp = new INPUT[1];
        inp[0].type = 0; // INPUT_MOUSE
        inp[0].u.mi.dx = absX;
        inp[0].u.mi.dy = absY;
        inp[0].u.mi.mouseData = mouseData;
        inp[0].u.mi.dwFlags = flags | 0x8000 | 0x4000; // MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK
        inp[0].u.mi.time = 0;
        inp[0].u.mi.dwExtraInfo = IntPtr.Zero;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    private static bool IsExtendedKey(ushort vk) {
        return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C || vk == 0xA3 || vk == 0xA5 || vk == 0x6F;
    }

    private static void SendKey(ushort vk, bool keyUp) {
        INPUT[] inp = new INPUT[1];
        inp[0].type = 1; // INPUT_KEYBOARD
        inp[0].u.ki.wVk = vk;
        inp[0].u.ki.wScan = (ushort)MapVirtualKey(vk, 0);
        uint flags = keyUp ? 0x0002u : 0x0000u; // KEYEVENTF_KEYUP
        if (IsExtendedKey(vk)) flags |= 0x0001u; // KEYEVENTF_EXTENDEDKEY
        inp[0].u.ki.dwFlags = flags;
        inp[0].u.ki.time = 0;
        inp[0].u.ki.dwExtraInfo = IntPtr.Zero;
        SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void RunLoop() {
        SetProcessDPIAware();
        SystemParametersInfo(0x0057, 0, IntPtr.Zero, 0);
        loopRunning = true;
        Thread cursorThread = new Thread(() => {
            string lastCss = "default";
            while (loopRunning) {
                try {
                    if (cursorHidden) {
                        var ci = new CURSORINFO();
                        ci.cbSize = Marshal.SizeOf(typeof(CURSORINFO));
                        if (GetCursorInfo(ref ci) && ci.hCursor != IntPtr.Zero) {
                            string css = ResolveCursorCss(ci.hCursor);
                            if (css != lastCss) {
                                lastCss = css;
                                Console.Out.WriteLine("CURSOR:" + css);
                                Console.Out.Flush();
                            }
                        }
                    } else {
                        lastCss = "default";
                    }
                } catch { }
                Thread.Sleep(25);
            }
        });
        cursorThread.IsBackground = true;
        cursorThread.Start();
        try {
            string line;
            while ((line = Console.In.ReadLine()) != null) {
                if (line.Length == 0) continue;
                if (line == "HC") { HideCursor(); continue; }
                if (line == "RC") { RestoreCursor(); continue; }
                string[] parts = line.Split('|');
                if (parts.Length < 2) continue;
                string cmd = parts[0];
                int a = 0, b = 0;
                uint u = 0;
                switch (cmd) {
                    case "M":
                        if (parts.Length >= 3 && int.TryParse(parts[1], out a) && int.TryParse(parts[2], out b)) {
                            SendMouse(a, b, 0x0001, 0);
                        }
                        break;
                    case "MD":
                    case "MU":
                        if (parts.Length >= 4 && int.TryParse(parts[1], out a) && int.TryParse(parts[2], out b) && uint.TryParse(parts[3], out u)) {
                            SendMouse(a, b, u | 0x0001, 0);
                        }
                        break;
                    case "MW":
                        if (int.TryParse(parts[1], out a)) {
                            INPUT[] inp = new INPUT[1];
                            inp[0].type = 0;
                            inp[0].u.mi.mouseData = unchecked((uint)a);
                            inp[0].u.mi.dwFlags = 0x0800;
                            SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
                        }
                        break;
                    case "KD":
                        if (int.TryParse(parts[1], out a)) {
                            SendKey((ushort)a, false);
                        }
                        break;
                    case "KU":
                        if (int.TryParse(parts[1], out a)) {
                            SendKey((ushort)a, true);
                        }
                        break;
                }
            }
        } finally {
            loopRunning = false;
            RestoreCursor();
        }
    }
}
"@
[NativeInput]::RunLoop()
`;

export class InputController {
  private worker: ChildProcess | null = null;
  private bounds: TargetDisplayBounds = { x: 0, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
  private allBounds = new Map<string, TargetDisplayBounds>();
  public onCursorShape?: (shape: string) => void;

  public setTargetBounds(bounds: TargetDisplayBounds): void {
    this.bounds = bounds;
  }

  public setAllDisplayBounds(map: Map<string, TargetDisplayBounds>): void {
    this.allBounds = map;
  }

  public start(): void {
    if (this.worker) return;

    if (process.platform === 'win32') {
      this.worker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '-'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.worker.stdin?.write(WINDOWS_WORKER_SCRIPT + '\n');
      let stdoutBuf = '';
      this.worker.stdout?.on('data', (d) => {
        stdoutBuf += d.toString();
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('CURSOR:') && this.onCursorShape) {
            this.onCursorShape(line.slice(7).trim());
          }
        }
      });
      this.worker.stderr?.on('data', (d) => {
        console.error('[input-worker]', d.toString());
      });
      this.worker.on('exit', () => {
        this.worker = null;
      });
    } else if (process.platform === 'darwin') {
      // Persistent JXA stdin reader on macOS using NSFileHandle
      const jxaScript = `
ObjC.import('ApplicationServices');
ObjC.import('Foundation');
var stdin = $.NSFileHandle.fileHandleWithStandardInput;
var buf = '';
while (true) {
  var data = stdin.availableData;
  if (!data || data.length === 0) break;
  var str = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding));
  buf += str;
  var lines = buf.split('\\n');
  buf = lines.pop() || '';
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    var p = line.split('|');
    var cmd = p[0];
    if (cmd === 'M' || cmd === 'MD' || cmd === 'MU') {
      var pt = $.CGPointMake(parseFloat(p[1]), parseFloat(p[2]));
      var evType = cmd === 'M' ? $.kCGEventMouseMoved : parseInt(p[3], 10);
      var btn = cmd === 'M' ? 0 : parseInt(p[4], 10);
      var ev = $.CGEventCreateMouseEvent(null, evType, pt, btn);
      $.CGEventPost($.kCGHIDEventTap, ev);
    } else if (cmd === 'MW') {
      var wev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitPixel, 1, parseInt(p[1], 10));
      $.CGEventPost($.kCGHIDEventTap, wev);
    } else if (cmd === 'KD' || cmd === 'KU') {
      var kev = $.CGEventCreateKeyboardEvent(null, parseInt(p[1], 10), cmd === 'KD');
      $.CGEventPost($.kCGHIDEventTap, kev);
    }
  }
}
`;
      this.worker = spawn('osascript', ['-l', 'JavaScript', '-e', jxaScript], {
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      this.worker.on('exit', () => {
        this.worker = null;
      });
    }
  }

  public setCursorHidden(hidden: boolean): void {
    if (process.platform !== 'win32') return;
    if (!this.worker || !this.worker.stdin || !this.worker.stdin.writable) return;
    this.worker.stdin.write(hidden ? 'HC\n' : 'RC\n');
  }

  public stop(): void {
    if (this.worker) {
      const proc = this.worker;
      this.worker = null;
      try {
        if (process.platform === 'win32') proc.stdin?.write('RC\n');
        proc.stdin?.end();
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          if (!proc.killed) proc.kill();
        } catch {
          // ignore
        }
      }, 400);
    }
  }

  public handleEvent(event: RemoteInputEvent): void {
    if (!this.worker) {
      this.start();
    }
    if (!this.worker || !this.worker.stdin || !this.worker.stdin.writable) return;

    const clamp = (v: number) => Math.max(0, Math.min(1, v));

    if (process.platform === 'win32') {
      const resolveBounds = (displayId?: string) => (displayId && this.allBounds.get(displayId)) || this.bounds;
      const toWinCoords = (xNorm: number, yNorm: number, displayId?: string) => {
        const b = resolveBounds(displayId);
        const px = Math.round(b.x + clamp(xNorm) * Math.max(1, b.width - 1));
        const py = Math.round(b.y + clamp(yNorm) * Math.max(1, b.height - 1));
        return { px, py };
      };

      switch (event.type) {
        case 'mouse-move': {
          const { px, py } = toWinCoords(event.xNorm, event.yNorm, event.displayId);
          this.worker.stdin.write(`M|${px}|${py}\n`);
          break;
        }
        case 'mouse-down': {
          const { px, py } = toWinCoords(event.xNorm, event.yNorm, event.displayId);
          const flag = event.button === 'right' ? 0x0008 : event.button === 'middle' ? 0x0020 : 0x0002;
          this.worker.stdin.write(`MD|${px}|${py}|${flag}\n`);
          break;
        }
        case 'mouse-up': {
          const { px, py } = toWinCoords(event.xNorm, event.yNorm, event.displayId);
          const flag = event.button === 'right' ? 0x0010 : event.button === 'middle' ? 0x0040 : 0x0004;
          this.worker.stdin.write(`MU|${px}|${py}|${flag}\n`);
          break;
        }
        case 'mouse-wheel': {
          const delta = Math.round(-event.deltaY);
          this.worker.stdin.write(`MW|${delta}\n`);
          break;
        }
        case 'key-down': {
          const vk = WIN_VK_MAP[event.code];
          if (vk !== undefined) this.worker.stdin.write(`KD|${vk}\n`);
          break;
        }
        case 'key-up': {
          const vk = WIN_VK_MAP[event.code];
          if (vk !== undefined) this.worker.stdin.write(`KU|${vk}\n`);
          break;
        }
        case 'shortcut': {
          const tapCombo = (keys: number[]) => {
            for (const k of keys) this.worker!.stdin!.write(`KD|${k}\n`);
            for (const k of [...keys].reverse()) this.worker!.stdin!.write(`KU|${k}\n`);
          };
          if (event.name === 'win-d') tapCombo([0x5b, 0x44]); // Win + D
          else if (event.name === 'alt-tab') tapCombo([0xa4, 0x09]); // Alt + Tab
          else if (event.name === 'ctrl-alt-del') tapCombo([0xa2, 0xa0, 0x1b]); // Ctrl + Shift + Esc
          else if (event.name === 'lock-screen') spawn('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true });
          break;
        }
      }
      return;
    }

    if (process.platform === 'darwin') {
      const resolveBounds = (displayId?: string) => (displayId && this.allBounds.get(displayId)) || this.bounds;
      const toMacCoords = (xNorm: number, yNorm: number, displayId?: string) => {
        const b = resolveBounds(displayId);
        return {
          px: b.x + clamp(xNorm) * b.width,
          py: b.y + clamp(yNorm) * b.height,
        };
      };

      switch (event.type) {
        case 'mouse-move': {
          const { px, py } = toMacCoords(event.xNorm, event.yNorm, event.displayId);
          this.worker.stdin.write(`M|${px}|${py}\n`);
          break;
        }
        case 'mouse-down': {
          const { px, py } = toMacCoords(event.xNorm, event.yNorm, event.displayId);
          // kCGEventLeftMouseDown=1, Right=3, Other=25
          const evType = event.button === 'right' ? 3 : event.button === 'middle' ? 25 : 1;
          const btn = event.button === 'right' ? 1 : event.button === 'middle' ? 2 : 0;
          this.worker.stdin.write(`MD|${px}|${py}|${evType}|${btn}\n`);
          break;
        }
        case 'mouse-up': {
          const { px, py } = toMacCoords(event.xNorm, event.yNorm, event.displayId);
          const evType = event.button === 'right' ? 4 : event.button === 'middle' ? 26 : 2;
          const btn = event.button === 'right' ? 1 : event.button === 'middle' ? 2 : 0;
          this.worker.stdin.write(`MU|${px}|${py}|${evType}|${btn}\n`);
          break;
        }
        case 'mouse-wheel': {
          const delta = Math.round(-event.deltaY * 0.5);
          this.worker.stdin.write(`MW|${delta}\n`);
          break;
        }
        case 'key-down': {
          const kc = MAC_KEYCODE_MAP[event.code];
          if (kc !== undefined) this.worker.stdin.write(`KD|${kc}\n`);
          break;
        }
        case 'key-up': {
          const kc = MAC_KEYCODE_MAP[event.code];
          if (kc !== undefined) this.worker.stdin.write(`KU|${kc}\n`);
          break;
        }
        case 'shortcut': {
          const tapCombo = (keys: number[]) => {
            for (const k of keys) this.worker!.stdin!.write(`KD|${k}\n`);
            for (const k of [...keys].reverse()) this.worker!.stdin!.write(`KU|${k}\n`);
          };
          if (event.name === 'cmd-tab' || event.name === 'alt-tab') tapCombo([0x37, 0x30]); // Cmd + Tab
          else if (event.name === 'lock-screen') {
            spawn('osascript', ['-e', 'tell application "System Events" to keystroke "q" using {command down, control down}']);
          }
          break;
        }
      }
    }
  }
}
