'use strict';
/**
 * FIREFLY 桌面图标镜像层（Electron 透明置底窗口）
 * 在虚拟显示器（标准 Windows 显示设备）上铺一层透明窗口，镜像显示桌面图标（用户桌面 + 公共桌面），
 * 支持单击选中、双击打开（ShellExecute）、右键菜单（打开 / 刷新 / 打开文件资源管理器），
 * 桌面文件变化时自动刷新。窗口置于 z-order 底部，其他应用窗口会正常覆盖它。
 *
 * 重要：Windows 桌面图标只画在主显示器上。当目标显示器是主屏时，系统本身已有图标，
 * 镜像层会自动隐藏（避免图标重复）；目标显示器是副屏时自动显示，补上系统不画的图标。
 *
 * 启动参数：
 *   --target=virtual|physical       目标显示器（默认 virtual）
 *   --rect=left,top,width,height    备用物理像素矩形（无法从 Electron 显示器信息推导时使用）
 *   --log=path                      日志文件
 */
const { app, BrowserWindow, ipcMain, screen, shell, Menu, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

function argValue(name) {
  const prefix = '--' + name + '=';
  for (const a of process.argv) {
    if (a.startsWith(prefix)) return a.slice(prefix.length);
  }
  return '';
}

const targetArg = (argValue('target') || 'virtual').toLowerCase();
const targetKind = targetArg === 'physical' ? 'physical' : (targetArg === 'secondary' || targetArg === 'auto') ? 'secondary' : 'virtual';
const rectArg = argValue('rect');
const logPath = argValue('log');
let fallbackRect = null;
if (rectArg) {
  const parts = rectArg.split(',').map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isFinite(n))) {
    fallbackRect = { left: parts[0], top: parts[1], width: parts[2], height: parts[3] };
  }
}

function log(msg) {
  const line = '[' + new Date().toISOString() + '] ' + msg;
  try {
    if (logPath) fs.appendFileSync(logPath, line + '\n');
  } catch (_) { /* ignore */ }
}

