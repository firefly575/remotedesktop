'use strict';
/**
 * 萤火云游戏 · 主机声音采集管理（Audio Hub）
 *
 * 链路：host/audiocap（Electron loopbackWithMute 采集系统声音并静音主机输出）
 *       → WebCodecs AudioEncoder(Opus 48k 立体声) → 本机 WebSocket(127.0.0.1 随机端口)
 *       → 本模块接收 config/Opus 包 → 回调 server.js 转发给玩家（WebTransport 独立音频流 / WebSocket 二进制帧）
 *
 * 生命周期：
 *   - 玩家连接时 startCapture() 启动采集（幂等，已在运行则复用）；
 *   - 玩家断开时 stopCapture() 优雅关闭采集进程，并恢复主机默认输出端点的静音状态；
 *   - 采集进程异常退出时自动重启（watchdog）；服务端退出时 forceStopSync() 同步清理，避免主机残留静音。
 *
 * 回滚：host/config.json 里把 audio.enabled 设为 false（或删除 audio 段）即完全关闭本功能，不影响视频/输入。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { WebSocketServer } = require('ws');
const util = require('./util');
const audioEp = require('./audioendpoint');

const log = util.log;
const ROOT = path.join(__dirname, '..', '..');
const APP_DIR = path.join(ROOT, 'host', 'audiocap');
const ELECTRON_EXE = path.join(ROOT, 'client', 'node_modules', 'electron', 'dist', 'electron.exe');
const CAP_LOG = path.join(util.DATA_DIR, 'audiocap.log');
const MUTE_STATE_PATH = path.join(util.DATA_DIR, 'audio_mute_state.json');

const DEFAULT_AUDIO = {
  enabled: true,
  bitrate: 64000,      // Opus 码率（bps）
  muteLocal: true,     // true=loopbackWithMute（主机不出声）；false=loopback（主机照常出声，仅调试用）
  gameOnly: true,      // 游戏模式下静音非游戏进程的音频会话，只转发游戏声音
  wsPort: 0,           // 本机采集 WS 端口（0=随机空闲端口，仅监听 127.0.0.1）
};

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
  stopTimer: null,
  restartTimer: null,
  startCount: 0,
  lastStartAt: 0,
  lastExitAt: 0,
  lastMissingLog: 0,
  config: null, // { codec, sampleRate, channels, description: Buffer, bitrate }
  stats: {},
  statsAt: 0,
  packets: 0,
  bytes: 0,
  lastPacketAt: 0,
  lastError: '',
  onConfig: null,
  onPacket: null,
};

function configure(cfg) {
  const src = cfg && typeof cfg === 'object' ? cfg : {};
  const next = { ...DEFAULT_AUDIO };
  for (const k of Object.keys(DEFAULT_AUDIO)) {
    if (k in src) next[k] = src[k];
  }
  next.enabled = next.enabled !== false;
  next.muteLocal = next.muteLocal !== false;
  next.gameOnly = next.gameOnly !== false;
  next.bitrate = Math.max(16000, Math.min(192000, parseInt(next.bitrate, 10) || DEFAULT_AUDIO.bitrate));
  next.wsPort = Math.max(0, parseInt(next.wsPort, 10) || 0);
  hub.cfg = next;
  hub.enabled = next.enabled;
}

function isEnabled() {
  return !!hub.enabled;
}

function alive() {
  return !!(hub.child && hub.child.exitCode === null && !hub.child.killed);
}

/** 清理上次异常退出（崩溃/强杀）可能残留的静音状态 */
function cleanupStaleMute() {
  try {
    if (!fs.existsSync(MUTE_STATE_PATH)) return;
    const st = JSON.parse(fs.readFileSync(MUTE_STATE_PATH, 'utf8'));
    if (st && st.prevMuted === false) {
      const ok = audioEp.setEndpointMute(false);
      log.info(`audio: 清理上次残留的主机静音状态 unmute=${ok ? 'ok' : 'failed'}`);
    }
    try { fs.unlinkSync(MUTE_STATE_PATH); } catch (_) { /* ignore */ }
  } catch (_) {
    try { fs.unlinkSync(MUTE_STATE_PATH); } catch (_) { /* ignore */ }
  }
}

/** 结束上次服务端异常退出时残留的 audiocap Electron 进程（避免两个采集进程同时占用 loopback） */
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

function restoreMuteFromState() {
  try {
    if (!fs.existsSync(MUTE_STATE_PATH)) return;
    const st = JSON.parse(fs.readFileSync(MUTE_STATE_PATH, 'utf8'));
    if (st && st.prevMuted === false) {
      audioEp.setEndpointMute(false);
    }
    try { fs.unlinkSync(MUTE_STATE_PATH); } catch (_) { /* ignore */ }
  } catch (_) {
    try { fs.unlinkSync(MUTE_STATE_PATH); } catch (_) { /* ignore */ }
  }
}

