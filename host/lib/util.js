'use strict';
/**
 * 远程游戏 · 通用工具：路径 / 配置 / 白名单 / 日志 / 进程辅助
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HOST_DIR = path.resolve(__dirname, '..');
const BASE_DIR = path.resolve(HOST_DIR, '..');
const WEB_DIR = path.join(BASE_DIR, 'web');
const DATA_DIR = path.join(HOST_DIR, 'data');
const CONFIG_PATH = path.join(HOST_DIR, 'config.json');
const GAMES_PATH = path.join(DATA_DIR, 'games.json');
const LOG_PATH = path.join(DATA_DIR, 'host.log');
const FFMPEG_PATH = path.join(HOST_DIR, 'bin', 'ffmpeg.exe');

const DEFAULT_CONFIG = {
  port: 8765,
  bind: '0.0.0.0',
  accessKey: '',
  // 玩家上传文件的保存目录；留空 = 用户目录\Downloads\CloudPlayUploads
  uploadDir: '',
  stream: {
    width: 1280,
    height: 720,
    fps: 30,
    bitrate: 6000,
    cursor: true,
    // 采集引擎：auto=优先 ddagrab（DXGI 桌面复制，GPU，4K 也能稳 30fps）失败自动退回 gdigrab；gdigrab 强制用旧的 GDI 抓屏
    captureEngine: 'auto',
  },
  // 控制电脑模式的独立凭证：与游戏白名单、全局访问口令互不影响
  // password 留空时只校验 token（玩家端不显示密码框）
  desktopAuth: {
    enabled: true,
    token: '1',
    password: '',
  },
  // WebTransport（QUIC/UDP）低延迟传输：视频走可靠单向流（不花屏），输入/心跳走独立双向流
  // 需要 Tailscale HTTPS 证书（host/certs/ts.crt|ts.key，可用 tailscale cert 生成）；enabled=false 或证书缺失时自动退回 WebSocket
  wt: {
    enabled: true,
    port: 8766,
    cert: '',
    key: '',
  },
  // 输入低延迟优化（每项可单独关闭以回滚）：
  //   coalesce  客户端鼠标移动按渲染帧合并，只发送最新位置（旧事件不拖新事件）
  //   datagram  WebTransport 下鼠标移动走 QUIC 不可靠数据报（不重传、不阻塞；带序号丢弃过期事件）
  //   rectCacheMs 服务端显示器矩形缓存 TTL（毫秒），0=不缓存（原先每条鼠标移动都枚举显示器约 0.5ms）
  input: {
    coalesce: true,
    datagram: true,
    rectCacheMs: 1000,
  },
  // 远程控制·虚拟桌面（玩家端「设置」页可切换）：
  //   iconsToVirtual  true  = 远程控制虚拟桌面期间把虚拟屏切成主屏，物理桌面的图标/快捷方式随主屏显示到虚拟屏
  //                           （物理屏暂时不再显示桌面图标，退出/断开后自动把主屏还给物理屏）
  //                   false = 物理屏保持主屏，物理桌面图标/窗口完全不动；虚拟屏作为副屏只显示壁纸和任务栏
  desktop: {
    iconsToVirtual: false,
  },
  // 主机声音转发（采集主机声音 → Opus → 手机播放）
  //   enabled        总开关，false=完全关闭（回滚用）
  //   mode           'vbcable'=虚拟声卡模式（推荐，需安装 VB-Audio Virtual Cable）：
  //                    远程游戏模式下只把游戏进程的声音路由到虚拟声卡并采集，主机扬声器不静音，
  //                    其它软件照常出声；未检测到虚拟声卡时自动回退为不静音的整机 loopback
  //                  'loopback'=强制整机 loopback（不静音主机，仅调试用）
  //   bitrate        Opus 码率（bps），默认 64000
  //   forwardGame    是否转发游戏声音（只对远程游戏生效）
  //   forwardDesktop 是否转发远程控制声音（只对远程控制/桌面模式生效）
  audio: {
    enabled: true,
    mode: 'vbcable',
    bitrate: 64000,
    forwardGame: true,
    forwardDesktop: true,
    wsPort: 0,
  },
  // 命令指示符：玩家端独立的终端页面（只走 WebSocket 文本，不抓取主机画面）
  //   enabled         总开关，false=完全关闭
  //   allowCmd        是否允许 CMD（cmd.exe）
  //   allowPowerShell 是否允许 PowerShell
  //   cwd             起始工作目录；留空 = 当前用户主目录
  //   maxSessions     同时允许的终端会话数（1~8），默认 4
  //   idleTimeoutMs   空闲自动断开时间（毫秒），默认 15 分钟
  terminal: {
    enabled: true,
    allowCmd: true,
    allowPowerShell: true,
    cwd: '',
    maxSessions: 4,
    idleTimeoutMs: 15 * 60 * 1000,
  },
  // 远程开机（Wake-on-LAN）：手机端发送 Magic Packet 唤醒主机
  //   mac       目标网卡 MAC；留空 = 自动探测本机主网卡 MAC
  //   broadcast 广播地址；留空 = 自动使用主网卡所在网段的广播地址（同时发 255.255.255.255）
  //   port      UDP 端口，默认 9
  wol: {
    enabled: true,
    mac: '',
    broadcast: '',
    port: 9,
    // 是否允许作为局域网中继：Tailscale 上不在同一局域网的其他设备可请求本机代为发送 Magic Packet
    relay: true,
  },
};

function defaultGames() {
  // 白名单默认留空：首次部署后在管理台添加游戏，或直接编辑 host/data/games.json
  return { games: [] };
}

const clone = (o) => JSON.parse(JSON.stringify(o));

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return clone(fallback);
  }
}

function saveJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function loadConfig() {
  const raw = loadJson(CONFIG_PATH, DEFAULT_CONFIG);
  const merged = clone(DEFAULT_CONFIG);
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(merged)) {
      if (k in raw) merged[k] = raw[k];
    }
    if (raw.stream && typeof raw.stream === 'object') {
      for (const k of Object.keys(merged.stream)) {
        if (k in raw.stream) merged.stream[k] = raw.stream[k];
      }
    }
    if (raw.desktopAuth && typeof raw.desktopAuth === 'object') {
      for (const k of Object.keys(merged.desktopAuth)) {
        if (k in raw.desktopAuth) merged.desktopAuth[k] = raw.desktopAuth[k];
      }
    }
    if (raw.wt && typeof raw.wt === 'object') {
      for (const k of Object.keys(merged.wt)) {
        if (k in raw.wt) merged.wt[k] = raw.wt[k];
      }
    }
    if (raw.input && typeof raw.input === 'object') {
      for (const k of Object.keys(merged.input)) {
        if (k in raw.input) merged.input[k] = raw.input[k];
      }
    }
    if (raw.desktop && typeof raw.desktop === 'object') {
      for (const k of Object.keys(merged.desktop)) {
        if (k in raw.desktop) merged.desktop[k] = raw.desktop[k];
      }
    }
    if (raw.audio && typeof raw.audio === 'object') {
      for (const k of Object.keys(merged.audio)) {
        if (k in raw.audio) merged.audio[k] = raw.audio[k];
      }
    }
    if (raw.terminal && typeof raw.terminal === 'object') {
      for (const k of Object.keys(merged.terminal)) {
        if (k in raw.terminal) merged.terminal[k] = raw.terminal[k];
      }
    }
    if (raw.wol && typeof raw.wol === 'object') {
      for (const k of Object.keys(merged.wol)) {
        if (k in raw.wol) merged.wol[k] = raw.wol[k];
      }
    }
  }
  return merged;
}

function newId() {
  return 'g-' + crypto.randomBytes(4).toString('hex');
}

function normalizeGame(raw) {
  const g = raw && typeof raw === 'object' ? raw : {};
  let id = String(g.id || '').trim();
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) id = newId();
  return {
    id: id.slice(0, 40),
    name: String(g.name || '').trim().slice(0, 80),
    exe: String(g.exe || '').trim(),
    args: String(g.args || '').trim().slice(0, 500),
    cwd: String(g.cwd || '').trim(),
    desc: String(g.desc || '').trim().slice(0, 300),
    cover: String(g.cover || '').trim().slice(0, 512),
    // 额外的窗口/进程匹配关键词（空格或逗号分隔），用于「启动器启动、游戏本体是另一个 exe」的情况
    tokens: String(g.tokens || '').trim().slice(0, 300),
    // 启动前依赖（例如私服）：prePorts 中有端口未监听时先启动 preExe（bat/exe），
    // 等所有端口都监听（最长 preWaitMs 毫秒）后再启动游戏本体；已监听则直接跳过。
    preExe: String(g.preExe || '').trim(),
    prePorts: Array.isArray(g.prePorts)
      ? g.prePorts.map((n) => parseInt(n, 10)).filter((n) => Number.isInteger(n) && n > 0 && n < 65536).slice(0, 8)
      : [],
    preWaitMs: Math.max(0, Math.min(180000, parseInt(g.preWaitMs, 10) || 0)),
    enabled: g.enabled === undefined ? true : !!g.enabled,
  };
}

function loadGames() {
  const data = loadJson(GAMES_PATH, defaultGames());
  if (!data || typeof data !== 'object' || !Array.isArray(data.games)) {
    return clone(defaultGames());
  }
  return { games: data.games.filter((g) => g && typeof g === 'object').map(normalizeGame) };
}

function gameExists(g) {
  try {
    return !!g.exe && fs.statSync(g.exe).isFile();
  } catch (_) {
    return false;
  }
}

/** 解析启动参数字符串（支持 "带空格" / '单引号' 参数） */
function parseArgsString(str) {
  if (!str || !String(str).trim()) return [];
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(str))) !== null) {
    out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  }
  return out;
}

