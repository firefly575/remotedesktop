'use strict';
/**
 * 远程游戏 · Windows 输入与窗口控制（koffi FFI + user32/kernel32）
 * 鼠标绝对移动 / 按键 / 滚轮 / 键盘扫描码 / Unicode 文本 / 窗口枚举与前台聚焦
 */
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const shell32 = koffi.load('shell32.dll');
const advapi32 = koffi.load('advapi32.dll');

// 统一使用 Per-Monitor V2 DPI 感知：窗口坐标、客户区坐标、光标坐标都按物理像素计算，
// 避免 125% / 150% 缩放下输入落点偏移。
try {
  const SetProcessDpiAwarenessContext = user32.func('bool __stdcall SetProcessDpiAwarenessContext(intptr_t value)');
  if (!SetProcessDpiAwarenessContext(-4)) throw new Error('PMv2 failed');
} catch (_) {
  try {
    const SetProcessDPIAware = user32.func('bool __stdcall SetProcessDPIAware()');
    SetProcessDPIAware();
  } catch (_) { /* 不支持时退回系统默认 */ }
}

const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
const INPUTU = koffi.union('INPUTU', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUTU });
const INPUT_SIZE = koffi.sizeof(INPUT);

const f = (sig) => user32.func(sig);
const GetCursorPos = f('bool __stdcall GetCursorPos(_Out_ POINT *pt)');
const SendInput = f('uint32 __stdcall SendInput(uint32 n, INPUT *inputs, int32 sz)');
const GetSystemMetrics = f('int32 __stdcall GetSystemMetrics(int32 idx)');
const GetForegroundWindow = f('uintptr_t __stdcall GetForegroundWindow()');
const SetForegroundWindow = f('bool __stdcall SetForegroundWindow(uintptr_t hwnd)');
const BringWindowToTop = f('bool __stdcall BringWindowToTop(uintptr_t hwnd)');
const SetFocus = f('uintptr_t __stdcall SetFocus(uintptr_t hwnd)');
const ShowWindow = f('bool __stdcall ShowWindow(uintptr_t hwnd, int32 cmd)');
const IsIconic = f('bool __stdcall IsIconic(uintptr_t hwnd)');
const IsZoomed = f('bool __stdcall IsZoomed(uintptr_t hwnd)');
const IsWindow = f('bool __stdcall IsWindow(uintptr_t hwnd)');
const IsWindowVisible = f('bool __stdcall IsWindowVisible(uintptr_t hwnd)');
const GetTopWindow = f('uintptr_t __stdcall GetTopWindow(uintptr_t hwnd)');
const GetWindow = f('uintptr_t __stdcall GetWindow(uintptr_t hwnd, uint32 cmd)');
const GetWindowTextLengthW = f('int32 __stdcall GetWindowTextLengthW(uintptr_t hwnd)');
const GetWindowTextW = f('int32 __stdcall GetWindowTextW(uintptr_t hwnd, void *buf, int32 max)');
const GetClassNameW = f('int32 __stdcall GetClassNameW(uintptr_t hwnd, void *buf, int32 max)');
const SetWindowPos = f('bool __stdcall SetWindowPos(uintptr_t hwnd, uintptr_t after, int32 x, int32 y, int32 cx, int32 cy, uint32 flags)');
const GetWindowRect = f('bool __stdcall GetWindowRect(uintptr_t hwnd, _Out_ RECT *r)');
const GetClientRect = f('bool __stdcall GetClientRect(uintptr_t hwnd, _Out_ RECT *r)');
const ClientToScreen = f('bool __stdcall ClientToScreen(uintptr_t hwnd, _Inout_ POINT *pt)');
const GetWindowThreadProcessId = f('uint32 __stdcall GetWindowThreadProcessId(uintptr_t hwnd, _Out_ uint32 *pid)');
const AttachThreadInput = f('bool __stdcall AttachThreadInput(uint32 a, uint32 b, bool attach)');
const keybd_event = f('void __stdcall keybd_event(uint8 vk, uint8 scan, uint32 flags, uintptr_t extra)');
const PostMessageW = f('bool __stdcall PostMessageW(uintptr_t hwnd, uint32 msg, uintptr_t wp, intptr_t lp)');
const GetCurrentThreadId = kernel32.func('uint32 __stdcall GetCurrentThreadId()');
const CreateToolhelp32Snapshot = kernel32.func('uintptr_t __stdcall CreateToolhelp32Snapshot(uint32 flags, uint32 pid)');
const Process32FirstW = kernel32.func('bool __stdcall Process32FirstW(uintptr_t snap, _Inout_ void *entry)');
const Process32NextW = kernel32.func('bool __stdcall Process32NextW(uintptr_t snap, _Inout_ void *entry)');
const CloseHandle = kernel32.func('bool __stdcall CloseHandle(uintptr_t h)');
const IsUserAnAdmin = shell32.func('bool __stdcall IsUserAnAdmin()');
const GetLogicalDrives = kernel32.func('uint32 __stdcall GetLogicalDrives()');
const FindWindowExW = user32.func('uintptr_t __stdcall FindWindowExW(uintptr_t parent, uintptr_t childAfter, str16 cls, str16 title)');
const RegGetValueW = advapi32.func('int32 __stdcall RegGetValueW(uintptr_t hkey, str16 lpSubKey, str16 lpValue, uint32 dwFlags, void *pdwType, void *pvData, void *pcbData)');
const RegOpenKeyExW = advapi32.func('int32 __stdcall RegOpenKeyExW(uintptr_t hKey, str16 lpSubKey, uint32 ulOptions, uint32 samDesired, _Out_ uintptr_t *phkResult)');
const RegSetValueExW = advapi32.func('int32 __stdcall RegSetValueExW(uintptr_t hKey, str16 lpValueName, uint32 Reserved, uint32 dwType, void *lpData, uint32 cbData)');
const RegCloseKey = advapi32.func('int32 __stdcall RegCloseKey(uintptr_t hKey)');

