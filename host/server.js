'use strict';
/**
 * 远程游戏 · 主机端服务（Node.js）
 *
 *  玩家轻端（Web）：http://<Tailscale IP>:8765/     —— 选白名单游戏、看画面、发键鼠/触控
 *  服务端控制台（网页，仅本机）：http://127.0.0.1:8765/admin
 *  视频：ffmpeg(ddagrab + libx264) → Annex-B 访问单元 → WebSocket 二进制 → 浏览器 WebCodecs 解码
 *  输入：WebSocket 文本 JSON → koffi/user32 SendInput
 *  白名单：host/data/games.json，只有白名单里且启用的游戏玩家才能启动
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const zlib = require('zlib');
const { spawn, execFile, execFileSync } = require('child_process');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

const util = require('./lib/util');
const win = require('./lib/win');
const displays = require('./lib/displays');
const { StreamEncoder, h264ProfileFor, makeSig } = require('./lib/capture');
const { GameRuntime } = require('./lib/runtime');
const uac = require('./lib/uac');
const vhid = require('./lib/vhid');
const wtLib = require('./lib/wt');
const audio = require('./lib/audio');
const { GameAudioRouter } = require('./lib/audioroute');
const terminalLib = require('./lib/terminal');
const wol = require('./lib/wol');

const fsp = fs.promises;
const DEFAULT_UPLOAD_DIR = path.join(os.homedir(), 'Downloads', 'CloudPlayUploads');

const { log } = util;
const VERSION = '2.0.0';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

// ---------------------------------------------------------------- 参数

const argv = process.argv.slice(2);
let argPort = 0;
let argOpenAdmin = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--open-admin') argOpenAdmin = true;
  else if (a === '--port' && argv[i + 1]) argPort = parseInt(argv[++i], 10) || 0;
  else if (a.startsWith('--port=')) argPort = parseInt(a.slice(7), 10) || 0;
}

// ---------------------------------------------------------------- 状态

const startedAt = Date.now();
let config = null;
let games = { games: [] };
let encoder = null;
let runtime = null;
let encoderRestartPending = null;
// 当前串流实际采集的源矩形（屏幕物理像素）：游戏窗口客户区（裁剪到所在显示器内）或所选显示器整屏。
// 视频帧经过「等比缩放 + 居中补黑边」写入固定 16:9 输出，源不是 16:9 时画面内容只占帧内中间一块；
// 客户端按这块矩形的比例换算触控坐标，主机输入也按同一矩形注入，保证点哪打哪。
// { kind: 'window' | 'desktop', hwnd, rect: { left, top, width, height } }
let captureRectInfo = null;

function captureRectPublic() {
  const c = captureRectInfo;
  if (!c || !c.rect) return null;
  const r = c.rect;
  return { kind: c.kind, left: r.left, top: r.top, width: r.width, height: r.height };
}
const conn = {
  ws: null, since: 0, ip: '', frames: 0, dropped: 0, everConnected: false, mode: '', desktopTarget: '',
  // 低延迟自适应码率：adaptScale 为当前码率系数（1 = 配置码率），根据客户端上报的 RTT 与发送缓冲升降
  adaptScale: 1, pingRtt: null, rttBase: null, slowStreak: 0, fastStreak: 0,
  needKey: false, draining: false, keyBytes: 0, lastRestartAt: 0, startedAt: 0,
  transport: '',
};
// WebTransport（QUIC/UDP）服务：wtServer 为 null 表示未启用（客户端自动退回 WebSocket）
let wtServer = null;
let wtInfo = { enabled: false, port: 0, host: '', certPath: '', keyPath: '' };
// 直连 HTTPS（IPv6/局域网 IP 访问用）：自签证书，手机首次访问需点“高级→继续前往”
let directHttpsPort = 0;
let directHttpsServer = null;
// 命令指示符（手机端独立终端）：/ws/terminal 的 WebSocket 会话管理
let terminalHub = null;
// 控制电脑（虚拟桌面）期间是否把虚拟屏切成了主屏（让虚拟桌面拥有图标和任务栏）
let desktopVirtualPrimary = false;
// 虚拟声卡模式：把游戏进程树的声音输出路由到虚拟声卡（CABLE Input），其它软件仍走默认扬声器
const gameAudioRouter = new GameAudioRouter();

// ---------------------------------------------------------------- 声音转发（按连接模式 + 两个开关同步）
function audioPlayerConnected() {
  return !!(conn.ws && conn.ws.readyState === 1);
}

/** 当前连接是否需要转发声音：null | 'game'（远程游戏）| 'desktop'（远程控制/桌面） */
function audioDesiredSource() {
  if (!audio.isEnabled()) return null;
  if (!audioPlayerConnected()) return null;
  const c = audio.hub.cfg || {};
  if (conn.mode === 'game') return c.forwardGame !== false ? 'game' : null;
  if (conn.mode === 'desktop') return c.forwardDesktop !== false ? 'desktop' : null;
  return null;
}

/** 游戏声音是否需要走虚拟声卡路由（总开关 + 转发游戏声音开关 + 虚拟声卡可用） */
function audioRoutingAllowed() {
  if (!audio.isEnabled()) return false;
  if ((audio.hub.cfg || {}).forwardGame === false) return false;
  try { audio.refreshPlan(); } catch (_) { /* ignore */ }
  return audio.isVirtualCable();
}

function audioPublicSettings() {
  const c = audio.hub.cfg || {};
  return {
    enabled: audio.isEnabled(),
    forwardGame: c.forwardGame !== false,
    forwardDesktop: c.forwardDesktop !== false,
    mode: c.mode || 'vbcable',
    effectiveMode: audio.status().effectiveMode || (audio.isVirtualCable() ? 'vbcable' : 'loopback'),
    virtualCable: audio.isVirtualCable(),
    bitrate: c.bitrate || 64000,
    wantSource: audio.hub.wantSource || '',
  };
}

function collectGamePids(entry) {
  const set = new Set();
  const addTree = (pid) => {
    const p = Number(pid) || 0;
    if (!p) return;
    set.add(p);
    try { for (const d of win.descendantPids(p)) set.add(d); } catch (_) { /* ignore */ }
  };
  if (entry) {
    addTree(entry.pid);
    try { addTree(win.windowPid(entry.hwnd)); } catch (_) { /* ignore */ }
  }
  return Array.from(set);
}

let audioTickErrAt = 0;
/**
 * 每秒 / 连接 / 断开 / 保存设置 / 游戏变化时调用：同步采集进程与游戏声音路由。
 *
 * 游戏声音路由（虚拟声卡）状态机：
 *   - 允许路由（总开关开 + 转发游戏声音开 + 虚拟声卡可用）：
 *       · 玩家已连接且是游戏模式：按当前游戏进程树布防（armGame + tick），玩家连上前已预写的策略保留；
 *       · 玩家未连接但已有预写/路由状态（刚通过手机启动游戏、玩家端 WS 还没连上的间隙）：
 *         保留预写策略并继续维护路由，避免游戏第一路声音漏到主机扬声器；玩家断开时已显式清理，不会自动重新布防；
 *       · 玩家已连接但是远程控制/桌面模式：清理路由，游戏声音回到主机（由 loopback 采集转发）。
 *   - 不允许路由：清理全部路由与预写策略。
 */
function audioTick(why) {
  try { audio.refreshPlan(); } catch (_) { /* ignore */ }
  const connected = audioPlayerConnected();
  const source = audioDesiredSource();
  try {
    audio.syncCapture(source, why);
  } catch (err) {
    const now = Date.now();
    if (now - audioTickErrAt > 10000) {
      audioTickErrAt = now;
      log.warn('audio syncCapture error:', (err && err.message) || err);
    }
  }
  try {
    const c = audio.hub.cfg || {};
    const routeAllowed = audio.isEnabled() && c.forwardGame !== false && audio.isVirtualCable();
    gameAudioRouter.configure({ enabled: audio.isEnabled(), forwardGame: c.forwardGame !== false });
    const entry = runtime && runtime.active;
    if (!routeAllowed) {
      if (gameAudioRouter.hasActiveState()) gameAudioRouter.cleanupRouting('audio route off (' + (why || 'tick') + ')');
      return;
    }
    gameAudioRouter.setCable(audio.getCable());
    if (source === 'game') {
      if (entry) {
        gameAudioRouter.armGame(entry.game, entry.pid);
        gameAudioRouter.tick(collectGamePids(entry));
      } else if (gameAudioRouter.hasActiveState()) {
        gameAudioRouter.cleanupRouting('no active game');
      }
    } else if (!connected && source === null && entry && gameAudioRouter.hasActiveState()) {
      // 玩家尚未连上 / 刚从手机启动游戏的间隙：保留并维护已预写的游戏路由
      gameAudioRouter.tick(collectGamePids(entry));
    } else if (gameAudioRouter.hasActiveState()) {
      const reason = source === 'desktop'
        ? 'desktop mode'
        : (connected ? 'audio source off (' + (why || 'tick') + ')' : 'player disconnected (' + (why || 'tick') + ')');
      gameAudioRouter.cleanupRouting(reason);
    }
  } catch (err) {
    const now = Date.now();
    if (now - (audioTick._routeErrAt || 0) > 10000) {
      audioTick._routeErrAt = now;
      log.warn('audio route tick error:', (err && err.message) || err);
    }
  }
}

// ---------------------------------------------------------------- 低延迟自适应码率
// 视频和输入共用一条 WebSocket：只要发送缓冲/网络链路开始排队，画面延迟就会从几十毫秒涨到几百毫秒甚至数秒。
// 这里按「客户端实测往返延迟(含视频排队) + WS 发送缓冲」判断拥塞，自动降低编码码率；恢复后逐步升回配置码率。
const ADAPT_MIN_SCALE = 0.12; // 最低降到配置码率的 12%（12000k → 1440k）
// 手机经 Tailscale DERP 中继时基础 RTT 通常 300ms+：即使链路稳定，也不能把码率升回配置的 12Mbps，
// 否则首帧突发会把中继链路打满、视频排队到数秒。对高 RTT 链路强制限制到 2500kbps。
const SLOW_LINK_RTT_MS = 250;
const SLOW_LINK_BITRATE_CAP = 2500;
// 记住上一次连接学到的码率系数：同一网络重连时不必又从满载码率冲一次把链路挤爆（10 分钟内有效）；
// 默认从 35% 起步，稳定后再逐步升回，避免第一次连接就被高码率冲垮。
const adaptMemory = { scale: 0.35, at: Date.now() };
function networkScaleCap(baseBitrate) {
  if (!conn.rttBase || conn.rttBase <= SLOW_LINK_RTT_MS) return 1;
  return Math.min(1, SLOW_LINK_BITRATE_CAP / Math.max(1, baseBitrate));
}
function resetAdaptState() {
  const remembered = Date.now() - adaptMemory.at < 10 * 60 * 1000 ? adaptMemory.scale : 1;
  conn.adaptScale = Math.min(1, Math.max(ADAPT_MIN_SCALE, remembered || 1));
  conn.pingRtt = null;
  conn.rttBase = null;
  conn.slowStreak = 0;
  conn.fastStreak = 0;
  conn.needKey = false;
  conn.draining = false;
  conn.keyBytes = 0;
  conn.lastRestartAt = 0;
  conn.startedAt = Date.now();
  conn.drainSince = 0;
  conn.drainCycles = 0;
  conn.transportHintSent = false;
}
/** WebTransport 在 DERP 中继/丢包链路上容易流控卡死：通知玩家切回更稳的 WebSocket */
function suggestWsFallback(ws, reason) {
  if (!ws || ws.readyState !== 1 || conn.transport !== 'wt' || conn.transportHintSent) return;
  conn.transportHintSent = true;
  try {
    sendWsJson(ws, { type: 'transport', hint: 'ws', reason: reason || 'congestion' });
  } catch (_) { /* ignore */ }
  log.warn(`webtransport congestion (${reason || 'congestion'}): asked player to fall back to WebSocket`);
}
function currentBitrate() {
  const base = Math.max(500, parseInt((config && config.stream && config.stream.bitrate) || 6000, 10) || 6000);
  const scaled = Math.round(base * (conn.adaptScale || 1));
  return Math.max(600, Math.round(Math.min(scaled, SLOW_LINK_BITRATE_CAP / networkScaleCap(base))));
}
function restartEncoderAdapt(reason) {
  // 正在 draining（发送缓冲过高、丢弃所有帧等排空）时不要立刻重启编码器：
  // 重启产生的新关键帧又会压进已经拥堵的缓冲；排空后 drain 逻辑会用新码率再重启一次。
  if (conn.draining) {
    if (reason) log.info(reason + ' (deferred: draining)');
    return;
  }
  conn.lastRestartAt = Date.now();
  try {
    if (encoder) encoder.restart();
  } catch (_) { /* ignore */ }
  if (reason) log.info(reason);
}
function adaptStepDown(factor, buf, rtt, reason) {
  conn.adaptScale = Math.max(ADAPT_MIN_SCALE, conn.adaptScale * factor);
  adaptMemory.scale = conn.adaptScale;
  adaptMemory.at = Date.now();
  conn.slowStreak = 0;
  conn.fastStreak = 0;
  restartEncoderAdapt(`adaptive bitrate down -> ${currentBitrate()}kbps (scale=${conn.adaptScale.toFixed(2)} ${reason} buffered=${Math.round((buf || 0) / 1024)}KB rtt=${rtt == null ? '-' : Math.round(rtt) + 'ms'})`);
}
// 客户端每 0.5s 上报一次它实测的往返延迟（ping/pong 与视频走同一条连接，排队会直接反映在 rtt 上）
function onClientRtt(ws, rtt) {
  if (!ws || ws.readyState !== 1) return;
  const buf = ws.bufferedAmount || 0;
  conn.pingRtt = rtt;
  // RTT 基线：链路本身的基础往返（例如 Tailscale 走 DERP 中继时可能 300ms+）不是拥塞。
  // 只把「RTT 相对基线明显抬高」或「发送缓冲持续积压」当作排队，避免高延迟链路被误判后一路降码率。
  if (conn.rttBase == null || rtt < conn.rttBase) conn.rttBase = rtt;
  const rttOver = Math.max(0, rtt - conn.rttBase);
  // 刚重启过编码器：客户端上报的 rtt 里还带着上一轮排队的旧值，先让它稳定 2.5s 再判断
  // （每次自适应调整都要重启 ffmpeg 拿新码率，重启本身会停顿约 0.2s，不能太敏感）
  if (Date.now() - (conn.lastRestartAt || 0) < 2500) { conn.slowStreak = 0; return; }
  const bad = rttOver > 400 || buf > 600 * 1024;   // 严重积压
  const warn = rttOver > 180 || buf > 250 * 1024;  // 开始排队
  if (bad || warn) {
    conn.slowStreak += 1;
    conn.fastStreak = 0;
  } else if (rttOver < 60 && buf < 100 * 1024) {
    conn.fastStreak += 1;
    conn.slowStreak = 0;
  } else {
    conn.slowStreak = 0;
    conn.fastStreak = 0;
  }
  if (conn.slowStreak >= 3 && conn.adaptScale > ADAPT_MIN_SCALE) {
    adaptStepDown(bad ? 0.5 : 0.65, buf, rtt, bad ? 'rtt-high' : 'rtt-warn');
  } else if (conn.fastStreak >= 16 && conn.adaptScale < 1) {
    // 连续约 8 秒都很流畅：小步升一档（试探），避免来回抖动、频繁重启编码器
    conn.adaptScale = Math.min(1, conn.adaptScale * 1.25);
    adaptMemory.scale = conn.adaptScale;
    adaptMemory.at = Date.now();
    conn.fastStreak = 0;
    restartEncoderAdapt(`adaptive bitrate up -> ${currentBitrate()}kbps (scale=${conn.adaptScale.toFixed(2)} buffered=${Math.round(buf / 1024)}KB rtt=${Math.round(rtt)}ms)`);
  }
}

