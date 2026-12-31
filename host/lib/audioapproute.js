'use strict';
/**
 * 远程游戏 · 按应用音频输出路由（Windows 10 21H2+ / Windows 11）
 *
 * 用途：把指定进程（游戏）的声音输出切到虚拟声卡（VB-Audio Virtual Cable 的 2 声道渲染端点
 * 「CABLE Input」），使主机扬声器只播放其它软件的声音、游戏声音只进入虚拟声卡，供采集端
 * （CABLE Output）转发给玩家。
 *
 * 两种生效方式：
 *   1) 预写策略（推荐，游戏首次发声就直接进入虚拟声卡）：
 *      HKCU\Software\Microsoft\Multimedia\Audio\DefaultEndpoint\<hash33(ntPath)>_0
 *        默认值 = 游戏 exe 的 NT 路径（\Device\HarddiskVolumeX\...\game.exe）
 *        000_000 / 001_000 / 002_000 = \\?\SWD#MMDEVAPI#<虚拟声卡端点ID>#{e6327cad-...}
 *        000_000_p / 001_000_p / 002_000_p = {249AEF76-E807-400E-88BB-40A0F5620646}
 *      Windows 在 exe 播放后会自动生成 PropertyStore 条目，无需手工写入。
 *   2) 运行中设置：SetPersistedDefaultAudioEndpoint(pid, eRender, role, deviceId)
 *      仅对已有音频会话的进程有效（否则 E_INVALIDARG 0x80070057）；支持实时迁移的游戏
 *      会立即迁到虚拟声卡，其它游戏从下一路音频流开始生效。
 *
 * 清理：
 *   - 删除注册表键不会清除 Windows AudioSrv 的内存缓存（实测进程自然退出后仍会走虚拟声卡）；
 *   - 对仍存活且有音频会话的进程调用 SetPersisted(null) 可清除该 exe 的内存策略；
 *     若能实时迁移，可先 SetPersisted(realtek) 把当前音流迁回主机默认输出；
 *   - 无法对存活进程调用时，用 ClearAllPersistedApplicationDefaultEndpoints（工厂槽 27）
 *     兜底清空所有应用内存策略，再按快照恢复其它应用的 DefaultEndpoint 键（本模块负责）。
 */
const fs = require('fs');
const path = require('path');
const koffi = require('koffi');

const CLSID_NAME = 'Windows.Media.Internal.AudioPolicyConfig';
const IID_FACTORY = 'ab3d4648-e242-459f-b02f-541c70306324';
const RENDER_SUFFIX = '#{e6327cad-dcec-4949-ae8a-991e976a79d2}';
const CAPTURE_SUFFIX = '#{2eef81be-33fa-4800-9670-1cd474972c3f}';
const MMDEVAPI_TOKEN = '\\\\?\\SWD#MMDEVAPI#';
const CLSID_MMDeviceEnumerator = 'BCDE0395-E52F-467C-8E3D-C4579291692E';
const IID_IMMDeviceEnumerator = 'A95664D2-9614-4F35-A746-DE8DB63617E6';
const CLSCTX_ALL = 23;
const E_RENDER = 0;
const E_CAPTURE = 1;
const DEVICE_STATE_ACTIVE = 1;

const DE_ROOT_PATH = 'Software\\Microsoft\\Multimedia\\Audio\\DefaultEndpoint';
const PS_ROOT_PATH = 'Software\\Microsoft\\Internet Explorer\\LowRegistry\\Audio\\PolicyConfig\\PropertyStore';
const HKEY_CURRENT_USER = 0x80000001;
const REG_SAM_READ = 0x20019;
const REG_SAM_ALL = 0x000F003F;
const REG_SZ = 1;
const REG_DWORD = 4;
const POLICY_GUID = '{249AEF76-E807-400E-88BB-40A0F5620646}';

let available = true;
let initError = '';
let combase = null;
let ole32 = null;
let S = null;
let factory = null;