const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const MOVE = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010;
const MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040, WHEEL = 0x0800, ABSOLUTE = 0x8000, VIRTUALDESK = 0x4000;
const EXTENDEDKEY = 0x0001, KEYUP = 0x0002, SCANCODE = 0x0008, UNICODE = 0x0004;

function sendInputs(list) {
  if (!list.length) return 0;
  return SendInput(list.length, list, INPUT_SIZE);
}

function mouseInput(dx, dy, data, flags) {
  return { type: INPUT_MOUSE, u: { mi: { dx, dy, mouseData: data >>> 0, dwFlags: flags >>> 0, time: 0, dwExtraInfo: 0 } } };
}

function keyInput(scan, flags, vk) {
  return { type: INPUT_KEYBOARD, u: { ki: { wVk: vk || 0, wScan: scan, dwFlags: flags >>> 0, time: 0, dwExtraInfo: 0 } } };
}

// ---------------------------------------------------------------- 鼠标

function cursorPos() {
  const pt = {};
  GetCursorPos(pt);
  return [pt.x, pt.y];
}

function screenSize() {
  return [GetSystemMetrics(0), GetSystemMetrics(1)];
}

function absXY(x, y) {
  const cx = Math.min(1, Math.max(0, Number(x) || 0));
  const cy = Math.min(1, Math.max(0, Number(y) || 0));
  return [Math.round(cx * 65535), Math.round(cy * 65535)];
}

/** 整个虚拟桌面（所有显示器合并）的矩形：SM_XVIRTUALSCREEN/Y/CX/CY */
function virtualScreenRect() {
  return {
    left: GetSystemMetrics(76),
    top: GetSystemMetrics(77),
    width: GetSystemMetrics(78),
    height: GetSystemMetrics(79),
  };
}

function mouseMoveNorm(x, y) {
  const [ax, ay] = absXY(x, y);
  sendInputs([mouseInput(ax, ay, 0, MOVE | ABSOLUTE | VIRTUALDESK)]);
}

function mouseMoveRel(dx, dy) {
  const rx = Math.trunc(Math.round(Number(dx) || 0));
  const ry = Math.trunc(Math.round(Number(dy) || 0));
  if (!rx && !ry) return;
  sendInputs([mouseInput(rx, ry, 0, MOVE)]);
}

const clamp01 = (v) => Math.min(1, Math.max(0, Number(v) || 0));

/** 目标窗口客户区在屏幕上的物理像素矩形（进程已启用 PMv2 DPI 感知） */
function clientRectOnScreen(hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return null;
  try {
    const r = {};
    if (!GetClientRect(hwnd, r)) return null;
    const pt = { x: 0, y: 0 };
    if (!ClientToScreen(hwnd, pt)) return null;
    const width = Math.max(0, r.right - r.left);
    const height = Math.max(0, r.bottom - r.top);
    return { left: pt.x, top: pt.y, right: pt.x + width, bottom: pt.y + height, width, height };
  } catch (_) {
    return null;
  }
}

/** 归一化坐标 → 矩形内物理像素（左上角像素 = left/top，右下角像素 = left+width-1/top+height-1） */
function normToRectPx(rect, x, y) {
  const left = Number(rect.left) || 0;
  const top = Number(rect.top) || 0;
  const w = Math.max(1, Number(rect.width) || 1);
  const h = Math.max(1, Number(rect.height) || 1);
  // 用 width-1 换算：x=1 落在最后一列像素上，避免越界 1px 跑到相邻显示器上
  const px = left + clamp01(x) * (w - 1);
  const py = top + clamp01(y) * (h - 1);
  return [px, py];
}

