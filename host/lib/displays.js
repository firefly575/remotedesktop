'use strict';
/**
 * 萤火云游戏 · 多显示器 / 虚拟屏（MttVDD）控制
 * 枚举显示器（EnumDisplayDevices / EnumDisplaySettingsEx）、
 * 识别物理屏与虚拟屏、切换主显示器（ChangeDisplaySettingsEx CDS_SET_PRIMARY）。
 */
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');

const EnumDisplayDevicesW = user32.func('bool __stdcall EnumDisplayDevicesW(str16 lpDevice, uint32 iDevNum, void *lpDisplayDevice, uint32 dwFlags)');
const EnumDisplaySettingsExW = user32.func('bool __stdcall EnumDisplaySettingsExW(str16 lpszDeviceName, uint32 iModeNum, void *lpDevMode, uint32 dwFlags)');
const ChangeDisplaySettingsExW = user32.func('int32 __stdcall ChangeDisplaySettingsExW(str16 lpszDeviceName, void *lpDevMode, void *hwnd, uint32 dwFlags, void *lParam)');
const GetSystemMetrics = user32.func('int32 __stdcall GetSystemMetrics(int32 nIndex)');

const DD_SIZE = 840;   // sizeof(DISPLAY_DEVICEW)
const DM_SIZE = 220;   // sizeof(DEVMODEW)
const ENUM_CURRENT_SETTINGS = 0xffffffff;
const CDS_UPDATEREGISTRY = 0x00000001;
const CDS_SET_PRIMARY = 0x00000010;
const CDS_NORESET = 0x10000000;

const VIRTUAL_RE = /(mttvdd|vdd by mtt|mtt1337|virtual display driver|virtual display)/i;

function readW(buf, byteOffset, chars) {
  let end = byteOffset;
  const max = byteOffset + chars * 2;
  while (end + 1 < max && (buf[end] !== 0 || buf[end + 1] !== 0)) end += 2;
  return buf.toString('utf16le', byteOffset, end);
}

function readDevMode(dm) {
  return {
    left: dm.readInt32LE(76),
    top: dm.readInt32LE(80),
    width: dm.readUInt32LE(172),
    height: dm.readUInt32LE(176),
    bpp: dm.readUInt32LE(168),
    freq: dm.readUInt32LE(184),
  };
}

function enumCurrentMode(deviceName) {
  const dm = Buffer.alloc(DM_SIZE);
  dm.writeUInt32LE(DM_SIZE, 68);
  if (!EnumDisplaySettingsExW(deviceName, ENUM_CURRENT_SETTINGS, dm, 0)) return null;
  return { buf: dm, ...readDevMode(dm) };
}

/** 列出当前已接入桌面的显示器 */
function listMonitors() {
  const out = [];
  for (let i = 0; i < 64; i++) {
    const dd = Buffer.alloc(DD_SIZE);
    dd.writeUInt32LE(DD_SIZE, 0);
    if (!EnumDisplayDevicesW(null, i, dd, 0)) break;
    const device = readW(dd, 4, 32);
    const adapter = readW(dd, 68, 128);
    const stateFlags = dd.readUInt32LE(324);
    if (!(stateFlags & 0x1)) continue; // DISPLAY_DEVICE_ATTACHED_TO_DESKTOP
    if (stateFlags & 0x8) continue;    // DISPLAY_DEVICE_MIRRORING_DRIVER
    const mode = enumCurrentMode(device);
    if (!mode || !mode.width || !mode.height) continue;

    let name = '';
    let monId = '';
    try {
      const mon = Buffer.alloc(DD_SIZE);
      mon.writeUInt32LE(DD_SIZE, 0);
      if (EnumDisplayDevicesW(device, 0, mon, 0)) {
        name = readW(mon, 68, 128);
        monId = readW(mon, 328, 128);
      }
    } catch (_) { /* ignore */ }

    const hay = `${adapter} ${name} ${monId}`;
    const virtual = VIRTUAL_RE.test(hay) || /mttvdd/i.test(adapter);
    out.push({
      device,
      adapter,
      name: name || adapter,
      id: monId,
      left: mode.left,
      top: mode.top,
      width: mode.width,
      height: mode.height,
      freq: mode.freq,
      bpp: mode.bpp,
      primary: (stateFlags & 0x4) !== 0 || (mode.left === 0 && mode.top === 0),
      virtual,
    });
  }
  return out;
}