/** 按游戏名 / exe 名 / 描述提取窗口标题匹配关键词 */
function windowTokens(game) {
  const tokens = new Set();
  const add = (text) => {
    const parts = String(text || '').toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/);
    for (const p of parts) {
      if (p.length >= 3) tokens.add(p);
    }
  };
  add(game.name);
  try {
    // exe 名是 launcher/game 这类通用词时跳过，避免误匹配到别的窗口（游戏本体请写在 tokens 里）
    const base = path.basename(game.exe || '', path.extname(game.exe || '')).toLowerCase();
    const GENERIC_BASES = new Set(['launcher', 'launch', 'start', 'starter', 'game', 'client', 'update', 'updater', 'play', 'main']);
    if (base && !GENERIC_BASES.has(base)) add(base);
  } catch (_) { /* ignore */ }
  // 显式配置的关键词（游戏本体 exe 名 / 窗口标题片段等），允许 2 个字符的中文词
  for (const t of String(game.tokens || '').toLowerCase().split(/[\s,，;；|]+/)) {
    if (t.length >= 2) tokens.add(t);
  }
  const joined = Array.from(tokens).join(' ');
  if (joined.includes('silver') && joined.includes('palace')) {
    tokens.add('silverpalace');
    tokens.add('silverpalaceclient');
    tokens.add('silver palace');
  }
  return Array.from(tokens);
}

