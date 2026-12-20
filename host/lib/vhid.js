'use strict';
/**
 * 萤火云游戏 · 虚拟 HID 输入设备（鼠标 / 键盘）
 *
 * 通过已安装的 OpenUUYC 兼容 UMDF2 虚拟 HID 驱动（ROOT\OPENUUYC_INPUT，VHF）
 * 把控制端输入以独立 HID 设备的身份注入系统：
 *   - 设备名：\\.\OpenUUYCInput（私有控制接口，IOCTL 协议与 OpenUUYC 驱动一致）
 *   - HID 报告：键盘 Report ID 1（256 位 usage 位图，33 字节）
 *              鼠标 Report ID 5（按键 + 相对 X/Y/Wheel/AC Pan，10 字节）
 * 相比 SendInput：游戏可通过 Raw Input 看到独立的虚拟键鼠设备，相对移动在 FPS 游戏里更准，
 * 也不会被部分反作弊 / 屏蔽 SendInput 的程序忽略。
 *
 * 注意：Windows 同一交互会话内所有指针设备仍共享一个系统光标和前台输入焦点，
 * 虚拟 HID 设备提供的是「独立设备身份」，不能在同一会话里产生第二个独立光标。
 */
const fs = require('fs');
const path = require('path');
const koffi = require('koffi');

// 诊断/回退开关：存在该文件时不启用虚拟 HID，输入回退到 SendInput（用于 A/B 对比排查）
const DISABLE_FLAG = path.join(__dirname, '..', 'data', 'vhid.disabled');

const MAGIC = 0x4f55494e;
const VERSION = 1;
const IOCTL_BEGIN = 0x22a000;
const IOCTL_SUBMIT = 0x22a004;
const IOCTL_RESET = 0x22a008;
const IOCTL_ALIVE = 0x22a00c;

const DEVICE_PATHS = ['\\\\.\\OpenUUYCInput', '\\\\.\\Global\\OpenUUYCInput'];

let api = null;
function loadApi() {
  if (api) return api;
  try {
    const kernel32 = koffi.load('kernel32.dll');
    api = {
      CreateFileW: kernel32.func('uintptr_t __stdcall CreateFileW(str16 lpFileName, uint32 dwDesiredAccess, uint32 dwShareMode, void *lpSecurityAttributes, uint32 dwCreationDisposition, uint32 dwFlagsAndAttributes, uintptr_t hTemplateFile)'),
      DeviceIoControl: kernel32.func('bool __stdcall DeviceIoControl(uintptr_t hDevice, uint32 dwIoControlCode, void *lpInBuffer, uint32 nInBufferSize, void *lpOutBuffer, uint32 nOutBufferSize, void *lpBytesReturned, void *lpOverlapped)'),
      CloseHandle: kernel32.func('bool __stdcall CloseHandle(uintptr_t hObject)'),
      GetLastError: kernel32.func('uint32 __stdcall GetLastError()'),
    };
  } catch (err) {
    api = null;
  }
  return api;
}

function isInvalidHandle(h) {
  try {
    const n = typeof h === 'bigint' ? h : BigInt(h);
    return n === 0n || n === 0xffffffffffffffffn;
  } catch (_) {
    return true;
  }
}

// Set-1 扫描码 → HID Keyboard Usage（与驱动 / OpenUUYC 客户端一致）
const SET1 = [
  0, 0x29, 0x1e, 0x1f, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2d, 0x2e, 0x2a,
  0x2b, 0x14, 0x1a, 0x08, 0x15, 0x17, 0x1c, 0x18, 0x0c, 0x12, 0x13, 0x2f, 0x30, 0x28, 0xe0,
  0x04, 0x16, 0x07, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f, 0x33, 0x34, 0x35, 0xe1, 0x31, 0x1d,
  0x1b, 0x06, 0x19, 0x05, 0x11, 0x10, 0x36, 0x37, 0x38, 0xe5, 0x55, 0xe2, 0x2c, 0x39, 0x3a,
  0x3b, 0x3c, 0x3d, 0x3e, 0x3f, 0x40, 0x41, 0x42, 0x43, 0x53, 0x47, 0x5f, 0x60, 0x61, 0x56,
  0x5c, 0x5d, 0x5e, 0x57, 0x59, 0x5a, 0x5b, 0x62, 0x63, 0, 0, 0x64, 0x44, 0x45,
];

/** [扫描码, 扩展键] → HID usage；无法映射返回 0 */
function usageOfScan(scan, extended) {
  const s = scan & 0xff;
  if (extended) {
    const ext = {
      0x1c: 0x58, 0x1d: 0xe4, 0x35: 0x54, 0x37: 0x46, 0x38: 0xe6, 0x47: 0x4a,
      0x48: 0x52, 0x49: 0x4b, 0x4b: 0x50, 0x4d: 0x4f, 0x4f: 0x4d, 0x50: 0x51,
      0x51: 0x4e, 0x52: 0x49, 0x53: 0x4c, 0x5b: 0xe3, 0x5c: 0xe7, 0x5d: 0x65,
    };
    return ext[s] || 0;
  }
  return SET1[s] || 0;
}