// ---- Win32：SetWindowPos（定位 + 压到 z-order 底部）、文件属性、Shell 图标提取 ----
let SetWindowPos = null;
let GetWindowRect = null;
let GetFileAttributesW = null;
let GetWindow = null;
let FindWindowExW = null;
let SHGetFileInfoW = null;
let GetIconInfo = null;
let GetDC = null;
let ReleaseDC = null;
let DestroyIcon = null;
let GetObjectW = null;
let GetDIBits = null;
let DeleteObject = null;
let user32 = null;
let kernel32 = null;
let winApi = null;
try {
  const koffi = require(path.join(__dirname, '..', '..', 'node_modules', 'koffi'));
  user32 = koffi.load('user32.dll');
  kernel32 = koffi.load('kernel32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const shell32 = koffi.load('shell32.dll');
  SetWindowPos = user32.func('bool __stdcall SetWindowPos(uintptr_t hwnd, uintptr_t after, int32 x, int32 y, int32 cx, int32 cy, uint32 flags)');
  GetWindowRect = user32.func('bool __stdcall GetWindowRect(uintptr_t hwnd, void *lpRect)');
  GetFileAttributesW = kernel32.func('uint32 __stdcall GetFileAttributesW(str16 lpFileName)');
  GetWindow = user32.func('uintptr_t __stdcall GetWindow(uintptr_t hwnd, uint32 cmd)');
  FindWindowExW = user32.func('uintptr_t __stdcall FindWindowExW(uintptr_t parent, uintptr_t after, str16 cls, str16 title)');
  SHGetFileInfoW = shell32.func('uintptr_t __stdcall SHGetFileInfoW(str16 pszPath, uint32 dwFileAttributes, void *psfi, uint32 cbFileInfo, uint32 uFlags)');
  GetIconInfo = user32.func('bool __stdcall GetIconInfo(uintptr_t hIcon, void *piconinfo)');
  GetDC = user32.func('uintptr_t __stdcall GetDC(uintptr_t hwnd)');
  ReleaseDC = user32.func('int32 __stdcall ReleaseDC(uintptr_t hwnd, uintptr_t hdc)');
  DestroyIcon = user32.func('bool __stdcall DestroyIcon(uintptr_t hIcon)');
  GetObjectW = gdi32.func('int32 __stdcall GetObjectW(uintptr_t h, int32 c, void *pv)');
  GetDIBits = gdi32.func('int32 __stdcall GetDIBits(uintptr_t hdc, uintptr_t hbm, uint32 start, uint32 lines, void *bits, void *bmi, uint32 usage)');
  DeleteObject = gdi32.func('bool __stdcall DeleteObject(uintptr_t h)');
} catch (err) {
  log('koffi init failed: ' + err.message);
}
try {
  winApi = require(path.join(__dirname, '..', 'lib', 'win'));
} catch (err) {
  log('win api load failed: ' + err.message);
}

let win = null;
let bottomTimer = null;
let refreshTimer = null;
let lastStateSig = '';
let lastLogSig = '';
let lastHiddenLog = '';
let hiddenForPrimary = false;

function hwndOf(w) {
  const buf = w.getNativeWindowHandle();
  return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
}

function sendToBottom() {
  if (!win || win.isDestroyed() || !SetWindowPos) return;
  try {
    // 不能直接用 HWND_BOTTOM：那会排到壁纸窗口（WorkerW/Progman）后面被壁纸挡住。
    // 正确位置是「壁纸之上、所有普通窗口之下」：找到壁纸窗口，插到它上方紧邻窗口的后面。
    const hwnd = hwndOf(win);
    const wall = findWallpaperWindow();
    if (wall) {
      const prev = GetWindow(wall, 3); // GW_HWNDPREV：紧挨在壁纸上面的窗口
      if (prev === hwnd) return; // 已经在正确位置
      // SetWindowPos 的 after 表示「排在该窗口之后（下方）」；prev=0 时用 HWND_TOP 放到最上
      SetWindowPos(hwnd, prev || 0, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    } else {
      SetWindowPos(hwnd, 1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    }
  } catch (_) { /* ignore */ }
}

/** 找到显示桌面壁纸/图标的底层窗口（带 SHELLDLL_DefView 的 WorkerW 或 Progman） */
function findWallpaperWindow() {
  if (!FindWindowExW) return 0;
  try {
    let p = FindWindowExW(0, 0, 'Progman', null);
    if (p && FindWindowExW(p, 0, 'SHELLDLL_DefView', null)) return p;
    let w = 0;
    let guard = 0;
    while ((w = FindWindowExW(0, w, 'WorkerW', null)) && guard++ < 300) {
      if (FindWindowExW(w, 0, 'SHELLDLL_DefView', null)) return w;
    }
  } catch (_) { /* ignore */ }
  return 0;
}

// ---- 目标显示器解析 ----
const VIRTUAL_RE = /(vdd|mtt|virtual display)/i;

/**
 * 把 Electron 的 DIP 显示器坐标换算成 Windows 物理像素矩形。
 * Electron 的显示器按“每块屏物理宽度 / 该屏缩放”排列成 DIP 坐标，
 * 因此某块屏的物理 left = 排在它左边所有屏的物理宽度之和（显示器在本项目中始终横向排列）。
 */
function physicalRectOf(displays, target) {
  const sfOf = (d) => d.scaleFactor || 1;
  const physW = (d) => Math.round(d.bounds.width * sfOf(d));
  const physH = (d) => Math.round(d.bounds.height * sfOf(d));
  let left = 0;
  let top = 0;
  for (const d of displays) {
    if (d.id === target.id) continue;
    if (d.bounds.x < target.bounds.x) left += physW(d);
    if (d.bounds.y < target.bounds.y) top += physH(d);
  }
  return { left, top, width: physW(target), height: physH(target) };
}

function resolveTarget() {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const virtualDisplay = displays.find((d) => VIRTUAL_RE.test(String(d.label || '')));
  let target = null;
  if (targetKind === 'secondary') {
    // 镜像层只铺在「虚拟屏」上（虚拟屏是主屏时下面会隐藏，由系统画真实图标）。
    // 不能简单取「非主屏」：游戏启动/远程桌面连接时虚拟屏会临时切为主屏，
    // 此时非主屏变成物理屏，镜像层会跑到物理屏上盖住真实桌面图标（DPI 1.5 还会被放大成 2880x1620）。
    if (virtualDisplay) target = virtualDisplay;
    else target = displays.find((d) => d.id !== primary.id) || primary;
  } else if (targetKind === 'virtual') {
    target = displays.find((d) => VIRTUAL_RE.test(String(d.label || '')));
    if (!target && fallbackRect) {
      target = displays.find((d) => {
        const r = physicalRectOf(displays, d);
        return Math.abs(r.width - fallbackRect.width) <= 2 && Math.abs(r.height - fallbackRect.height) <= 2;
      }) || null;
    }
    if (!target) target = primary;
  } else {
    target = displays.find((d) => d.id === primary.id && !VIRTUAL_RE.test(String(d.label || '')))
      || displays.find((d) => !VIRTUAL_RE.test(String(d.label || '')))
      || primary;
  }
  const rect = physicalRectOf(displays, target);
  const sig = displays.map((d) => `${d.id}:${d.label}:${d.bounds.x},${d.bounds.y},${d.bounds.width}x${d.bounds.height}@${d.scaleFactor}`).join('|')
    + `#${primary.id}#${target.id}`;
  return { target, primary, rect, sig, isPrimary: target.id === primary.id };
}

function applyBounds(rect) {
  if (!win || win.isDestroyed() || !SetWindowPos) return;
  try {
    if (rect) {
      SetWindowPos(hwndOf(win), 1, rect.left, rect.top, rect.width, rect.height, 0x0010);
    } else {
      SetWindowPos(hwndOf(win), 1, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    }
  } catch (_) { /* ignore */ }
}

/**
 * 同步窗口状态：目标屏是主屏 → 隐藏（系统已画真实图标，避免重复）；
 * 目标屏是副屏 → 显示并精确铺满该屏、压到底层。
 */
function syncWindow(force) {
  if (!win || win.isDestroyed()) return;
  let info;
  try {
    info = resolveTarget();
  } catch (err) {
    log('resolveTarget error: ' + err.message);
    return;
  }
  const changed = force || info.sig !== lastStateSig;
  if (changed) {
    lastStateSig = info.sig;
    if (info.sig !== lastLogSig) {
      lastLogSig = info.sig;
      log(`display state target=${targetKind} id=${info.target.id} label=${info.target.label} primary=${info.isPrimary} rect=${JSON.stringify(info.rect)} all=${JSON.stringify(screen.getAllDisplays().map((d) => ({ id: d.id, label: d.label, bounds: d.bounds, sf: d.scaleFactor })))}`);
    }
  }
  if (info.isPrimary) {
    if (!hiddenForPrimary) {
      hiddenForPrimary = true;
      try { win.hide(); } catch (_) { /* ignore */ }
      log('target display is primary: mirror hidden (system desktop icons are already there)');
    }
    return;
  }
  if (hiddenForPrimary) {
    hiddenForPrimary = false;
    try { win.showInactive(); } catch (_) { /* ignore */ }
    log('target display is secondary: mirror shown');
  }
  if (!win.isVisible()) {
    try { win.showInactive(); } catch (_) { /* ignore */ }
  }
  // 每次都核对实际窗口矩形：游戏切全屏/改显示模式、主屏切换时 Windows 会把镜像窗口挪到别的显示器
  // 或按 DPI 放大，而 Electron 的显示器拓扑（sig）可能没变，只靠 changed 判断不会纠正。
  let actual = null;
  try {
    if (GetWindowRect) {
      const r = Buffer.alloc(16);
      if (GetWindowRect(hwndOf(win), r)) {
        actual = { left: r.readInt32LE(0), top: r.readInt32LE(4), width: r.readInt32LE(8) - r.readInt32LE(0), height: r.readInt32LE(12) - r.readInt32LE(4) };
      }
    }
  } catch (_) { /* ignore */ }
  const mismatch = !!(actual && (Math.abs(actual.left - info.rect.left) > 2 || Math.abs(actual.top - info.rect.top) > 2
    || Math.abs(actual.width - info.rect.width) > 2 || Math.abs(actual.height - info.rect.height) > 2));
  if (mismatch && !changed) {
    log(`window rect mismatch actual=${actual.left},${actual.top} ${actual.width}x${actual.height} -> target=${info.rect.left},${info.rect.top} ${info.rect.width}x${info.rect.height}, re-applying`);
  }
  if (changed || mismatch) {
    applyBounds(info.rect);
    setTimeout(() => {
      if (hiddenForPrimary) return;
      applyBounds(info.rect);
      try {
        if (win.webContents && !win.webContents.isDestroyed()) win.webContents.send('mirror:resize');
      } catch (_) { /* ignore */ }
    }, 260);
    try {
      if (win.webContents && !win.webContents.isDestroyed()) win.webContents.send('mirror:resize');
    } catch (_) { /* ignore */ }
  }
  sendToBottom();
}

// ---- 桌面图标枚举 ----
function desktopDirs() {
  const dirs = [];
  try {
    const d = app.getPath('desktop');
    if (d) dirs.push(d);
  } catch (_) { /* ignore */ }
  try {
    const pubRoot = process.env.PUBLIC || 'C:\\Users\\Public';
    const pub = path.join(pubRoot, 'Desktop');
    if (fs.existsSync(pub) && !dirs.some((x) => x.toLowerCase() === pub.toLowerCase())) dirs.push(pub);
  } catch (_) { /* ignore */ }
  return dirs;
}

function isHiddenOrSystem(fullPath) {
  if (!GetFileAttributesW) return false;
  try {
    const attrs = GetFileAttributesW(fullPath) >>> 0;
    if (attrs === 0xffffffff) return false;
    return (attrs & 0x2) !== 0 || (attrs & 0x4) !== 0; // HIDDEN | SYSTEM
  } catch (_) {
    return false;
  }
}

function listDesktopItems() {
  const items = [];
  const seen = new Set();
  for (const dir of desktopDirs()) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    for (const fileName of names) {
      if (!fileName || fileName.toLowerCase() === 'desktop.ini') continue;
      if (fileName.startsWith('.')) continue;
      const full = path.join(dir, fileName);
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (isHiddenOrSystem(full)) continue;
      const key = (fileName + '|' + (st.isDirectory() ? 'd' : 'f')).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      let displayName = fileName;
      if (/\.(lnk|url)$/i.test(displayName)) displayName = displayName.replace(/\.(lnk|url)$/i, '');
      items.push({ name: displayName, fileName, path: full, dir: st.isDirectory() });
    }
  }
  items.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  });
  return items;
}

const iconCache = new Map();

/** HICON → PNG data URL（GetIconInfo + GetDIBits 取 32 位 BGRA 位图，无 alpha 时用 mask 生成） */
function hiconToDataUrl(hicon) {
  if (!hicon || !GetIconInfo) return '';
  const ii = Buffer.alloc(64);
  if (!GetIconInfo(hicon, ii)) return '';
  const hbmMask = ii.readBigUInt64LE(16);
  const hbmColor = ii.readBigUInt64LE(24);
  try {
    let w = 0;
    let h = 0;
    if (hbmColor) {
      const bm = Buffer.alloc(64);
      GetObjectW(hbmColor, 32, bm);
      w = bm.readInt32LE(4);
      h = Math.abs(bm.readInt32LE(8));
    }
    if (!w || !h) {
      const bm = Buffer.alloc(64);
      GetObjectW(hbmMask, 32, bm);
      w = bm.readInt32LE(4);
      h = Math.abs(bm.readInt32LE(8)) / 2;
    }
    if (!w || !h || w > 512 || h > 512) return '';
    let buf = null;
    if (hbmColor) {
      const hdc = GetDC(0);
      const bmi = Buffer.alloc(40);
      bmi.writeUInt32LE(40, 0);
      bmi.writeInt32LE(w, 4);
      bmi.writeInt32LE(-h, 8);
      bmi.writeUInt16LE(1, 12);
      bmi.writeUInt16LE(32, 14);
      bmi.writeUInt32LE(0, 16);
      buf = Buffer.alloc(w * h * 4);
      const lines = GetDIBits(hdc, hbmColor, 0, h, buf, bmi, 0);
      ReleaseDC(0, hdc);
      if (!lines) buf = null;
    }
    if (!buf) return '';
    let anyAlpha = false;
    for (let i = 3; i < buf.length; i += 4) {
      if (buf[i]) { anyAlpha = true; break; }
    }
    if (!anyAlpha && hbmMask) {
      const hdc = GetDC(0);
      const bmi = Buffer.alloc(40);
      bmi.writeUInt32LE(40, 0);
      bmi.writeInt32LE(w, 4);
      bmi.writeInt32LE(-h, 8);
      bmi.writeUInt16LE(1, 12);
      bmi.writeUInt16LE(32, 14);
      bmi.writeUInt32LE(0, 16);
      const maskBuf = Buffer.alloc(w * h * 4);
      const lines = GetDIBits(hdc, hbmMask, 0, h, maskBuf, bmi, 0);
      ReleaseDC(0, hdc);
      if (lines) {
        for (let i = 0; i < buf.length; i += 4) {
          const masked = maskBuf[i] > 128;
          buf[i + 3] = masked ? 0 : 255;
        }
      }
    }
    const img = nativeImage.createFromBitmap(buf, { width: w, height: h });
    return img.isEmpty() ? '' : img.toDataURL();
  } catch (_) {
    return '';
  } finally {
    try { if (hbmColor) DeleteObject(hbmColor); } catch (_) { /* ignore */ }
    try { if (hbmMask) DeleteObject(hbmMask); } catch (_) { /* ignore */ }
  }
}

/** 用 Windows Shell（SHGetFileInfo）取文件/快捷方式的原生大图标，能正确解析 .lnk/.url/UWP/系统命名空间快捷方式 */
function shellIconDataUrl(fullPath) {
  if (!SHGetFileInfoW) return '';
  try {
    const info = Buffer.alloc(1024);
    const ok = SHGetFileInfoW(fullPath, 0, info, 1024, 0x100 | 0x0); // SHGFI_ICON | SHGFI_LARGEICON
    if (!ok) return '';
    const hicon = info.readBigUInt64LE(0);
    if (!hicon) return '';
    try {
      return hiconToDataUrl(hicon);
    } finally {
      try { DestroyIcon(hicon); } catch (_) { /* ignore */ }
    }
  } catch (_) {
    return '';
  }
}

function readUrlIconPath(fullPath) {
  try {
    const txt = fs.readFileSync(fullPath, 'utf8');
    const m = /^IconFile=(.+)$/mi.exec(txt);
    if (!m) return '';
    const p = m[1].trim().replace(/^"|"$/g, '').replace(/,\s*-?\d+\s*$/, '');
    return p && fs.existsSync(p) ? p : '';
  } catch (_) {
    return '';
  }
}

async function iconFor(p) {
  if (iconCache.has(p)) return iconCache.get(p);
  let dataUrl = '';
  const ext = path.extname(p).toLowerCase();
  if (ext === '.lnk') {
    // 快捷方式：优先解析快捷方式指向的目标/自定义图标（app.getFileIcon 直接作用于 .lnk 会得到 32px 空白图标）
    try {
      const info = shell.readShortcutLink(p);
      const cands = [];
      if (info && info.icon && fs.existsSync(info.icon)) cands.push(info.icon);
      if (info && info.target && fs.existsSync(info.target)) cands.push(info.target);
      for (const c of cands) {
        try {
          const img = await app.getFileIcon(c, { size: 'large' });
          if (img && !img.isEmpty()) {
            const sz = img.getSize();
            if (sz && sz.width >= 32) { dataUrl = img.toDataURL(); break; }
          }
        } catch (_) { /* try next */ }
      }
    } catch (_) { /* fall through to shell icon */ }
    // UWP / 系统命名空间快捷方式（target 为空）等：用 Windows Shell 原生图标
    if (!dataUrl) dataUrl = shellIconDataUrl(p);
  } else if (ext === '.url') {
    const ico = readUrlIconPath(p);
    if (ico) {
      try {
        const img = await app.getFileIcon(ico, { size: 'large' });
        if (img && !img.isEmpty()) dataUrl = img.toDataURL();
      } catch (_) { /* ignore */ }
    }
    if (!dataUrl) dataUrl = shellIconDataUrl(p);
  } else {
    try {
      const img = await app.getFileIcon(p, { size: 'large' });
      if (img && !img.isEmpty()) dataUrl = img.toDataURL();
    } catch (_) { /* ignore */ }
    if (!dataUrl) dataUrl = shellIconDataUrl(p);
  }
  iconCache.set(p, dataUrl);
  return dataUrl;
}

async function itemsWithIcons() {
  const items = listDesktopItems();
  await Promise.all(items.map(async (it) => { it.icon = await iconFor(it.path); }));
  return items;
}

function refreshSoon(delay) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    try {
      const items = await itemsWithIcons();
      if (win && !win.isDestroyed()) win.webContents.send('mirror:items', items);
      log('desktop items refreshed: ' + items.length);
    } catch (err) {
      log('refresh error: ' + err.message);
    }
  }, delay == null ? 700 : delay);
}