function guidBuf(s) {
  const hex = String(s).replace(/[{}-]/g, '');
  const b = Buffer.alloc(16);
  b.writeUInt32LE(parseInt(hex.slice(0, 8), 16), 0);
  b.writeUInt16LE(parseInt(hex.slice(8, 12), 16), 4);
  b.writeUInt16LE(parseInt(hex.slice(12, 16), 16), 6);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

const P = {
  Release: koffi.proto('int32 __stdcall AarRelease(void *self)'),
  GetDefault: koffi.proto('int32 __stdcall AarGetDefault(void *self, int32 flow, int32 role, _Out_ void **ppDev)'),
  SetPersisted: koffi.proto('int32 __stdcall AarSetPersisted(void *self, uint32 processId, int32 flow, int32 role, void *deviceId)'),
  GetPersisted: koffi.proto('int32 __stdcall AarGetPersisted(void *self, uint32 processId, int32 flow, int32 role, _Out_ void **deviceId)'),
  ClearAll: koffi.proto('int32 __stdcall AarClearAll(void *self)'),
  EnumAudioEndpoints: koffi.proto('int32 __stdcall AarEnumAudioEndpoints(void *self, int32 flow, uint32 stateMask, _Out_ void **ppEnum)'),
  CollGetCount: koffi.proto('int32 __stdcall AarCollGetCount(void *self, _Out_ uint32 *count)'),
  CollGetItem: koffi.proto('int32 __stdcall AarCollGetItem(void *self, uint32 index, _Out_ void **ppDevice)'),
  DevGetId: koffi.proto('int32 __stdcall AarDevGetId(void *self, _Out_ void **ppId)'),
  DevOpenPropertyStore: koffi.proto('int32 __stdcall AarDevOpenPropertyStore(void *self, uint32 access, _Out_ void **ppStore)'),
  PSGetValue: koffi.proto('int32 __stdcall AarPSGetValue(void *self, const void *key, void *pv)'),
};

const PKEY_FriendlyName = (() => {
  const b = Buffer.alloc(20);
  guidBuf('a45c254e-df1c-4efd-8020-67d146a850e0').copy(b, 0);
  b.writeUInt32LE(14, 16);
  return b;
})();

function vc(obj, slot, proto, ...args) {
  const vt = koffi.decode(obj, 'uintptr_t');
  const fn = koffi.decode(vt + slot * 8, 'uintptr_t');
  return koffi.call(fn, proto, obj, ...args);
}

function ensureInit() {
  if (factory) return true;
  if (!available) return false;
  try {
    if (!combase) combase = koffi.load('combase.dll');
    if (!ole32) ole32 = koffi.load('ole32.dll');
    if (!S) {
      S = {
        RoInitialize: combase.func('int32 __stdcall RoInitialize(int32 initType)'),
        RoGetActivationFactory: combase.func('int32 __stdcall RoGetActivationFactory(void *activatableClassId, const void *iid, _Out_ void **factory)'),
        WindowsCreateString: combase.func('int32 __stdcall WindowsCreateString(void *sourceString, uint32 length, _Out_ void **str)'),
        WindowsDeleteString: combase.func('int32 __stdcall WindowsDeleteString(void *str)'),
        WindowsGetStringRawBuffer: combase.func('void * __stdcall WindowsGetStringRawBuffer(void *str, _Out_ uint32 *length)'),
        CoCreateInstance: ole32.func('int32 __stdcall CoCreateInstance(const void *rclsid, void *pUnkOuter, uint32 dwClsContext, const void *riid, _Out_ void **ppv)'),
        CoTaskMemFree: ole32.func('void __stdcall CoTaskMemFree(void *pv)'),
        PropVariantClear: ole32.func('int32 __stdcall PropVariantClear(void *pvar)'),
      };
    }
    // WinRT 需要初始化套间（重复调用无害）
    try { S.RoInitialize(1); } catch (_) { /* ignore */ }
    const cls = makeHstring(CLSID_NAME);
    const out = [null];
    const hr = S.RoGetActivationFactory(cls, guidBuf(IID_FACTORY), out);
    S.WindowsDeleteString(cls);
    if (hr !== 0 || !out[0]) {
      available = false;
      initError = 'RoGetActivationFactory hr=0x' + (hr >>> 0).toString(16);
      return false;
    }
    factory = out[0];
    return true;
  } catch (err) {
    available = false;
    initError = (err && err.message) || String(err);
    return false;
  }
}

function makeHstring(str) {
  const s = String(str || '');
  const buf = Buffer.alloc(s.length * 2 + 2, 0);
  if (s.length) buf.write(s, 0, 'utf16le');
  const out = [null];
  const hr = S.WindowsCreateString(buf, s.length, out);
  if (hr !== 0) throw new Error('WindowsCreateString hr=0x' + (hr >>> 0).toString(16));
  return out[0];
}

function hstringToJs(h) {
  if (!h) return '';
  try {
    const len = [0];
    const ptr = S.WindowsGetStringRawBuffer(h, len);
    if (!ptr || !len[0]) return '';
    const buf = koffi.decode(ptr, 'uint8', len[0] * 2);
    return Buffer.from(buf).toString('utf16le');
  } catch (_) {
    return '';
  }
}

/** 端点 ID → 策略 API 需要的设备接口路径 */
function wrapEndpointId(endpointId, flow) {
  if (!endpointId) return '';
  return MMDEVAPI_TOKEN + endpointId + (flow === E_CAPTURE ? CAPTURE_SUFFIX : RENDER_SUFFIX);
}

function unwrapEndpointId(devicePath) {
  let s = String(devicePath || '');
  if (s.startsWith('\\\\?\\SWD#MMDEVAPI#')) s = s.slice('\\\\?\\SWD#MMDEVAPI#'.length);
  if (s.endsWith(RENDER_SUFFIX)) s = s.slice(0, -RENDER_SUFFIX.length);
  if (s.endsWith(CAPTURE_SUFFIX)) s = s.slice(0, -CAPTURE_SUFFIX.length);
  return s;
}

function setRoleValue(pid, role, hs) {
  if (!ensureInit()) return { ok: false, hr: 0xffffffff };
  try {
    return { ok: vc(factory, 25, P.SetPersisted, pid, E_RENDER, role, hs) === 0, hr: 0 };
  } catch (err) {
    return { ok: false, hr: 0xffffffff, error: (err && err.message) || String(err) };
  }
}

/**
 * 把指定进程的音频输出路由到某个渲染端点（roles: eConsole/eMultimedia/eCommunications）。
 * 仅在进程已有音频会话时成功（E_INVALIDARG=0x80070057 表示暂无音频会话/参数无效）。
 * @returns {{ok:boolean, hr:number}}
 */
function setAppEndpoint(pid, endpointId) {
  if (!ensureInit()) return { ok: false, hr: 0xffffffff };
  const id = parseInt(pid, 10) || 0;
  if (!id || !endpointId) return { ok: false, hr: 0xffffffff };
  let hs = null;
  let firstErr = 0;
  let okCount = 0;
  try {
    hs = makeHstring(wrapEndpointId(endpointId, E_RENDER));
    for (const role of [0, 1, 2]) {
      let hr = 0;
      try { hr = vc(factory, 25, P.SetPersisted, id, E_RENDER, role, hs) | 0; } catch (_) { hr = -1; }
      if (hr === 0) okCount += 1;
      else if (!firstErr) firstErr = hr >>> 0;
    }
    return okCount > 0 ? { ok: true, hr: 0 } : { ok: false, hr: firstErr || 0xffffffff };
  } catch (err) {
    return { ok: false, hr: 0xffffffff, error: (err && err.message) || String(err) };
  } finally {
    if (hs) { try { S.WindowsDeleteString(hs); } catch (_) { /* ignore */ } }
  }
}

/** 清除指定进程的音频输出路由（恢复系统默认输出）。roles 全部清除 */
function clearAppEndpoint(pid) {
  if (!ensureInit()) return { ok: false, hr: 0xffffffff };
  const id = parseInt(pid, 10) || 0;
  if (!id) return { ok: false, hr: 0xffffffff };
  let firstErr = 0;
  let okCount = 0;
  try {
    for (const role of [0, 1, 2]) {
      let hr = 0;
      try { hr = vc(factory, 25, P.SetPersisted, id, E_RENDER, role, null) | 0; } catch (_) { hr = -1; }
      if (hr === 0) okCount += 1;
      else if (!firstErr) firstErr = hr >>> 0;
    }
    return okCount > 0 ? { ok: true, hr: 0 } : { ok: false, hr: firstErr || 0xffffffff };
  } catch (err) {
    return { ok: false, hr: 0xffffffff, error: (err && err.message) || String(err) };
  }
}

/** 读取指定进程当前的音频路由（返回解包后的端点 ID，未设置返回 ''） */
function getAppEndpoint(pid, role) {
  if (!ensureInit()) return '';
  const id = parseInt(pid, 10) || 0;
  if (!id) return '';
  try {
    const out = [null];
    const hr = vc(factory, 26, P.GetPersisted, id, E_RENDER, role == null ? 1 : role, out) | 0;
    if (hr !== 0 || !out[0]) return '';
    const s = hstringToJs(out[0]);
    try { S.WindowsDeleteString(out[0]); } catch (_) { /* ignore */ }
    return unwrapEndpointId(s);
  } catch (_) {
    return '';
  }
}

/** 清空所有应用的持久化默认端点（工厂槽 27），含 AudioSrv 内存策略；返回 hr */
function clearAllPersisted() {
  if (!ensureInit()) return { ok: false, hr: 0xffffffff };
  try {
    const hr = vc(factory, 27, P.ClearAll) | 0;
    return { ok: hr === 0, hr: hr >>> 0 };
  } catch (err) {
    return { ok: false, hr: 0xffffffff, error: (err && err.message) || String(err) };
  }
}

// ---------------- 端点枚举 ----------------

const endpointCache = { at: 0, render: [], capture: [] };

function listEndpointsFlow(flow) {
  const out = [];
  if (!ensureInit()) return out;
  let en = null;
  let coll = null;
  try {
    const co = [null];
    const hr = S.CoCreateInstance(guidBuf(CLSID_MMDeviceEnumerator), null, CLSCTX_ALL, guidBuf(IID_IMMDeviceEnumerator), co);
    if (hr !== 0 || !co[0]) return out;
    en = co[0];
    const collOut = [null];
    const hr2 = vc(en, 3, P.EnumAudioEndpoints, flow, DEVICE_STATE_ACTIVE, collOut);
    if (hr2 !== 0 || !collOut[0]) return out;
    coll = collOut[0];
    const cnt = [0];
    if (vc(coll, 3, P.CollGetCount, cnt) !== 0) return out;
    for (let i = 0; i < (cnt[0] >>> 0); i++) {
      let dev = null;
      let store = null;
      let idStr = '';
      let name = '';
      try {
        const devOut = [null];
        if (vc(coll, 4, P.CollGetItem, i, devOut) !== 0 || !devOut[0]) continue;
        dev = devOut[0];
        const idOut = [null];
        if (vc(dev, 5, P.DevGetId, idOut) === 0 && idOut[0]) {
          try { idStr = String(koffi.decode(idOut[0], 'char16', 260)).split('\u0000')[0]; } catch (_) { idStr = ''; }
          try { S.CoTaskMemFree(idOut[0]); } catch (_) { /* ignore */ }
        }
        if (!idStr) continue;
        const psOut = [null];
        if (vc(dev, 4, P.DevOpenPropertyStore, 0, psOut) === 0 && psOut[0]) {
          store = psOut[0];
          const pv = Buffer.alloc(32);
          if (vc(store, 5, P.PSGetValue, PKEY_FriendlyName, pv) === 0) {
            const vt = pv.readUInt16LE(0);
            if (vt === 31) { // VT_LPWSTR
              const ptr = pv.readBigUInt64LE(8);
              if (ptr) { try { name = String(koffi.decode(Number(ptr), 'char16', 260)).split('\u0000')[0]; } catch (_) { name = ''; } }
            }
            try { S.PropVariantClear(pv); } catch (_) { /* ignore */ }
          }
        }
        out.push({ id: idStr, name: name || '', flow: flow === E_CAPTURE ? 'capture' : 'render' });
      } catch (_) {
        /* 单个端点失败不影响其它端点 */
      } finally {
        if (store) { try { vc(store, 2, P.Release); } catch (_) { /* ignore */ } }
        if (dev) { try { vc(dev, 2, P.Release); } catch (_) { /* ignore */ } }
      }
    }
  } catch (_) {
    /* ignore */
  } finally {
    if (coll) { try { vc(coll, 2, P.Release); } catch (_) { /* ignore */ } }
    if (en) { try { vc(en, 2, P.Release); } catch (_) { /* ignore */ } }
  }
  return out;
}

/** 列出所有活动音频端点（带缓存，默认 4 秒内复用） */
function listEndpoints(force) {
  const now = Date.now();
  if (!force && endpointCache.at && now - endpointCache.at < 4000) return endpointCache;
  const render = listEndpointsFlow(E_RENDER);
  const capture = listEndpointsFlow(E_CAPTURE);
  endpointCache.at = now;
  endpointCache.render = render;
  endpointCache.capture = capture;
  return endpointCache;
}

/** 当前默认输出端点（用来把游戏当前音流迁回主机扬声器） */
function getDefaultRenderEndpointId() {
  if (!ensureInit()) return '';
  let en = null;
  let dev = null;
  try {
    const co = [null];
    const hr = S.CoCreateInstance(guidBuf(CLSID_MMDeviceEnumerator), null, CLSCTX_ALL, guidBuf(IID_IMMDeviceEnumerator), co);
    if (hr !== 0 || !co[0]) return '';
    en = co[0];
    const d = [null];
    if (vc(en, 4, P.GetDefault, E_RENDER, 1, d) !== 0 || !d[0]) return '';
    dev = d[0];
    const idOut = [null];
    if (vc(dev, 5, P.DevGetId, idOut) !== 0 || !idOut[0]) return '';
    let s = '';
    try { s = String(koffi.decode(idOut[0], 'char16', 260)).split('\u0000')[0]; } catch (_) { s = ''; }
    try { S.CoTaskMemFree(idOut[0]); } catch (_) { /* ignore */ }
    return s;
  } catch (_) {
    return '';
  } finally {
    if (dev) { try { vc(dev, 2, P.Release); } catch (_) { /* ignore */ } }
    if (en) { try { vc(en, 2, P.Release); } catch (_) { /* ignore */ } }
  }
}

/**
 * 查找 VB-Audio Virtual Cable（虚拟声卡）：
 *   renderId   ：2 声道 CABLE Input（「扬声器 (VB-Audio Virtual Cable)」）的端点 ID
 *                （注意不要选 "CABLE In 16 Ch"，16 声道输入对应另一路，不是 CABLE Output 的源）
 *   captureName：CABLE Output 的友好名，用于 Electron getUserMedia 按名称匹配
 */
function findVirtualCable(force) {
  const eps = listEndpoints(force);
  const isCable = (n) => /vb-audio|virtual cable/i.test(n || '');
  const is16 = (n) => /cable\s*in\s*16|16\s*ch/i.test(n || '');
  const isOutput = (n) => /cable\s*output/i.test(n || '');
  const render = eps.render.find((e) => isCable(e.name) && !is16(e.name) && /cable\s*input|扬声器|speakers/i.test(e.name))
    || eps.render.find((e) => isCable(e.name) && !is16(e.name))
    || eps.render.find((e) => isCable(e.name));
  const capture = eps.capture.find((e) => isCable(e.name) && isOutput(e.name))
    || eps.capture.find((e) => isCable(e.name) && /cable/i.test(e.name))
    || eps.capture.find((e) => isCable(e.name));
  if (!render || !capture) return null;
  return {
    renderId: render.id,
    renderName: render.name || '',
    captureName: capture.name || '',
    captureId: capture.id,
  };
}

// ---------------- 持久化规则（注册表）读写与清理 ----------------

let RegApi = null;
function ensureRegApi() {
  if (RegApi) return true;
  try {
    const advapi32 = koffi.load('advapi32.dll');
    RegApi = {
      Open: advapi32.func('int32 __stdcall RegOpenKeyExW(uintptr_t hKey, str16 lpSubKey, uint32 ulOptions, uint32 samDesired, _Out_ uintptr_t *phkResult)'),
      Create: advapi32.func('int32 __stdcall RegCreateKeyExW(uintptr_t hKey, str16 lpSubKey, uint32 Reserved, void *lpClass, uint32 dwOptions, uint32 samDesired, void *lpSecurityAttributes, _Out_ uintptr_t *phkResult, _Out_ uint32 *lpdwDisposition)'),
      EnumKey: advapi32.func('int32 __stdcall RegEnumKeyExW(uintptr_t hKey, uint32 dwIndex, void *lpName, void *lpcchName, void *lpReserved, void *lpClass, void *lpcchClass, void *lpftLastWriteTime)'),
      EnumValue: advapi32.func('int32 __stdcall RegEnumValueW(uintptr_t hKey, uint32 dwIndex, void *lpValueName, void *lpcchValueName, void *lpReserved, void *lpType, void *lpData, void *lpcbData)'),
      Query: advapi32.func('int32 __stdcall RegQueryValueExW(uintptr_t hKey, str16 lpValueName, void *lpReserved, void *lpType, void *lpData, void *lpcbData)'),
      SetValue: advapi32.func('int32 __stdcall RegSetValueExW(uintptr_t hKey, str16 lpValueName, uint32 Reserved, uint32 dwType, const void *lpData, uint32 cbData)'),
      DeleteValue: advapi32.func('int32 __stdcall RegDeleteValueW(uintptr_t hKey, str16 lpValueName)'),
      DeleteKey: advapi32.func('int32 __stdcall RegDeleteKeyW(uintptr_t hKey, str16 lpSubKey)'),
      Close: advapi32.func('int32 __stdcall RegCloseKey(uintptr_t hKey)'),
    };
    return true;
  } catch (_) {
    RegApi = null;
    return false;
  }
}

function regOpen(pathStr, sam) {
  const h = [0];
  try {
    const rc = RegApi.Open(HKEY_CURRENT_USER, pathStr, 0, sam, h);
    return rc === 0 && h[0] ? h[0] : 0;
  } catch (_) {
    return 0;
  }
}

function regClose(h) {
  if (h) { try { RegApi.Close(h); } catch (_) { /* ignore */ } }
}

/** 读取某个键下的全部值；返回 { existed, values:[{name,type,data(base64)}] } */
function readKeyValues(keyPath) {
  if (process.platform !== 'win32' || !ensureRegApi()) return { existed: false, values: [] };
  const h = regOpen(keyPath, REG_SAM_READ);
  if (!h) return { existed: false, values: [] };
  const values = [];
  try {
    for (let i = 0; i < 1024; i++) {
      const nameBuf = Buffer.alloc(2048);
      const cch = Buffer.alloc(4);
      cch.writeUInt32LE(1024, 0);
      const typeBuf = Buffer.alloc(4);
      let rc = 0;
      try { rc = RegApi.EnumValue(h, i, nameBuf, cch, null, typeBuf, null, null); } catch (_) { break; }
      if (rc === 259) break; // ERROR_NO_MORE_ITEMS
      const len = Math.min(1024, cch.readUInt32LE(0));
      const name = nameBuf.toString('utf16le', 0, len * 2).replace(/\u0000+$/, '');
      if (rc !== 0 && rc !== 234) {
        if (!name) break;
      }
      let type = typeBuf.readUInt32LE(0);
      const sz = Buffer.alloc(4);
      sz.writeUInt32LE(0, 0);
      let qrc = 0;
      try { qrc = RegApi.Query(h, name, null, typeBuf, null, sz); } catch (_) { qrc = -1; }
      if (qrc !== 0 && qrc !== 2) continue;
      type = typeBuf.readUInt32LE(0);
      const bytes = sz.readUInt32LE(0);
      let data = Buffer.alloc(0);
      if (bytes > 0 && bytes < 4 * 1024 * 1024) {
        data = Buffer.alloc(bytes);
        sz.writeUInt32LE(bytes, 0);
        try { qrc = RegApi.Query(h, name, null, typeBuf, data, sz); } catch (_) { qrc = -1; }
        if (qrc !== 0) data = Buffer.alloc(0);
      }
      values.push({ name, type, data: data.toString('base64') });
    }
  } finally {
    regClose(h);
  }
  return { existed: true, values };
}

function deleteKeyPath(keyPath) {
  if (process.platform !== 'win32' || !ensureRegApi()) return false;
  if (!keyPath) return false;
  const idx = keyPath.lastIndexOf('\\');
  if (idx < 0) return false;
  const parent = keyPath.slice(0, idx);
  const leaf = keyPath.slice(idx + 1);
  const ph = regOpen(parent, REG_SAM_ALL);
  if (!ph) return false;
  try {
    return RegApi.DeleteKey(ph, leaf) === 0;
  } catch (_) {
    return false;
  } finally {
    regClose(ph);
  }
}

function writeKeyValues(keyPath, values, createEmpty) {
  if (process.platform !== 'win32' || !ensureRegApi()) return false;
  if (!keyPath) return false;
  if (!values.length && !createEmpty) return false;
  const hOut = [0];
  const disp = [0];
  let rc = -1;
  try {
    rc = RegApi.Create(HKEY_CURRENT_USER, keyPath, 0, null, 0, REG_SAM_ALL, null, hOut, disp);
  } catch (_) { rc = -1; }
  if (rc !== 0 || !hOut[0]) return false;
  const h = hOut[0];
  let ok = true;
  try {
    for (const v of values) {
      const buf = Buffer.from(String(v.data || ''), 'base64');
      const name = v.name || null;
      let r = -1;
      try { r = RegApi.SetValue(h, name, 0, v.type >>> 0, buf.length ? buf : null, buf.length); } catch (_) { r = -1; }
      if (r !== 0) ok = false;
    }
  } finally {
    regClose(h);
  }
  return ok;
}

function encodeRegSz(s) {
  const str = String(s == null ? '' : s);
  return Buffer.from(str + '\0', 'utf16le').toString('base64');
}

/** 列出 PolicyConfig\PropertyStore 下所有规则：[{ name, device, app }] */
function listPolicyRules() {
  const out = [];
  if (process.platform !== 'win32' || !ensureRegApi()) return out;
  const root = regOpen(PS_ROOT_PATH, REG_SAM_READ);
  if (!root) return out;
  try {
    for (let i = 0; i < 4096; i++) {
      const nameBuf = Buffer.alloc(512);
      const cch = Buffer.alloc(4);
      cch.writeUInt32LE(256, 0);
      let rc = 0;
      try { rc = RegApi.EnumKey(root, i, nameBuf, cch, null, null, null, null); } catch (_) { break; }
      if (rc !== 0) break;
      const len = Math.min(256, cch.readUInt32LE(0));
      const name = nameBuf.toString('utf16le', 0, len * 2).replace(/\u0000+$/, '');
      if (!name) continue;
      let data = '';
      const sub = regOpen(PS_ROOT_PATH + '\\' + name, REG_SAM_READ);
      if (sub) {
        try {
          const sz = Buffer.alloc(4);
          sz.writeUInt32LE(0, 0);
          let r2 = RegApi.Query(sub, null, null, null, null, sz);
          const bytes = sz.readUInt32LE(0);
          if (r2 === 0 && bytes > 0 && bytes < 65536) {
            const buf = Buffer.alloc(bytes + 2);
            sz.writeUInt32LE(bytes + 2, 0);
            r2 = RegApi.Query(sub, null, null, null, buf, sz);
            if (r2 === 0) data = buf.toString('utf16le', 0, bytes).replace(/\u0000+$/, '');
          }
        } finally {
          regClose(sub);
        }
      }
      const bar = data.indexOf('|');
      const device = bar >= 0 ? data.slice(0, bar) : '';
      let app = bar >= 0 ? data.slice(bar + 1) : '';
      const pct = app.indexOf('%b');
      if (pct >= 0) app = app.slice(0, pct);
      out.push({ name, device, app });
    }
  } finally {
    regClose(root);
  }
  return out;
}

function appRuleMatches(r, names) {
  if (!r || !r.name) return false;
  const base = String(r.app || '').split('\\').pop().toLowerCase();
  return !!(base && names.has(base));
}

/** 读取某条 PropertyStore 规则的原始默认值（写入时用） */
function readPolicyRuleValue(name) {
  if (!name) return null;
  const r = readKeyValues(PS_ROOT_PATH + '\\' + name);
  if (!r.existed) return null;
  const def = r.values.find((v) => v.name === '');
  if (!def) return '';
  return Buffer.from(def.data || '', 'base64').toString('utf16le').replace(/\u0000+$/, '');
}

/**
 * 备份若干 exe 当前的 PropertyStore 路由规则（名字 + 原始默认值）。
 * 清理时据此把规则精确恢复成路由前的状态，避免留下指向虚拟声卡或主机默认端点的多余规则。
 */
function snapshotAppPolicyRules(exeNames) {
  const names = new Set((exeNames || []).map((s) => String(s || '').toLowerCase()).filter(Boolean));
  const out = [];
  if (!names.size) return out;
  let rules = [];
  try { rules = listPolicyRules(); } catch (_) { rules = []; }
  for (const r of rules) {
    if (!appRuleMatches(r, names)) continue;
    const value = readPolicyRuleValue(r.name);
    if (value != null) out.push({ name: r.name, value });
  }
  return out;
}

/**
 * 删除这些 exe 当前的全部 PropertyStore 规则，再写回 snapshot 中备份的规则（路由前不存在的规则会被清掉）。
 * 返回 { deleted, restored }。
 */
function restoreAppPolicyRules(exeNames, snapshot) {
  const names = new Set((exeNames || []).map((s) => String(s || '').toLowerCase()).filter(Boolean));
  const res = { deleted: 0, restored: 0 };
  if (!names.size || process.platform !== 'win32' || !ensureRegApi()) return res;
  let rules = [];
  try { rules = listPolicyRules(); } catch (_) { rules = []; }
  const root = regOpen(PS_ROOT_PATH, REG_SAM_ALL);
  if (root) {
    try {
      for (const r of rules) {
        if (!appRuleMatches(r, names)) continue;
        try {
          if (RegApi.DeleteKey(root, r.name) === 0) res.deleted += 1;
        } catch (_) { /* ignore */ }
      }
    } finally {
      regClose(root);
    }
  }
  for (const item of (snapshot || [])) {
    if (!item || !item.name || typeof item.value !== 'string') continue;
    const ok = writeKeyValues(
      PS_ROOT_PATH + '\\' + item.name,
      [{ name: '', type: REG_SZ, data: encodeRegSz(item.value) }],
      true
    );
    if (ok) res.restored += 1;
  }
  return res;
}

/**
 * 清理指向虚拟声卡的持久化路由规则（PropertyStore）。
 * opts.exeNames: 只清理这些 exe 文件名（不区分大小写）；不传则清理所有指向虚拟声卡的规则。
 * opts.devicePattern: 设备拓扑正则，默认 /vbaudio/i
 * 返回删除的规则数。
 */
function purgeVirtualCablePolicy(opts) {
  const o = opts || {};
  const names = new Set((o.exeNames || []).map((s) => String(s || '').toLowerCase()).filter(Boolean));
  const devRe = o.devicePattern || /vbaudio/i;
  if (process.platform !== 'win32' || !ensureRegApi()) return 0;
  let rules = [];
  try { rules = listPolicyRules(); } catch (_) { return 0; }
  const targets = rules.filter((r) => {
    if (!r.name || !devRe.test(r.device || '')) return false;
    if (!names.size) return true;
    const base = String(r.app || '').split('\\').pop().toLowerCase();
    return base && names.has(base);
  });
  if (!targets.length) return 0;
  const root = regOpen(PS_ROOT_PATH, REG_SAM_ALL);
  if (!root) return 0;
  let removed = 0;
  try {
    for (const r of targets) {
      try {
        if (RegApi.DeleteKey(root, r.name) === 0) removed += 1;
      } catch (_) { /* ignore */ }
    }
  } finally {
    regClose(root);
  }
  return removed;
}

// ---------------- DefaultEndpoint 键 / 快照 / 预写 ----------------

let K32 = null;
function ensureK32() {
  if (K32) return K32;
  try {
    const k = koffi.load('kernel32.dll');
    K32 = {
      QueryDosDevice: k.func('uint32 __stdcall QueryDosDeviceW(const void *lpDeviceName, void *lpTargetPath, uint32 ucchMax)'),
      OpenProcess: k.func('uintptr_t __stdcall OpenProcess(uint32 dwDesiredAccess, int32 bInheritHandle, uint32 dwProcessId)'),
      QueryFullProcessImageName: k.func('bool __stdcall QueryFullProcessImageNameW(uintptr_t hProcess, uint32 dwFlags, void *lpExeName, void *lpdwSize)'),
      CloseHandle: k.func('bool __stdcall CloseHandle(uintptr_t hObject)'),
    };
    return K32;
  } catch (_) {
    K32 = null;
    return null;
  }
}

const driveTargetCache = new Map();

/** Windows 路径 → NT 路径（\Device\HarddiskVolumeX\...）；非本地盘符返回 '' */
function ntPathFor(winPath) {
  try {
    let p = String(winPath || '').trim().replace(/\//g, '\\');
    if (!p) return '';
    if (p.startsWith('\\\\?\\')) p = p.slice(4);
    if (!/^[A-Za-z]:\\/.test(p)) return '';
    if (process.platform !== 'win32') return '';
    const drive = p.slice(0, 2).toUpperCase();
    let target = driveTargetCache.get(drive);
    if (target == null) {
      const k32 = ensureK32();
      if (!k32) return '';
      const name = Buffer.from(drive + '\0', 'utf16le');
      const buf = Buffer.alloc(4096);
      const n = k32.QueryDosDevice(name, buf, 2048);
      if (!n) return '';
      target = buf.toString('utf16le').split('\u0000')[0] || '';
      if (!/^\\Device\\/i.test(target)) return '';
      driveTargetCache.set(drive, target);
    }
    return target + p.slice(2);
  } catch (_) {
    return '';
  }
}

/** hash33：不补零的小写十六进制（必须与 Windows 算法一致，补零会导致键名错误） */
function hash33(s) {
  const b = Buffer.from(String(s || ''), 'utf16le');
  let x = 0;
  for (let i = 0; i < b.length; i += 2) x = (Math.imul(x, 33) + b.readUInt16LE(i)) >>> 0;
  return x.toString(16);
}

function defaultEndpointKeyForExe(exePath) {
  const nt = ntPathFor(exePath);
  if (!nt) return null;
  const keyName = hash33(nt) + '_0';
  return {
    exePath: String(exePath || ''),
    ntPath: nt,
    keyName,
    keyPath: DE_ROOT_PATH + '\\' + keyName,
  };
}

/** 备份某个 exe 的 DefaultEndpoint 键（不存在则 existed=false） */
function readDefaultEndpointKey(keyName) {
  const keyPath = DE_ROOT_PATH + '\\' + keyName;
  const r = readKeyValues(keyPath);
  return { name: keyName, keyPath, existed: r.existed, values: r.values };
}

function deleteDefaultEndpointKey(keyName) {
  return deleteKeyPath(DE_ROOT_PATH + '\\' + keyName);
}

function restoreDefaultEndpointKey(backup) {
  if (!backup || !backup.name) return false;
  deleteDefaultEndpointKey(backup.name);
  if (!backup.existed) return true;
  const keyPath = DE_ROOT_PATH + '\\' + backup.name;
  return writeKeyValues(keyPath, backup.values || [], true);
}

/** 预写某个 exe 的按应用路由策略到虚拟声卡端点 */
function writeDefaultEndpointPolicy(keyName, ntPath, cableEndpointId) {
  const keyPath = DE_ROOT_PATH + '\\' + keyName;
  const swd = wrapEndpointId(cableEndpointId, E_RENDER);
  const values = [
    { name: '', type: REG_SZ, data: encodeRegSz(ntPath) },
  ];
  for (const role of ['000', '001', '002']) {
    values.push({ name: role + '_000', type: REG_SZ, data: encodeRegSz(swd) });
    values.push({ name: role + '_000_p', type: REG_SZ, data: encodeRegSz(POLICY_GUID) });
  }
  return writeKeyValues(keyPath, values, true);
}

/** 列出 DefaultEndpoint 根下的所有子键及值（用于 ClearAll 后恢复其它应用） */
function snapshotDefaultEndpoints() {
  const out = [];
  if (process.platform !== 'win32' || !ensureRegApi()) return out;
  const root = regOpen(DE_ROOT_PATH, REG_SAM_READ);
  if (!root) return out;
  const names = [];
  try {
    for (let i = 0; i < 4096; i++) {
      const nameBuf = Buffer.alloc(512);
      const cch = Buffer.alloc(4);
      cch.writeUInt32LE(256, 0);
      let rc = 0;
      try { rc = RegApi.EnumKey(root, i, nameBuf, cch, null, null, null, null); } catch (_) { break; }
      if (rc !== 0) break;
      const len = Math.min(256, cch.readUInt32LE(0));
      const name = nameBuf.toString('utf16le', 0, len * 2).replace(/\u0000+$/, '');
      if (name) names.push(name);
    }
  } finally {
    regClose(root);
  }
  for (const name of names) {
    const r = readKeyValues(DE_ROOT_PATH + '\\' + name);
    if (r.existed) out.push({ name, values: r.values });
  }
  return out;
}

/**
 * ClearAll 之后恢复快照中的其它应用键。names 里是本模块管理的键（跳过，由调用方按各自备份恢复）。
 */
function restoreDefaultEndpointSnapshot(snapshot, skipNames) {
  const skip = skipNames instanceof Set ? skipNames : new Set(Array.isArray(skipNames) ? skipNames : []);
  let restored = 0;
  for (const item of (snapshot || [])) {
    if (!item || !item.name || skip.has(item.name)) continue;
    const keyPath = DE_ROOT_PATH + '\\' + item.name;
    deleteKeyPath(keyPath);
    if (writeKeyValues(keyPath, item.values || [], true)) restored += 1;
  }
  return restored;
}

/** 读取进程完整 exe 路径（失败返回 ''） */
function getProcessExePath(pid) {
  const id = parseInt(pid, 10) || 0;
  if (!id || process.platform !== 'win32') return '';
  try {
    const k32 = ensureK32();
    if (!k32) return '';
    const h = k32.OpenProcess(0x1000, 0, id);
    if (!h) return '';
    try {
      const buf = Buffer.alloc(32768);
      const sz = Buffer.alloc(4);
      sz.writeUInt32LE(16384, 0);
      if (!k32.QueryFullProcessImageName(h, 0, buf, sz)) return '';
      const n = Math.min(16384, sz.readUInt32LE(0));
      return buf.toString('utf16le', 0, n * 2).replace(/\u0000+$/, '');
    } finally {
      try { k32.CloseHandle(h); } catch (_) { /* ignore */ }
    }
  } catch (_) {
    return '';
  }
}

function status() {
  return {
    available,
    initError,
    factoryReady: !!factory,
    endpoints: { render: endpointCache.render.length, capture: endpointCache.capture.length },
  };
}

module.exports = {
  DE_ROOT_PATH,
  POLICY_GUID,
  setAppEndpoint,
  clearAppEndpoint,
  getAppEndpoint,
  clearAllPersisted,
  listEndpoints,
  findVirtualCable,
  getDefaultRenderEndpointId,
  wrapEndpointId,
  unwrapEndpointId,
  listPolicyRules,
  readPolicyRuleValue,
  snapshotAppPolicyRules,
  restoreAppPolicyRules,
  purgeVirtualCablePolicy,
  ntPathFor,
  hash33,
  defaultEndpointKeyForExe,
  readDefaultEndpointKey,
  deleteDefaultEndpointKey,
  restoreDefaultEndpointKey,
  writeDefaultEndpointPolicy,
  snapshotDefaultEndpoints,
  restoreDefaultEndpointSnapshot,
  getProcessExePath,
  status,
};