class VirtualHid {
  constructor() {
    this.handle = null;
    this.epoch = 0n;
    this.sequence = 0n;
    this.ready = false;
    this.failedAt = 0;
    this.keepTimer = null;
    this.lastAlive = 0;
    this.buttons = 0;
    this.keyBitmap = new Uint8Array(32);
    this.devicePath = '';
    this.disabled = false;
    this.io = { n: 0, totalMs: 0, maxMs: 0, slow: 0, lastMs: 0, slowList: [] };
  }

  /** 运行时启用/停用虚拟 HID（停用后输入回退 SendInput，并释放按键） */
  setEnabled(on) {
    if (on) {
      this.disabled = false;
      this.open();
    } else {
      try { this.releaseAll(); } catch (_) { /* ignore */ }
      this.disabled = true;
      this.close();
    }
    return this.status();
  }

  _ioctl(code, buf) {
    const a = loadApi();
    if (!a || !this.ready) return false;
    const out = Buffer.alloc(4);
    const t0 = process.hrtime.bigint();
    const ok = a.DeviceIoControl(this.handle, code, buf, buf.length, null, 0, out, null);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    const s = this.io;
    s.n += 1; s.totalMs += ms; s.lastMs = ms;
    if (ms > s.maxMs) s.maxMs = ms;
    if (ms > 2) { s.slow += 1; if (s.slowList.length < 30) s.slowList.push({ code: code.toString(16), ms: Math.round(ms * 10) / 10, at: Date.now() }); }
    return !!ok;
  }

  /** 打开虚拟 HID 控制设备并开始会话；成功返回 true */
  open() {
    if (this.ready) return true;
    if (this.disabled) return false;
    if (fs.existsSync(DISABLE_FLAG)) return false;
    const a = loadApi();
    if (!a) return false;
    if (this.failedAt && Date.now() - this.failedAt < 5000) return false;
    for (const p of DEVICE_PATHS) {
      let h;
      try {
        h = a.CreateFileW(p, 0xc0000000, 0, null, 3, 0, 0);
      } catch (_) {
        h = -1;
      }
      if (isInvalidHandle(h)) continue;
      this.handle = h;
      this.devicePath = p;
      this.epoch = BigInt.asUintN(64, BigInt(Math.floor(Math.random() * 0x7fffffff)) * 0x100000001n + BigInt(Math.floor(Math.random() * 0xffffffff)) + 1n);
      if (this.epoch === 0n) this.epoch = 1n;
      this.sequence = 0n;
      this.buttons = 0;
      this.keyBitmap.fill(0);
      this.ready = true;
      const begin = Buffer.alloc(16);
      begin.writeUInt32LE(MAGIC, 0);
      begin.writeUInt32LE(VERSION, 4);
      begin.writeBigUInt64LE(this.epoch, 8);
      if (!this._ioctl(IOCTL_BEGIN, begin)) {
        this.close();
        this.failedAt = Date.now();
        continue;
      }
      this.lastAlive = Date.now();
      if (this.keepTimer) clearInterval(this.keepTimer);
      this.keepTimer = setInterval(() => this._keepAlive(), 100);
      if (this.keepTimer.unref) this.keepTimer.unref();
      return true;
    }
    this.failedAt = Date.now();
    return false;
  }

  _keepAlive() {
    if (!this.ready) return;
    const now = Date.now();
    if (now - this.lastAlive < 100) return;
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(this.epoch, 0);
    if (this._ioctl(IOCTL_ALIVE, b)) this.lastAlive = now;
    else this.close();
  }

  _report(bytes) {
    if (!this.ready && !this.open()) return false;
    if (bytes.length > 256 || bytes.length === 0) return false;
    this.sequence = (this.sequence + 1n) & 0xffffffffffffffffn;
    if (this.sequence === 0n) this.sequence = 1n;
    const buf = Buffer.alloc(28 + bytes.length);
    buf.writeUInt32LE(MAGIC, 0);
    buf.writeUInt32LE(VERSION, 4);
    buf.writeBigUInt64LE(this.epoch, 8);
    buf.writeBigUInt64LE(this.sequence, 16);
    buf.writeUInt32LE(bytes.length, 24);
    Buffer.from(bytes).copy(buf, 28);
    const ok = this._ioctl(IOCTL_SUBMIT, buf);
    if (ok) this.lastAlive = Date.now();
    return ok;
  }