// 远程控制虚拟桌面时：把由远程操作新打开、但落在物理屏上的窗口挪到虚拟屏（保证所有操作都在虚拟屏显示）
const virtualFollow = { timer: null, seen: new Map(), lastInputAt: 0, lastClickAt: 0, lastFg: 0 };
const FOLLOW_SHELL_CLASS_RE = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|Windows\.UI\.Core\.CoreWindow|ApplicationManager_ImmersiveShellWindow|TaskListThumbnailWnd|ForegroundStaging|MultitaskingViewFrame|XamlExplorerHostIslandWindow)$/i;

function stopVirtualFollow() {
  if (virtualFollow.timer) {
    clearInterval(virtualFollow.timer);
    virtualFollow.timer = null;
  }
  virtualFollow.seen.clear();
  virtualFollow.lastInputAt = 0;
  virtualFollow.lastClickAt = 0;
  virtualFollow.lastFg = 0;
}

function startVirtualFollow() {
  stopVirtualFollow();
  try {
    for (const w of win.listWindows()) virtualFollow.seen.set(w.hwnd, { left: w.left, top: w.top });
    virtualFollow.lastFg = win.getForegroundWindow();
  } catch (_) { /* ignore */ }
  virtualFollow.lastInputAt = Date.now();
  virtualFollow.timer = setInterval(() => {
    try {
      if (!conn.ws || conn.mode !== 'desktop' || conn.desktopTarget !== 'virtual') {
        stopVirtualFollow();
        return;
      }
      const now = Date.now();
      const list = win.listWindows();
      const v = displays.virtualMonitor();
      const fg = win.getForegroundWindow();
      const recent = now - virtualFollow.lastInputAt <= 3500;
      const recentClick = now - virtualFollow.lastClickAt <= 2500;
      // 只有光标位于虚拟屏上（远程操作确实发生在虚拟屏）时才跟随窗口，
      // 避免物理屏上本地用户的操作/程序自激活被误当成远程打开的窗口搬到虚拟屏
      const cur = win.cursorPos();
      const vrect = v ? monitorRectOf(v) : null;
      const cursorOnVirtual = !!(vrect && cur
        && cur[0] >= vrect.left && cur[0] < vrect.left + vrect.width
        && cur[1] >= vrect.top && cur[1] < vrect.top + vrect.height);
      for (const w of list) {
        if (!w || !w.hwnd) continue;
        const prev = virtualFollow.seen.get(w.hwnd);
        if (!prev) virtualFollow.seen.set(w.hwnd, { left: w.left, top: w.top });
        else { prev.left = w.left; prev.top = w.top; }
        if (!recent || !cursorOnVirtual) continue;
        let candidate = false;
        if (!prev) candidate = true; // 新窗口
        else if ((prev.left <= -30000 || prev.top <= -30000) && w.left > -30000 && w.top > -30000) candidate = true; // 最小化窗口被恢复
        else if (fg === w.hwnd && fg !== virtualFollow.lastFg && recentClick) candidate = true; // 远程点击后已有窗口被激活置前（如任务栏切换）
        if (!candidate) continue;
        if (!v) continue;
        if (!w.title || w.area < 120 * 80) continue;
        if (FOLLOW_SHELL_CLASS_RE.test(w.class || '')) continue;
        const rect = monitorRectOf(v);
        const cx = w.left + w.width / 2;
        const cy = w.top + w.height / 2;
        const onTarget = cx >= rect.left && cx < rect.left + rect.width && cy >= rect.top && cy < rect.top + rect.height;
        try {
          const ok = onTarget ? false : win.ensureWindowOnMonitor(w.hwnd, rect);
          win.focusWindow(w.hwnd);
          log.info(`moved remote-launched window to virtual display hwnd=${w.hwnd} pid=${w.pid} "${w.title}" onTarget=${onTarget} moved=${ok}`);
        } catch (err) {
          log.warn('move remote window error:', err.message);
        }
      }
      virtualFollow.lastFg = fg;
    } catch (_) { /* ignore */ }
  }, 300);
  if (virtualFollow.timer.unref) virtualFollow.timer.unref();
}

/** 显示器信息（物理屏 / 虚拟屏） */
function displaysInfo() {
  try {
    const list = displays.listMonitors();
    const v = displays.virtualMonitor(list);
    const p = displays.physicalMonitor(list);
    const brief = (m) => (m ? {
      available: true, device: m.device, name: m.name, width: m.width, height: m.height,
      left: m.left, top: m.top, primary: m.primary,
    } : { available: false });
    return { physical: brief(p), virtual: brief(v) };
  } catch (_) {
    return { physical: { available: false }, virtual: { available: false } };
  }
}

/** 取某个桌面目标（physical / virtual）的整屏矩形；找不到时退回主屏尺寸 */
function monitorRectOf(m) {
  if (!m) return null;
  return { left: m.left, top: m.top, width: m.width, height: m.height, device: m.device };
}

// 显示器矩形缓存：输入热路径原先每条鼠标移动都调用 displays.listMonitors()（实测约 0.5ms/次，
// 内含多次 EnumDisplayDevicesW/EnumDisplaySettingsExW），显示器布局变化不频繁，缓存短 TTL 即可。
// config.input.rectCacheMs 控制 TTL（毫秒，0=关闭缓存）；切换显示器/玩家接入时立即失效。
const rectCache = new Map();
function rectCacheTtl() {
  const v = config && config.input ? Number(config.input.rectCacheMs) : 1000;
  return Number.isFinite(v) && v >= 0 ? v : 1000;
}
function invalidateRectCache() { rectCache.clear(); }
function inputFlags() {
  const c = (config && config.input) || {};
  return { coalesce: c.coalesce !== false, datagram: c.datagram !== false };
}

/** 命令指示符对玩家公开的开关信息（不含任何命令/目录细节之外的数据） */
function terminalPublicInfo() {
  const t = (config && config.terminal) || {};
  const enabled = t.enabled !== false;
  return {
    enabled,
    cmd: enabled && t.allowCmd !== false,
    powershell: enabled && t.allowPowerShell !== false,
    activeSessions: terminalHub ? terminalHub.activeCount() : 0,
    maxSessions: Math.max(1, Math.min(8, parseInt(t.maxSessions, 10) || 4)),
  };
}

function wolPublicInfo() {
  const info = wol.publicInfo((config && config.wol) || {});
  // Tailscale 在线设备列表（供玩家端在主机关机时寻找「与主机同一局域网」的设备代为转发开机指令）
  info.peers = tailscaleOnlinePeers();
  return info;
}

/** Tailscale 在线设备（30 秒缓存）：[{ ip, name, dns, os, curAddr }] */
let tsPeersCache = { at: 0, peers: [] };
function tailscaleOnlinePeers() {
  const now = Date.now();
  if (tsPeersCache.at && now - tsPeersCache.at < 30000) return tsPeersCache.peers;
  let peers = [];
  const candidates = ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];
  for (const exe of candidates) {
    try {
      const out = execFileSync(exe, ['status', '--json'], { timeout: 4000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const j = JSON.parse(String(out || '{}'));
      const map = (j && j.Peer && typeof j.Peer === 'object') ? j.Peer : {};
      const list = [];
      for (const k of Object.keys(map)) {
        const p = map[k];
        if (!p || !p.Online) continue;
        const ips = Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs : [];
        const ip = ips.find((x) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(x)));
        if (!ip) continue;
        list.push({
          ip,
          name: p.HostName || '',
          dns: String(p.DNSName || '').replace(/\.$/, ''),
          os: p.OS || '',
          curAddr: p.CurAddr || '',
        });
      }
      peers = list;
      break;
    } catch (_) { /* 未安装 / 未登录 Tailscale */ }
  }
  tsPeersCache = { at: now, peers };
  return peers;
}

// ---------------------------------------------------------------- 桌面窗口管理（玩家端设置页：主屏/虚拟屏窗口列表、移动窗口、结束软件）
// 桌面外壳/输入法/系统 UI 窗口不展示，避免玩家误操作任务栏、桌面等
const WIN_SKIP_CLASS_RE = /^(Progman|WorkerW|Shell_TrayWnd|Shell_SecondaryTrayWnd|Windows\.UI\.Core\.CoreWindow|ApplicationManager_ImmersiveShellWindow|TaskListThumbnailWnd|ForegroundStaging|MultitaskingViewFrame|XamlExplorerHostIslandWindow|Windows\.UI\.Composition\.DesktopWindowXamlSource|NativeHWNDHost|EdgeUiInputTopWndClass|IME|MSCTFIME UI|tooltips_class32)$/i;
// 结束进程时保护的 Windows 关键进程（结束它们会导致桌面/系统异常）
const WIN_PROTECTED_PROCS = new Set([
  'system', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'services.exe', 'lsass.exe', 'winlogon.exe',
  'dwm.exe', 'explorer.exe', 'fontdrvhost.exe', 'svchost.exe', 'sihost.exe', 'ctfmon.exe', 'taskhostw.exe',
  'searchhost.exe', 'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'textinputhost.exe', 'logonui.exe',
]);

function monitorBrief(m) {
  if (!m) return { available: false };
  return {
    available: true, device: m.device, name: m.name, width: m.width, height: m.height,
    left: m.left, top: m.top, primary: !!m.primary,
  };
}

/** 当前桌面上的可见应用窗口（按窗口中心/重叠面积归到主屏或虚拟屏） */
function collectDesktopWindows() {
  const monitors = displays.listMonitors();
  const v = displays.virtualMonitor(monitors);
  const p = displays.physicalMonitor(monitors);
  const procNames = new Map();
  try { for (const pr of win.listProcesses()) procNames.set(pr.pid, pr.name || ''); } catch (_) { /* ignore */ }
  const monitorOf = (w) => {
    const cx = w.left + w.width / 2;
    const cy = w.top + w.height / 2;
    const hit = monitors.find((m) => cx >= m.left && cx < m.left + m.width && cy >= m.top && cy < m.top + m.height);
    if (hit) return hit.virtual ? 'virtual' : 'physical';
    let best = null;
    let bestArea = 0;
    for (const m of monitors) {
      const ix = Math.max(0, Math.min(w.right, m.left + m.width) - Math.max(w.left, m.left));
      const iy = Math.max(0, Math.min(w.bottom, m.top + m.height) - Math.max(w.top, m.top));
      const a = ix * iy;
      if (a > bestArea) { bestArea = a; best = m; }
    }
    return best ? (best.virtual ? 'virtual' : 'physical') : '';
  };
  const out = [];
  for (const w of win.listWindows()) {
    if (!w || !w.hwnd || !w.title) continue;
    if (w.pid === process.pid) continue;
    if (WIN_SKIP_CLASS_RE.test(w.class || '')) continue;
    if (w.left <= -30000 || w.top <= -30000) continue; // 最小化窗口不列出
    if (w.area < 100 * 60) continue;
    const mon = monitorOf(w);
    if (!mon) continue;
    out.push({
      hwnd: w.hwnd, pid: w.pid,
      process: procNames.get(w.pid) || '',
      title: String(w.title).slice(0, 200),
      class: w.class || '',
      monitor: mon,
      left: w.left, top: w.top, width: w.width, height: w.height,
    });
  }
  out.sort((a, b) => (a.process || '').localeCompare(b.process || '', 'zh-CN', { numeric: true })
    || a.title.localeCompare(b.title, 'zh-CN'));
  return { physical: monitorBrief(p), virtual: monitorBrief(v), windows: out };
}

function directoryExists(p) {
  try { return !!p && fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

/** 校验 terminal 配置；返回 { value } 或 { error }，不修改现有配置 */
function validateTerminalSettings(body) {
  const t = config.terminal;
  const next = { enabled: !!t.enabled, allowCmd: !!t.allowCmd, allowPowerShell: !!t.allowPowerShell, cwd: t.cwd, maxSessions: t.maxSessions, idleTimeoutMs: t.idleTimeoutMs };
  if (!body || typeof body !== 'object') return { value: next };
  if ('cwd' in body) {
    const cwd = String(body.cwd || '').trim().slice(0, 400);
    if (cwd && !directoryExists(cwd)) return { error: `起始目录不存在：${cwd}` };
    next.cwd = cwd;
  }
  if ('maxSessions' in body) {
    const n = parseInt(body.maxSessions, 10);
    if (!Number.isFinite(n) || n < 1 || n > 8) return { error: '终端并发会话数必须是 1~8' };
    next.maxSessions = n;
  }
  if ('idleTimeoutMs' in body) {
    const n = parseInt(body.idleTimeoutMs, 10);
    if (!Number.isFinite(n) || n < 60000 || n > 12 * 3600 * 1000) return { error: '终端空闲超时必须在 1 分钟 ~ 12 小时之间' };
    next.idleTimeoutMs = n;
  }
  if ('enabled' in body) next.enabled = !!body.enabled;
  if ('allowCmd' in body) next.allowCmd = !!body.allowCmd;
  if ('allowPowerShell' in body) next.allowPowerShell = !!body.allowPowerShell;
  return { value: next };
}

/** 校验 wol 配置；返回 { value } 或 { error }，不修改现有配置 */
function validateWolSettings(body) {
  const w = config.wol;
  const next = { enabled: w.enabled !== false, mac: w.mac || '', broadcast: w.broadcast || '', port: w.port || 9, relay: w.relay !== false };
  if (!body || typeof body !== 'object') return { value: next };
  if ('mac' in body) {
    const raw = String(body.mac || '').trim();
    if (raw) {
      const norm = wol.normalizeMac(raw);
      if (!norm) return { error: 'MAC 地址格式不正确（例如 AA:BB:CC:DD:EE:FF）' };
      next.mac = norm;
    } else {
      next.mac = '';
    }
  }
  if ('broadcast' in body) {
    const raw = String(body.broadcast || '').trim();
    if (raw && !wol.isValidIpv4(raw)) return { error: '广播地址格式不正确（例如 192.168.1.255）' };
    next.broadcast = raw;
  }
  if ('port' in body) {
    const n = parseInt(body.port, 10);
    if (!Number.isFinite(n) || n < 1 || n > 65535) return { error: '端口必须是 1~65535' };
    next.port = n;
  }
  if ('enabled' in body) next.enabled = !!body.enabled;
  if ('relay' in body) next.relay = !!body.relay;
  return { value: next };
}

function desktopTargetRect(target) {
  const ttl = rectCacheTtl();
  const key = 't:' + (target || 'physical');
  const now = Date.now();
  if (ttl > 0) {
    const hit = rectCache.get(key);
    if (hit && now - hit.at < ttl) return hit.rect;
  }
  let rect = null;
  try {
    const list = displays.listMonitors();
    if (target === 'virtual') {
      const v = displays.virtualMonitor(list);
      if (v) rect = monitorRectOf(v);
    }
    if (!rect) {
      const p = displays.physicalMonitor(list);
      if (p) rect = monitorRectOf(p);
    }
  } catch (_) { /* ignore */ }
  if (!rect) {
    const [sw, sh] = win.screenSize();
    rect = { left: 0, top: 0, width: sw, height: sh };
  }
  if (ttl > 0) rectCache.set(key, { rect, at: now });
  return rect;
}

/** 当前主屏矩形（UAC 弹窗出现在主屏：游戏在虚拟屏运行时主屏即虚拟屏） */
function primaryMonitorRect() {
  const ttl = rectCacheTtl();
  const key = 'p';
  const now = Date.now();
  if (ttl > 0) {
    const hit = rectCache.get(key);
    if (hit && now - hit.at < ttl) return hit.rect;
  }
  let rect = null;
  try {
    const list = displays.listMonitors();
    const prim = list.find((m) => m.primary) || list[0];
    if (prim) rect = monitorRectOf(prim);
  } catch (_) { /* ignore */ }
  if (!rect) {
    const [sw, sh] = win.screenSize();
    rect = { left: 0, top: 0, width: sw, height: sh };
  }
  if (ttl > 0) rectCache.set(key, { rect, at: now });
  return rect;
}

/** 远程控制·虚拟桌面设置（玩家端设置页）：iconsToVirtual=是否把物理桌面图标移到虚拟屏显示 */
function desktopPublicSettings() {
  const d = (config && config.desktop) || {};
  return { iconsToVirtual: !!d.iconsToVirtual };
}

function desktopIconsToVirtual() {
  return !!(config && config.desktop && config.desktop.iconsToVirtual);
}

/**
 * 控制电脑·虚拟桌面（进入时调用）：
 *   - 默认（iconsToVirtual=false）：物理屏保持主屏，物理桌面图标 / 窗口 / 主屏位置都不动（若此前被游戏切成了虚拟屏
 *     为主屏则先还给物理屏）；虚拟屏作为副屏通过 MMTaskbarEnabled=1 显示任务栏（可按任务栏上的文件资源管理器
 *     图标打开窗口，新窗口会被 startVirtualFollow 拉到虚拟屏），Windows 只在主屏画桌面图标，副屏不显示桌面图标。
 *   - 选项开启（iconsToVirtual=true）：把虚拟屏切成主屏，Windows 原生桌面图标（含快捷方式）随主屏显示到虚拟屏，
 *     退出 / 断开时由 restorePhysicalDesktop() 把主屏还给物理屏。
 */
function activateVirtualDesktop() {
  try {
    if (win.desktopIconsHidden()) win.setDesktopIconsVisible(true);
    win.setTaskbarOnAllDisplays(true);
    // 确保虚拟屏分辨率 / 缩放倍率与物理屏一致（MttVDD 重建后可能回到默认值）
    try {
      const mr = displays.ensureVirtualMatchesPhysical();
      if (mr && (mr.resolutionChanged || mr.scaleChanged)) {
        log.info(`virtual monitor matched to physical: ${mr.physical.width}x${mr.physical.height} scale ${mr.physical.scale || '?'}%`);
      }
    } catch (_) { /* ignore */ }
    if (desktopIconsToVirtual()) {
      const r = displays.ensureVirtualPrimary();
      if (r.ok) {
        desktopVirtualPrimary = !!r.changed;
        if (r.changed) log.info(`primary display switched to virtual monitor (${r.monitor && r.monitor.device}) for remote desktop (desktop.iconsToVirtual=true)`);
      } else {
        desktopVirtualPrimary = false;
        log.warn('switch primary to virtual monitor failed:', r.reason || ('code ' + r.code));
      }
    } else {
      const list = displays.listMonitors();
      const v = displays.virtualMonitor(list);
      if (v && v.primary) {
        const r = displays.restorePhysicalPrimary();
        if (r.ok) log.info('primary display restored to physical monitor for remote desktop');
        else log.warn('restore physical primary failed:', r.reason || ('code ' + r.code));
      }
      desktopVirtualPrimary = false;
    }
    invalidateRectCache();
  } catch (err) {
    log.warn('virtual desktop switch error:', err.message);
  }
}

/** 退出控制电脑·虚拟桌面：确保主屏在物理屏 */
function restorePhysicalDesktop() {
  desktopVirtualPrimary = false;
  try {
    const list = displays.listMonitors();
    const v = displays.virtualMonitor(list);
    if (v && v.primary) {
      const r = displays.restorePhysicalPrimary();
      if (r.ok) log.info('primary display restored to physical monitor after remote desktop');
      else log.warn('restore physical primary failed:', r.reason || ('code ' + r.code));
    }
    if (win.desktopIconsHidden()) win.setDesktopIconsVisible(true);
    invalidateRectCache();
  } catch (err) {
    log.warn('restore physical primary error:', err.message);
  }
}
let lastConn = null;
const tsCache = { ip: '', at: 0 };
const httpsCache = { url: '', at: 0 };
// 桌面模式一次性验证发放的短期凭证：ticket -> { ip, expiresAt }
const desktopTickets = new Map();
// 桌面模式验证失败限速：ip -> { fails, until }
const desktopFails = new Map();
const DESKTOP_TICKET_MS = 10 * 60 * 1000;
// UAC 远程协助状态：consent.exe 弹窗出现时切整屏采集并把手机输入映射到整屏
const uacState = { active: false, pid: 0, secureDesktop: null, remote: true };

// ---------------------------------------------------------------- 小工具

function json(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendWsJson(ws, obj) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(obj));
  } catch (_) { /* ignore */ }
}

