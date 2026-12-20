'use strict';
/**
 * 萤火云游戏 · Windows 音频端点 / 音频会话控制（koffi 调 COM，无原生编译依赖）
 *
 * 用途：
 *   1) 读写「默认输出端点」的静音状态（IAudioEndpointVolume::GetMute/SetMute）：
 *      - 采集进程（Electron loopbackWithMute）会把主机默认输出静音，本机听不到声音；
 *      - 采集进程被强制结束时静音可能残留，服务端负责记录/恢复（见 audio.js）。
 *   2) 枚举默认输出端点上的所有音频会话（IAudioSessionManager2 → IAudioSessionEnumerator →
 *      IAudioSessionControl2/ISimpleAudioVolume），按进程号把「非游戏进程」的会话静音：
 *      - 游戏模式：loopback 采到的是系统混音，把其它应用的会话静音后，混音里就只剩游戏声音；
 *      - 桌面模式：不静音任何会话（整机声音都转发到手机）；
 *      - 只恢复「我们自己静音过」的会话（按会话实例标识记录），不会误改用户原本就静音的会话。
 *
 * 说明：koffi 只能直接调用导出的 DLL 函数，COM 接口通过「对象指针 → vtable → 函数指针 + koffi.call」
 * 调用（x64 下 thiscall 与 Windows x64 统一调用约定一致，直接用 __stdcall 声明即可）。
 */
const koffi = require('koffi');

let available = true;
let initError = '';
let ole32 = null;
let CoInitializeEx = null;
let CoCreateInstance = null;
let CoTaskMemFree = null;

try {
  ole32 = koffi.load('ole32.dll');
  CoInitializeEx = ole32.func('int32 __stdcall CoInitializeEx(void *pvReserved, uint32 dwCoInit)');
  CoCreateInstance = ole32.func('int32 __stdcall CoCreateInstance(const void *rclsid, void *pUnkOuter, uint32 dwClsContext, const void *riid, _Out_ void **ppv)');
  CoTaskMemFree = ole32.func('void __stdcall CoTaskMemFree(void *pv)');
  // COINIT_MULTITHREADED = 0；RPC_E_CHANGED_MODE(0x80010106) 说明本线程已是其他套间，继续用即可
  const hr = CoInitializeEx(null, 0);
  if (hr !== 0 && (hr >>> 0) !== 0x80010106 && (hr >>> 0) !== 1) {
    // 1 = S_FALSE（已初始化），也算成功
    initError = 'CoInitializeEx hr=0x' + (hr >>> 0).toString(16);
  }
} catch (err) {
  available = false;
  initError = err && err.message ? err.message : String(err);
}

// ---------------- COM 常量 ----------------
const CLSID_MMDeviceEnumerator = 'BCDE0395-E52F-467C-8E3D-C4579291692E';
const IID_IMMDeviceEnumerator = 'A95664D2-9614-4F35-A746-DE8DB63617E6';
const IID_IAudioEndpointVolume = '5CDF2C82-841E-4546-9722-0CF74078229A';
const IID_IAudioSessionManager2 = '77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F';
const IID_ISimpleAudioVolume = '87CE5498-68D6-44E5-9215-6DA47EF883D8';
const CLSCTX_ALL = 23;
const E_RENDER = 0;
const E_MULTIMEDIA = 1;

function guidBuf(s) {
  const hex = s.replace(/[{}-]/g, '');
  const b = Buffer.alloc(16);
  b.writeUInt32LE(parseInt(hex.slice(0, 8), 16), 0);
  b.writeUInt16LE(parseInt(hex.slice(8, 12), 16), 4);
  b.writeUInt16LE(parseInt(hex.slice(12, 16), 16), 6);
  for (let i = 0; i < 8; i++) b[8 + i] = parseInt(hex.slice(16 + i * 2, 18 + i * 2), 16);
  return b;
}

const GUID = {
  CLSID_MMDeviceEnumerator: guidBuf(CLSID_MMDeviceEnumerator),
  IID_IMMDeviceEnumerator: guidBuf(IID_IMMDeviceEnumerator),
  IID_IAudioEndpointVolume: guidBuf(IID_IAudioEndpointVolume),
  IID_IAudioSessionManager2: guidBuf(IID_IAudioSessionManager2),
  IID_ISimpleAudioVolume: guidBuf(IID_ISimpleAudioVolume),
};