function writeMuteState(prevMuted) {
  try {
    fs.writeFileSync(MUTE_STATE_PATH, JSON.stringify({ prevMuted, at: Date.now(), serverPid: process.pid }), 'utf8');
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
          log.info(`audio: encoder config codec=${hub.config.codec} ${hub.config.sampleRate}Hz ${hub.config.channels}ch desc=${desc.length}B bitrate=${hub.config.bitrate}`);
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

function spawnCapture(port) {
  if (!hub.wantRunning) return;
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
  // 记录采集前主机默认输出端点的静音状态：采集进程（loopbackWithMute）会把端点静音，
  // 若它被强杀/崩溃导致静音残留，由服务端按这里记录的状态恢复。
  const prevMuted = audioEp.getEndpointMute();
  writeMuteState(prevMuted);
  const wsUrl = `ws://127.0.0.1:${port}/audio?token=${hub.token}`;
  const mode = hub.cfg.muteLocal ? 'loopbackWithMute' : 'loopback';
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  try {
    const child = spawn(ELECTRON_EXE, [
      APP_DIR,
      '--ws=' + wsUrl,
      '--log=' + CAP_LOG,
      '--mode=' + mode,
      '--bitrate=' + hub.cfg.bitrate,
    ], { cwd: APP_DIR, env, detached: false, windowsHide: true, stdio: 'ignore' });
    hub.child = child;
    hub.childPid = child.pid || 0;
    hub.startCount += 1;
    hub.lastStartAt = Date.now();
    hub.lastError = '';
    log.info(`audio: capture started pid=${hub.childPid} mode=${mode} bitrate=${hub.cfg.bitrate} (start #${hub.startCount})`);
    child.once('exit', (code, signal) => {
      const pid = hub.childPid;
      if (hub.child === child) { hub.child = null; hub.childPid = 0; }
      hub.lastExitAt = Date.now();
      log.info(`audio: capture exited pid=${pid} code=${code} signal=${signal || ''} want=${hub.wantRunning}`);
      // 无论正常退出还是崩溃：如果主机之前不是静音状态，确保端点恢复未静音（防残留）
      restoreMuteFromState();
      if (hub.wantRunning) {
        clearTimeout(hub.restartTimer);
        // 启动后很快退出 → 退避 3s，避免反复拉起
        const quick = Date.now() - hub.lastStartAt < 5000;
        hub.restartTimer = setTimeout(() => { if (hub.wantRunning) startCapture(); }, quick ? 3000 : 800);
        if (hub.restartTimer.unref) hub.restartTimer.unref();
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

/** 启动声音采集（幂等）。玩家连接时调用。 */
function startCapture() {
  if (!isEnabled()) return;
  hub.wantRunning = true;
  clearTimeout(hub.stopTimer);
  hub.stopTimer = null;
  clearTimeout(hub.restartTimer);
  hub.restartTimer = null;
  if (alive()) return;
  if (hub.child) {
    // 上一次退出尚未完成，exit 回调会自动重启
    return;
  }
  ensureServer().then((port) => {
    if (!hub.wantRunning) return;
    spawnCapture(port);
  }).catch((err) => {
    hub.lastError = 'ws server: ' + (err && err.message);
    log.warn('audio: ensure ws server failed:', err && err.message);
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

/** 停止声音采集（玩家断开时调用）：先优雅退出，超时强杀，并恢复主机静音状态 */
function stopCapture() {
  hub.wantRunning = false;
  clearTimeout(hub.restartTimer);
  hub.restartTimer = null;
  clearTimeout(hub.stopTimer);
  if (!alive() && !hub.peer) {
    restoreMuteFromState();
    return;
  }
  try {
    if (hub.peer && hub.peer.readyState === 1) hub.peer.send(JSON.stringify({ t: 'quit' }));
  } catch (_) { /* ignore */ }
  hub.stopTimer = setTimeout(() => {
    hub.stopTimer = null;
    if (hub.wantRunning) return;
    if (alive()) killChild('stop grace timeout');
    restoreMuteFromState();
    closePeer();
  }, 500);
  if (hub.stopTimer.unref) hub.stopTimer.unref();
}

/** 进程退出时同步清理：杀采集进程、恢复主机静音、关闭 WS 服务端 */
function forceStopSync() {
  hub.wantRunning = false;
  clearTimeout(hub.stopTimer);
  clearTimeout(hub.restartTimer);
  hub.stopTimer = null;
  hub.restartTimer = null;
  if (alive()) killChild('server shutdown');
  restoreMuteFromState();
  closePeer();
  try { if (hub.wss) hub.wss.close(); } catch (_) { /* ignore */ }
  hub.wss = null;
  hub.wssReady = null;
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
  return {
    enabled: isEnabled(),
    config: { muteLocal: hub.cfg.muteLocal, gameOnly: hub.cfg.gameOnly, bitrate: hub.cfg.bitrate },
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
    endpoint: {
      comAvailable: audioEp.available,
      comError: audioEp.initError || '',
      mute: audioEp.getEndpointMute(),
    },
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
  configure,
  isEnabled,
  cleanupStaleMute,
  killStaleCaptureProcesses,
  startCapture,
  stopCapture,
  forceStopSync,
  publicConfig,
  status,
  setHandlers,
  hub,
};