function broadcast(obj) {
  sendWsJson(conn.ws, obj);
}

let localIfAddrsCache = { at: 0, set: new Set() };
/** 规范化 IP（去掉 ::ffff: 前缀、IPv6 方括号/端口、zone id，转小写） */
function normAddr(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('[')) s = s.slice(1);
  if (s.includes(']:')) s = s.slice(0, s.indexOf(']:'));
  if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(':'));
  if (s.startsWith('::ffff:')) s = s.slice(7);
  return s.split('%')[0].toLowerCase();
}

function isLoopbackAddr(raw) {
  const s = normAddr(raw);
  return s === '::1' || /^127\./.test(s);
}

/** 本机所有网卡地址（含局域网 IP、Tailscale IP）：本机通过自己的 IP 访问也视为本机 */
function localInterfaceAddrs() {
  const now = Date.now();
  if (localIfAddrsCache.at && now - localIfAddrsCache.at < 30000) return localIfAddrsCache.set;
  const set = new Set();
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      for (const a of ifs[name] || []) {
        if (!a || !a.address) continue;
        set.add(normAddr(a.address));
      }
    }
  } catch (_) { /* ignore */ }
  localIfAddrsCache = { at: now, set };
  return set;
}

/** 私有局域网 IPv4（192.168/16、10/8、172.16/12），排除 Tailscale 100.64/10 与链路本地 */
function isPrivateLanIPv4(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(String(ip || ''));
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 192 && b === 168) return true;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

// 虚拟网卡/隧道通常指向 Hyper-V/WSL/虚拟机，手机无法通过它们访问主机
const LAN_VIRTUAL_IF_RE = /tailscale|vethernet|hyper-v|wsl|vmware|virtualbox|vbox|docker|loopback|bluetooth|zerotier|radmin|hamachi|npcap|isatap|teredo|^tun|^tap/i;

/** 内网直连入口：本机所有私有 IPv4 对应的 HTTPS 直连地址（手机与主机在同一 Wi-Fi 时使用，不经过 Tailscale） */
function lanDirectUrls() {
  const port = Number(directHttpsPort || config.httpsPort || 9443);
  if (!directHttpsPort) return [];
  const list = [];
  try {
    const ifs = os.networkInterfaces();
    for (const name of Object.keys(ifs)) {
      if (LAN_VIRTUAL_IF_RE.test(name)) continue;
      for (const a of ifs[name] || []) {
        if (!a || a.internal) continue;
        if (a.family !== 'IPv4' && a.family !== 4) continue;
        const ip = String(a.address || '').split('%')[0];
        if (!isPrivateLanIPv4(ip)) continue;
        const url = `https://${ip}:${port}/`;
        if (!list.includes(url)) list.push(url);
      }
    }
  } catch (_) { /* ignore */ }
  return list;
}

function isLocal(req) {
  const peer = normAddr(req.socket && req.socket.remoteAddress);
  let client = peer;
  // 本机反代（如 tailscale serve 转发到 127.0.0.1）会带 X-Forwarded-For：以真实客户端 IP 判断，
  // 避免远程请求经过本机反代后被误判为本机而跳过访问口令/管理台限制
  const xffRaw = req.headers && typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
  const xff = xffRaw ? normAddr(xffRaw.split(',')[0]) : '';
  if (xff && isLoopbackAddr(peer)) client = xff;
  if (!client) return false;
  return isLoopbackAddr(client) || localInterfaceAddrs().has(client);
}

function playerAllowed(req, url) {
  if (isLocal(req)) return true;
  const key = String(config.accessKey || '').trim();
  if (!key) return true;
  const supplied = req.headers['x-access-key'] || url.searchParams.get('key') || '';
  return supplied === key;
}

function desktopAuthEnabled() {
  return !!(config && config.desktopAuth && config.desktopAuth.enabled);
}

/** 桌面模式凭证校验：短期有效 + 绑定来源 IP，防止凭证被转发给别的设备 */
function validDesktopTicket(req, url) {
  if (!desktopAuthEnabled()) return true;
  const ticket = String(url.searchParams.get('ticket') || '');
  if (!ticket) return false;
  const rec = desktopTickets.get(ticket);
  if (!rec) return false;
  if (rec.expiresAt < Date.now()) {
    desktopTickets.delete(ticket);
    return false;
  }
  const ip = remoteIp(req);
  if (rec.ip === ip) return true;
  // 经 Tailscale Serve（HTTPS 443 反代到 127.0.0.1）访问时，凭证绑定的来源 IP 是 127.0.0.1；
  // 而 WebTransport（QUIC/UDP）直连拿到的是设备的 Tailscale IP（100.64.0.0/10），允许这种匹配
  if (rec.ip === '127.0.0.1' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  return false;
}

function readJsonBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(obj && typeof obj === 'object' ? obj : {});
      } catch (_) {
        reject(new Error('请求格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function serveFile(req, res, filePath) {
  fs.stat(filePath, (serr, st) => {
    if (serr || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const isAsset = filePath.includes(`${path.sep}assets${path.sep}`);
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      // 图片等静态资源可缓存（手机端 4G 每次打开不必重新下载）；脚本/样式用 no-cache + ETag 走 304 协商
      'Cache-Control': isAsset ? 'public, max-age=604800' : 'no-cache',
      'ETag': etag,
      'Last-Modified': st.mtime.toUTCString(),
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    const compressible = /\.(js|css|html|json|svg|webmanifest|txt)$/i.test(ext);
    const gzip = compressible && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      let body = data;
      if (gzip) {
        body = zlib.gzipSync(data, { level: 6 });
        headers['Content-Encoding'] = 'gzip';
        headers['Vary'] = 'Accept-Encoding';
      }
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(body);
    });
  });
}

function openBrowser(url) {
  try {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], { windowsHide: true, detached: true, stdio: 'ignore' });
    child.unref();
  } catch (err) {
    log.warn('无法自动打开浏览器:', err.message);
  }
}

// ---------------------------------------------------------------- 地址

function tailscaleIp() {
  const now = Date.now();
  if (tsCache.at && now - tsCache.at < 30000) return tsCache.ip;
  let ip = '';
  const candidates = ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];
  for (const exe of candidates) {
    try {
      const out = execFileSync(exe, ['ip', '-4'], { timeout: 3000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const hit = String(out || '').split(/\s+/).find((t) => /^100\.\d+\.\d+\.\d+$/.test(t));
      if (hit) {
        ip = hit;
        break;
      }
    } catch (_) { /* 未安装 / 未登录 Tailscale */ }
  }
  tsCache.ip = ip;
  tsCache.at = now;
  return ip;
}

/** 若 Tailscale Serve 已把 443 HTTPS 反代到本服务，返回可给手机浏览器使用的 HTTPS 地址 */
function tailscaleHttpsUrl() {
  const now = Date.now();
  if (httpsCache.at && now - httpsCache.at < 30000) return httpsCache.url;
  let url = '';
  const candidates = ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];
  const target = `127.0.0.1:${config.port}`;
  for (const exe of candidates) {
    try {
      const out = execFileSync(exe, ['serve', 'status', '--json'], { timeout: 3000, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const cfg = JSON.parse(String(out || '{}'));
      const web = cfg && cfg.Web && typeof cfg.Web === 'object' ? cfg.Web : {};
      for (const hostKey of Object.keys(web)) {
        const handlers = web[hostKey] && web[hostKey].Handlers ? web[hostKey].Handlers : {};
        const root = handlers['/'];
        const proxy = root && typeof root.Proxy === 'string' ? root.Proxy : '';
        if (!proxy || !proxy.includes(target)) continue;
        const m = /^([^:]+)(?::(\d+))?$/.exec(hostKey);
        if (!m) continue;
        const port = m[2] ? Number(m[2]) : 443;
        url = port === 443 ? `https://${m[1]}/` : `https://${m[1]}:${port}/`;
        break;
      }
      if (url) break;
    } catch (_) { /* 未安装 / 未配置 serve */ }
  }
  httpsCache.url = url;
  httpsCache.at = now;
  return url;
}

function remoteIp(req) {
  const raw = String((req.socket && req.socket.remoteAddress) || '');
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

/** 客户端是否来自 Tailscale CGNAT 地址段 100.64.0.0/10 */
function isTailscaleClient(req) {
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(remoteIp(req));
}

function lanIp() {
  const list = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a && a.family === 'IPv4' && !a.internal) list.push(a.address);
    }
  }
  return list.find((a) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a)) || list[0] || '';
}

function addresses() {
  const ts = tailscaleIp();
  const lan = lanIp();
  return { tailscale: ts, lan, primary: ts || lan || '127.0.0.1' };
}

function playerUrl() {
  // 优先 HTTPS（Tailscale Serve 反代 / WebTransport 证书域名）：浏览器安全上下文才支持 WebCodecs + WebTransport
  const httpsUrl = tailscaleHttpsUrl();
  if (httpsUrl) return httpsUrl;
  if (wtInfo.enabled && wtInfo.host) return `https://${wtInfo.host}/`;
  return `http://${addresses().primary}:${config.port}/`;
}

// ---------------------------------------------------------------- 运行状态汇总

// 主机正在运行的游戏检测：服务端自己启动的游戏由 runtime.active 精确跟踪；
// 用户也可能在主机上手动启动游戏（或服务端重启前游戏已经在运行），因此每 4 秒扫描一次主机进程，
// 按 exe 名 / 白名单关键词识别，让玩家端首页同样显示「运行中」，玩家连接时可直接接管该进程。
const RUNNING_SCAN_MS = 4000;
const GENERIC_EXE_BASES = new Set(['launcher', 'launch', 'start', 'starter', 'game', 'client', 'update', 'updater', 'play', 'main']);
const externalRunning = { at: 0, list: [], sig: '' };

function scanExternalRunning(force) {
  const now = Date.now();
  if (!force && externalRunning.at && now - externalRunning.at < RUNNING_SCAN_MS) return externalRunning.list;
  externalRunning.at = now;
  const list = [];
  let byName = new Map();
  try {
    for (const p of win.listProcesses()) {
      const n = String((p && p.name) || '').toLowerCase().replace(/\.exe$/i, '');
      if (n && !byName.has(n)) byName.set(n, p.pid);
    }
  } catch (_) { byName = new Map(); }
  const claimed = new Set();
  const all = (games && games.games) || [];
  // 1) 精确 exe 名匹配（绝区零 ZenlessZoneZero.exe、原神 YuanShen.exe、星穹铁道 StarRail.exe 等）
  for (const g of all) {
    if (!g.enabled) continue;
    const exe = String(g.exe || '');
    const base = path.basename(exe).replace(/\.(exe|bat|cmd|url|lnk)$/i, '').toLowerCase();
    if (!base || GENERIC_EXE_BASES.has(base) || /\.(bat|cmd|url|lnk)$/i.test(exe)) continue;
    const pid = byName.get(base);
    if (pid && !claimed.has(pid)) {
      claimed.add(pid);
      list.push({ id: g.id, name: g.name, pid });
    }
  }
  // 2) 启动器 / 脚本类游戏：用白名单关键词里的英文进程名匹配（如 SilverPalace、GenshinImpact）
  for (const g of all) {
    if (!g.enabled || list.some((x) => x.id === g.id)) continue;
    const exe = String(g.exe || '');
    const base = path.basename(exe).replace(/\.(exe|bat|cmd|url|lnk)$/i, '').toLowerCase();
    const generic = !base || GENERIC_EXE_BASES.has(base) || /\.(bat|cmd|url|lnk)$/i.test(exe);
    if (!generic) continue;
    let tokens = [];
    try { tokens = util.windowTokens(g).filter((t) => /^[a-z0-9\u4e00-\u9fff]{4,}$/.test(t)); } catch (_) { tokens = []; }
    for (const name of byName.keys()) {
      const pid = byName.get(name);
      if (claimed.has(pid)) continue;
      if (tokens.some((t) => name === t || name.startsWith(t) || (t.length >= 6 && name.includes(t)))) {
        claimed.add(pid);
        list.push({ id: g.id, name: g.name, pid });
        break;
      }
    }
  }
  // 服务端自己跟踪到的游戏以 runtime 为准（这里仍保留外部进程信息，供 adopt 使用）
  externalRunning.list = list;
  return list;
}

