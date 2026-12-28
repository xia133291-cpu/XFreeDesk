#[derive(Clone, Debug)]
pub enum NativeInputCmd {
    MouseMove { display_idx: u8, x_norm: f32, y_norm: f32 },
    MouseBtn { display_idx: u8, button: u8, down: bool, x_norm: f32, y_norm: f32 },
    MouseWheel { delta_y: i16 },
    Key { code: String, down: bool },
    Shortcut { id: u8 },
}

#[cfg(target_os = "windows")]
mod imp {
    use super::NativeInputCmd;
    use std::sync::Mutex;
    use windows::Win32::Foundation::{BOOL, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, HDC, HMONITOR};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC, MOUSEEVENTF_ABSOLUTE,
        MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP,
        MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
        MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SetProcessDPIAware, SM_CXSCREEN, SM_CXVIRTUALSCREEN,
        SM_CYSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
    };

    static DISPLAY_RECTS: Mutex<Vec<(i32, i32, i32, i32)>> = Mutex::new(Vec::new());

    unsafe extern "system" fn enum_proc(_hmon: HMONITOR, _hdc: HDC, lprc: *mut RECT, lparam: LPARAM) -> BOOL {
        let rects = &mut *(lparam.0 as *mut Vec<(i32, i32, i32, i32)>);
        let r = *lprc;
        rects.push((r.left, r.top, (r.right - r.left).max(1), (r.bottom - r.top).max(1)));
        BOOL(1)
    }

    pub fn init_input() {
        unsafe {
            let _ = SetProcessDPIAware();
            refresh_displays();
        }
    }

    pub fn set_display_rects(rects: Vec<(i32, i32, i32, i32)>) {
        if let Ok(mut guard) = DISPLAY_RECTS.lock() {
            *guard = rects;
        }
    }

    pub fn get_display_rect(idx: usize) -> Option<(i32, i32, i32, i32)> {
        DISPLAY_RECTS.lock().ok().and_then(|g| g.get(idx).copied())
    }

    pub fn refresh_displays() {
        unsafe {
            let mut list: Vec<(i32, i32, i32, i32)> = Vec::new();
            let _ = EnumDisplayMonitors(None, None, Some(enum_proc), LPARAM(&mut list as *mut _ as isize));
            if let Ok(mut guard) = DISPLAY_RECTS.lock() {
                *guard = list;
            }
        }
    }

    fn resolve_coords(display_idx: u8, x_norm: f32, y_norm: f32) -> (i32, i32) {
        let cx = x_norm.clamp(0.0, 1.0);
        let cy = y_norm.clamp(0.0, 1.0);
        if let Ok(guard) = DISPLAY_RECTS.lock() {
            if let Some(&(x, y, w, h)) = guard.get(display_idx as usize).or_else(|| guard.first()) {
                let px = x + (cx * (w.saturating_sub(1) as f32)).round() as i32;
                let py = y + (cy * (h.saturating_sub(1) as f32)).round() as i32;
                return (px, py);
            }
        }
        unsafe {
            let w = GetSystemMetrics(SM_CXSCREEN).max(1);
            let h = GetSystemMetrics(SM_CYSCREEN).max(1);
            ((cx * (w - 1) as f32).round() as i32, (cy * (h - 1) as f32).round() as i32)
        }
    }

    fn send_mouse_raw(px: i32, py: i32, flags: u32, mouse_data: u32) {
        unsafe {
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2);
            let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2);

            let abs_x = (((px - vx) as f64 * 65535.0) / (vw - 1) as f64).round() as i32;
            let abs_y = (((py - vy) as f64 * 65535.0) / (vh - 1) as f64).round() as i32;

            let mut inp = INPUT::default();
            inp.r#type = INPUT_MOUSE;
            inp.Anonymous = INPUT_0 {
                mi: MOUSEINPUT {
                    dx: abs_x,
                    dy: abs_y,
                    mouseData: mouse_data,
                    dwFlags: windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS(
                        flags | MOUSEEVENTF_ABSOLUTE.0 | MOUSEEVENTF_VIRTUALDESK.0,
                    ),
                    time: 0,
                    dwExtraInfo: 0,
                },
            };
            SendInput(&[inp], std::mem::size_of::<INPUT>() as i32);
        }
    }

    fn map_dom_code_to_vk(code: &str) -> Option<u16> {
        if code.len() == 4 && code.starts_with("Key") {
            let ch = code.as_bytes()[3];
            if ch.is_ascii_uppercase() {
                return Some(ch as u16);
            }
        }
        if code.len() == 6 && code.starts_with("Digit") {
            let ch = code.as_bytes()[5];
            if ch.is_ascii_digit() {
                return Some(ch as u16);
            }
        }
        if code.len() == 7 && code.starts_with("Numpad") {
            let ch = code.as_bytes()[6];
            if ch.is_ascii_digit() {
                return Some(0x60 + (ch - b'0') as u16);
            }
        }
        if code.starts_with('F') && code.len() <= 3 {
            if let Ok(n) = code[1..].parse::<u16>() {
                if (1..=12).contains(&n) {
                    return Some(0x6f + n);
                }
            }
        }
        Some(match code {
            "Backspace" => 0x08,
            "Tab" => 0x09,
            "Enter" | "NumpadEnter" => 0x0d,
            "ShiftLeft" => 0xa0,
            "ShiftRight" => 0xa1,
            "ControlLeft" => 0xa2,
            "ControlRight" => 0xa3,
            "AltLeft" => 0xa4,
            "AltRight" => 0xa5,
            "CapsLock" => 0x14,
            "Escape" => 0x1b,
            "Space" => 0x20,
            "PageUp" => 0x21,
            "PageDown" => 0x22,
            "End" => 0x23,
            "Home" => 0x24,
            "ArrowLeft" => 0x25,
            "ArrowUp" => 0x26,
            "ArrowRight" => 0x27,
            "ArrowDown" => 0x28,
            "Insert" => 0x2d,
            "Delete" => 0x2e,
            "MetaLeft" => 0x5b,
            "MetaRight" => 0x5c,
            "Semicolon" => 0xba,
            "Equal" => 0xbb,
            "Comma" => 0xbc,
            "Minus" => 0xbd,
            "Period" => 0xbe,
            "Slash" => 0xbf,
            "Backquote" => 0xc0,
            "BracketLeft" => 0xdb,
            "Backslash" => 0xdc,
            "BracketRight" => 0xdd,
            "Quote" => 0xde,
            "NumpadMultiply" => 0x6a,
            "NumpadAdd" => 0x6b,
            "NumpadSubtract" => 0x6d,
            "NumpadDecimal" => 0x6e,
            "NumpadDivide" => 0x6f,
            "NumLock" => 0x90,
            "ScrollLock" => 0x91,
            "PrintScreen" => 0x2c,
            "Pause" => 0x13,
            "ContextMenu" => 0x5d,
            _ => return None,
        })
    }

    fn send_vk(vk: u16, down: bool) {
        unsafe {
            let ext = (0x21..=0x2e).contains(&vk) || vk == 0x5b || vk == 0x5c || vk == 0xa3 || vk == 0xa5 || vk == 0x6f;
            let mut flags = if down { 0u32 } else { KEYEVENTF_KEYUP.0 };
            if ext {
                flags |= KEYEVENTF_EXTENDEDKEY.0;
            }
            let scan = MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) as u16;
            let _ = KEYEVENTF_UNICODE;
            let mut inp = INPUT::default();
            inp.r#type = INPUT_KEYBOARD;
            inp.Anonymous = INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(vk),
                    wScan: scan,
                    dwFlags: windows::Win32::UI::Input::KeyboardAndMouse::KEYBD_EVENT_FLAGS(flags),
                    time: 0,
                    dwExtraInfo: 0,
                },
            };
            SendInput(&[inp], std::mem::size_of::<INPUT>() as i32);
        }
    }

    pub fn execute(cmd: NativeInputCmd) {
        match cmd {
            NativeInputCmd::MouseMove { display_idx, x_norm, y_norm } => {
                let (px, py) = resolve_coords(display_idx, x_norm, y_norm);
                send_mouse_raw(px, py, MOUSEEVENTF_MOVE.0, 0);
            }
            NativeInputCmd::MouseBtn { display_idx, button, down, x_norm, y_norm } => {
                let (px, py) = resolve_coords(display_idx, x_norm, y_norm);
                let flag = match (button, down) {
                    (2, true) => MOUSEEVENTF_RIGHTDOWN.0,
                    (2, false) => MOUSEEVENTF_RIGHTUP.0,
                    (1, true) => MOUSEEVENTF_MIDDLEDOWN.0,
                    (1, false) => MOUSEEVENTF_MIDDLEUP.0,
                    (_, true) => MOUSEEVENTF_LEFTDOWN.0,
                    (_, false) => MOUSEEVENTF_LEFTUP.0,
                };
                send_mouse_raw(px, py, flag | MOUSEEVENTF_MOVE.0, 0);
            }
            NativeInputCmd::MouseWheel { delta_y } => unsafe {
                let mut inp = INPUT::default();
                inp.r#type = INPUT_MOUSE;
                inp.Anonymous = INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: (-delta_y as i32) as u32,
                        dwFlags: MOUSEEVENTF_WHEEL,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                };
                SendInput(&[inp], std::mem::size_of::<INPUT>() as i32);
            },
            NativeInputCmd::Key { code, down } => {
                if let Some(vk) = map_dom_code_to_vk(&code) {
                    send_vk(vk, down);
                }
            }
            NativeInputCmd::Shortcut { id } => {
                let tap = |keys: &[u16]| {
                    for &k in keys { send_vk(k, true); }
                    for &k in keys.iter().rev() { send_vk(k, false); }
                };
                match id {
                    1 => tap(&[0x5b, 0x44]),       // win-d
                    2 => tap(&[0xa4, 0x09]),       // alt-tab
                    3 => tap(&[0xa2, 0xa0, 0x1b]), // ctrl-shift-esc
                    4 => {
                        let _ = std::process::Command::new("rundll32.exe").args(["user32.dll,LockWorkStation"]).spawn();
                    }
                    _ => {}
                }
            }
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use super::NativeInputCmd;
    use core_graphics::display::CGDisplay;
    use core_graphics::event::{
        CGEvent, CGEventTapLocation, CGEventType, CGMouseButton,
    };
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
    use core_graphics::geometry::CGPoint;

    use std::sync::atomic::{AtomicBool, Ordering};

    static DISPLAY_RECTS: std::sync::Mutex<Vec<(i32, i32, i32, i32)>> = std::sync::Mutex::new(Vec::new());
    static LEFT_DOWN: AtomicBool = AtomicBool::new(false);
    static RIGHT_DOWN: AtomicBool = AtomicBool::new(false);

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrustedWithOptions(options: core_foundation::base::CFTypeRef) -> bool;
    }

    pub fn init_input() {
        use core_foundation::base::TCFType;
        use core_foundation::boolean::CFBoolean;
        use core_foundation::dictionary::CFDictionary;
        use core_foundation::string::CFString;
        unsafe {
            let k = CFString::new("AXTrustedCheckOptionPrompt");
            let v = CFBoolean::true_value();
            let dict = CFDictionary::from_CFType_pairs(&[(k.as_CFType(), v.as_CFType())]);
            let trusted = AXIsProcessTrustedWithOptions(dict.as_concrete_TypeRef() as _);
            if !trusted {
                eprintln!("[input_mac] Accessibility permission not granted yet; prompted user.");
            }
        }
    }
    pub fn set_display_rects(rects: Vec<(i32, i32, i32, i32)>) {
        if let Ok(mut guard) = DISPLAY_RECTS.lock() {
            *guard = rects;
        }
    }
    pub fn get_display_rect(idx: usize) -> Option<(i32, i32, i32, i32)> {
        DISPLAY_RECTS.lock().ok().and_then(|g| g.get(idx).copied())
    }
    pub fn refresh_displays() {}

    fn resolve_coords(display_idx: u8, x_norm: f32, y_norm: f32) -> CGPoint {
        if let Ok(guard) = DISPLAY_RECTS.lock() {
            if let Some(&(rx, ry, rw, rh)) = guard.get(display_idx as usize).or_else(|| guard.first()) {
                let x = rx as f64 + (x_norm.clamp(0.0, 1.0) as f64) * (rw.max(1) as f64);
                let y = ry as f64 + (y_norm.clamp(0.0, 1.0) as f64) * (rh.max(1) as f64);
                return CGPoint::new(x, y);
            }
        }
        let displays = CGDisplay::active_displays().unwrap_or_default();
        let did = *displays.get(display_idx as usize).or_else(|| displays.first()).unwrap_or(&0);
        let bounds = CGDisplay::new(did).bounds();
        let x = bounds.origin.x + (x_norm.clamp(0.0, 1.0) as f64) * bounds.size.width;
        let y = bounds.origin.y + (y_norm.clamp(0.0, 1.0) as f64) * bounds.size.height;
        CGPoint::new(x, y)
    }

    fn map_dom_code_to_mac(code: &str) -> Option<u16> {
        Some(match code {
            "KeyA" => 0x00, "KeyS" => 0x01, "KeyD" => 0x02, "KeyF" => 0x03, "KeyH" => 0x04, "KeyG" => 0x05,
            "KeyZ" => 0x06, "KeyX" => 0x07, "KeyC" => 0x08, "KeyV" => 0x09, "KeyB" => 0x0b, "KeyQ" => 0x0c,
            "KeyW" => 0x0d, "KeyE" => 0x0e, "KeyR" => 0x0f, "KeyY" => 0x10, "KeyT" => 0x11,
            "Digit1" => 0x12, "Digit2" => 0x13, "Digit3" => 0x14, "Digit4" => 0x15, "Digit6" => 0x16, "Digit5" => 0x17,
            "Equal" => 0x18, "Digit9" => 0x19, "Digit7" => 0x1a, "Minus" => 0x1b, "Digit8" => 0x1c, "Digit0" => 0x1d,
            "BracketRight" => 0x1e, "KeyO" => 0x1f, "KeyU" => 0x20, "BracketLeft" => 0x21, "KeyI" => 0x22, "KeyP" => 0x23,
            "Enter" | "NumpadEnter" => 0x24, "KeyL" => 0x25, "KeyJ" => 0x26, "Quote" => 0x27, "KeyK" => 0x28,
            "Semicolon" => 0x29, "Backslash" => 0x2a, "Comma" => 0x2b, "Slash" => 0x2c, "KeyN" => 0x2d, "KeyM" => 0x2e,
            "Period" => 0x2f, "Tab" => 0x30, "Space" => 0x31, "Backquote" => 0x32, "Backspace" => 0x33, "Escape" => 0x35,
            "MetaRight" => 0x36, "MetaLeft" => 0x37, "ShiftLeft" => 0x38, "CapsLock" => 0x39, "AltLeft" => 0x3a,
            "ControlLeft" => 0x3b, "ShiftRight" => 0x3c, "AltRight" => 0x3d, "ControlRight" => 0x3e,
            "F1" => 0x7a, "F2" => 0x78, "F3" => 0x63, "F4" => 0x76, "F5" => 0x60, "F6" => 0x61,
            "F7" => 0x62, "F8" => 0x64, "F9" => 0x65, "F10" => 0x6d, "F11" => 0x67, "F12" => 0x6f,
            "Home" => 0x73, "PageUp" => 0x74, "Delete" => 0x75, "End" => 0x77, "PageDown" => 0x79,
            "ArrowLeft" => 0x7b, "ArrowRight" => 0x7c, "ArrowDown" => 0x7d, "ArrowUp" => 0x7e,
            _ => return None,
        })
    }

    pub fn execute(cmd: NativeInputCmd) {
        let Ok(src) = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
            .or_else(|_| CGEventSource::new(CGEventSourceStateID::CombinedSessionState))
            .or_else(|_| CGEventSource::new(CGEventSourceStateID::Private)) else { return };
        match cmd {
            NativeInputCmd::MouseMove { display_idx, x_norm, y_norm } => {
                let pt = resolve_coords(display_idx, x_norm, y_norm);
                let ev_type = if LEFT_DOWN.load(Ordering::Relaxed) {
                    CGEventType::LeftMouseDragged
                } else if RIGHT_DOWN.load(Ordering::Relaxed) {
                    CGEventType::RightMouseDragged
                } else {
                    CGEventType::MouseMoved
                };
                if let Ok(ev) = CGEvent::new_mouse_event(src, ev_type, pt, CGMouseButton::Left) {
                    ev.post(CGEventTapLocation::HID);
                }
            }
            NativeInputCmd::MouseBtn { display_idx, button, down, x_norm, y_norm } => {
                let pt = resolve_coords(display_idx, x_norm, y_norm);
                if button == 0 {
                    LEFT_DOWN.store(down, Ordering::Relaxed);
                } else if button == 2 {
                    RIGHT_DOWN.store(down, Ordering::Relaxed);
                }
                let (et, mb) = match (button, down) {
                    (2, true) => (CGEventType::RightMouseDown, CGMouseButton::Right),
                    (2, false) => (CGEventType::RightMouseUp, CGMouseButton::Right),
                    (1, true) => (CGEventType::OtherMouseDown, CGMouseButton::Center),
                    (1, false) => (CGEventType::OtherMouseUp, CGMouseButton::Center),
                    (_, true) => (CGEventType::LeftMouseDown, CGMouseButton::Left),
                    (_, false) => (CGEventType::LeftMouseUp, CGMouseButton::Left),
                };
                if let Ok(ev) = CGEvent::new_mouse_event(src, et, pt, mb) {
                    ev.post(CGEventTapLocation::HID);
                }
            }
            NativeInputCmd::MouseWheel { delta_y } => {
                extern "C" {
                    fn CGEventCreateScrollWheelEvent(
                        source: *const std::ffi::c_void,
                        units: u32,
                        wheel_count: u32,
                        wheel1: i32,
                    ) -> *mut std::ffi::c_void;
                    fn CGEventPost(tap: u32, event: *mut std::ffi::c_void);
                    fn CFRelease(cf: *const std::ffi::c_void);
                }
                unsafe {
                    let step = if delta_y.abs() == 1 { -(delta_y as i32) } else { -(delta_y as i32) / 2 };
                    let ev = CGEventCreateScrollWheelEvent(std::ptr::null(), 1, 1, step);
                    if !ev.is_null() {
                        CGEventPost(0, ev);
                        CFRelease(ev);
                    }
                }
            }
            NativeInputCmd::Key { code, down } => {
                if let Some(kc) = map_dom_code_to_mac(&code) {
                    if let Ok(ev) = CGEvent::new_keyboard_event(src, kc, down) {
                        ev.post(CGEventTapLocation::HID);
                    }
                }
            }
            NativeInputCmd::Shortcut { id } => {
                if id == 2 || id == 5 {
                    if let Ok(d1) = CGEvent::new_keyboard_event(src.clone(), 0x37, true) { d1.post(CGEventTapLocation::HID); }
                    if let Ok(d2) = CGEvent::new_keyboard_event(src.clone(), 0x30, true) { d2.post(CGEventTapLocation::HID); }
                    if let Ok(u2) = CGEvent::new_keyboard_event(src.clone(), 0x30, false) { u2.post(CGEventTapLocation::HID); }
                    if let Ok(u1) = CGEvent::new_keyboard_event(src, 0x37, false) { u1.post(CGEventTapLocation::HID); }
                }
            }
        }
    }
}

pub use imp::{execute, get_display_rect, init_input, set_display_rects};
