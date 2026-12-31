'use strict';
/**
 * 远程游戏 · 主机声音采集管理（Audio Hub）
 *
 * 链路：host/audiocap（Electron 采集）
 *       → WebCodecs AudioEncoder(Opus 48k 立体声) → 本机 WebSocket(127.0.0.1 随机端口)
 *       → 本模块接收 config/Opus 包 → 回调 server.js 转发给玩家（WebTransport 独立音频流 / WebSocket 二进制帧）
 *
 * 采集来源由 server.js 按「玩家连接模式 + 两个转发开关」决定，然后调用 syncCapture(source)：
 *   - source='game'    远程游戏模式且开启「转发游戏声音」：
 *                        虚拟声卡可用时从 CABLE Output 采集（游戏进程的声音由 audioroute.js 单独路由到
 *                        CABLE Input，主机扬声器不静音，其它软件正常出声）；
 *                        虚拟声卡不可用时回退为普通 loopback（不静音主机）。
 *   - source='desktop' 远程控制/桌面模式且开启「转发远程控制声音」：
 *                        普通 loopback 采集系统默认输出（不静音主机，主机照常出声）。
 *   - source=null      不转发：停止采集进程。
 *
 * 采集进程异常退出时自动重启（watchdog）；服务端退出时 forceStopSync() 同步清理。
 * 回滚：host/config.json 里把 audio.enabled 设为 false（或删除 audio 段）即完全关闭本功能。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer } = require('ws');
const util = require('./util');

const log = util.log;
const ROOT = path.join(__dirname, '..', '..');
const APP_DIR = path.join(ROOT, 'host', 'audiocap');
const ELECTRON_EXE = path.join(ROOT, 'client', 'node_modules', 'electron', 'dist', 'electron.exe');
const CAP_LOG = path.join(util.DATA_DIR, 'audiocap.log');

const DEFAULT_AUDIO = {
  enabled: true,
  mode: 'vbcable',       // 'vbcable'=游戏声音走虚拟声卡（推荐）；'loopback'=强制回退整机 loopback（不静音主机）
  bitrate: 64000,        // Opus 码率（bps）
  forwardGame: true,     // 是否转发游戏声音（只对远程游戏生效）
  forwardDesktop: true,  // 是否转发远程控制声音（只对远程控制/桌面模式生效）
  wsPort: 0,             // 本机采集 WS 端口（0=随机空闲端口，仅监听 127.0.0.1）
};

let routeApi = null;
try { routeApi = require('./audioapproute'); } catch (_) { routeApi = null; }

const hub = {
  cfg: { ...DEFAULT_AUDIO },
  enabled: true,
  wss: null,
  wssReady: null,
  port: 0,
  token: '',
  peer: null,
  child: null,
  childPid: 0,
  wantRunning: false,
  wantSource: null, // null | 'game' | 'desktop'
  stopTimer: null,
  restartTimer: null,
  startCount: 0,
  lastStartAt: 0,
  lastExitAt: 0,
  lastMissingLog: 0,
  lastFallbackLogAt: 0,
  lastError: '',
  config: null, // { codec, sampleRate, channels, description: Buffer, bitrate }
  stats: {},
  statsAt: 0,
  packets: 0,
  bytes: 0,
  lastPacketAt: 0,
  onConfig: null,
  onPacket: null,
  cable: null,      // routeApi.findVirtualCable() 缓存结果
  plan: null,       // { kind:'vbcable'|'loopback', key, cable, args }（当前期望来源对应的采集计划）
  planKey: '',      // 当前采集进程实际使用的 plan.key
  loggedPlanKind: '', // 上次打印过 mode 日志的 plan.kind
};

function logFallbackThrottled(msg) {
  const now = Date.now();
  if (now - hub.lastFallbackLogAt < 60000) return;
  hub.lastFallbackLogAt = now;
  log.warn(msg);
}

function refreshCable() {
  if (hub.cfg.mode !== 'vbcable' || !routeApi) {
    hub.cable = null;
    return null;
  }
  try {
    hub.cable = routeApi.findVirtualCable(false);
  } catch (_) {
    hub.cable = null;
  }
  return hub.cable;
}

function isVirtualCable() {
  const c = hub.cable;
  return !!(hub.cfg.mode === 'vbcable' && c && c.renderId && c.captureName);
}

function getCable() {
  return isVirtualCable() ? hub.cable : null;
}

function resolvePlan(source) {
  if (source === 'game' && hub.cfg.mode === 'vbcable') {
    const c = refreshCable();
    if (c && c.renderId && c.captureName) {
      return {
        kind: 'vbcable',
        key: 'vbcable:' + c.captureName,
        cable: c,
        args: ['--mode=device', '--device=' + c.captureName],
      };
    }
    logFallbackThrottled('audio: 未找到 VB-Audio Virtual Cable 虚拟声卡端点（CABLE Input / CABLE Output），游戏声音回退到 loopback 采集（主机仍正常出声，但主机也会听到游戏声音）');
  }
  return { kind: 'loopback', key: 'loopback', cable: null, args: ['--mode=loopback'] };
}

/**
 * 重新检测虚拟声卡，并按当前期望来源（无来源时按游戏模式预览）刷新采集计划；
 * 只更新记忆中的计划，不改变正在运行的采集进程（启动/切换由 syncCapture 处理）。
 */