function isGameRunning(g) {
  if (runtime && runtime.active && runtime.active.game.id === g.id) return true;
  return scanExternalRunning(false).some((x) => x.id === g.id);
}

function externalRunningEntry() {
  const list = scanExternalRunning(false);
  if (!list.length) return null;
  const activeId = runtime && runtime.active ? runtime.active.game.id : '';
  return list.find((x) => x.id !== activeId) || null;
}

function activePublic() {
  const e = runtime && runtime.active;
  if (e) return { id: e.game.id, name: e.game.name, startedAt: Math.floor(e.startedAt / 1000) };
  const ext = externalRunningEntry();
  if (ext) return { id: ext.id, name: ext.name, external: true };
  return null;
}

/** 返回给玩家 / 控制台的安全串流配置（附带与编码器一致的 H.264 codec 字符串） */
function publicStreamInfo() {
  const s = config.stream;
  const profile = h264ProfileFor(s.width, s.height, s.fps, s.bitrate);
  return {
    width: s.width,
    height: s.height,
    fps: s.fps,
    bitrate: s.bitrate,
    cursor: s.cursor === true,
    level: profile.level,
    codec: profile.codec,
  };
}

/** 将请求里的串流参数合并到 config.stream，返回是否有变化 */
function applyStreamSettings(bs) {
  if (!bs || typeof bs !== 'object') return false;
  const s = config.stream;
  let changed = false;
  const clampInt = (name, lo, hi) => {
    const raw = bs[name] !== undefined ? bs[name] : s[name];
    const v = parseInt(raw, 10);
    if (!Number.isFinite(v)) return s[name];
    return Math.max(lo, Math.min(hi, v));
  };
  const newW = clampInt('width', 640, 1920) & ~1;
  const newH = clampInt('height', 360, 1080) & ~1;
  const newFps = clampInt('fps', 15, 60);
  const newBr = clampInt('bitrate', 500, 20000);
  if (newW !== s.width || newH !== s.height || newFps !== s.fps || newBr !== s.bitrate) changed = true;
  s.width = newW;
  s.height = newH;
  s.fps = newFps;
  s.bitrate = newBr;
  if ('cursor' in bs) {
    const cur = bs.cursor === true;
    if (cur !== s.cursor) changed = true;
    s.cursor = cur;
  }
  return changed;
}

/**
 * 保存串流配置；若画质/帧率/码率有变化且当前有玩家在连，广播 config 让玩家自动重连。
 * 重连时 onPlayerSocket 会重启编码器，用新参数重新出流（并发送新的 codec / level）。
 */
function applyStreamUpdate(bs, source) {
  const changed = applyStreamSettings(bs);
  util.saveJson(util.CONFIG_PATH, config);
  const s = config.stream;
  log.info(`stream config saved by ${source}: ${s.width}x${s.height}@${s.fps} ${s.bitrate}kbps cursor=${s.cursor} changed=${changed}`);
  if (changed && conn.ws && conn.ws.readyState === 1) {
    // 玩家主动改了画质：不要从满码率起步（DERP/4G 链路会被首帧突发打满造成数秒延迟）。
    // 保留近期学到的码率，但起步不超过 35%；链路稳定后自适应会逐步升回。
    const learned = Date.now() - adaptMemory.at < 10 * 60 * 1000 ? adaptMemory.scale : 1;
    adaptMemory.scale = Math.min(0.35, learned || 1);
    adaptMemory.at = Date.now();
    conn.adaptScale = adaptMemory.scale;
    conn.slowStreak = 0;
    conn.fastStreak = 0;
    broadcast({ type: 'config', stream: publicStreamInfo() });
  }
  return changed;
}

function adminState() {
  const addrs = addresses();
  return {
    version: VERSION,
    node: process.version,
    admin: win.isAdmin(),
    config,
    games: games.games.map((g) => ({
      ...g,
      exists: util.gameExists(g),
      running: isGameRunning(g),
    })),
    runtime: runtime.state(),
    encoder: encoder.stats(),
    connection: {
      connected: !!(conn.ws && conn.ws.readyState === 1),
      since: conn.since || null,
      clientIp: conn.ip || '',
      mode: conn.mode || '',
      desktopTarget: conn.desktopTarget || '',
      frames: conn.frames,
      dropped: conn.dropped,
      everConnected: conn.everConnected,
      adaptScale: Math.round((conn.adaptScale || 1) * 100) / 100,
      bitrateNow: currentBitrate(),
      pingRtt: conn.pingRtt,
      transport: conn.transport || '',
      datagramInputs: conn.datagramInputs || 0,
      inputMsgs: conn.inputMsgs || 0,
      inputMs: conn.inputMs == null ? null : Math.round(conn.inputMs * 1000) / 1000,
      inputMaxMs: conn.inputMaxMs == null ? null : Math.round(conn.inputMaxMs * 100) / 100,
      keyframeReqs: conn.keyframeReqs || 0,
      last: lastConn,
    },
    addresses: addrs,
    playerUrl: playerUrl(),
    adminUrl: `http://127.0.0.1:${config.port}/admin`,
    port: config.port,
    wt: { enabled: !!wtInfo.enabled, port: wtInfo.port || 0, host: wtInfo.host || '' },
    uploadDir: uploadDir(),
    displays: displaysInfo(),
    uac: { active: uacState.active, secureDesktop: uacState.secureDesktop, remote: uacState.remote },
    vhid: vhid.status(),
    audio: audio.status(),
    audioRoute: gameAudioRouter.status(),
    terminal: terminalPublicInfo(),
    wol: Object.assign({}, wol.publicInfo((config && config.wol) || {}), {
      interfaces: wol.listCandidates().map((x) => ({
        name: x.name, ip: x.ip, mac: x.mac, broadcast: x.broadcast, virtual: x.virtual,
      })),
    }),
    startedAt: Math.floor(startedAt / 1000),
    uptime: Math.floor((Date.now() - startedAt) / 1000),
    dataDir: util.DATA_DIR,
  };
}

// ---------------------------------------------------------------- 文件传输（浏览电脑目录 / 下载 / 上传）

/** 手机上传文件的保存目录：config.uploadDir 可覆盖，默认 用户目录\Downloads\CloudPlayUploads */
function uploadDir() {
  const configured = config && typeof config.uploadDir === 'string' ? config.uploadDir.trim() : '';
  return path.resolve(configured || DEFAULT_UPLOAD_DIR);
}

/** 只保留文件名本体，过滤路径分隔符与 Windows 非法字符，防止目录穿越 */
function sanitizeFileName(input) {
  let name = String(input || '').replace(/\\/g, '/');
  name = name.slice(name.lastIndexOf('/') + 1);
  name = name.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/[. ]+$/g, '').trim();
  if (!name || name === '.' || name === '..') name = 'upload.bin';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) name = '_' + name;
  if (name.length > 180) {
    const ext = path.extname(name).slice(0, 20);
    name = name.slice(0, 180 - ext.length) + ext;
  }
  return name;
}

/** 同名文件不覆盖，自动追加 (1)(2)… */
function uniqueTargetPath(dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let target = path.join(dir, name);
  for (let i = 1; i < 10000 && fs.existsSync(target); i++) {
    target = path.join(dir, `${stem} (${i})${ext}`);
  }
  return target;
}