/** 把「相对目标窗口客户区的 0..1 坐标」转成屏幕物理像素；没有可用窗口时退回整屏 */
function normToScreenPx(hwnd, x, y) {
  const cr = hwnd ? clientRectOnScreen(hwnd) : null;
  if (cr && cr.width > 4 && cr.height > 4) {
    return normToRectPx(cr, x, y);
  }
  const [sw, sh] = screenSize();
  return [clamp01(x) * Math.max(1, sw - 1), clamp01(y) * Math.max(1, sh - 1)];
}

/** 屏幕物理像素 → SendInput 绝对坐标（按整个虚拟桌面归一化，支持多显示器/虚拟屏） */
function pxToAbs(px, py) {
  const v = virtualScreenRect();
  const nx = v.width > 1 ? (Number(px) - v.left) / (v.width - 1) : 0;
  const ny = v.height > 1 ? (Number(py) - v.top) / (v.height - 1) : 0;
  return [Math.round(clamp01(nx) * 65535), Math.round(clamp01(ny) * 65535)];
}

/** 相对目标窗口客户区的规范化坐标移动鼠标（窗口/全屏任意位置都准确落点） */
function mouseMoveTo(hwnd, x, y) {
  const [px, py] = normToScreenPx(hwnd, x, y);
  const [ax, ay] = pxToAbs(px, py);
  sendInputs([mouseInput(ax, ay, 0, MOVE | ABSOLUTE | VIRTUALDESK)]);
}

/** 相对指定显示器/窗口矩形的规范化坐标移动鼠标（远程控制：物理桌面 / 虚拟桌面 / 采集矩形） */
function mouseMoveToRect(rect, x, y) {
  if (!rect) return;
  const [px, py] = normToRectPx(rect, x, y);
  const [ax, ay] = pxToAbs(px, py);
  sendInputs([mouseInput(ax, ay, 0, MOVE | ABSOLUTE | VIRTUALDESK)]);
}

const BUTTON_FLAGS = {
  0: [LEFTDOWN, LEFTUP],
  1: [MIDDLEDOWN, MIDDLEUP],
  2: [RIGHTDOWN, RIGHTUP],
};

function mouseButton(button, down, x, y, hwnd) {
  const flags = BUTTON_FLAGS[Number(button) | 0];
  if (!flags) return;
  const list = [];
  if (x !== undefined && x !== null && y !== undefined && y !== null) {
    const [ax, ay] = hwnd ? pxToAbs(...normToScreenPx(hwnd, x, y)) : absXY(x, y);
    list.push(mouseInput(ax, ay, 0, MOVE | ABSOLUTE | VIRTUALDESK));
  }
  list.push(mouseInput(0, 0, 0, down ? flags[0] : flags[1]));
  sendInputs(list);
}

/** 远程控制：在指定显示器/窗口矩形内点击/抬起 */
function mouseButtonInRect(button, down, x, y, rect) {
  const flags = BUTTON_FLAGS[Number(button) | 0];
  if (!flags) return;
  const list = [];
  if (rect && x !== undefined && x !== null && y !== undefined && y !== null) {
    const [px, py] = normToRectPx(rect, x, y);
    const [ax, ay] = pxToAbs(px, py);
    list.push(mouseInput(ax, ay, 0, MOVE | ABSOLUTE | VIRTUALDESK));
  }
  list.push(mouseInput(0, 0, 0, down ? flags[0] : flags[1]));
  sendInputs(list);
}

function mouseWheel(delta) {
  const d = Math.trunc(delta);
  if (!d) return;
  sendInputs([mouseInput(0, 0, d, WHEEL)]);
}

// ---------------------------------------------------------------- 键盘

