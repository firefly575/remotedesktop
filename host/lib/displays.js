'use strict';
/**
 * 远程游戏 · 多显示器 / 虚拟屏（MttVDD）控制
 * 枚举显示器（EnumDisplayDevices / EnumDisplaySettingsEx）、
 * 识别物理屏与虚拟屏、切换主显示器（ChangeDisplaySettingsEx CDS_SET_PRIMARY）。
 */
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');

const EnumDisplayDevicesW = user32.func('bool __stdcall EnumDisplayDevicesW(str16 lpDevice, uint32 iDevNum, void *lpDisplayDevice, uint32 dwFlags)');
const EnumDisplaySettingsExW = user32.func('bool __stdcall EnumDisplaySettingsExW(str16 lpszDeviceName, uint32 iModeNum, void *lpDevMode, uint32 dwFlags)');
const ChangeDisplaySettingsExW = user32.func('int32 __stdcall ChangeDisplaySettingsExW(str16 lpszDeviceName, void *lpDevMode, void *hwnd, uint32 dwFlags, void *lParam)');
const GetSystemMetrics = user32.func('int32 __stdcall GetSystemMetrics(int32 nIndex)');
// 每显示器 DPI 缩放（CCD 未公开的 device-info 类型 -3 读取 / -4 设置，与 Windows「设置 → 显示 → 缩放」同一通道）
const GetDisplayConfigBufferSizes = user32.func('int32 __stdcall GetDisplayConfigBufferSizes(uint32 flags, _Out_ uint32 *numPath, _Out_ uint32 *numMode)');
const QueryDisplayConfig = user32.func('int32 __stdcall QueryDisplayConfig(uint32 flags, uint32 *numPath, void *pathArray, uint32 *numMode, void *modeInfoArray, void *currentTopologyId)');
const DisplayConfigGetDeviceInfo = user32.func('int32 __stdcall DisplayConfigGetDeviceInfo(void *requestPacket)');
const DisplayConfigSetDeviceInfo = user32.func('int32 __stdcall DisplayConfigSetDeviceInfo(void *requestPacket)');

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

// ---------------------------------------------------------------- 分辨率 / 缩放倍率

/** Windows 支持的缩放阶梯（百分比，按从小到大的固定顺序） */
const SCALE_LADDER = [100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500];

/**
 * 列出所有活动显示器的缩放状态。
 * DpiValue 是相对「推荐缩放」在 SCALE_LADDER 里的偏移（curRel / minRel / maxRel 均为相对值）。
 */
function listMonitorScales() {
  const out = [];
  try {
    const nPath = [0], nMode = [0];
    if (GetDisplayConfigBufferSizes(2, nPath, nMode) !== 0) return out; // QDC_ONLY_ACTIVE_PATHS = 2
    const pathCap = Math.max(1, nPath[0]);
    const modeCap = Math.max(1, nMode[0]);
    const pathsBuf = Buffer.alloc(pathCap * 72);   // sizeof(DISPLAYCONFIG_PATH_INFO)
    const modesBuf = Buffer.alloc(modeCap * 64);   // sizeof(DISPLAYCONFIG_MODE_INFO)
    const np = [pathCap], nm = [modeCap];
    if (QueryDisplayConfig(2, np, pathsBuf, nm, modesBuf, null) !== 0) return out;
    const count = Math.min(np[0] || 0, pathCap);
    for (let i = 0; i < count; i++) {
      const b = i * 72;
      const adapterLo = pathsBuf.readUInt32LE(b);
      const adapterHi = pathsBuf.readInt32LE(b + 4);
      const sourceId = pathsBuf.readUInt32LE(b + 8);
      // DISPLAYCONFIG_SOURCE_DEVICE_NAME：取该 source 对应的 GDI 设备名（\\.\DISPLAYn）
      const sn = Buffer.alloc(84);
      sn.writeInt32LE(1, 0);            // DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME
      sn.writeUInt32LE(84, 4);
      sn.writeUInt32LE(adapterLo, 8);
      sn.writeInt32LE(adapterHi, 12);
      sn.writeUInt32LE(sourceId, 16);
      if (DisplayConfigGetDeviceInfo(sn) !== 0) continue;
      let gdiName = '';
      for (let o = 20; o < 84; o += 2) {
        const c = sn.readUInt16LE(o);
        if (!c) break;
        gdiName += String.fromCharCode(c);
      }
      // 未公开类型 -3：读取缩放（min/cur/max 相对推荐值的偏移）
      const g = Buffer.alloc(32);
      g.writeInt32LE(-3, 0);
      g.writeUInt32LE(32, 4);
      g.writeUInt32LE(adapterLo, 8);
      g.writeInt32LE(adapterHi, 12);
      g.writeUInt32LE(sourceId, 16);
      if (DisplayConfigGetDeviceInfo(g) !== 0) continue;
      const minRel = g.readInt32LE(20);
      const curRel = g.readInt32LE(24);
      const maxRel = g.readInt32LE(28);
      const recIdx = -minRel; // 推荐缩放 = 100% 对应的阶梯下标
      out.push({
        gdiName,
        adapterLo, adapterHi, sourceId,
        minRel, curRel, maxRel,
        recommendedPercent: SCALE_LADDER[recIdx] || -1,
        currentPercent: SCALE_LADDER[recIdx + curRel] || -1,
      });
    }
  } catch (_) { /* ignore */ }
  return out;
}