// ---------------------------------------------------------------- 接口处理

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const method = req.method || 'GET';

  // ---------- 页面 ----------
  if (method === 'GET' || method === 'HEAD') {
    if (p === '/' || p === '/index.html') return serveFile(req, res, path.join(util.WEB_DIR, 'index.html'));
    if (p === '/admin' || p === '/admin/' || p === '/admin.html') {
      if (!isLocal(req)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('服务端控制台仅允许在主机本机访问（127.0.0.1）');
        return;
      }
      return serveFile(req, res, path.join(util.WEB_DIR, 'admin.html'));
    }
    if (p === '/favicon.ico') {
      const png = path.join(util.WEB_DIR, 'static', 'icon-192.png');
      const icon = fs.existsSync(png) ? png : path.join(util.WEB_DIR, 'static', 'icon.svg');
      if (fs.existsSync(icon)) return serveFile(req, res, icon);
      res.writeHead(204);
      res.end();
      return;
    }
    if (p.startsWith('/static/') || p.startsWith('/assets/')) {
      const root = p.startsWith('/static/') ? path.join(util.WEB_DIR, 'static') : path.join(util.WEB_DIR, 'assets');
      const rel = decodeURIComponent(p.slice(p.indexOf('/', 1) + 1));
      const target = path.resolve(root, rel);
      if (!target.startsWith(path.resolve(root) + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      return serveFile(req, res, target);
    }
  }

  // ---------- 玩家 API ----------
  if (p === '/api/ping' && method === 'GET') {
    const localReq = isLocal(req);
    return json(res, 200, {
      ok: true,
      name: '远程游戏',
      version: VERSION,
      // 本机访问（主机自己打开玩家端/客户端）不需要访问口令，直接进入
      authRequired: !localReq && !!String(config.accessKey || '').trim(),
      desktopAuth: desktopAuthEnabled(),
      // password 为空时玩家端只显示令牌框
      desktopAuthPassword: !!(config.desktopAuth && config.desktopAuth.password),
      local: localReq,
      httpsUrl: tailscaleHttpsUrl(),
      // 内网直连地址（同一局域网时可不经过 Tailscale 直接连接）
      lanUrls: lanDirectUrls(),
      wt: wtInfo.enabled ? { host: wtInfo.host, port: wtInfo.port, datagrams: inputFlags().datagram } : null,
      directHttpsPort,
      input: inputFlags(),
      audio: audio.isEnabled(),
      terminal: terminalPublicInfo(),
      wol: { enabled: wol.publicInfo((config && config.wol) || {}).enabled, available: !!wol.publicInfo((config && config.wol) || {}).mac },
      viaTailnet: isTailscaleClient(req),
      uploadDir: uploadDir(),
      displays: displaysInfo(),
    });
  }
  if (p === '/api/games' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    const list = games.games
      .filter((g) => g.enabled)
      .map((g) => ({
        id: g.id,
        name: g.name,
        desc: g.desc || '',
        cover: g.cover || '',
        running: isGameRunning(g),
      }));
    return json(res, 200, { games: list, active: activePublic() });
  }
  if (p === '/api/session' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    return json(res, 200, { active: activePublic() });
  }
  if (p === '/api/stream' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    return json(res, 200, { ok: true, stream: publicStreamInfo(), active: activePublic() });
  }
  if (p === '/api/stream' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    const patch = body.stream && typeof body.stream === 'object' ? body.stream : body;
    const changed = applyStreamUpdate(patch, 'player');
    return json(res, 200, { ok: true, changed, stream: publicStreamInfo() });
  }
  if (p === '/api/audio' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    return json(res, 200, { ok: true, audio: audioPublicSettings() });
  }
  if (p === '/api/audio' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    const patch = body && body.audio && typeof body.audio === 'object' ? body.audio : (body || {});
    const next = Object.assign({}, config.audio || {});
    let changed = false;
    for (const k of ['forwardGame', 'forwardDesktop']) {
      if (!(k in patch)) continue;
      const v = !(patch[k] === false || patch[k] === 0 || patch[k] === '0' || patch[k] === 'false');
      if (v !== (next[k] !== false)) {
        changed = true;
      }
      next[k] = v;
    }
    if (changed) {
      config.audio = next;
      util.saveJson(util.CONFIG_PATH, config);
      audio.configure(config.audio);
      log.info(`audio settings saved by player (${remoteIp(req)}): forwardGame=${next.forwardGame !== false} forwardDesktop=${next.forwardDesktop !== false}`);
    }
    // 即时应用：关闭开关会清理路由/停止采集，打开开关会按当前连接模式启动采集
    try { audioTick('settings saved'); } catch (_) { /* ignore */ }
    return json(res, 200, { ok: true, changed, audio: audioPublicSettings() });
  }
  // 远程控制·虚拟桌面设置（玩家端设置页：远程控制虚拟桌面时是否把物理桌面图标移到虚拟屏显示）
  if (p === '/api/desktop' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    return json(res, 200, { ok: true, desktop: desktopPublicSettings() });
  }
  if (p === '/api/desktop' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    const patch = body && body.desktop && typeof body.desktop === 'object' ? body.desktop : (body || {});
    const next = Object.assign({ iconsToVirtual: false }, config.desktop || {});
    let changed = false;
    if ('iconsToVirtual' in patch) {
      const v = !(patch.iconsToVirtual === false || patch.iconsToVirtual === 0 || patch.iconsToVirtual === '0' || patch.iconsToVirtual === 'false');
      if (v !== !!next.iconsToVirtual) changed = true;
      next.iconsToVirtual = v;
    }
    if (changed) {
      config.desktop = next;
      util.saveJson(util.CONFIG_PATH, config);
      log.info(`desktop settings saved by player (${remoteIp(req)}): iconsToVirtual=${!!next.iconsToVirtual}`);
      // 若当前正连着「远程控制·虚拟桌面」，立即按新设置切换 / 还原主屏
      if (conn.ws && conn.ws.readyState === 1 && conn.mode === 'desktop' && conn.desktopTarget === 'virtual') {
        try { activateVirtualDesktop(); } catch (_) { /* ignore */ }
      }
    }
    return json(res, 200, { ok: true, changed, desktop: desktopPublicSettings() });
  }

  // ---------- 远程开机（Wake-on-LAN） ----------
  if (p === '/api/wol' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    return json(res, 200, { ok: true, wol: wolPublicInfo() });
  }
  if (p === '/api/wol/config' && method === 'POST') {
    // 保存 WOL 配置需要访问口令（与终端等价的控制权；本机访问自动放行）
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    const check = validateWolSettings(body);
    if (check.error) return json(res, 400, { error: check.error });
    config.wol = check.value;
    util.saveJson(util.CONFIG_PATH, config);
    log.info(`wol config saved by player (${remoteIp(req)}): mac=${config.wol.mac || '(auto)'} broadcast=${config.wol.broadcast || '(auto)'} port=${config.wol.port}`);
    return json(res, 200, { ok: true, wol: wolPublicInfo() });
  }
  if (p === '/api/wol' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    // 允许请求体临时覆盖已保存的 MAC/广播/端口（不写回配置），方便玩家在设置页填完直接唤醒
    let body = {};
    try { body = await readJsonBody(req); } catch (_) { body = {}; }
    const base = Object.assign({}, config.wol || {});
    if (body && typeof body === 'object') {
      if ('mac' in body) {
        const raw = String(body.mac || '').trim();
        if (raw) {
          const norm = wol.normalizeMac(raw);
          if (!norm) return json(res, 400, { error: 'MAC 地址格式不正确（例如 AA:BB:CC:DD:EE:FF）' });
          base.mac = norm;
        }
      }
      if ('broadcast' in body) {
        const raw = String(body.broadcast || '').trim();
        if (raw && !wol.isValidIpv4(raw)) return json(res, 400, { error: '广播地址格式不正确（例如 192.168.1.255）' });
        base.broadcast = raw;
      }
      if ('port' in body) {
        const n = parseInt(body.port, 10);
        if (!Number.isFinite(n) || n < 1 || n > 65535) return json(res, 400, { error: '端口必须是 1~65535' });
        base.port = n;
      }
    }
    const eff = wol.effectiveConfig(base);
    if (!eff.enabled) return json(res, 403, { error: '主机已关闭远程开机', code: 'disabled' });
    if (!eff.mac) return json(res, 400, { error: '未配置目标网卡 MAC 地址，请先在主机管理台填写' });
    try {
      const r = await wol.sendMagicPacket({ mac: eff.mac, broadcast: eff.broadcast, port: eff.port, repeats: 3 });
      log.info(`wol magic packet sent for player (${remoteIp(req)}): mac=${r.mac} targets=${r.targets.join(',')} port=${r.port} packets=${r.packets}`);
      return json(res, 200, { ok: true, mac: r.mac, targets: r.targets, port: r.port, packets: r.packets });
    } catch (err) {
      log.warn(`wol send failed: ${err.message || err}`);
      return json(res, 500, { error: err.message || '发送失败' });
    }
  }

  // ---------- 远程开机：局域网中继 ----------
  // 主机离线时，Tailscale 上不在同一局域网的其他设备可请求「与主机同一局域网」的在线设备代为发送 Magic Packet。
  // 这两个接口不校验访问口令（发起者并不知道中继设备的访问口令），但只能用于发送 Wake-on-LAN 广播包，不会泄露数据。
  if (p === '/api/wol/relay-info' && method === 'GET') {
    const info = wol.publicInfo((config && config.wol) || {});
    return json(res, 200, {
      ok: true,
      relay: info.relay !== false,
      name: os.hostname(),
      lanIps: info.lanIps || [],
      broadcast: info.broadcast || '',
    });
  }
  if (p === '/api/wol/relay' && method === 'POST') {
    if (wol.publicInfo((config && config.wol) || {}).relay === false) return json(res, 403, { error: '该设备未开启远程开机中继' });
    let body;
    try { body = await readJsonBody(req); } catch (err) { return json(res, 400, { error: err.message }); }
    const mac = wol.normalizeMac(body && body.mac);
    if (!mac) return json(res, 400, { error: 'MAC 地址格式不正确' });
    const port = wol.clampPort(body && body.port);
    try {
      const eff = wol.effectiveConfig((config && config.wol) || {});
      const r = await wol.sendMagicPacket({ mac, broadcast: eff.broadcast || '', port, repeats: 3 });
      log.info(`wol relay: magic packet forwarded by ${os.hostname()} for ${remoteIp(req)}: mac=${mac} targets=${r.targets.join(',')} port=${r.port} packets=${r.packets}`);
      return json(res, 200, { ok: true, relay: os.hostname(), mac, targets: r.targets, port: r.port, packets: r.packets });
    } catch (err) {
      log.warn(`wol relay failed: ${err.message || err}`);
      return json(res, 500, { error: err.message || '转发失败' });
    }
  }

  // ---------- 桌面窗口管理（玩家端设置页：查看主屏/虚拟屏窗口、移动窗口、结束软件） ----------
  if (p === '/api/windows' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    try {
      return json(res, 200, Object.assign({ ok: true }, collectDesktopWindows()));
    } catch (err) {
      log.warn('list windows failed:', err.message || err);
      return json(res, 500, { error: '读取窗口列表失败' });
    }
  }
  if (p === '/api/windows/move' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try { body = await readJsonBody(req); } catch (err) { return json(res, 400, { error: err.message }); }
    const hwnd = Number(body && body.hwnd) || 0;
    const target = body && body.target === 'virtual' ? 'virtual' : (body && body.target === 'physical' ? 'physical' : '');
    if (!hwnd || !target) return json(res, 400, { error: '参数不正确' });
    const info = collectDesktopWindows();
    const item = info.windows.find((x) => x.hwnd === hwnd);
    if (!item) return json(res, 404, { error: '窗口不存在或已关闭' });
    if (item.monitor === target) return json(res, 200, { ok: true, moved: false, already: true });
    const list = displays.listMonitors();
    const mon = target === 'virtual' ? displays.virtualMonitor(list) : displays.physicalMonitor(list);
    if (!mon) return json(res, 400, { error: target === 'virtual' ? '主机未检测到虚拟显示器' : '主机未检测到主显示器' });
    let moved = false;
    try {
      moved = !!win.ensureWindowOnMonitor(hwnd, monitorRectOf(mon));
      win.focusWindow(hwnd);
    } catch (err) {
      return json(res, 500, { error: '移动窗口失败：' + (err.message || err) });
    }
    log.info(`window moved by player (${remoteIp(req)}): "${item.title}" pid=${item.pid} -> ${target} moved=${moved}`);
    return json(res, 200, { ok: true, moved, target });
  }
  if (p === '/api/windows/kill' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try { body = await readJsonBody(req); } catch (err) { return json(res, 400, { error: err.message }); }
    const hwnd = Number(body && body.hwnd) || 0;
    const pidReq = Number(body && body.pid) || 0;
    const info = collectDesktopWindows();
    const item = info.windows.find((x) => (hwnd ? x.hwnd === hwnd : (pidReq ? x.pid === pidReq : false)));
    if (!item) return json(res, 404, { error: '窗口不存在或已关闭' });
    const pid = item.pid;
    if (!pid || pid <= 4 || pid === process.pid) return json(res, 403, { error: '该进程受保护，不能结束' });
    const procName = String(item.process || '').toLowerCase();
    if (WIN_PROTECTED_PROCS.has(procName)) return json(res, 403, { error: `「${item.process}」是系统关键进程，不能结束` });
    const errText = await new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 8000 }, (err, _so, se) => {
        resolve(err ? (String(se || '').trim() || err.message || '未知错误') : '');
      });
    });
    if (errText) {
      // 进程可能刚好已自行退出：窗口已不存在时按成功处理
      if (win.isWindow(item.hwnd)) {
        log.warn(`terminate process failed by player (${remoteIp(req)}): "${item.title}" pid=${pid} err=${errText}`);
        return json(res, 500, { error: '结束进程失败：' + errText });
      }
    }
    log.info(`process terminated by player (${remoteIp(req)}): "${item.title}" pid=${pid} proc=${item.process}`);
    return json(res, 200, { ok: true, pid, process: item.process });
  }

  // ---------- 文件传输：浏览电脑目录 / 下载电脑文件 / 上传手机文件 ----------
  if (p === '/api/fs/list' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    const raw = String(url.searchParams.get('path') || '').trim();
    if (!raw) {
      // 根级：列出本机所有盘符
      const drives = win.getLogicalDrives().map((d) => ({ name: d + ':', path: d + ':\\', type: 'drive' }));
      return json(res, 200, { path: '', parent: null, entries: drives });
    }
    const dir = path.resolve(raw);
    let st;
    try {
      st = await fsp.stat(dir);
    } catch (_) {
      return json(res, 404, { error: '目录不存在或无法访问' });
    }
    if (!st.isDirectory()) return json(res, 400, { error: '不是文件夹' });
    let items;
    try {
      items = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      const reason = (err.code === 'EPERM' || err.code === 'EACCES') ? '没有访问权限' : (err.message || '读取失败');
      return json(res, 403, { error: '无法读取目录：' + reason });
    }
    const entries = [];
    for (const it of items) {
      const full = path.join(dir, it.name);
      let type = it.isDirectory() ? 'dir' : (it.isFile() ? 'file' : '');
      let size = 0;
      let mtime = 0;
      try {
        const s = await fsp.stat(full);
        if (!type) type = s.isDirectory() ? 'dir' : (s.isFile() ? 'file' : '');
        if (type === 'file') size = s.size;
        mtime = Math.floor(s.mtimeMs / 1000);
      } catch (_) {
        continue; // 无权限 / 已失效的条目直接跳过
      }
      if (!type) continue;
      entries.push({ name: it.name, path: full, type, size, mtime });
    }
    entries.sort((a, b) => (a.type === b.type
      ? a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      : (a.type === 'dir' ? -1 : 1)));
    const parent = path.dirname(dir);
    return json(res, 200, { path: dir, parent: parent === dir ? '' : parent, entries });
  }

  if (p === '/api/fs/download' && method === 'GET') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    const raw = String(url.searchParams.get('path') || '').trim();
    if (!raw) return json(res, 400, { error: '缺少文件路径' });
    const file = path.resolve(raw);
    let st;
    try {
      st = await fsp.stat(file);
    } catch (_) {
      return json(res, 404, { error: '文件不存在' });
    }
    if (!st.isFile()) return json(res, 400, { error: '只能下载文件' });
    const name = path.basename(file);
    const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download.bin';
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': st.size,
      'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'no-store',
    });
    const stream = fs.createReadStream(file);
    stream.on('error', () => { try { res.destroy(); } catch (_) { /* ignore */ } });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    log.info(`file download to ${remoteIp(req)}: ${file} (${st.size} bytes)`);
    return;
  }

  if (p === '/api/fs/upload' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    const dir = uploadDir();
    try {
      await fsp.mkdir(dir, { recursive: true });
    } catch (err) {
      return json(res, 500, { error: '无法创建上传目录：' + err.message });
    }
    const rawName = url.searchParams.get('name') || req.headers['x-file-name'] || '';
    const safe = sanitizeFileName(rawName);
    const target = uniqueTargetPath(dir, safe);
    const tmp = target + '.part';
    let settled = false;
    let size = 0;
    const out = fs.createWriteStream(tmp);
    const fail = (status, message) => {
      if (settled) return;
      settled = true;
      try { out.destroy(); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
      log.warn(`upload failed from ${remoteIp(req)}: ${message}`);
      if (!res.headersSent) json(res, status, { error: message });
      else { try { res.destroy(); } catch (_) { /* ignore */ } }
    };
    req.on('data', (c) => { size += c.length; });
    req.on('close', () => { if (!req.complete) fail(400, '上传被中断'); });
    req.on('error', (err) => fail(400, '上传出错：' + err.message));
    out.on('error', (err) => fail(500, '写入文件失败：' + err.message));
    out.on('finish', () => {
      if (settled) return;
      try {
        fs.renameSync(tmp, target);
      } catch (err) {
        settled = true;
        try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
        log.warn('upload rename failed:', err.message);
        if (!res.headersSent) json(res, 500, { error: '保存文件失败：' + err.message });
        return;
      }
      settled = true;
      log.info(`file uploaded from ${remoteIp(req)}: ${target} (${size} bytes)`);
      json(res, 200, { ok: true, name: path.basename(target), path: target, size });
    });
    req.pipe(out);
    return;
  }

  // 控制电脑模式独立验证：令牌 + 密码正确后发放短期凭证，凭证绑定来源 IP
  if (p === '/api/desktop/auth' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    if (!desktopAuthEnabled()) return json(res, 200, { ok: true, disabled: true, ticket: '' });
    const ip = remoteIp(req);
    const fail = desktopFails.get(ip);
    if (fail && fail.until > Date.now()) {
      const wait = Math.ceil((fail.until - Date.now()) / 1000);
      return json(res, 429, { error: `尝试次数过多，请 ${wait} 秒后再试` });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    const da = config.desktopAuth;
    const eq = (a, b) => {
      const x = Buffer.from(String(a || ''), 'utf8');
      const y = Buffer.from(String(b || ''), 'utf8');
      return x.length === y.length && crypto.timingSafeEqual(x, y);
    };
    // 密码为空：只校验令牌；配置了密码才额外校验密码
    const needPassword = !!String(da.password || '');
    const ok = eq(String(body.token || '').trim(), da.token)
      && (!needPassword || eq(String(body.password || ''), da.password));
    if (!ok) {
      const cur = desktopFails.get(ip) || { fails: 0, until: 0 };
      cur.fails += 1;
      cur.until = cur.fails >= 5 ? Date.now() + 60000 : 0;
      desktopFails.set(ip, cur);
      log.warn(`desktop auth failed from ${ip} (${cur.fails}/5)`);
      return json(res, 403, { error: needPassword ? '令牌或密码错误' : '令牌错误' });
    }
    desktopFails.delete(ip);
    const ticket = crypto.randomBytes(24).toString('hex');
    desktopTickets.set(ticket, { ip, expiresAt: Date.now() + DESKTOP_TICKET_MS });
    log.info(`desktop auth ok from ${ip}`);
    return json(res, 200, { ok: true, ticket, expiresIn: Math.floor(DESKTOP_TICKET_MS / 1000) });
  }

  if (p === '/api/session/start' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return json(res, 400, { error: err.message });
    }
    const gid = String(body.id || '');
    const game = games.games.find((g) => g.id === gid);
    if (!game || !game.enabled) return json(res, 404, { error: '游戏不在白名单中' });
    const target = body.target === 'virtual' ? 'virtual' : 'physical';
    if (runtime.active && runtime.active.game.id === gid) {
      return json(res, 200, { ok: true, active: runtime.state() });
    }
    // 主机上已经手动启动了这个游戏（进程在跑）：直接接管，不再重复启动一个实例
    if (!runtime.active) {
      const ext = scanExternalRunning(false).find((x) => x.id === gid);
      if (ext) {
        try {
          runtime.adopt(game, ext.pid);
          log.info(`session start: adopted running ${game.name} pid=${ext.pid}`);
          broadcast({ type: 'game', running: true, id: game.id, name: game.name });
          return json(res, 200, { ok: true, active: runtime.state(), adopted: true });
        } catch (err) {
          log.warn('adopt running game failed:', err.message);
        }
      }
    }
    if (target === 'virtual' && !displays.virtualMonitor()) {
      return json(res, 400, { error: '主机未检测到虚拟显示器，请确认已安装虚拟屏驱动（MttVDD）' });
    }
    try {
      restorePhysicalDesktop();
      const active = await runtime.start(game, { target });
      log.info(`session start: ${game.name} target=${target}`);
      broadcast({ type: 'game', running: true, id: game.id, name: game.name, target });
      return json(res, 200, { ok: true, active });
    } catch (err) {
      log.error('launch failed:', err.message);
      return json(res, 500, { error: err.message || '启动失败' });
    }
  }
  if (p === '/api/session/stop' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    runtime.stop();
    broadcast({ type: 'game', running: false });
    return json(res, 200, { ok: true });
  }
  if (p === '/api/session/focus' && method === 'POST') {
    if (!playerAllowed(req, url)) return json(res, 401, { error: '需要访问口令', code: 'auth' });
    runtime.ensureFocus();
    return json(res, 200, { ok: true });
  }

  // ---------- 服务端控制台 API（仅本机） ----------
  if (p.startsWith('/api/admin/')) {
    if (!isLocal(req)) return json(res, 403, { error: '仅允许本机访问控制台' });

    if (p === '/api/admin/state' && method === 'GET') {
      return json(res, 200, adminState());
    }

    // 诊断：运行时启停虚拟 HID（enabled=false 时输入回退 SendInput，便于对比排查延迟/卡顿）
    if (p === '/api/admin/vhid' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
      const st = vhid.setEnabled(body.enabled !== false);
      log.info(`vhid ${st.available ? 'enabled' : 'disabled'} (admin toggle)`);
      return json(res, 200, { ok: true, vhid: st });
    }

    if (p === '/api/admin/games' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
      if (!Array.isArray(body.games)) return json(res, 400, { error: 'games 必须是数组' });
      const seen = new Set();
      const out = [];
      const oldGames = Array.isArray(games.games) ? games.games : [];
      for (const raw of body.games.slice(0, 200)) {
        if (!raw || typeof raw !== 'object') continue;
        // 管理端表单没有 tokens / 前置依赖字段：保存时保留原有值，避免被清空
        const prev = oldGames.find((x) => x && x.id === raw.id);
        const keep = {};
        if (prev && raw.tokens === undefined && prev.tokens) keep.tokens = prev.tokens;
        if (prev && raw.preExe === undefined && prev.preExe) keep.preExe = prev.preExe;
        if (prev && raw.prePorts === undefined && prev.prePorts) keep.prePorts = prev.prePorts;
        if (prev && raw.preWaitMs === undefined && prev.preWaitMs) keep.preWaitMs = prev.preWaitMs;
        const mergedRaw = Object.keys(keep).length ? { ...raw, ...keep } : raw;
        const g = util.normalizeGame(mergedRaw);
        if (!g.name) return json(res, 400, { error: '游戏名称不能为空' });
        if (!g.exe) return json(res, 400, { error: `「${g.name}」缺少程序路径` });
        if (!path.isAbsolute(g.exe)) return json(res, 400, { error: `「${g.name}」的程序路径必须是绝对路径` });
        if (g.preExe && !path.isAbsolute(g.preExe)) return json(res, 400, { error: `「${g.name}」的前置启动程序路径必须是绝对路径` });
        if (seen.has(g.id)) g.id = util.newId();
        seen.add(g.id);
        out.push(g);
      }
      games = { games: out };
      util.saveJson(util.GAMES_PATH, games);
      log.info(`whitelist saved (${out.length} games)`);
      return json(res, 200, adminState());
    }

    if (p === '/api/admin/games/scan' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
      const dir = String(body.dir || '').trim().replace(/^"+|"+$/g, '');
      if (!dir) return json(res, 400, { error: '请填写文件夹路径' });
      try {
        const items = util.scanExes(dir);
        return json(res, 200, { ok: true, dir, items });
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
    }

    if (p === '/api/admin/config' && method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return json(res, 400, { error: err.message });
      }
      const termCheck = (body.terminal && typeof body.terminal === 'object') ? validateTerminalSettings(body.terminal) : null;
      if (termCheck && termCheck.error) return json(res, 400, { error: termCheck.error });
      const wolCheck = (body.wol && typeof body.wol === 'object') ? validateWolSettings(body.wol) : null;
      if (wolCheck && wolCheck.error) return json(res, 400, { error: wolCheck.error });
      if (termCheck) config.terminal = termCheck.value;
      if (wolCheck) config.wol = wolCheck.value;
      if ('accessKey' in body) config.accessKey = String(body.accessKey || '').trim().slice(0, 64);
      if (body.desktopAuth && typeof body.desktopAuth === 'object') {
        const da = config.desktopAuth;
        if ('enabled' in body.desktopAuth) da.enabled = !!body.desktopAuth.enabled;
        if ('token' in body.desktopAuth) da.token = String(body.desktopAuth.token || '').trim().slice(0, 64);
        if ('password' in body.desktopAuth) da.password = String(body.desktopAuth.password || '').slice(0, 128);
        log.info(`desktop auth config saved by admin: enabled=${da.enabled}`);
      }
      if (body.terminal && typeof body.terminal === 'object') {
        const t = config.terminal;
        log.info(`terminal config saved by admin: enabled=${t.enabled} cmd=${t.allowCmd} powershell=${t.allowPowerShell} maxSessions=${t.maxSessions} cwd=${t.cwd || '(home)'} idleTimeoutMs=${t.idleTimeoutMs}`);
      }
      if (body.wol && typeof body.wol === 'object') {
        const w = config.wol;
        log.info(`wol config saved by admin: enabled=${w.enabled} mac=${w.mac || '(auto)'} broadcast=${w.broadcast || '(auto)'} port=${w.port}`);
      }
      const bs = body.stream;
      if (bs && typeof bs === 'object') applyStreamUpdate(bs, 'admin');
      else util.saveJson(util.CONFIG_PATH, config);
      return json(res, 200, adminState());
    }

    if (p === '/api/admin/qr.svg' && method === 'GET') {
      const text = String(url.searchParams.get('text') || '').slice(0, 600);
      if (!text) return json(res, 400, { error: 'missing text' });
      try {
        let svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, width: 320 });
        svg = svg.replace(/<svg([^>]*)>/, '<svg$1><rect width="100%" height="100%" fill="#ffffff"/>');
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(svg);
        return;
      } catch (err) {
        return json(res, 500, { error: err.message });
      }
    }

    if (p === '/api/admin/log' && method === 'GET') {
      let lines = parseInt(url.searchParams.get('lines') || '120', 10);
      if (!Number.isFinite(lines)) lines = 120;
      lines = Math.max(10, Math.min(600, lines));
      let content = [];
      try {
        content = fs.readFileSync(util.LOG_PATH, 'utf8').split(/\r?\n/).filter(Boolean).slice(-lines);
      } catch (_) { /* 无日志文件 */ }
      return json(res, 200, { lines: content });
    }

    return json(res, 404, { error: '未知的管理接口' });
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