function watchDesktop() {
  for (const dir of desktopDirs()) {
    try {
      const w = fs.watch(dir, { persistent: false }, () => refreshSoon(700));
      w.on('error', (err) => log('watch error: ' + dir + ' ' + err.message));
      log('watching desktop dir: ' + dir);
    } catch (err) {
      log('watch failed: ' + dir + ' ' + err.message);
    }
  }
}

// ---- 打开桌面图标并在镜像层所在的显示器上显示 ----
const SHELL_CLASS_RE = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|Windows\.UI\.Core\.CoreWindow|ApplicationManager_ImmersiveShellWindow|TaskListThumbnailWnd|ForegroundStaging|MultitaskingViewFrame|XamlExplorerHostIslandWindow)$/i;

/**
 * 跟踪启动后出现的窗口（新窗口 / 从最小化恢复的已有窗口 / 被激活的已有窗口），
 * 把它们移到镜像层当前所在显示器（虚拟屏或物理副屏）并置前，
 * 这样在虚拟屏上双击图标（包括「此电脑」这类会复用已存在资源管理器窗口的快捷方式）
 * 打开的程序都会显示在虚拟屏上，而不是默认跑到物理主屏。
 */
function followNewWindows(beforeMap, beforeFg, label) {
  if (!winApi) return;
  const started = Date.now();
  const handled = new Set();
  const selfHwnd = win && !win.isDestroyed() ? hwndOf(win) : 0;
  const selfPid = process.pid;
  const timer = setInterval(() => {
    if (!winApi) { clearInterval(timer); return; }
    let info;
    try { info = resolveTarget(); } catch (_) { info = null; }
    if (!info || info.isPrimary) {
      if (Date.now() - started > 9000) clearInterval(timer);
      return;
    }
    const rect = info.rect;
    // 只有光标位于镜像层所在显示器（说明确实是在这块屏上双击的）才跟随窗口，
    // 避免其它屏上的本地操作/程序自激活被误搬到镜像层所在显示器
    let cur = null;
    try { cur = winApi.cursorPos(); } catch (_) { cur = null; }
    const cursorOnTarget = !!(cur
      && cur[0] >= rect.left && cur[0] < rect.left + rect.width
      && cur[1] >= rect.top && cur[1] < rect.top + rect.height);
    if (!cursorOnTarget) {
      if (Date.now() - started > 9000) clearInterval(timer);
      return;
    }
    let wins = [];
    try { wins = winApi.listWindows(); } catch (_) { wins = []; }
    let fg = 0;
    try { fg = winApi.getForegroundWindow(); } catch (_) { fg = 0; }
    for (const w of wins) {
      if (!w || !w.hwnd || handled.has(w.hwnd)) continue;
      if (w.hwnd === selfHwnd || w.pid === selfPid) continue;
      if (!w.title || w.area < 120 * 80) continue;
      if (SHELL_CLASS_RE.test(w.class || '')) continue;
      const prev = beforeMap.get(w.hwnd);
      let candidate = false;
      let reason = '';
      if (!prev) { candidate = true; reason = 'new'; }
      else if ((prev.left <= -30000 || prev.top <= -30000) && w.left > -30000 && w.top > -30000) {
        candidate = true;
        reason = 'restored';
      } else if (fg === w.hwnd && fg !== beforeFg) {
        candidate = true;
        reason = 'activated';
      }
      if (!candidate) continue;
      handled.add(w.hwnd);
      try {
        const cx = w.left + w.width / 2;
        const cy = w.top + w.height / 2;
        const onTarget = cx >= rect.left && cx < rect.left + rect.width && cy >= rect.top && cy < rect.top + rect.height;
        const ok = onTarget ? false : winApi.ensureWindowOnMonitor(w.hwnd, rect);
        winApi.focusWindow(w.hwnd);
        log(`target window (${reason}) hwnd=${w.hwnd} pid=${w.pid} "${w.title}" onTarget=${onTarget} moved=${ok} rect=${JSON.stringify(rect)}`);
      } catch (err) {
        log('move target window error: ' + err.message);
      }
    }
    if (Date.now() - started > 9000) clearInterval(timer);
  }, 200);
  if (timer.unref) timer.unref();
}