// ---------------- COM 接口函数类型（只声明一次，koffi 不允许重复类型名） ----------------
const P = {
  QueryInterface: koffi.proto('int32 __stdcall AepQueryInterface(void *self, const void *riid, _Out_ void **ppv)'),
  Release: koffi.proto('uint32 __stdcall AepRelease(void *self)'),
  GetDefaultAudioEndpoint: koffi.proto('int32 __stdcall AepGetDefaultAudioEndpoint(void *self, int32 flow, int32 role, _Out_ void **ppDev)'),
  Activate: koffi.proto('int32 __stdcall AepActivate(void *self, const void *iid, uint32 clsCtx, void *params, _Out_ void **ppInterface)'),
  EndpointGetMute: koffi.proto('int32 __stdcall AepEndpointGetMute(void *self, _Out_ int32 *mute)'),
  EndpointSetMute: koffi.proto('int32 __stdcall AepEndpointSetMute(void *self, int32 mute, void *ctx)'),
  EndpointGetVolume: koffi.proto('int32 __stdcall AepEndpointGetVolume(void *self, _Out_ float *level)'),
  GetSessionEnumerator: koffi.proto('int32 __stdcall AepGetSessionEnumerator(void *self, _Out_ void **ppEnum)'),
  SessionEnumGetCount: koffi.proto('int32 __stdcall AepSessionEnumGetCount(void *self, _Out_ int32 *count)'),
  SessionEnumGetSession: koffi.proto('int32 __stdcall AepSessionEnumGetSession(void *self, int32 index, _Out_ void **ppSession)'),
  SessionGetState: koffi.proto('int32 __stdcall AepSessionGetState(void *self, _Out_ int32 *state)'),
  SessionGetProcessId: koffi.proto('int32 __stdcall AepSessionGetProcessId(void *self, _Out_ uint32 *pid)'),
  SessionGetInstanceId: koffi.proto('int32 __stdcall AepSessionGetInstanceId(void *self, _Out_ void **ppStr)'),
  SessionIsSystemSounds: koffi.proto('int32 __stdcall AepSessionIsSystemSounds(void *self)'),
  SimpleGetMute: koffi.proto('int32 __stdcall AepSimpleGetMute(void *self, _Out_ int32 *mute)'),
  SimpleSetMute: koffi.proto('int32 __stdcall AepSimpleSetMute(void *self, int32 mute, void *ctx)'),
};

function vc(obj, slot, proto, ...args) {
  const vt = koffi.decode(obj, 'uintptr_t');
  const fn = koffi.decode(vt + slot * 8, 'uintptr_t');
  return koffi.call(fn, proto, obj, ...args);
}

function release(ptr) {
  if (!ptr) return;
  try { vc(ptr, 2, P.Release); } catch (_) { /* ignore */ }
}

function createEnumerator() {
  const out = [null];
  const hr = CoCreateInstance(GUID.CLSID_MMDeviceEnumerator, null, CLSCTX_ALL, GUID.IID_IMMDeviceEnumerator, out);
  if (hr !== 0 || !out[0]) return null;
  return out[0];
}

function defaultRenderDevice(en) {
  const out = [null];
  const hr = vc(en, 4, P.GetDefaultAudioEndpoint, E_RENDER, E_MULTIMEDIA, out);
  if (hr !== 0 || !out[0]) return null;
  return out[0];
}

/** 读取默认输出端点当前静音状态：true/false，失败返回 null */
function getEndpointMute() {
  if (!available) return null;
  let en = null;
  let dev = null;
  let epv = null;
  try {
    en = createEnumerator();
    if (!en) return null;
    dev = defaultRenderDevice(en);
    if (!dev) return null;
    const out = [null];
    const hr = vc(dev, 3, P.Activate, GUID.IID_IAudioEndpointVolume, CLSCTX_ALL, null, out);
    if (hr !== 0 || !out[0]) return null;
    epv = out[0];
    const m = [0];
    const hr2 = vc(epv, 15, P.EndpointGetMute, m);
    if (hr2 !== 0) return null;
    return !!m[0];
  } catch (_) {
    return null;
  } finally {
    release(epv);
    release(dev);
    release(en);
  }
}