function refreshPlan() {
  refreshCable();
  const plan = resolvePlan(hub.wantSource || 'game');
  hub.plan = plan;
  return plan;
}

function configure(cfg) {
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const next = { ...DEFAULT_AUDIO };
  for (const k of Object.keys(DEFAULT_AUDIO)) {
    if (k in src) next[k] = src[k];
  }
  next.enabled = next.enabled !== false;
  next.mode = src.mode === 'loopback' ? 'loopback' : 'vbcable';
  next.forwardGame = next.forwardGame !== false;
  next.forwardDesktop = next.forwardDesktop !== false;
  next.bitrate = Math.max(16000, Math.min(192000, parseInt(next.bitrate, 10) || DEFAULT_AUDIO.bitrate));
  next.wsPort = Math.max(0, parseInt(next.wsPort, 10) || 0);
  hub.cfg = next;
  hub.enabled = next.enabled;
  refreshPlan();
}

function isEnabled() {
  return !!hub.enabled;
}

function alive() {
  return !!(hub.child && hub.child.exitCode === null && !hub.child.killed);
}

/** 结束上次服务端异常退出时残留的 audiocap Electron 进程（避免两个采集进程同时占用设备） */
function killStaleCaptureProcesses() {
  if (process.platform !== 'win32') return;
  try {
    const r = spawnSync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -match 'audiocap' } | ForEach-Object { $_.ProcessId }",
    ], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const pids = String(r.stdout || '').split(/\s+/).map((x) => parseInt(x, 10)).filter((n) => Number.isFinite(n) && n > 0 && n !== process.pid);
    for (const pid of pids) {
      try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 4000 }); } catch (_) { /* ignore */ }
    }
    if (pids.length) log.info(`audio: 结束残留采集进程 pids=${pids.join(',')}`);
  } catch (_) { /* ignore */ }
}

function ensureServer() {
  if (hub.wss) return Promise.resolve(hub.port);
  if (hub.wssReady) return hub.wssReady;
  hub.token = crypto.randomBytes(12).toString('hex');
  hub.wssReady = new Promise((resolve, reject) => {
    let wss;
    try {
      wss = new WebSocketServer({ host: '127.0.0.1', port: hub.cfg.wsPort || 0, path: '/audio', perMessageDeflate: false });
    } catch (err) {
      hub.wssReady = null;
      reject(err);
      return;
    }
    wss.once('listening', () => {
      hub.wss = wss;
      hub.port = wss.address().port;
      log.info(`audio: local capture ws listening on 127.0.0.1:${hub.port}`);
      resolve(hub.port);
    });
    wss.once('error', (err) => {
      hub.lastError = 'ws server: ' + (err && err.message);
      hub.wssReady = null;
      reject(err);
    });
    wss.on('connection', (ws, req) => onPeerConnection(ws, req));
  });
  return hub.wssReady;
}