async function openOnTarget(targetPath) {
  try {
    const target = String(targetPath || '');
    if (!target) return false;
    const beforeMap = new Map();
    let beforeFg = 0;
    if (winApi) {
      try {
        for (const w of winApi.listWindows()) {
          beforeMap.set(w.hwnd, { left: w.left, top: w.top, width: w.width, height: w.height });
        }
        beforeFg = winApi.getForegroundWindow();
      } catch (_) { /* ignore */ }
    }
    const err = await shell.openPath(target);
    if (err) {
      log('openPath failed: ' + err + ' path=' + target);
      return false;
    }
    log('opened: ' + target);
    followNewWindows(beforeMap, beforeFg, target);
    return true;
  } catch (err) {
    log('open error: ' + err.message);
    return false;
  }
}

// ---- 窗口 ----
app.whenReady().then(async () => {
  app.setName('FIREFLY IconMirror');
  if (process.platform === 'win32') app.setAppUserModelId('com.firefly.iconmirror');

  const info0 = resolveTarget();
  const bounds = info0.target.bounds;
  win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  try { win.setMenu(null); } catch (_) { /* ignore */ }
  try { win.setAlwaysOnTop(false); } catch (_) { /* ignore */ }
  try { win.setSkipTaskbar(true); } catch (_) { /* ignore */ }

  win.once('ready-to-show', () => {
    syncWindow(true);
    setTimeout(() => syncWindow(true), 350);
    log('window ready bounds=' + JSON.stringify(win.getBounds()));
  });
  win.webContents.on('did-finish-load', () => {
    syncWindow(true);
    log('renderer loaded');
  });
  win.webContents.on('render-process-gone', (e, d) => log('renderer gone: ' + JSON.stringify(d)));
  win.on('closed', () => {
    win = null;
    app.quit();
  });

  ipcMain.handle('mirror:load', async () => ({ items: await itemsWithIcons() }));
  ipcMain.handle('mirror:open', async (e, p) => openOnTarget(p));
  ipcMain.handle('mirror:context', async (e, payload) => {
    const item = payload && payload.path ? payload : null;
    const template = [];
    if (item) {
      template.push({
        label: '打开',
        click: () => { openOnTarget(item.path).catch(() => {}); },
      });
      template.push({ type: 'separator' });
    }
    template.push({ label: '刷新', click: () => refreshSoon(0) });
    template.push({
      label: '打开文件资源管理器',
      click: () => { openOnTarget(app.getPath('desktop')).catch(() => {}); },
    });
    try {
      Menu.buildFromTemplate(template).popup({ window: win });
    } catch (_) { /* ignore */ }
    return true;
  });
  ipcMain.on('mirror:log', (e, m) => log('renderer: ' + String(m)));

  await win.loadFile(path.join(__dirname, 'index.html'));
  watchDesktop();
  // 定时同步：既压 z-order 底部，也检测主屏/显示器矩形变化（Electron 的 screen 模块与系统切换存在延迟，轮询最可靠）
  bottomTimer = setInterval(() => syncWindow(false), 1200);
  if (bottomTimer.unref) bottomTimer.unref();
  screen.on('display-metrics-changed', () => syncWindow(true));
  screen.on('display-added', () => syncWindow(true));
  screen.on('display-removed', () => syncWindow(true));
  log('icon mirror started target=' + targetKind + ' fallbackRect=' + JSON.stringify(fallbackRect) + ' bounds=' + JSON.stringify(bounds));
}).catch((err) => {
  log('startup error: ' + (err && err.stack || err));
  app.quit();
});

app.on('window-all-closed', () => app.quit());