// ---------------------------------------------------------------- WebRTC 替代：WebSocket 推流

function setupWebSocket(server) {
  // 远程文本不限长度：放宽单帧上限（64MB，仅保留防止恶意无限内存的兜底）
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (_) {
      socket.destroy();
      return;
    }
    // 命令指示符：独立 WebSocket 终端通道（纯文本，不经过视频串流）
    if (url.pathname === '/ws/terminal') {
      if (!terminalHub) {
        socket.destroy();
        return;
      }
      terminalHub.handleUpgrade(req, socket, head, url);
      return;
    }
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    // 低延迟：关闭 Nagle，避免输入/控制小包等待 ACK 才发出（可省 40ms 以上）
    try { socket.setNoDelay(true); } catch (_) { /* ignore */ }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.kind = 'ws';
      onPlayerSocket(ws, req, url);
    });
  });
}

function onPlayerSocket(ws, req, url) {
  const ip = req.socket.remoteAddress || '';
  if (!playerAllowed(req, url)) {
    sendWsJson(ws, { type: 'error', code: 'auth', message: '访问口令错误' });
    try { ws.close(); } catch (_) { /* ignore */ }
    return;
  }

  // 桌面模式必须先通过令牌+密码验证，且要在接管现有连接之前校验，
  // 否则一个未授权请求就能把正在串流的玩家踢下线。
  const wantedMode = url.searchParams.get('mode') === 'desktop' ? 'desktop' : 'game';
  const wantedTarget = wantedMode === 'desktop' && url.searchParams.get('target') === 'virtual' ? 'virtual' : 'physical';
  if (wantedMode === 'desktop' && !validDesktopTicket(req, url)) {
    log.warn(`desktop connection rejected from ${ip} (no valid ticket)`);
    sendWsJson(ws, { type: 'error', code: 'desktop_auth', message: '控制电脑需要令牌验证，请先输入令牌和密码' });
    try { ws.close(4003, 'desktop_auth'); } catch (_) { /* ignore */ }
    return;
  }
  if (wantedMode === 'desktop' && wantedTarget === 'virtual' && !displays.virtualMonitor()) {
    log.warn(`desktop virtual target rejected from ${ip}: no virtual display`);
    sendWsJson(ws, { type: 'error', code: 'no_display', message: '主机未检测到虚拟显示器，无法连接虚拟桌面' });
    try { ws.close(4004, 'no_display'); } catch (_) { /* ignore */ }
    return;
  }

  // 只允许一个玩家在连：新连接接管，旧连接温和关闭
  const old = conn.ws;
  if (old && old !== ws) {
    sendWsJson(old, { type: 'kicked', message: '已在其他设备打开' });
    try { old.close(4002, 'kicked'); } catch (_) { /* ignore */ }
  }
  conn.ws = ws;
  conn.since = Date.now();
  conn.ip = ip;
  conn.mode = wantedMode;
  conn.desktopTarget = wantedMode === 'desktop' ? wantedTarget : '';
  conn.transport = ws.kind || 'ws';
  // 控制电脑·虚拟桌面：把虚拟屏切成主屏（虚拟桌面才有桌面图标，配合任务栏全屏显示）；
  // 其他模式（游戏 / 物理桌面）先把主屏还给物理屏
  if (wantedMode === 'desktop' && wantedTarget === 'virtual') {
    activateVirtualDesktop();
    startVirtualFollow();
  } else {
    restorePhysicalDesktop();
    stopVirtualFollow();
  }
  conn.frames = 0;
  conn.dropped = 0;
  conn.datagramInputs = 0;
  conn.inputMsgs = 0;
  conn.everConnected = true;
  resetAdaptState();
  conn.inputMs = null;
  conn.inputMaxMs = 0;
  conn.keyframeReqs = 0;
  conn.slowInputLogAt = 0;
  conn.audioPackets = 0;
  conn.audioSkipped = 0;
  conn.audioBytes = 0;
  conn.lastADiagAt = 0;
  invalidateRectCache();
  lastConn = { ip, at: Date.now() };
  log.info('player connected from', ip, `mode=${conn.mode}${conn.desktopTarget ? ' target=' + conn.desktopTarget : ''} transport=${conn.transport}`);
  // 记录客户端 UA（用于判断手机浏览器/WebView 版本与音频能力问题）
  try { log.info('client ua:', String((req.headers && req.headers['user-agent']) || '').slice(0, 200)); } catch (_) { /* ignore */ }

  // 游戏模式：主机上有手动启动的游戏（服务端没有跟踪到）时，直接接管它的进程和窗口
  if (wantedMode === 'game' && !(runtime && runtime.active)) {
    try {
      const ext = externalRunningEntry();
      const g = ext && games.games.find((x) => x.id === ext.id && x.enabled);
      if (g) runtime.adopt(g, ext.pid);
    } catch (err) {
      log.warn('adopt on connect failed:', err.message);
    }
  }

  const audioSrcNow = audioDesiredSource();
  const s = publicStreamInfo();
  try { encoder.settings(); } catch (_) { /* 刷新 captureRectInfo，随后随 ready 下发给客户端 */ }
  conn.lastCaptureKey = '';
  sendWsJson(ws, {
    type: 'ready',
    version: VERSION,
    mode: conn.mode,
    desktopTarget: conn.desktopTarget,
    displays: displaysInfo(),
    stream: { ...s, audio: !!(audioSrcNow) },
    capture: captureRectPublic(),
    active: activePublic(),
    uac: { active: uacState.active, secureDesktop: uacState.secureDesktop, remote: uacState.remote },
  });
  // 新连接强制重启编码器：保证第一帧就是 IDR，解码器无需等待关键帧
  conn.lastRestartAt = Date.now();
  encoder.restart();
  // 主机声音转发：把已就绪的 Opus 解码配置发给客户端，并按当前连接模式 + 两个开关同步采集与路由
  if (audioSrcNow) {
    const acfg = audio.publicConfig();
    if (acfg) sendWsJson(ws, { type: 'audio', enabled: true, ...acfg });
  }
  audioTick('player connected');

  // 输入处理：控制流 JSON 消息与 WebTransport 数据报（不可靠鼠标移动）共用同一套逻辑
  const handleInput = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    conn.inputMsgs = (conn.inputMsgs || 0) + 1;
    try {
      // 控制电脑模式：输入映射到所选桌面（物理桌面 / 虚拟桌面）矩形；
      // UAC 弹窗期间：输入映射到当前主屏（不聚焦游戏窗口，避免抢走 UAC 的焦点）
      const opts = { desktop: conn.mode === 'desktop' || uacState.active };
      if (conn.mode === 'desktop') opts.desktopRect = desktopTargetRect(conn.desktopTarget || 'physical');
      else if (uacState.active) opts.desktopRect = primaryMonitorRect();
      else {
        // 游戏模式：输入映射到「实际采集进画面的那块窗口矩形」（与客户端触控换算用的同一块），
        // 而不是窗口完整的客户区——否则窗口被显示器裁剪时画面与点击位置会错开。
        const cap = captureRectInfo;
        const entryNow = runtime && runtime.active;
        if (cap && cap.kind === 'window' && entryNow && cap.hwnd === entryNow.hwnd) opts.gameRect = cap.rect;
      }
      if (conn.mode === 'desktop' && conn.desktopTarget === 'virtual') {
        const now = Date.now();
        virtualFollow.lastInputAt = now;
        // 只有点击/按键才算「操作」，单纯移动鼠标不触发激活窗口跟随
        if (msg.t === 'k' || msg.t === 'text' || (msg.t === 'm' && (msg.a === 'down' || msg.a === 'up'))) {
          virtualFollow.lastClickAt = now;
        }
      }
      const t0 = performance.now();
      runtime.applyInput(msg, opts);
      const dt = performance.now() - t0;
      conn.inputMs = conn.inputMs == null ? dt : conn.inputMs * 0.9 + dt * 0.1;
      if (dt > (conn.inputMaxMs || 0)) conn.inputMaxMs = dt;
      // 单次输入处理超过 15ms 说明事件循环被同步操作阻塞（聚焦等待/枚举/IO），记录便于定位
      if (dt > 15) {
        const now = Date.now();
        if (now - (conn.slowInputLogAt || 0) > 5000) {
          conn.slowInputLogAt = now;
          log.warn(`slow input handling ${dt.toFixed(1)}ms type=${msg.t}${msg.a ? '/' + msg.a : ''} hwnd=${runtime.active ? runtime.active.hwnd : 0}`);
        }
      }
    } catch (err) {
      log.error('input error:', err);
    }
  };
  // WebTransport：客户端通过 QUIC datagram 发来的鼠标移动（不可靠、带序号去旧）
  if (typeof ws.on === 'function') {
    ws.on('inputmsg', (msg) => {
      conn.datagramInputs = (conn.datagramInputs || 0) + 1;
      handleInput(msg);
    });
  }
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch (_) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'ping') {
      sendWsJson(ws, { t: 'pong', ts: msg.ts, now: Date.now() });
      const reported = Number(msg.rtt);
      if (Number.isFinite(reported) && reported >= 0) onClientRtt(ws, reported);
      return;
    }
    if (msg.t === 'keyframe') {
      // 不再重启 ffmpeg 来「立刻给关键帧」：重启一次会让画面冻结 0.5~1.5 秒，
      // 而编码器现在约每 1.2 秒就有一个 IDR 关键帧，客户端只需等下一个关键帧即可恢复。
      conn.keyframeReqs = (conn.keyframeReqs || 0) + 1;
      return;
    }
    if (msg.t === 'adiag') {
      // 客户端音频管线诊断（手机端是否支持 AudioDecoder、AudioContext 是否被挂起、是否走兜底等）
      const now = Date.now();
      if (msg.why || !conn.lastADiagAt || now - conn.lastADiagAt >= 5000) {
        conn.lastADiagAt = now;
        const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
        log.info('client audio diag:', JSON.stringify({
          why: String(msg.why || '').slice(0, 60),
          mode: String(msg.mode || '').slice(0, 16),
          sup: !!msg.supported,
          fb: !!msg.fallback,
          compat: !!msg.compat,
          muted: !!msg.muted,
          pkts: num(msg.pkts),
          dec: num(msg.dec),
          drops: num(msg.drops),
          err: num(msg.err),
          under: num(msg.under),
          level: msg.level == null ? null : num(msg.level),
          ctx: String(msg.ctx || '').slice(0, 16),
          ctxRate: num(msg.ctxRate),
          decState: String(msg.decState || '').slice(0, 16),
          vis: String(msg.vis || '').slice(0, 12),
          reason: String(msg.reason || '').slice(0, 40),
          ua: msg.ua ? String(msg.ua).slice(0, 180) : undefined,
        }));
      }
      return;
    }
    handleInput(msg);
  });

  ws.on('close', () => {
    if (conn.ws !== ws) return;
    const wasDesktopVirtual = conn.mode === 'desktop' && conn.desktopTarget === 'virtual';
    conn.ws = null;
    conn.since = 0;
    conn.mode = '';
    conn.desktopTarget = '';
    conn.transport = '';
    encoder.stop();
    try { vhid.vhid.releaseAll(); } catch (_) { /* ignore */ }
    try { runtime.resetInput(); } catch (_) { /* ignore */ }
    // 玩家断开：停止声音采集，清除游戏声音路由并尝试把游戏迁回主机默认输出
    try { gameAudioRouter.cleanupRouting('player disconnected'); } catch (_) { /* ignore */ }
    try { audioTick('player disconnected'); } catch (_) { /* ignore */ }
    stopVirtualFollow();
    if (wasDesktopVirtual) restorePhysicalDesktop();
    // 会话结束汇总：输入链路诊断（平均/最大处理耗时、数据报占比、聚焦尝试、关键帧请求）
    try {
      const rtState = runtime.state();
      log.info(`session stats: frames=${conn.frames} dropped=${conn.dropped} inputs=${conn.inputMsgs || 0} datagrams=${conn.datagramInputs || 0} inputAvg=${conn.inputMs == null ? '-' : conn.inputMs.toFixed(2)}ms inputMax=${(conn.inputMaxMs || 0).toFixed(1)}ms rtt=${conn.pingRtt == null ? '-' : Math.round(conn.pingRtt) + 'ms'} keyframeReqs=${conn.keyframeReqs || 0} focusTries=${rtState.focusTries || 0} focusFails=${rtState.focusFails || 0} adaptScale=${(conn.adaptScale || 1).toFixed(2)} audioPkts=${conn.audioPackets || 0} audioSkip=${conn.audioSkipped || 0} audioKB=${Math.round((conn.audioBytes || 0) / 1024)}`);
    } catch (_) { /* ignore */ }
    resetAdaptState();
    log.info('player disconnected', ip);
  });
  ws.on('error', () => { /* close 会紧跟 */ });
}

// ---------------------------------------------------------------- 启动