  /** 鼠标按键：0 左 / 1 中 / 2 右 / 3 X1 / 4 X2 */
  mouseButton(button, down) {
    const bit = 1 << (Number(button) | 0);
    if (!(bit & 0x1f)) return false;
    if (down) this.buttons |= bit;
    else this.buttons &= ~bit;
    return this._mouseReport(0, 0, 0, 0);
  }

  mouseMove(dx, dy) {
    let rx = Math.trunc(Number(dx) || 0);
    let ry = Math.trunc(Number(dy) || 0);
    if (!rx && !ry) return true;
    // 驱动单次报告是 int16，大位移拆成多份发送
    let ok = true;
    while (rx || ry) {
      const sx = Math.max(-32767, Math.min(32767, rx));
      const sy = Math.max(-32767, Math.min(32767, ry));
      ok = this._mouseReport(sx, sy, 0, 0) && ok;
      rx -= sx;
      ry -= sy;
      if (!rx && !ry) break;
    }
    return ok;
  }

  mouseWheel(delta) {
    // HID 滚轮单位是「格」，Windows 一格 120
    const notches = Math.trunc(Number(delta) || 0);
    if (!notches) return true;
    return this._mouseReport(0, 0, Math.max(-32767, Math.min(32767, notches)), 0);
  }

  /** delta 为 Windows 滚轮单位（120 = 一格），自动累积不足一格的零头 */
  mouseWheelDelta(delta) {
    const d = Number(delta) || 0;
    if (!d) return true;
    this._wheelFrac = (this._wheelFrac || 0) + d / 120;
    const n = Math.trunc(this._wheelFrac);
    if (!n) return true;
    this._wheelFrac -= n;
    return this.mouseWheel(n);
  }

  _mouseReport(x, y, wheel, pan) {
    const r = Buffer.alloc(10);
    r[0] = 5;
    r[1] = this.buttons & 0x1f;
    r.writeInt16LE(Math.max(-32767, Math.min(32767, Math.trunc(x))), 2);
    r.writeInt16LE(Math.max(-32767, Math.min(32767, Math.trunc(y))), 4);
    r.writeInt16LE(Math.max(-32767, Math.min(32767, Math.trunc(wheel))), 6);
    r.writeInt16LE(Math.max(-32767, Math.min(32767, Math.trunc(pan))), 8);
    return this._report(r);
  }

  keyUsage(usage, down) {
    const u = Number(usage) | 0;
    if (u <= 0 || u > 255) return false;
    const byte = 1 + (u >> 3);
    const mask = 1 << (u & 7);
    if (down) this.keyBitmap[byte - 1] |= mask;
    else this.keyBitmap[byte - 1] &= ~mask;
    const r = Buffer.alloc(33);
    r[0] = 1;
    Buffer.from(this.keyBitmap).copy(r, 1);
    return this._report(r);
  }

  /** 释放所有按键（切窗口 / 断开时调用，避免按键卡住） */
  releaseAll() {
    if (!this.ready) return;
    let changed = false;
    if (this.buttons) { this.buttons = 0; changed = true; }
    let keys = false;
    for (let i = 0; i < 32; i++) if (this.keyBitmap[i]) { this.keyBitmap[i] = 0; keys = true; }
    if (changed) this._mouseReport(0, 0, 0, 0);
    if (keys) {
      const r = Buffer.alloc(33);
      r[0] = 1;
      this._report(r);
    }
  }

  close() {
    if (this.keepTimer) { clearInterval(this.keepTimer); this.keepTimer = null; }
    const a = loadApi();
    if (this.ready && this.handle && a) {
      try {
        const b = Buffer.alloc(8);
        b.writeBigUInt64LE(this.epoch, 0);
        this._ioctl(IOCTL_RESET, b);
      } catch (_) { /* ignore */ }
    }
    if (this.handle && a && !isInvalidHandle(this.handle)) {
      try { a.CloseHandle(this.handle); } catch (_) { /* ignore */ }
    }
    this.handle = null;
    this.ready = false;
    this.sequence = 0n;
    this.buttons = 0;
    this.keyBitmap.fill(0);
  }

  status() {
    const io = this.io || {};
    return {
      available: !!this.ready, path: this.devicePath, buttons: this.buttons, disabled: !!this.disabled,
      io: {
        n: io.n || 0,
        avgMs: io.n ? Math.round((io.totalMs / io.n) * 1000) / 1000 : 0,
        maxMs: Math.round((io.maxMs || 0) * 100) / 100,
        slow: io.slow || 0,
        lastMs: Math.round((io.lastMs || 0) * 1000) / 1000,
        slowList: io.slowList || [],
      },
    };
  }
}

const instance = new VirtualHid();

module.exports = {
  VirtualHid,
  vhid: instance,
  usageOfScan,
  open: () => instance.open(),
  close: () => instance.close(),
  status: () => instance.status(),
  setEnabled: (on) => instance.setEnabled(on),
};