// JS KeyboardEvent.code -> [扫描码, 是否扩展键]
const SCAN_CODES = {
  Escape: [0x01, 0], Digit1: [0x02, 0], Digit2: [0x03, 0], Digit3: [0x04, 0], Digit4: [0x05, 0],
  Digit5: [0x06, 0], Digit6: [0x07, 0], Digit7: [0x08, 0], Digit8: [0x09, 0], Digit9: [0x0A, 0],
  Digit0: [0x0B, 0], Minus: [0x0C, 0], Equal: [0x0D, 0], Backspace: [0x0E, 0], Tab: [0x0F, 0],
  KeyQ: [0x10, 0], KeyW: [0x11, 0], KeyE: [0x12, 0], KeyR: [0x13, 0], KeyT: [0x14, 0],
  KeyY: [0x15, 0], KeyU: [0x16, 0], KeyI: [0x17, 0], KeyO: [0x18, 0], KeyP: [0x19, 0],
  BracketLeft: [0x1A, 0], BracketRight: [0x1B, 0], Enter: [0x1C, 0], ControlLeft: [0x1D, 0],
  KeyA: [0x1E, 0], KeyS: [0x1F, 0], KeyD: [0x20, 0], KeyF: [0x21, 0], KeyG: [0x22, 0],
  KeyH: [0x23, 0], KeyJ: [0x24, 0], KeyK: [0x25, 0], KeyL: [0x26, 0], Semicolon: [0x27, 0],
  Quote: [0x28, 0], Backquote: [0x29, 0], ShiftLeft: [0x2A, 0], Backslash: [0x2B, 0],
  KeyZ: [0x2C, 0], KeyX: [0x2D, 0], KeyC: [0x2E, 0], KeyV: [0x2F, 0], KeyB: [0x30, 0],
  KeyN: [0x31, 0], KeyM: [0x32, 0], Comma: [0x33, 0], Period: [0x34, 0], Slash: [0x35, 0],
  ShiftRight: [0x36, 0], NumpadMultiply: [0x37, 0], AltLeft: [0x38, 0], Space: [0x39, 0],
  CapsLock: [0x3A, 0], F1: [0x3B, 0], F2: [0x3C, 0], F3: [0x3D, 0], F4: [0x3E, 0], F5: [0x3F, 0],
  F6: [0x40, 0], F7: [0x41, 0], F8: [0x42, 0], F9: [0x43, 0], F10: [0x44, 0], NumLock: [0x45, 0],
  ScrollLock: [0x46, 0], Numpad7: [0x47, 0], Numpad8: [0x48, 0], Numpad9: [0x49, 0],
  NumpadSubtract: [0x4A, 0], Numpad4: [0x4B, 0], Numpad5: [0x4C, 0], Numpad6: [0x4D, 0],
  NumpadAdd: [0x4E, 0], Numpad1: [0x4F, 0], Numpad2: [0x50, 0], Numpad3: [0x51, 0],
  Numpad0: [0x52, 0], NumpadDecimal: [0x53, 0], F11: [0x57, 0], F12: [0x58, 0],
  // 扩展键
  ControlRight: [0x1D, 1], NumpadDivide: [0x35, 1], PrintScreen: [0x37, 1], AltRight: [0x38, 1],
  Home: [0x47, 1], ArrowUp: [0x48, 1], PageUp: [0x49, 1], ArrowLeft: [0x4B, 1], ArrowRight: [0x4D, 1],
  End: [0x4F, 1], ArrowDown: [0x50, 1], PageDown: [0x51, 1], Insert: [0x52, 1], Delete: [0x53, 1],
  NumpadEnter: [0x1C, 1], MetaLeft: [0x5B, 1], MetaRight: [0x5C, 1], ContextMenu: [0x5D, 1],
};

/** 取 JS KeyboardEvent.code 对应的 [扫描码, 是否扩展键]；未知返回 null */
function scanInfo(code) {
  return SCAN_CODES[code] || null;
}

function sendKey(code, down) {
  const item = SCAN_CODES[code];
  if (!item) return false;
  let flags = SCANCODE;
  if (item[1]) flags |= EXTENDEDKEY;
  if (!down) flags |= KEYUP;
  sendInputs([keyInput(item[0], flags, 0)]);
  return true;
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) { /* ignore */ }
}

/** 逐字符 Unicode 注入（中文、密码、符号都可输入，不依赖剪贴板） */
function typeUnicode(text) {
  for (const ch of String(text || '')) {
    if (ch === '\r') continue;
    if (ch === '\n') {
      sendKey('Enter', true);
      sleepSync(10);
      sendKey('Enter', false);
      continue;
    }
    const units = [];
    for (let i = 0; i < ch.length; i++) units.push(ch.charCodeAt(i));
    const list = [];
    for (const u of units) list.push(keyInput(u, UNICODE, 0));
    for (const u of units) list.push(keyInput(u, UNICODE | KEYUP, 0));
    sendInputs(list);
    sleepSync(4);
  }
}

// ---------------------------------------------------------------- 桌面图标显示

const EXPLORER_ADV = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced';

function findDesktopDefView() {
  try {
    let p = FindWindowExW(0, 0, 'Progman', null);
    if (p) {
      const dv = FindWindowExW(p, 0, 'SHELLDLL_DefView', null);
      if (dv) return dv;
    }
    let w = 0;
    let guard = 0;
    while ((w = FindWindowExW(0, w, 'WorkerW', null)) && guard++ < 300) {
      const dv = FindWindowExW(w, 0, 'SHELLDLL_DefView', null);
      if (dv) return dv;
    }
  } catch (_) { /* ignore */ }
  return 0;
}

/** 当前桌面图标是否处于隐藏状态（HideIcons=1） */
function desktopIconsHidden() {
  try {
    const buf = Buffer.alloc(4);
    const sz = Buffer.alloc(4);
    sz.writeUInt32LE(4, 0);
    const rc = RegGetValueW(0x80000001, EXPLORER_ADV, 'HideIcons', 0x10, null, buf, sz);
    if (rc !== 0) return false;
    return buf.readUInt32LE(0) !== 0;
  } catch (_) {
    return false;
  }
}