/** 设置某显示器（按 GDI 设备名）的缩放百分比；百分比必须在 Windows 缩放阶梯里且该显示器支持 */
function setMonitorScale(gdiName, percent) {
  const targetIdx = SCALE_LADDER.indexOf(percent);
  if (targetIdx < 0) return { ok: false, error: `不支持的缩放倍率：${percent}%` };
  const list = listMonitorScales();
  const m = list.find((x) => x.gdiName.toLowerCase() === String(gdiName || '').toLowerCase());
  if (!m) return { ok: false, error: '未找到显示器：' + gdiName };
  const recIdx = -m.minRel;
  const rel = targetIdx - recIdx;
  if (rel < m.minRel || rel > m.maxRel) {
    return { ok: false, error: `${gdiName} 不支持 ${percent}% 缩放`, monitor: m };
  }
  if (rel === m.curRel) return { ok: true, changed: false, monitor: m };
  const s = Buffer.alloc(24);
  s.writeInt32LE(-4, 0);              // 未公开类型 -4：设置缩放（相对推荐值的偏移）
  s.writeUInt32LE(24, 4);
  s.writeUInt32LE(m.adapterLo, 8);
  s.writeInt32LE(m.adapterHi, 12);
  s.writeUInt32LE(m.sourceId, 16);
  s.writeInt32LE(rel, 20);
  const rc = DisplayConfigSetDeviceInfo(s);
  if (rc !== 0) return { ok: false, error: 'DisplayConfigSetDeviceInfo 失败：' + rc, monitor: m };
  return { ok: true, changed: true, monitor: { ...m, curRel: rel, currentPercent: percent } };
}

/** 修改单个显示器的分辨率（保持当前位置，只改宽高）；成功返回 { ok:true } */
function setMonitorSize(device, width, height) {
  const mode = enumCurrentMode(device);
  if (!mode) return { ok: false, code: 'no-mode' };
  const dm = mode.buf;
  const DM_POSITION = 0x20, DM_PELSWIDTH = 0x80000, DM_PELSHEIGHT = 0x100000;
  dm.writeUInt32LE(dm.readUInt32LE(72) | DM_POSITION | DM_PELSWIDTH | DM_PELSHEIGHT, 72);
  dm.writeInt32LE(mode.left, 76);
  dm.writeInt32LE(mode.top, 80);
  dm.writeUInt32LE(width, 172);
  dm.writeUInt32LE(height, 176);
  const r = ChangeDisplaySettingsExW(device, dm, null, CDS_UPDATEREGISTRY, null);
  return r === 0 ? { ok: true } : { ok: false, code: r };
}

/**
 * 让虚拟屏的分辨率与缩放倍率都和物理屏一致（位置不动；虚拟屏不存在时返回 ok:false）。
 * 返回 { ok, resolutionChanged, scaleChanged, physical, virtual, reason? }
 */
function ensureVirtualMatchesPhysical() {
  try {
    const list = listMonitors();
    const p = physicalMonitor(list);
    const v = virtualMonitor(list);
    if (!p || !v) return { ok: false, reason: 'missing-monitor' };
    const res = {
      ok: true, resolutionChanged: false, scaleChanged: false,
      physical: { device: p.device, width: p.width, height: p.height },
      virtual: { device: v.device, width: v.width, height: v.height },
      errors: [],
    };
    if (v.width !== p.width || v.height !== p.height) {
      const r = setMonitorSize(v.device, p.width, p.height);
      if (r.ok) {
        res.resolutionChanged = true;
        res.virtual.width = p.width;
        res.virtual.height = p.height;
      } else {
        res.ok = false;
        res.errors.push('set-size code ' + r.code);
      }
    }
    // 缩放：读取两块屏当前的缩放百分比，不一致时把虚拟屏设成物理屏的百分比
    const scales = listMonitorScales();
    const ps = scales.find((x) => x.gdiName.toLowerCase() === p.device.toLowerCase());
    const vs = scales.find((x) => x.gdiName.toLowerCase() === v.device.toLowerCase());
    if (ps && vs && ps.currentPercent > 0 && vs.currentPercent !== ps.currentPercent) {
      const s = setMonitorScale(v.device, ps.currentPercent);
      if (s.ok) {
        res.scaleChanged = !!s.changed;
      } else {
        res.ok = false;
        res.errors.push('set-scale ' + (s.error || 'failed'));
      }
      res.physical.scale = ps.currentPercent;
      res.virtual.scale = ps.currentPercent;
    } else if (ps && vs && ps.currentPercent > 0) {
      res.virtual.scale = vs.currentPercent;
    }
    return res;
  } catch (err) {
    return { ok: false, reason: err && err.message ? err.message : String(err) };
  }
}

module.exports = {
  listMonitors, virtualScreenRect, physicalMonitor, virtualMonitor, monitorByKind,
  setPrimary, ensureVirtualPrimary, restorePhysicalPrimary, rectCenterIn,
  listMonitorScales, setMonitorScale, setMonitorSize, ensureVirtualMatchesPhysical,
};