function virtualScreenRect() {
  const x = GetSystemMetrics(76);
  const y = GetSystemMetrics(77);
  const w = GetSystemMetrics(78);
  const h = GetSystemMetrics(79);
  return { left: x, top: y, width: w, height: h };
}

function physicalMonitor(list) {
  const arr = list || listMonitors();
  return arr.find((m) => !m.virtual && m.primary) || arr.find((m) => !m.virtual) || null;
}

function virtualMonitor(list) {
  const arr = list || listMonitors();
  return arr.find((m) => m.virtual) || null;
}

/** 找到指定显示器上的显示器矩形（按 device 或 virtual/physical） */
function monitorByKind(kind) {
  const list = listMonitors();
  if (kind === 'virtual') return virtualMonitor(list);
  return physicalMonitor(list);
}

/**
 * 把指定显示器设为主显示器（坐标 (0,0)），其余显示器依次放到它右边（保证坐标非负）。
 * 返回 { ok, code, monitors }。
 */
function setPrimary(deviceName) {
  const list = listMonitors();
  const target = list.find((m) => m.device === deviceName);
  if (!target) return { ok: false, code: 'no-target', monitors: list };

  const order = [target, ...list.filter((m) => m.device !== deviceName)];
  let xCursor = target.width;
  for (let idx = 0; idx < order.length; idx++) {
    const m = order[idx];
    const mode = enumCurrentMode(m.device);
    if (!mode) continue;
    const dm = mode.buf;
    if (idx === 0) {
      dm.writeInt32LE(0, 76);
      dm.writeInt32LE(0, 80);
    } else {
      dm.writeInt32LE(xCursor, 76);
      dm.writeInt32LE(0, 80);
      xCursor += m.width;
    }
    const flags = CDS_UPDATEREGISTRY | CDS_NORESET | (idx === 0 ? CDS_SET_PRIMARY : 0);
    const r = ChangeDisplaySettingsExW(m.device, dm, null, flags, null);
    if (r !== 0) {
      // 失败时应用已设置的部分，避免配置处于半成品状态
      ChangeDisplaySettingsExW(null, null, null, 0, null);
      return { ok: false, code: r, monitors: listMonitors() };
    }
  }
  const r = ChangeDisplaySettingsExW(null, null, null, 0, null);
  if (r !== 0) return { ok: false, code: r, monitors: listMonitors() };
  return { ok: true, code: 0, monitors: listMonitors() };
}

/** 确保虚拟屏是主屏（游戏运行在虚拟屏）；返回是否切换成功 */
function ensureVirtualPrimary() {
  const list = listMonitors();
  const v = virtualMonitor(list);
  if (!v) return { ok: false, reason: 'no-virtual-monitor', monitors: list };
  if (v.primary) return { ok: true, changed: false, monitor: v, monitors: list };
  const r = setPrimary(v.device);
  return { ...r, changed: r.ok, monitor: r.ok ? virtualMonitor(r.monitors) : v };
}

/** 恢复物理屏为主屏；返回是否切换成功 */
function restorePhysicalPrimary() {
  const list = listMonitors();
  const p = physicalMonitor(list);
  if (!p) return { ok: false, reason: 'no-physical-monitor', monitors: list };
  if (p.primary) return { ok: true, changed: false, monitor: p, monitors: list };
  const r = setPrimary(p.device);
  return { ...r, changed: r.ok, monitor: r.ok ? physicalMonitor(r.monitors) : p };
}

/** 判断某显示器（按 rect）是否与给定矩形相交/包含中心 */
function rectCenterIn(inner, outer, margin) {
  if (!inner || !outer) return false;
  const m = margin || 0;
  const cx = inner.left + inner.width / 2;
  const cy = inner.top + inner.height / 2;
  return cx >= outer.left - m && cx <= outer.left + outer.width + m
    && cy >= outer.top - m && cy <= outer.top + outer.height + m;
}

module.exports = {
  listMonitors, virtualScreenRect, physicalMonitor, virtualMonitor, monitorByKind,
  setPrimary, ensureVirtualPrimary, restorePhysicalPrimary, rectCenterIn,
};