/** 显示/隐藏桌面图标（立即生效：改注册表并向 SHELLDLL_DefView 发切换命令刷新） */
function setDesktopIconsVisible(visible) {
  const wantHidden = !visible;
  try {
    if (desktopIconsHidden() === wantHidden) return true;
    const hkey = [0];
    const rc = RegOpenKeyExW(0x80000001, EXPLORER_ADV, 0, 0x0002, hkey);
    if (rc !== 0) return false;
    const data = Buffer.alloc(4);
    data.writeUInt32LE(wantHidden ? 1 : 0, 0);
    const rc2 = RegSetValueExW(hkey[0], 'HideIcons', 0, 4, data, 4);
    RegCloseKey(hkey[0]);
    if (rc2 !== 0) return false;
    const dv = findDesktopDefView();
    if (dv) postMessage(dv, 0x0111, 0x7402, 0); // 切换“显示桌面图标”
    return true;
  } catch (_) {
    return false;
  }
}

/** 任务栏是否显示在所有显示器（MMTaskbarEnabled=1，默认开启） */
function taskbarOnAllDisplays() {
  try {
    const buf = Buffer.alloc(4);
    const sz = Buffer.alloc(4);
    sz.writeUInt32LE(4, 0);
    const rc = RegGetValueW(0x80000001, EXPLORER_ADV, 'MMTaskbarEnabled', 0x10, null, buf, sz);
    if (rc !== 0) return true;
    return buf.readUInt32LE(0) !== 0;
  } catch (_) {
    return true;
  }
}

/** 设置任务栏是否显示在所有显示器（1=所有显示器；需要重启资源管理器或下次启动生效） */
function setTaskbarOnAllDisplays(on) {
  try {
    if (taskbarOnAllDisplays() === !!on) return true;
    const hkey = [0];
    const rc = RegOpenKeyExW(0x80000001, EXPLORER_ADV, 0, 0x0002, hkey);
    if (rc !== 0) return false;
    const data = Buffer.alloc(4);
    data.writeUInt32LE(on ? 1 : 0, 0);
    const rc2 = RegSetValueExW(hkey[0], 'MMTaskbarEnabled', 0, 4, data, 4);
    RegCloseKey(hkey[0]);
    return rc2 === 0;
  } catch (_) {
    return false;
  }
}

/** 窗口所属进程 PID */
function windowPid(hwnd) {
  if (!hwnd) return 0;
  try {
    const out = [0];
    GetWindowThreadProcessId(hwnd, out);
    return out[0] || 0;
  } catch (_) {
    return 0;
  }
}

// ---------------------------------------------------------------- 窗口

const SYSTEM_TITLES = new Set(['Program Manager', 'Windows 输入体验', 'Windows Input Experience', 'Default IME', 'MSCTFIME UI']);

function listWindows() {
  const out = [];
  let hwnd = GetTopWindow(0);
  let guard = 0;
  while (hwnd && guard++ < 4000) {
    if (IsWindowVisible(hwnd)) {
      const len = GetWindowTextLengthW(hwnd);
      let title = '';
      if (len > 0) {
        const buf = Buffer.alloc((len + 2) * 2);
        GetWindowTextW(hwnd, buf, len + 1);
        title = buf.toString('utf16le');
        const z = title.indexOf('\u0000');
        if (z >= 0) title = title.slice(0, z);
      }
      const cbuf = Buffer.alloc(520);
      GetClassNameW(hwnd, cbuf, 256);
      let cls = cbuf.toString('utf16le');
      const z2 = cls.indexOf('\u0000');
      if (z2 >= 0) cls = cls.slice(0, z2);
      const pidOut = [0];
      GetWindowThreadProcessId(hwnd, pidOut);
      const rect = {};
      GetWindowRect(hwnd, rect);
      const w = Math.max(0, rect.right - rect.left);
      const h = Math.max(0, rect.bottom - rect.top);
      out.push({
        hwnd, pid: pidOut[0], title, class: cls,
        left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
        width: w, height: h, area: w * h,
      });
    }
    hwnd = GetWindow(hwnd, 2); // GW_HWNDNEXT
  }
  return out;
}

function getForegroundWindow() {
  return Number(GetForegroundWindow() || 0);
}

function isWindow(hwnd) {
  return !!hwnd && !!IsWindow(hwnd);
}

/** 读取指定窗口标题（返回空串表示无标题/窗口不存在） */
function getWindowTitle(hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return '';
  const len = GetWindowTextLengthW(hwnd);
  if (len <= 0) return '';
  const buf = Buffer.alloc((len + 2) * 2);
  GetWindowTextW(hwnd, buf, len + 1);
  let s = buf.toString('utf16le');
  const z = s.indexOf('\u0000');
  if (z >= 0) s = s.slice(0, z);
  return s;
}