function onPeerConnection(ws, req) {
  let ok = false;
  try {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    ok = u.pathname === '/audio' && u.searchParams.get('token') === hub.token;
  } catch (_) { ok = false; }
  if (!ok) {
    try { ws.close(4003, 'forbidden'); } catch (_) { /* ignore */ }
    return;
  }
  if (hub.peer && hub.peer !== ws) {
    try { hub.peer.close(); } catch (_) { /* ignore */ }
  }
  hub.peer = ws;
  ws.on('message', (data, isBinary) => {
    if (hub.peer !== ws) return;
    if (!isBinary) {
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'config') {
        try {
          const desc = msg.description ? Buffer.from(String(msg.description), 'base64') : Buffer.alloc(0);
          if (!desc.length) return;
          hub.config = {
            codec: 'opus',
            sampleRate: parseInt(msg.sampleRate, 10) || 48000,
            channels: parseInt(msg.channels, 10) || 2,
            description: desc,
            bitrate: parseInt(msg.bitrate, 10) || hub.cfg.bitrate,
          };
          log.info(`audio: encoder config codec=${hub.config.codec} ${hub.config.sampleRate}Hz ${hub.config.channels}ch desc=${desc.length}B`);
          if (typeof hub.onConfig === 'function') {
            try { hub.onConfig(hub.config); } catch (err) { log.warn('audio onConfig error:', err && err.message); }
          }
        } catch (err) {
          log.warn('audio config parse error:', err && err.message);
        }
        return;
      }
      if (msg.t === 'stats') {
        hub.stats = msg;
        hub.statsAt = Date.now();
        return;
      }
      return;
    }
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    if (buf.length < 13 || buf[0] !== 1) return;
    const seq = buf.readUInt32LE(1);
    const tsUs = buf.readDoubleLE(5);
    const payload = buf.subarray(13);
    if (!payload.length) return;
    hub.packets += 1;
    hub.bytes += payload.length;
    hub.lastPacketAt = Date.now();
    if (typeof hub.onPacket === 'function') {
      try { hub.onPacket(tsUs, payload, seq); } catch (_) { /* ignore */ }
    }
  });
  ws.on('close', () => {
    if (hub.peer === ws) hub.peer = null;
  });
  ws.on('error', () => { /* ignore */ });
}

function closePeer() {
  const p = hub.peer;
  hub.peer = null;
  if (!p) return;
  try { p.close(); } catch (_) { /* ignore */ }
}

function scheduleRestart(quick) {
  if (!hub.wantRunning) return;
  clearTimeout(hub.restartTimer);
  hub.restartTimer = setTimeout(() => {
    hub.restartTimer = null;
    if (!hub.wantRunning) return;
    syncCapture(hub.wantSource, 'watchdog restart');
  }, quick ? 3000 : 800);
  if (hub.restartTimer.unref) hub.restartTimer.unref();
}