function portInUse(port) {
  return new Promise((resolve) => {
    const s = require('net').connect({ host: '127.0.0.1', port }, () => {
      s.destroy();
      resolve(true);
    });
    s.on('error', () => resolve(false));
    s.setTimeout(400, () => {
      s.destroy();
      resolve(false);
    });
  });
}

// ---------------------------------------------------------------- WebTransport（QUIC/UDP）传输

function readCertPair() {
  const cfg = (config && config.wt) || {};
  const certPath = cfg.cert || path.join(__dirname, 'certs', 'ts.crt');
  const keyPath = cfg.key || path.join(__dirname, 'certs', 'ts.key');
  const cert = fs.readFileSync(certPath, 'utf8');
  const key = fs.readFileSync(keyPath, 'utf8');
  return { cert, key, certPath, keyPath };
}

function certDnsName(certPem) {
  try {
    const x = new crypto.X509Certificate(certPem);
    const m = /DNS:([^,\s]+)/.exec(x.subjectAltName || '');
    return m ? m[1] : '';
  } catch (_) { return ''; }
}

function certDaysLeft(certPem) {
  try {
    const x = new crypto.X509Certificate(certPem);
    const t = Date.parse(x.validTo);
    if (!Number.isFinite(t)) return 0;
    return (t - Date.now()) / 86400000;
  } catch (_) { return 0; }
}