/** 设置默认输出端点静音状态：成功返回 true */
function setEndpointMute(muted) {
  if (!available) return false;
  let en = null;
  let dev = null;
  let epv = null;
  try {
    en = createEnumerator();
    if (!en) return false;
    dev = defaultRenderDevice(en);
    if (!dev) return false;
    const out = [null];
    const hr = vc(dev, 3, P.Activate, GUID.IID_IAudioEndpointVolume, CLSCTX_ALL, null, out);
    if (hr !== 0 || !out[0]) return false;
    epv = out[0];
    const hr2 = vc(epv, 14, P.EndpointSetMute, muted ? 1 : 0, null);
    return hr2 === 0;
  } catch (_) {
    return false;
  } finally {
    release(epv);
    release(dev);
    release(en);
  }
}

/** 读取默认输出端点音量（0..1），失败返回 null（诊断用） */
function getEndpointVolume() {
  if (!available) return null;
  let en = null;
  let dev = null;
  let epv = null;
  try {
    en = createEnumerator();
    if (!en) return null;
    dev = defaultRenderDevice(en);
    if (!dev) return null;
    const out = [null];
    const hr = vc(dev, 3, P.Activate, GUID.IID_IAudioEndpointVolume, CLSCTX_ALL, null, out);
    if (hr !== 0 || !out[0]) return null;
    epv = out[0];
    const v = [0];
    const hr2 = vc(epv, 9, P.EndpointGetVolume, v);
    if (hr2 !== 0) return null;
    return v[0];
  } catch (_) {
    return null;
  } finally {
    release(epv);
    release(dev);
    release(en);
  }
}

/**
 * 枚举默认输出端点上的音频会话，回调 fn(session)，会话对象：
 *   { pid, state, isSystem, id, muted, setMute(b) }
 * 回调返回后所有 COM 对象都会被释放（不要在回调外保存 session）。
 * @returns {boolean} 是否成功枚举
 */
function withSessions(fn) {
  if (!available) return false;
  let en = null;
  let dev = null;
  let mgr = null;
  let sessEnum = null;
  try {
    en = createEnumerator();
    if (!en) return false;
    dev = defaultRenderDevice(en);
    if (!dev) return false;
    const mgrOut = [null];
    const hrA = vc(dev, 3, P.Activate, GUID.IID_IAudioSessionManager2, CLSCTX_ALL, null, mgrOut);
    if (hrA !== 0 || !mgrOut[0]) return false;
    mgr = mgrOut[0];
    const enumOut = [null];
    const hrB = vc(mgr, 5, P.GetSessionEnumerator, enumOut);
    if (hrB !== 0 || !enumOut[0]) return false;
    sessEnum = enumOut[0];
    const countOut = [0];
    if (vc(sessEnum, 3, P.SessionEnumGetCount, countOut) !== 0) return false;
    const count = Math.max(0, Math.min(512, countOut[0] | 0));
    for (let i = 0; i < count; i++) {
      const sOut = [null];
      if (vc(sessEnum, 4, P.SessionEnumGetSession, i, sOut) !== 0 || !sOut[0]) continue;
      const sess = sOut[0];
      let sv = null;
      try {
        const stateOut = [0];
        vc(sess, 3, P.SessionGetState, stateOut);
        const pidOut = [0];
        vc(sess, 14, P.SessionGetProcessId, pidOut);
        const sysHr = vc(sess, 15, P.SessionIsSystemSounds);
        const idOut = [null];
        let id = '';
        if (vc(sess, 13, P.SessionGetInstanceId, idOut) === 0 && idOut[0]) {
          try { id = koffi.decode(idOut[0], 'char16', 1024); } catch (_) { id = ''; }
          try { CoTaskMemFree(idOut[0]); } catch (_) { /* ignore */ }
        }
        const svOut = [null];
        if (vc(sess, 0, P.QueryInterface, GUID.IID_ISimpleAudioVolume, svOut) === 0 && svOut[0]) sv = svOut[0];
        let muted = false;
        if (sv) {
          const m = [0];
          if (vc(sv, 6, P.SimpleGetMute, m) === 0) muted = !!m[0];
        }
        const info = {
          pid: pidOut[0] >>> 0,
          state: stateOut[0] | 0,
          isSystem: sysHr === 0,
          id: id || ('pid:' + (pidOut[0] >>> 0) + ':' + i),
          muted,
          setMute(b) {
            if (!sv) return false;
            try { return vc(sv, 5, P.SimpleSetMute, b ? 1 : 0, null) === 0; } catch (_) { return false; }
          },
        };
        fn(info);
      } catch (_) {
        /* 单个会话出错不影响其它会话 */
      } finally {
        release(sv);
        release(sess);
      }
    }
    return true;
  } catch (_) {
    return false;
  } finally {
    release(sessEnum);
    release(mgr);
    release(dev);
    release(en);
  }
}