/** 扫描目录下所有 exe（深度 <= 3） */
function scanExes(rootDir) {
  const root = String(rootDir || '').trim().replace(/^"+|"+$/g, '');
  let st;
  try {
    st = fs.statSync(root);
  } catch (_) {
    throw new Error('文件夹不存在: ' + root);
  }
  if (!st.isDirectory()) throw new Error('不是文件夹: ' + root);
  const rootResolved = path.resolve(root);
  const skip = new Set(['node_modules', '.git', '__pycache__', '$recycle.bin', 'system volume information', 'windows']);
  const results = [];
  const walk = (dir, depth) => {
    if (depth >= 3 || results.length > 400) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const ent of entries) {
      if (results.length > 400) break;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth + 1 < 3 && !ent.name.startsWith('.') && !skip.has(ent.name.toLowerCase())) {
          walk(full, depth + 1);
        }
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.exe')) {
        let size = 0;
        try {
          size = fs.statSync(full).size;
        } catch (_) {
          continue;
        }
        results.push({
          name: ent.name,
          path: full,
          sizeMB: Math.round((size / 1048576) * 10) / 10,
          rel: path.relative(rootResolved, full),
        });
      }
    }
  };
  walk(rootResolved, 0);
  results.sort((a, b) => {
    const da = a.rel.split(path.sep).length;
    const db = b.rel.split(path.sep).length;
    return da - db || a.rel.toLowerCase().localeCompare(b.rel.toLowerCase());
  });
  return results.slice(0, 200);
}

// ---------------------------------------------------------------- 日志

function ts() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

let logReady = false;
function initLog() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  try {
    const st = fs.statSync(LOG_PATH);
    if (st.size > 1.5 * 1024 * 1024) {
      const fd = fs.openSync(LOG_PATH, 'r');
      const buf = Buffer.alloc(200 * 1024);
      fs.readSync(fd, buf, 0, buf.length, st.size - buf.length);
      fs.closeSync(fd);
      fs.writeFileSync(LOG_PATH, buf.toString('utf8').replace(/^[^\n]*\n/, ''), 'utf8');
    }
  } catch (_) { /* 文件不存在 */ }
  logReady = true;
}

function writeLog(level, args) {
  const line = `${ts()} [${level}] ${args.map((a) => (a instanceof Error ? a.stack || a.message : String(a))).join(' ')}`;
  console.log(line);
  if (logReady) {
    try {
      fs.appendFileSync(LOG_PATH, line + '\n', 'utf8');
    } catch (_) { /* ignore */ }
  }
}

const log = {
  info: (...a) => writeLog('INFO', a),
  warn: (...a) => writeLog('WARN', a),
  error: (...a) => writeLog('ERROR', a),
  init: initLog,
};

/** 同步小睡（仅用于极短等待，例如 30ms 焦点切换） */
function sleepMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch (_) { /* ignore */ }
}

module.exports = {
  HOST_DIR, BASE_DIR, WEB_DIR, DATA_DIR, CONFIG_PATH, GAMES_PATH, LOG_PATH, FFMPEG_PATH,
  DEFAULT_CONFIG, defaultGames, clone, loadJson, saveJson, loadConfig, loadGames,
  normalizeGame, newId, gameExists, parseArgsString, windowTokens, scanExes, log, sleepMs,
};