function isWindowVisible(hwnd) {
  return !!hwnd && !!IsWindowVisible(hwnd);
}

function isIconic(hwnd) {
  return !!hwnd && !!IsWindow(hwnd) && !!IsIconic(hwnd);
}

function focusWindow(hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return false;
  if (IsIconic(hwnd)) ShowWindow(hwnd, 9); // SW_RESTORE
  else ShowWindow(hwnd, 5); // SW_SHOW
  const fg = getForegroundWindow();
  if (fg === Number(hwnd)) return true;
  const curTid = GetCurrentThreadId();
  const pidTmp = [0];
  const tgtTid = GetWindowThreadProcessId(hwnd, pidTmp);
  let fgTid = 0;
  if (fg) {
    const tmp2 = [0];
    fgTid = GetWindowThreadProcessId(fg, tmp2);
  }
  // 轻敲 ALT 解除前台锁
  keybd_event(0x12, 0, 0, 0);
  keybd_event(0x12, 0, KEYUP, 0);
  const attached = [];
  for (const tid of new Set([fgTid, tgtTid])) {
    if (tid && tid !== curTid) {
      if (AttachThreadInput(curTid, tid, true)) attached.push(tid);
    }
  }
  try {
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
    SetFocus(hwnd);
  } finally {
    for (const tid of attached) AttachThreadInput(curTid, tid, false);
  }
  sleepSync(30);
  return getForegroundWindow() === Number(hwnd);
}

function postMessage(hwnd, msg, wp = 0, lp = 0) {
  try {
    return !!PostMessageW(hwnd, msg, wp, lp);
  } catch (_) {
    return false;
  }
}

/** 窗口外框在屏幕上的物理像素矩形 */
function windowRect(hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return null;
  try {
    const r = {};
    if (!GetWindowRect(hwnd, r)) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.right - r.left, height: r.bottom - r.top };
  } catch (_) {
    return null;
  }
}

/**
 * 确保窗口位于指定显示器矩形内（虚拟屏）：
 * 客户区已完整位于目标显示器内则不动；否则：
 *  - 比目标显示器大 / 已最大化 / 接近铺满整块显示器：把「客户区」精确铺满目标显示器——
 *    外框尺寸加上标题栏与边框厚度、位置相应外扩（避免带边框窗口被强行设成显示器尺寸后
 *    客户区变成 1904x1041 这类非 16:9 尺寸，游戏按客户区渲染就会横向拉伸/压扁；
 *    标题栏会落到显示器上沿之外，画面区域正好等于 1920x1080）；
 *  - 其他（小窗口在显示器外）：保持尺寸居中移过去。
 * 返回是否发生了移动/缩放。
 */