function spawnCapture(port) {
  if (!hub.wantRunning || !hub.wantSource) return;
  if (alive()) return;
  if (!fs.existsSync(ELECTRON_EXE) || !fs.existsSync(APP_DIR)) {
    const now = Date.now();
    if (now - hub.lastMissingLog > 60000) {
      hub.lastMissingLog = now;
      hub.lastError = 'electron or audiocap app missing';
      log.warn('audio: 找不到 Electron 可执行文件或 audiocap 应用目录，声音转发不可用');
    }
    return;
  }
  const source = hub.wantSource;
  const plan = resolvePlan(source);
  hub.plan = plan;
  const wsUrl = `ws://127.0.0.1:${port}/audio?token=${hub.token}`;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  try {
    const child = spawn(ELECTRON_EXE, [
      APP_DIR,
      '--ws=' + wsUrl,
      '--log=' + CAP_LOG,
      ...plan.args,
      '--bitrate=' + hub.cfg.bitrate,
    ], { cwd: APP_DIR, env, detached: false, windowsHide: true, stdio: 'ignore' });
    hub.child = child;
    hub.childPid = child.pid || 0;
    hub.planKey = plan.key;
    hub.startCount += 1;
    hub.lastStartAt = Date.now();
    hub.lastError = '';
    const planDesc = plan.kind === 'vbcable' ? `vbcable device="${plan.cable.captureName}"` : 'loopback';
    log.info(`audio: capture started pid=${hub.childPid} source=${source} mode=${planDesc} bitrate=${hub.cfg.bitrate} (start #${hub.startCount})`);
    child.once('exit', (code, signal) => {
      const pid = hub.childPid;
      if (hub.child === child) { hub.child = null; hub.childPid = 0; hub.planKey = ''; }
      hub.lastExitAt = Date.now();
      log.info(`audio: capture exited pid=${pid} code=${code} signal=${signal || ''} want=${hub.wantRunning}`);
      if (hub.wantRunning) {
        // 启动后很快退出 → 退避 3s，避免反复拉起
        scheduleRestart(Date.now() - hub.lastStartAt < 5000);
      }
    });
    child.once('error', (err) => {
      hub.lastError = 'spawn: ' + (err && err.message);
      log.warn('audio: capture spawn error:', err && err.message);
    });
  } catch (err) {
    hub.lastError = 'spawn: ' + (err && err.message);
    log.warn('audio: capture spawn failed:', err && err.message);
  }
}

/**
 * 根据期望来源同步采集进程（幂等）：server.js 每次连接/断开/切换模式/保存设置/定时巡检时调用。
 * @param {'game'|'desktop'|null} source
 */
function syncCapture(source, why) {
  if (!isEnabled()) source = null;
  if (source !== 'game' && source !== 'desktop') source = null;
  const prev = hub.wantSource;
  hub.wantSource = source;
  hub.wantRunning = !!source;
  clearTimeout(hub.stopTimer);
  hub.stopTimer = null;

  if (!source) {
    if (prev && why) log.info(`audio: 停止转发 (${why})`);
    stopCapture();
    return;
  }

  clearTimeout(hub.restartTimer);
  hub.restartTimer = null;

  const plan = resolvePlan(source);
  if (plan.kind !== hub.loggedPlanKind) {
    const prevKind = hub.loggedPlanKind;
    log.info(`audio: capture plan mode=${plan.kind}${plan.kind === 'vbcable' ? ' device="' + plan.cable.captureName + '"' : ''}${prevKind ? ' (was ' + prevKind + ')' : ''}`);
    hub.loggedPlanKind = plan.kind;
  }
  hub.plan = plan;

  if (alive()) {
    if (hub.planKey === plan.key) return;
    log.info(`audio: 采集来源变化 ${hub.planKey || '?'} -> ${plan.key} (${why || ''})`);
    killChild('plan changed');
    return; // exit 回调会按新 plan 重启
  }
  if (hub.child) return; // 上一次采集尚未完全退出，exit 回调会重启

  ensureServer().then((port) => {
    if (!hub.wantRunning || hub.wantSource !== source) return;
    spawnCapture(port);
  }).catch((err) => {
    hub.lastError = 'ws server: ' + (err && err.message);
    log.warn('audio: ensure ws server failed:', err && err.message);
    scheduleRestart(true);
  });
}

function killChild(reason) {
  const pid = hub.childPid || (hub.child && hub.child.pid) || 0;
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
    } else if (hub.child) {
      hub.child.kill('SIGKILL');
    }
    log.info(`audio: killed capture pid=${pid} (${reason || ''})`);
  } catch (_) { /* ignore */ }
}