/**
 * 会话静音管理器：游戏模式下把「不属于游戏进程树」的音频会话静音，
 * 只记录并恢复自己静音过的会话。
 */
class SessionMuter {
  constructor() {
    this.mutedIds = new Set();
    this.allowedCount = 0;
    this.lastScanAt = 0;
    this.lastScanMs = 0;
    this.lastError = '';
    this.lastSummary = '';
  }

  /**
   * 只保留 allowedPids 内进程的音频会话发声；传 null 表示不限制（全部恢复）。
   * @param {Set<number>|null} allowedPids
   */
  setAllowed(allowedPids) {
    if (!available) return;
    if (!allowedPids) { this.restoreAll(); return; }
    const t0 = Date.now();
    const seen = new Set();
    let mutedNow = 0;
    let restoredNow = 0;
    withSessions((s) => {
      if (s.state === 2) return; // expired
      seen.add(s.id);
      const allowed = !s.isSystem && s.pid !== 0 && allowedPids.has(s.pid);
      if (allowed) {
        if (this.mutedIds.has(s.id)) {
          // 之前被我们静音、现在属于游戏进程树（例如启动器把窗口交给了子进程）→ 恢复
          if (!s.muted) { this.mutedIds.delete(s.id); return; }
          if (s.setMute(false)) { restoredNow += 1; this.mutedIds.delete(s.id); }
        }
        return;
      }
      // 非游戏会话：静音（只记录并恢复我们自己静音过的会话；用户原本就静音的不动）
      if (s.muted) return;
      if (s.setMute(true)) {
        this.mutedIds.add(s.id);
        mutedNow += 1;
      }
    });
    // 已结束的会话从记录里清掉
    for (const id of Array.from(this.mutedIds)) {
      if (!seen.has(id)) this.mutedIds.delete(id);
    }
    this.allowedCount = allowedPids.size;
    this.lastScanAt = Date.now();
    this.lastScanMs = Date.now() - t0;
    if (mutedNow || restoredNow) {
      this.lastSummary = `muted=${mutedNow} restored=${restoredNow} total=${this.mutedIds.size}`;
    }
  }

  /** 恢复所有被我们静音过的会话（桌面模式 / 玩家断开 / 服务端退出） */
  restoreAll() {
    if (!available || !this.mutedIds.size) { this.allowedCount = 0; return 0; }
    let restored = 0;
    const ids = new Set(this.mutedIds);
    withSessions((s) => {
      if (!ids.has(s.id)) return;
      if (!s.muted) { this.mutedIds.delete(s.id); return; }
      if (s.setMute(false)) { restored += 1; this.mutedIds.delete(s.id); }
    });
    for (const id of ids) this.mutedIds.delete(id);
    this.allowedCount = 0;
    this.lastScanAt = Date.now();
    this.lastSummary = 'restored=' + restored;
    return restored;
  }

  status() {
    return {
      available,
      initError,
      allowedPids: this.allowedCount,
      mutedSessions: this.mutedIds.size,
      lastScanMs: this.lastScanMs,
      lastSummary: this.lastSummary,
    };
  }
}

module.exports = {
  available,
  initError,
  getEndpointMute,
  setEndpointMute,
  getEndpointVolume,
  withSessions,
  SessionMuter,
};