/** Tailscale 证书到期前 20 天内自动用 `tailscale cert` 续期，并热更新 WebTransport 证书 */
function renewCertIfNeeded(force) {
  if (!wtInfo.certPath || !wtInfo.host) return;
  try {
    const cur = fs.readFileSync(wtInfo.certPath, 'utf8');
    if (!force && certDaysLeft(cur) > 20) return;
    const exe = fs.existsSync('C:\\Program Files\\Tailscale\\tailscale.exe') ? 'C:\\Program Files\\Tailscale\\tailscale.exe' : 'tailscale';
    execFileSync(exe, ['cert', '--cert-file', wtInfo.certPath, '--key-file', wtInfo.keyPath, wtInfo.host], { timeout: 20000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const cert = fs.readFileSync(wtInfo.certPath, 'utf8');
    const key = fs.readFileSync(wtInfo.keyPath, 'utf8');
    if (wtServer && wtServer.updateCert) wtServer.updateCert(cert, key);
    log.info(`webtransport cert renewed for ${wtInfo.host}, valid ${Math.round(certDaysLeft(cert))}d`);
  } catch (err) {
    log.warn('webtransport cert renew failed:', err && err.message);
  }
}

/**
 * 启动 WebTransport（QUIC/UDP）监听：失败/无证书/关闭配置时自动退回 WebSocket（HTTP 服务不受影响）
 */
async function startWt() {
  const cfg = (config && config.wt) || {};
  if (cfg.enabled === false) {
    log.info('webtransport disabled by config (wt.enabled=false), players use WebSocket');
    return;
  }
  let pair;
  try {
    pair = readCertPair();
  } catch (err) {
    log.warn('webtransport disabled: cert not readable:', err && err.message);
    return;
  }
  const host = certDnsName(pair.cert);
  if (!host) {
    log.warn('webtransport disabled: cert has no DNS name');
    return;
  }
  const port = parseInt(cfg.port, 10) || 8766;
  wtInfo = { enabled: false, port, host, certPath: pair.certPath, keyPath: pair.keyPath };
  try {
    wtServer = await wtLib.createWtServer({
      port,
      cert: pair.cert,
      key: pair.key,
      onRequest: ({ url, header }) => {
        // Origin 校验：只允许本机 / Tailscale HTTPS 页面（Tailscale Serve）发起
        const origin = String(header.origin || '');
        const fakeReq = { socket: { remoteAddress: '' }, headers: {} };
        if (origin) {
          let oh = null;
          try { oh = new URL(origin); } catch (_) { /* ignore */ }
          if (!oh) return { ok: false, status: 403 };
          const addrs = addresses();
          const okHost = oh.hostname === host || oh.hostname === 'localhost' || oh.hostname === '127.0.0.1'
            || (addrs.tailscale && oh.hostname === addrs.tailscale) || (addrs.lan && oh.hostname === addrs.lan);
          if (!okHost) return { ok: false, status: 403 };
        }
        if (!playerAllowed(fakeReq, url)) return { ok: false, status: 403 };
        // 桌面凭证（含来源 IP 绑定）在 onPlayerSocket 里用真实来源 IP 校验
        return { ok: true };
      },
      onSession: (peer, req, url) => onPlayerSocket(peer, req, url),
    });
    wtInfo.enabled = true;
    log.info(`webtransport (QUIC/UDP) listening on udp ${port} host=${host}`);
    setTimeout(() => renewCertIfNeeded(false), 5000).unref();
    setInterval(() => renewCertIfNeeded(false), 6 * 3600 * 1000).unref();
  } catch (err) {
    wtServer = null;
    log.warn('webtransport start failed (fallback to WebSocket):', err && err.message);
  }
}

function main() {
  util.log.init();
  let httpReady = false;
  // 传输层第三方库（libquiche 绑定）在会话关闭等时机可能抛出未处理的 Promise 拒绝或同步异常：
  // 只记录日志，绝不让它把整个主机服务带崩（启动阶段仍按原逻辑退出）
  process.on('unhandledRejection', (err) => {
    try { log.warn('unhandledRejection:', (err && (err.stack || err.message)) || String(err)); } catch (_) { /* ignore */ }
  });
  process.on('uncaughtException', (err) => {
    try { log.error('uncaughtException:', (err && (err.stack || err.message)) || String(err)); } catch (_) { /* ignore */ }
    if (!httpReady) process.exit(1);
  });
  fs.mkdirSync(util.DATA_DIR, { recursive: true });
  if (!fs.existsSync(util.GAMES_PATH)) util.saveJson(util.GAMES_PATH, util.defaultGames());
  if (!fs.existsSync(util.CONFIG_PATH)) util.saveJson(util.CONFIG_PATH, util.clone(util.DEFAULT_CONFIG));

  config = util.loadConfig();
  if (argPort) config.port = argPort;
  terminalHub = terminalLib.createHub({
    getConfig: () => config,
    playerAllowed,
    log,
    remoteIp,
  });
  games = util.loadGames();
  try { fs.mkdirSync(uploadDir(), { recursive: true }); } catch (_) { /* 上传时再重试 */ }

  // UAC 远程协助：管理员身份下把 UAC 弹窗切到普通桌面，手机端才能看到并点击
  uacState.remote = !(config.uac && config.uac.remote === false);
  try {
    const uacInfo = uac.initRemoteUac({ remote: uacState.remote });
    uacState.secureDesktop = uacInfo.secureDesktop;
  } catch (err) {
    log.warn('uac init failed:', err.message);
  }

  // captureRectInfo / captureRectPublic 定义在模块顶层（见文件上方“状态”区）
  function buildEncoderSettings() {
    const out = { ...config.stream, mode: 'game' };
    const setCap = (kind, hwnd, rect) => {
      captureRectInfo = rect ? {
        kind, hwnd: hwnd || 0,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      } : null;
    };
    // UAC 授权弹窗（consent.exe）出现时：临时切主屏整屏采集，让手机看到弹窗；
    // 弹窗关闭后自动切回游戏窗口客户区采集。
    if (uacState.active) {
      out.mode = 'desktop';
      out.desktopTarget = 'primary';
      out.desktopRect = primaryMonitorRect();
      setCap('desktop', 0, out.desktopRect);
      return out;
    }
    // 控制电脑模式：采集所选桌面（物理桌面 / 虚拟桌面）整屏
    if (conn.ws && conn.mode === 'desktop') {
      out.mode = 'desktop';
      out.desktopTarget = conn.desktopTarget || 'physical';
      out.desktopRect = desktopTargetRect(out.desktopTarget);
      setCap('desktop', 0, out.desktopRect);
      return out;
    }
    // 游戏模式：只采集游戏窗口客户区；找不到窗口就暂停出流，绝不退回整屏
    setCap(null, 0, null);
    try {
      const entry = runtime && runtime.active;
      if (!entry) return out;
      let hwnd = Number(entry.hwnd || 0);
      if ((!hwnd || !win.isWindowVisible(hwnd))) {
        hwnd = runtime.refindWindow(entry) || hwnd;
      }
      if (hwnd && win.isWindowVisible(hwnd)) {
        if (win.isIconic(hwnd)) win.focusWindow(hwnd); // 最小化时 gdigrab 抓到的是桌面，先还原
        entry.hwnd = hwnd; // 同步新句柄，输入注入才会打到同一个窗口
        const rect = win.clientRectOnScreen(hwnd);
        if (rect && rect.width >= 64 && rect.height >= 64) {
          // gdigrab 的采集区域必须落在显示器可见范围内：裁剪到窗口中心所在的那块显示器矩形，
          // 避免窗口超出显示器时把显示器外/另一块屏的区域抓成黑边（找不到显示器时退回整个虚拟桌面范围）
          let clip = win.virtualScreenRect();
          try {
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const mons = displays.listMonitors();
            const mon = mons.find((m) => cx >= m.left && cx < m.left + m.width && cy >= m.top && cy < m.top + m.height);
            if (mon) clip = monitorRectOf(mon);
          } catch (_) { /* ignore */ }
          const left = Math.max(clip.left, Math.min(rect.left, clip.left + clip.width - 2));
          const top = Math.max(clip.top, Math.min(rect.top, clip.top + clip.height - 2));
          const right = Math.max(left + 2, Math.min(rect.left + rect.width, clip.left + clip.width));
          const bottom = Math.max(top + 2, Math.min(rect.top + rect.height, clip.top + clip.height));
          if (right - left >= 64 && bottom - top >= 64) {
            out.windowRect = { left, top, width: right - left, height: bottom - top };
            out.windowTitle = win.getWindowTitle(hwnd) || '';
            setCap('window', hwnd, out.windowRect);
          }
        }
      }
    } catch (_) { /* ignore */ }
    return out;
  }
  encoder = new StreamEncoder(() => {
    const out = buildEncoderSettings();
    // 自适应码率：拥塞时按 adaptScale 缩放码率与输出分辨率（配置值保持不变，恢复后自动升回）
    const base0 = Math.max(500, parseInt(out.bitrate, 10) || 6000);
    const scale = Math.min(conn.adaptScale || 1, networkScaleCap(base0));
    if (scale < 1) {
      const base = base0;
      out.bitrate = Math.max(600, Math.round(base * scale));
      // 严重拥塞（scale<=0.5）时同步降低输出分辨率：低码率下画面不发糊，手机解码/链路压力也更小。
      // 每个自适应档都会重启编码器，新关键帧带新的 SPS/PPS，客户端解码器会自动跟随新分辨率。
      if (scale <= 0.5) {
        const f = scale <= 0.25 ? 0.5 : 0.75;
        const bw = parseInt(out.width, 10) || 1280;
        const bh = parseInt(out.height, 10) || 720;
        out.width = Math.max(640, Math.round((bw * f) / 2) * 2);
        out.height = Math.max(360, Math.round((bh * f) / 2) * 2);
      }
    }
    return out;
  });
  // 发送缓冲水位：低延迟优先，不能因为 RTT 高就放宽到 200~320KB（那等于主动允许 1~2 秒排队）。
  // 无论直连还是 DERP 中继，缓冲上限都压在 48~96KB（约 0.2~0.3 秒画面），超了就丢帧排空。
  // 连接后前 3 秒允许 96KB 的首帧突发，关键帧最多额外留 128KB。
  encoder.on('frame', ({ data, key, tsUs }) => {
    const ws = conn.ws;
    if (!ws || ws.readyState !== 1) return;
    const buffered = ws.bufferedAmount || 0;
    const timeBudget = Math.max(48 * 1024, Math.min(96 * 1024, Math.round((currentBitrate() * 1000 / 8) * (Math.min(conn.rttBase || 120, 400) / 1000) * 1.2 + 16 * 1024)));
    // 严重积压：丢弃所有帧直到缓冲排空，再重启编码器拿一个新的关键帧重新开始（避免延迟积累成数秒）
    if (conn.draining) {
      conn.dropped += 1;
      // 连续排空超过 2.5 秒或短时间内反复排空：QUIC 流控基本卡死，主动让玩家切 WebSocket
      if (conn.transport === 'wt' && !conn.transportHintSent
        && (Date.now() - (conn.drainSince || Date.now()) > 2500 || conn.drainCycles >= 3)) {
        suggestWsFallback(ws, 'send-buffer-stall');
      }
      if (buffered <= Math.min(32 * 1024, Math.round(timeBudget * 0.35))) {
        conn.draining = false;
        restartEncoderAdapt(`send buffer drained -> restart encoder (${currentBitrate()}kbps)`);
      }
      return;
    }
    const keyBurst = Math.min(128 * 1024, (conn.keyBytes || 0) * 1.2);
    const warmup = Date.now() - (conn.startedAt || 0) < 3000 ? Math.max(timeBudget, 96 * 1024) : 0;
    const hardLimit = Math.max(timeBudget, keyBurst, warmup);
    if (buffered > hardLimit) {
      conn.draining = true;
      conn.drainSince = Date.now();
      conn.drainCycles = (conn.drainCycles || 0) + 1;
      conn.dropped += 1;
      if (conn.adaptScale > ADAPT_MIN_SCALE) {
        conn.adaptScale = Math.max(ADAPT_MIN_SCALE, conn.adaptScale * 0.7);
        conn.slowStreak = 0;
        conn.fastStreak = 0;
      }
      log.info(`send buffer ${Math.round(buffered / 1024)}KB too high -> drop frames until drained, next bitrate ${currentBitrate()}kbps`);
      return;
    }
    if (conn.needKey && !key) {
      conn.dropped += 1;
      return;
    }
    if (key) {
      conn.needKey = false;
      conn.keyBytes = data.length;
    }
    const buf = Buffer.allocUnsafe(9 + data.length);
    buf[0] = key ? 2 : 1; // 1=delta 2=key
    buf.writeDoubleLE(tsUs, 1);
    data.copy(buf, 9);
    try {
      ws.send(buf, { binary: true });
      conn.frames += 1;
    } catch (_) { /* ignore */ }
  });

  runtime = new GameRuntime((running, game) => {
    broadcast({ type: 'game', running: !!running, id: game && game.id, name: game && game.name });
    try { audioTick('game change'); } catch (_) { /* ignore */ }
  });

  // 主机声音转发：配置到达 → 通知客户端解码参数；Opus 包到达 → 转发给当前玩家
  audio.configure(config.audio || {});
  if (audio.isEnabled()) audio.killStaleCaptureProcesses();
  gameAudioRouter.configure({ enabled: audio.isEnabled(), forwardGame: (audio.hub.cfg || {}).forwardGame !== false });
  try { if (audio.isEnabled() && audio.isVirtualCable()) gameAudioRouter.setCable(audio.getCable()); } catch (_) { /* ignore */ }
  // 清理上次异常退出残留的虚拟声卡路由规则 / 预写策略 / 内存缓存（按状态文件恢复快照）
  try { gameAudioRouter.cleanupStale(); } catch (_) { /* ignore */ }
  // 游戏启动 / 接管 / 停止时维护声音路由：启动前预写策略，退出/停止时清理并迁回主机默认输出
  runtime.setAudioHooks({
    prepare: (game, exe) => {
      if (!audioRoutingAllowed()) return;
      try {
        gameAudioRouter.setCable(audio.getCable());
        gameAudioRouter.prepareLaunch(game, exe);
      } catch (err) { log.warn('audio prepare hook error:', (err && err.message) || err); }
    },
    started: (game, pid) => {
      try {
        if (audio.isVirtualCable()) gameAudioRouter.setCable(audio.getCable());
        gameAudioRouter.onGameStart(game, pid);
        audioTick('game started');
      } catch (err) { log.warn('audio started hook error:', (err && err.message) || err); }
    },
    stopped: (game, reason) => {
      try { gameAudioRouter.onGameStop(reason || 'game stopped'); } catch (err) { log.warn('audio stopped hook error:', (err && err.message) || err); }
    },
  });
  audio.setHandlers({
    onConfig: (cfg) => {
      broadcast({
        type: 'audio',
        enabled: true,
        codec: cfg.codec,
        sampleRate: cfg.sampleRate,
        channels: cfg.channels,
        description: cfg.description.toString('base64'),
      });
    },
    onPacket: (tsUs, payload) => {
      const ws = conn.ws;
      if (!ws || ws.readyState !== 1) return;
      // 与视频帧相同的 9 字节头，flag=3 表示音频（Opus 包）
      const buf = Buffer.allocUnsafe(9 + payload.length);
      buf[0] = 3;
      buf.writeDoubleLE(tsUs, 1);
      payload.copy(buf, 9);
      try {
        if (typeof ws.sendAudio === 'function') {
          // WebTransport：走独立的服务端单向流，不排在视频关键帧后面
          if (ws.sendAudio(buf)) {
            conn.audioPackets = (conn.audioPackets || 0) + 1;
            conn.audioBytes = (conn.audioBytes || 0) + payload.length;
          } else {
            conn.audioSkipped = (conn.audioSkipped || 0) + 1;
          }
        } else {
          // WebSocket 回退：与视频共用连接；视频发送缓冲积压时跳过音频，避免把音频拖到高延迟
          if ((ws.bufferedAmount || 0) > 160 * 1024) {
            conn.audioSkipped = (conn.audioSkipped || 0) + 1;
            return;
          }
          ws.send(buf, { binary: true });
          conn.audioPackets = (conn.audioPackets || 0) + 1;
          conn.audioBytes = (conn.audioBytes || 0) + payload.length;
        }
      } catch (_) { /* ignore */ }
    },
  });

  // 声音转发 / 游戏声音路由：每秒同步一次
  //   远程游戏 + 转发游戏声音 + 虚拟声卡：游戏进程树路由到 CABLE Input，采集 CABLE Output，主机不静音；
  //   远程控制 + 转发远程控制声音：不静音的 loopback 采集系统默认输出；
  //   其它情况（断开 / 切模式 / 关开关 / 功能关闭）：停止采集并清理路由、把游戏迁回主机默认输出。
  setInterval(() => {
    try { audioTick('tick'); } catch (_) { /* ignore */ }
  }, 1000).unref();

  // 启动时清理上次可能残留的虚拟主屏 / 隐藏图标 / 副屏任务栏设置，保证物理桌面正常
  try {
    win.setTaskbarOnAllDisplays(true);
    const list0 = displays.listMonitors();
    const v0 = displays.virtualMonitor(list0);
    if (v0 && v0.primary) displays.restorePhysicalPrimary();
    if (win.desktopIconsHidden()) win.setDesktopIconsVisible(true);
  } catch (_) { /* ignore */ }
  // 虚拟屏与物理屏保持一致（同分辨率、同缩放倍率；MttVDD 重建显示器后可能回到默认 200% 缩放）
  try {
    const vr = displays.ensureVirtualMatchesPhysical();
    if (vr && (vr.resolutionChanged || vr.scaleChanged)) {
      log.info(`virtual monitor matched to physical: ${vr.physical.width}x${vr.physical.height} scale ${vr.physical.scale || '?'}% (resolutionChanged=${vr.resolutionChanged} scaleChanged=${vr.scaleChanged})`);
    } else if (vr && !vr.ok) {
      log.warn('match virtual monitor to physical failed:', vr.reason || (vr.errors || []).join('; '));
    }
  } catch (_) { /* ignore */ }
  // 每 4 秒刷新一次主机正在运行的游戏（进程扫描）：手动启动的游戏也能在玩家端显示「运行中」
  setInterval(() => {
    try {
      const list = scanExternalRunning(true);
      const activeId = runtime && runtime.active ? runtime.active.game.id : '';
      const sig = list.map((x) => `${x.id}:${x.pid}`).filter((s) => !activeId || !s.startsWith(activeId + ':')).join(',');
      if (sig !== externalRunning.sig) {
        externalRunning.sig = sig;
        log.info(`running games scan: ${sig || '(none)'}`);
      }
    } catch (_) { /* ignore */ }
  }, RUNNING_SCAN_MS).unref();
  // 空闲时鼠标归位守护：游戏模式 / 远程控制都没启动、且鼠标停在虚拟屏超过 3 秒没动，
  // 说明是主屏切换（启动游戏时切到虚拟屏再还原）把光标带到了虚拟屏，用户找不到鼠标。
  // 此时把它移回物理屏中央；用户正在虚拟屏上主动操作时（光标在动）不会打扰。
  const cursorGuard = { last: null, since: 0 };
  setInterval(() => {
    try {
      // 有玩家在连 或 有游戏在运行 → 不干预
      if ((conn.ws && conn.ws.readyState === 1) || (runtime && runtime.active)) {
        cursorGuard.last = null;
        return;
      }
      const v = displays.virtualMonitor();
      if (!v) return;
      const cur = win.cursorPos();
      if (!cur) return;
      const key = cur[0] + ',' + cur[1];
      if (key !== cursorGuard.last) {
        cursorGuard.last = key;
        cursorGuard.since = Date.now();
        return;
      }
      const onVirtual = cur[0] >= v.left && cur[0] < v.left + v.width
        && cur[1] >= v.top && cur[1] < v.top + v.height;
      if (!onVirtual || Date.now() - cursorGuard.since < 3000) return;
      const p = displays.physicalMonitor();
      if (!p) return;
      const rect = monitorRectOf(p);
      // 用 SendInput 绝对定位（与远程控制同一条已验证有效的路径），目标=物理屏矩形中心
      win.mouseMoveToRect(rect, 0.5, 0.5);
      log.info(`cursor idle on virtual display -> moved back to physical center ${Math.round(rect.left + rect.width / 2)},${Math.round(rect.top + rect.height / 2)}`);
      cursorGuard.last = null;
    } catch (_) { /* ignore */ }
  }, 1000).unref();

  // 虚拟 HID 输入设备：可用时在启动时打开一次（之后按需自动重连）
  try { vhid.open(); } catch (_) { /* ignore */ }

  // 清理过期的桌面凭证 / 已解除的失败限速
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of desktopTickets) if (v.expiresAt < now) desktopTickets.delete(k);
    for (const [k, v] of desktopFails) if (v.until && v.until < now) desktopFails.delete(k);
  }, 60000).unref();

  // 监测 UAC 弹窗（consent.exe）：出现时切整屏采集 + 把手机输入映射到整屏
  setInterval(() => {
    try {
      const d = uac.detect();
      if (d.active === uacState.active) {
        if (d.active) uacState.pid = d.pid || uacState.pid;
        return;
      }
      uacState.active = d.active;
      uacState.pid = d.pid || 0;
      if (uacState.active) {
        log.info(`UAC prompt detected pid=${uacState.pid}: 切换整屏采集，手机端可直接点击 UAC 弹窗`);
      } else {
        log.info('UAC prompt closed: 切回游戏窗口采集');
      }
      broadcast({ type: 'uac', active: uacState.active, secureDesktop: uacState.secureDesktop, remote: uacState.remote });
      if (conn.ws && conn.ws.readyState === 1) { conn.lastRestartAt = Date.now(); encoder.restart(); }
    } catch (_) { /* ignore */ }
  }, 1000).unref();

  // 监测采集源变化：游戏窗口句柄 / 客户区矩形变了（启动器→游戏、窗口移动缩放等）就重启编码器。
  // 不再用标题做判断——标题会带尾随空格且随时变化，按标题抓会 I/O error 并误切整屏。
  setInterval(() => {
    try {
      if (!conn.ws || conn.ws.readyState !== 1) return; // 无玩家在连时不折腾
      const s = encoder.settings();
      // 采集源矩形变化（窗口尺寸/位置/模式切换）时把新的采集矩形发给客户端：客户端据此换算触控坐标，
      // 视频帧内补黑边的情况下也能点哪打哪。
      const cap = captureRectPublic();
      const capKey = cap ? `${cap.kind}:${cap.left},${cap.top},${cap.width}x${cap.height}` : '';
      if (capKey !== conn.lastCaptureKey) {
        conn.lastCaptureKey = capKey;
        sendWsJson(conn.ws, { type: 'capture', capture: cap });
      }
      const sig = makeSig(s);
      if (sig === encoder.currentCaptureSig) return;
      const entry = runtime && runtime.active;
      // 目标变化（窗口刚出现 / 换了窗口 / 尺寸变了 / 桌面显示器变化）时置前一次，保证采集到的就是目标画面
      if (sig && !sig.startsWith('desktop') && entry && entry.hwnd) win.focusWindow(entry.hwnd);
      log.info(`capture target changed -> ${sig || '(none)'}, restarting encoder`);
      conn.lastRestartAt = Date.now();
      encoder.restart();
    } catch (_) { /* ignore */ }
  }, 700);

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      log.error('request error:', err);
      if (!res.headersSent) json(res, 500, { error: '服务器内部错误' });
      else {
        try { res.end(); } catch (_) { /* ignore */ }
      }
    });
  });
  setupWebSocket(server);
  // 直连 HTTPS（IPv6/局域网 IP）：手机浏览器只有在 HTTPS 安全上下文下才提供 WebCodecs 解码，
  // 且不经过 Tailscale 时没有受信任域名证书，因此用自签证书提供 HTTPS + WSS。
  try {
    const directCert = path.join(__dirname, 'certs', 'direct.crt');
    const directKey = path.join(__dirname, 'certs', 'direct.key');
    // 光猫重新下发 IPv6 前缀后地址会变：启动时自动把当前公网 IPv6 / 局域网 IPv4 补进自签证书 SAN
    try {
      const ips = [];
      const ifaces = os.networkInterfaces();
      for (const name of Object.keys(ifaces)) {
        for (const it of ifaces[name] || []) {
          if (it.internal) continue;
          const a = String(it.address || '').split('%')[0];
          if (!a) continue;
          if (it.family === 'IPv6' || it.family === 6) {
            if (/^fe80:/i.test(a) || /^f[cd]/i.test(a) || a === '::1') continue;
          } else if (it.family === 'IPv4' || it.family === 4) {
            if (/^169\.254\./.test(a)) continue;
          } else continue;
          if (!ips.includes(a)) ips.push(a);
        }
      }
      let missing = [];
      if (fs.existsSync(directCert)) {
        try {
          const san = (new crypto.X509Certificate(fs.readFileSync(directCert)).subjectAltName || '').toLowerCase();
          missing = ips.filter((ip) => !san.includes(ip.toLowerCase()));
        } catch (_) { missing = ips; }
      } else missing = ips;
      if (missing.length) {
        const openssl = [
          process.env.OPENSSL_BIN,
          'openssl',
          'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
          'D:\\workbuddyinternational\\versions\\5.12.5\\resources\\vendor\\PortableGit\\usr\\bin\\openssl.exe',
        ].filter(Boolean).find((p) => {
          try { execFileSync(p, ['version'], { stdio: 'ignore', timeout: 5000 }); return true; } catch (_) { return false; }
        });
        if (openssl) {
          const san = ['DNS:localhost'].concat(ips.map((ip) => `IP:${ip}`)).join(',');
          execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
            '-keyout', directKey, '-out', directCert, '-days', '3650',
            '-subj', '/CN=firefly-direct', '-addext', `subjectAltName=${san}`],
          { stdio: 'ignore', timeout: 20000 });
          log.info(`direct cert refreshed (SAN += ${missing.join(', ')})`);
        } else {
          log.warn('direct cert: openssl not found, skip auto SAN refresh');
        }
      }
    } catch (err) {
      log.warn('direct cert refresh failed:', err && err.message);
    }
    if (fs.existsSync(directCert) && fs.existsSync(directKey)) {
      const wantPort = Number(config.httpsPort || 9443);
      directHttpsServer = https.createServer({
        cert: fs.readFileSync(directCert),
        key: fs.readFileSync(directKey),
      }, (req, res) => {
        handleRequest(req, res).catch((err) => {
          log.error('request error:', err);
          if (!res.headersSent) json(res, 500, { error: '服务器内部错误' });
          else { try { res.end(); } catch (_) { /* ignore */ } }
        });
      });
      setupWebSocket(directHttpsServer);
      directHttpsServer.on('error', (err) => log.warn('direct https error:', err && err.message));
      directHttpsServer.listen(wantPort, '::', () => {
        directHttpsPort = wantPort;
        log.info(`direct https listening on [::]:${wantPort} (self-signed, IPv6/LAN direct)`);
        try {
          const urls = [];
          const ifaces = os.networkInterfaces();
          for (const name of Object.keys(ifaces)) {
            for (const it of ifaces[name] || []) {
              if (it.internal) continue;
              const a = String(it.address || '').split('%')[0];
              if ((it.family === 'IPv6' || it.family === 6) && /^[23]/.test(a)) urls.push(`https://[${a}]:${wantPort}/`);
            }
          }
          if (urls.length) log.info(`direct https url: ${urls.join('  ')}`);
        } catch (_) { /* ignore */ }
      });
    }
  } catch (err) {
    log.warn('direct https init error:', err && err.message);
  }
  // WebTransport（QUIC/UDP）：失败不影响 HTTP/WebSocket 服务
  startWt().catch((err) => log.warn('webtransport init error:', err && err.message));

  const adminUrl = `http://127.0.0.1:${config.port}/admin`;
  const pUrl = playerUrl();

  server.once('error', async (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log(`端口 ${config.port} 已被占用：远程游戏服务端已经在运行。`);
      if (argOpenAdmin) openBrowser(adminUrl);
      process.exit(0);
    }
    console.error('启动失败:', err.message);
    process.exit(1);
  });

  server.listen(config.port, config.bind, () => {
    httpReady = true;
    const addrs = addresses();
    console.log('\n================================================================');
    console.log(`   远程游戏 · 主机端服务  v${VERSION} (Node ${process.version})`);
    console.log('----------------------------------------------------------------');
    console.log(`   玩家轻端    : ${pUrl}`);
    console.log(`   服务端控制台: ${adminUrl}   （仅本机可访问）`);
    console.log(`   Tailscale   : ${addrs.tailscale || '未检测到'}`);
    console.log(`   局域网 IP   : ${addrs.lan || '-'}`);
    console.log(`   白名单      : ${util.GAMES_PATH}`);
    console.log('   退出服务    : 在本窗口按 Ctrl+C 或直接关闭窗口');
    if (!win.isAdmin()) {
      console.log('   [注意] 当前不是管理员权限：无法向管理员权限运行的游戏/启动器注入键鼠。');
      console.log('          请关闭本窗口后，双击「启动云游戏服务端.bat」并在 UAC 弹窗点“是”。');
    } else {
      console.log(`   UAC 远程  : ${uacState.secureDesktop === 0 ? '已启用（UAC 弹窗显示在普通桌面，手机端可查看并点击）' : '未启用（UAC 仍在安全桌面）'}`);
    }
    console.log('================================================================\n');
    log.info(`server listening on ${config.bind}:${config.port} (${pUrl}) admin=${win.isAdmin()}`);
    if (argOpenAdmin) openBrowser(adminUrl);
  });

  const shutdown = () => {
    try { if (terminalHub) terminalHub.closeAll(); } catch (_) { /* ignore */ }
    try { runtime.dispose(); } catch (_) { /* ignore */ }
    try { encoder.stop(); } catch (_) { /* ignore */ }
    try { if (wtServer) wtServer.stop(); } catch (_) { /* ignore */ }
    try { vhid.close(); } catch (_) { /* ignore */ }
    try { gameAudioRouter.clearAll('server shutdown'); } catch (_) { /* ignore */ }
    try { audio.forceStopSync(); } catch (_) { /* ignore */ }
    try { if (directHttpsServer) directHttpsServer.close(); } catch (_) { /* ignore */ }
    try { server.close(); } catch (_) { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('exit', () => {
    try { encoder.stop(); } catch (_) { /* ignore */ }
    try { vhid.close(); } catch (_) { /* ignore */ }
    try { gameAudioRouter.clearAll('server exit'); } catch (_) { /* ignore */ }
    try { audio.forceStopSync(); } catch (_) { /* ignore */ }
  });
}

main();