function ensureWindowOnMonitor(hwnd, rect) {
  if (!hwnd || !rect || !IsWindow(hwnd)) return false;
  const r = windowRect(hwnd);
  if (!r || r.width < 64 || r.height < 64) return false;
  const c = clientRectOnScreen(hwnd) || r;
  // 标题栏 / 边框厚度（物理像素）
  const fl = Math.max(0, c.left - r.left);
  const ft = Math.max(0, c.top - r.top);
  const fr = Math.max(0, r.right - (c.left + c.width));
  const fb = Math.max(0, r.bottom - (c.top + c.height));
  const inside = c.left >= rect.left && c.top >= rect.top
    && c.left + c.width <= rect.left + rect.width
    && c.top + c.height <= rect.top + rect.height;
  const tooBig = c.width > rect.width + 2 || c.height > rect.height + 2;
  const nearFill = c.width >= rect.width * 0.85 && c.height >= rect.height * 0.8;
  const SWP_NOZORDER = 0x0004, SWP_NOACTIVATE = 0x0010, SWP_SHOWWINDOW = 0x0040;
  const wasZoomed = !!IsZoomed(hwnd);
  let nx, ny, nw, nh;
  if (wasZoomed || tooBig || nearFill) {
    // 外框 = 目标显示器矩形向外扩出标题栏/边框厚度 → 客户区正好等于显示器矩形
    nx = rect.left - fl;
    ny = rect.top - ft;
    nw = rect.width + fl + fr;
    nh = rect.height + ft + fb;
  } else if (!inside) {
    // 小窗口在目标显示器外：保持尺寸居中移过去
    nw = Math.min(r.width, rect.width);
    nh = Math.min(r.height, rect.height);
    nx = rect.left + Math.round((rect.width - nw) / 2);
    ny = rect.top + Math.round((rect.height - nh) / 2);
  } else {
    return false;
  }
  if (!wasZoomed && r.left === nx && r.top === ny && r.width === nw && r.height === nh) return false;
  try {
    if (IsIconic(hwnd)) ShowWindow(hwnd, 9); // SW_RESTORE
    else if (wasZoomed) ShowWindow(hwnd, 9); // 先还原再设置（不再最大化，否则边框又回到显示器内）
    const ok = !!SetWindowPos(hwnd, 0, nx, ny, nw, nh, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
    return ok;
  } catch (_) {
    return false;
  }
}

/** 枚举进程（Toolhelp）：[{ pid, ppid, name }] */
function listProcesses() {
  const out = [];
  try {
    const TH32CS_SNAPPROCESS = 0x2;
    const sz = 568; // PROCESSENTRY32W
    const snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (!snap || snap === 0xffffffff || snap === 0xffffffffffffffff) return out;
    try {
      const buf = Buffer.alloc(sz);
      buf.writeUInt32LE(sz, 0);
      let ok = Process32FirstW(snap, buf);
      let guard = 0;
      while (ok && guard++ < 4000) {
        const pid = buf.readUInt32LE(8);
        const ppid = buf.readUInt32LE(32);
        let end = 44;
        while (end + 1 < sz && (buf[end] !== 0 || buf[end + 1] !== 0)) end += 2;
        const name = buf.toString('utf16le', 44, end);
        out.push({ pid, ppid, name });
        buf.writeUInt32LE(sz, 0);
        ok = Process32NextW(snap, buf);
      }
    } finally {
      CloseHandle(snap);
    }
  } catch (_) { /* ignore */ }
  return out;
}

/** 进程及其所有后代的 pid 集合 */
function descendantPids(rootPid) {
  const pids = new Set([Number(rootPid) || 0]);
  if (!rootPid) return pids;
  const procs = listProcesses();
  let added = true;
  while (added) {
    added = false;
    for (const p of procs) {
      if (!pids.has(p.pid) && pids.has(p.ppid)) {
        pids.add(p.pid);
        added = true;
      }
    }
  }
  return pids;
}

function isAdmin() {
  try {
    return Number(IsUserAnAdmin()) !== 0;
  } catch (_) {
    return false;
  }
}

/** 枚举本机存在的盘符，返回 ['C','D',...]（按字母序） */
function getLogicalDrives() {
  const out = [];
  try {
    const mask = Number(GetLogicalDrives()) >>> 0;
    for (let i = 0; i < 26; i++) {
      if (mask & (1 << i)) out.push(String.fromCharCode(65 + i));
    }
  } catch (_) { /* ignore */ }
  return out;
}

/**
 * 找游戏窗口：优先本次启动进程（含子进程）的窗口（最可信，只在这些窗口里选）；进程树里没有窗口时
 * 才退回标题/类名/进程名关键词匹配，最后才是「启动后新出现的大窗口」兜底。
 * beforePids 是启动前已存在的进程：启动上下文里它们的关键词命中窗口默认不当作游戏本体
 * （同名前缀的第三方工具/脚本窗口、浏览器攻略页会被标题关键词误命中，进而被拖到虚拟屏）；
 * 只有本次启动的进程已经退出（游戏由已存在的平台进程/旧实例接管）时，才通过 opts.allowPreexisting 放行。
 */
function findGameWindow(pids, tokens, beforeHwnds, beforePids, opts) {
  const allWins = listWindows();
  // 过滤放在纯选择函数里做（也方便单测）
  const pidSet = pids instanceof Set ? pids : new Set(pids || []);
  const tree = new Set(pidSet);
  for (const pid of pidSet) {
    try {
      for (const d of descendantPids(pid)) tree.add(d);
    } catch (_) { /* ignore */ }
  }
  const nameByPid = new Map();
  for (const p of listProcesses()) nameByPid.set(p.pid, String(p.name || '').toLowerCase());
  const [sw, sh] = screenSize();
  const ctx = {
    tree,
    tokenList: (tokens || []).map((t) => String(t).toLowerCase()).filter((t) => t.length >= 2),
    oldPids: beforePids instanceof Set ? beforePids : new Set(beforePids || []),
    beforeHwnds: beforeHwnds || null,
    allowPreexisting: !!(opts && opts.allowPreexisting),
    fgHwnd: getForegroundWindow(),
    fgMinArea: Math.max(24000, Math.round(sw * sh * 0.08)),
  };
  return pickGameWindowHwnd(allWins, nameByPid, ctx);
}

const GAME_LAUNCHER_RE = /启动器|登录器|更新器|launcher|updater|splash/i;
const BROWSER_PROC_RE = /^(msedge|chrome|firefox|iexplore|brave|opera|vivaldi|360se|360chrome|qqbrowser|sogouexplorer|quark|ucbrowser)\.exe$/i;

/**
 * 纯选择逻辑：从窗口列表中挑出游戏窗口句柄（0=没有）。
 *  1) 优先本次启动进程树（含子进程）自己的窗口，只在这些窗口里选——不把「标题关键词命中」的其他进程窗口
 *     混进来一起比大小/比前台，否则「绝区零 一条龙」这类同名前缀的脚本工具窗口会被当成游戏窗口
 *     （拖到虚拟屏、被采集、被聚焦，且前台一换就在两者之间来回跳）。
 *  2) 进程树里还没有窗口时，才退回标题/类名/进程名关键词匹配（游戏本体不在子进程树里的情况，
 *     如由 Steam/TapTap 等已存在的平台进程拉起，或直接接管已运行的游戏窗口）。
 *     启动上下文里（oldPids 非空）启动前就存在的进程窗口默认排除——它们可能是同名前缀的脚本工具、
 *     浏览器攻略页；只有本次启动的进程已退出（allowPreexisting，游戏交给外部平台/旧实例接管）才放行。
 *  3) 最后兜底：启动后新出现的大窗口（排除启动前已存在进程的窗口）。
 * 一组候选里：优先当前前台（多阶段启动器：用户操作到哪一步就跟着显示哪一步的窗口），
 * 否则优先游戏本体（标题/进程名带 启动器/launcher/updater 的不算），同类取面积最大。
 */
function pickGameWindowHwnd(allWins, nameByPid, ctx) {
  const wins = (allWins || []).filter((w) => w.area >= 24000 && !SYSTEM_TITLES.has(w.title));
  if (!wins.length) return 0;
  const tree = ctx.tree || new Set();
  const tokenList = ctx.tokenList || [];
  const oldPids = ctx.oldPids || new Set();
  const freshOnly = oldPids.size > 0;
  const isLauncherWin = (w) => GAME_LAUNCHER_RE.test(w.title || '') || GAME_LAUNCHER_RE.test(nameByPid.get(w.pid) || '');
  const pickBest = (cands) => {
    if (ctx.fgHwnd) {
      const fgWin = cands.find((w) => w.hwnd === ctx.fgHwnd && w.area >= (ctx.fgMinArea || 24000));
      if (fgWin) return fgWin.hwnd;
    }
    const gameWins = cands.filter((w) => !isLauncherWin(w));
    const pool = gameWins.length ? gameWins : cands;
    return pool.reduce((a, b) => (b.area > a.area ? b : a)).hwnd;
  };

  // 1) 本次启动进程树（含子进程）自己的窗口
  const treeCands = tree.size ? wins.filter((w) => tree.has(w.pid)) : [];
  if (treeCands.length) return pickBest(treeCands);

  // 2) 关键词匹配兜底：进程名命中的优先（确实就是游戏的 exe），其次才是仅标题/类名命中
  //    （排除浏览器窗口——标题里带游戏英文名的攻略页/GitHub 仓库页不是游戏）。
  const tokProc = [];
  const tokTitle = [];
  if (tokenList.length) {
    for (const w of wins) {
      const procName = nameByPid.get(w.pid) || '';
      const procHit = tokenList.some((t) => procName.includes(t));
      const hayHit = procHit || tokenList.some((t) => ((w.title || '') + ' ' + (w.class || '')).toLowerCase().includes(t));
      if (!hayHit) continue;
      if (freshOnly && oldPids.has(w.pid) && !ctx.allowPreexisting) continue;
      if (procHit) tokProc.push(w);
      else if (!BROWSER_PROC_RE.test(procName)) tokTitle.push(w);
    }
  }
  if (tokProc.length) return pickBest(tokProc);
  if (tokTitle.length) return pickBest(tokTitle);

  // 3) 启动后新出现的大窗口
  if (ctx.beforeHwnds) {
    const fresh = wins.filter((w) => !ctx.beforeHwnds.has(w.hwnd) && w.title
      && !oldPids.has(w.pid) && !BROWSER_PROC_RE.test(nameByPid.get(w.pid) || ''));
    if (fresh.length) return fresh.reduce((a, b) => (b.area > a.area ? b : a)).hwnd;
  }
  return 0;
}

module.exports = {
  cursorPos, screenSize, virtualScreenRect, mouseMoveNorm, mouseMoveTo, mouseMoveToRect, mouseMoveRel,
  mouseButton, mouseButtonInRect, mouseWheel,
  sendKey, scanInfo, typeUnicode, normToScreenPx, normToRectPx, listWindows, listProcesses, descendantPids, isAdmin, getLogicalDrives,
  getForegroundWindow, isWindow, isWindowVisible, isIconic,
  focusWindow, postMessage, findGameWindow, pickGameWindowHwnd, getWindowTitle, clientRectOnScreen,
  windowRect, ensureWindowOnMonitor, desktopIconsHidden, setDesktopIconsVisible,
  taskbarOnAllDisplays, setTaskbarOnAllDisplays, windowPid,
};