/** 停止声音采集：先优雅退出（本机 WS 发 quit），超时强杀 */
function stopCapture() {
  hub.wantRunning = false;
  hub.wantSource = null;
  clearTimeout(hub.restartTimer);
  hub.restartTimer = null;
  clearTimeout(hub.stopTimer);
  hub.stopTimer = null;
  if (!alive() && !hub.peer) {
    hub.planKey = '';
    return;
  }
  try {
    if (hub.peer && hub.peer.readyState === 1) hub.peer.send(JSON.stringify({ t: 'quit' }));
  } catch (_) { /* ignore */ }
  hub.stopTimer = setTimeout(() => {
    hub.stopTimer = null;
    if (hub.wantRunning) return;
    if (alive()) killChild('stop grace timeout');
    closePeer();
    hub.planKey = '';
  }, 500);
  if (hub.stopTimer.unref) hub.stopTimer.unref();
}

/** 进程退出时同步清理：杀采集进程、关闭 WS 服务端 */
function forceStopSync() {
  hub.wantRunning = false;
  hub.wantSource = null;
  clearTimeout(hub.stopTimer);
  clearTimeout(hub.restartTimer);
  hub.stopTimer = null;
  hub.restartTimer = null;
  if (alive()) killChild('server shutdown');
  closePeer();
  try { if (hub.wss) hub.wss.close(); } catch (_) { /* ignore */ }
  hub.wss = null;
  hub.wssReady = null;
  hub.planKey = '';
}

function publicConfig() {
  const c = hub.config;
  if (!c) return null;
  return {
    codec: c.codec,
    sampleRate: c.sampleRate,
    channels: c.channels,
    description: c.description.toString('base64'),
  };
}

function status() {
  const s = hub.stats || {};
  const kbps = s.bytes ? Math.round((s.bytes * 8) / 2 / 1000) : 0; // 采集端每 2 秒上报一次区间字节数
  const cable = getCable();
  return {
    enabled: isEnabled(),
    mode: hub.cfg.mode,
    effectiveMode: hub.planKey ? hub.planKey.split(':')[0] : (hub.plan ? hub.plan.kind : ''),
    forwardGame: hub.cfg.forwardGame !== false,
    forwardDesktop: hub.cfg.forwardDesktop !== false,
    bitrate: hub.cfg.bitrate,
    cable: cable ? {
      renderId: cable.renderId,
      renderName: cable.renderName,
      captureName: cable.captureName,
    } : null,
    wantSource: hub.wantSource || '',
    running: alive(),
    pid: hub.childPid || 0,
    captureConnected: !!(hub.peer && hub.peer.readyState === 1),
    port: hub.port || 0,
    starts: hub.startCount,
    configReady: !!hub.config,
    codec: hub.config ? `${hub.config.codec}/${hub.config.sampleRate}/${hub.config.channels}ch` : '',
    packets: hub.packets,
    bytes: hub.bytes,
    lastPacketAt: hub.lastPacketAt || null,
    kbps,
    stats: s,
    statsAt: hub.statsAt || null,
    lastError: hub.lastError || '',
    logPath: CAP_LOG,
  };
}

/** 设置回调：onConfig(cfg) 编码配置到达；onPacket(tsUs, payload, seq) 收到一个 Opus 包 */
function setHandlers(handlers) {
  const h = handlers || {};
  hub.onConfig = typeof h.onConfig === 'function' ? h.onConfig : null;
  hub.onPacket = typeof h.onPacket === 'function' ? h.onPacket : null;
}

module.exports = {
  DEFAULT_AUDIO,
  configure,
  isEnabled,
  isVirtualCable,
  getCable,
  refreshPlan,
  killStaleCaptureProcesses,
  syncCapture,
  startCapture: () => syncCapture('game', 'startCapture'),
  stopCapture,
  forceStopSync,
  publicConfig,
  status,
  setHandlers,
  hub,
};
