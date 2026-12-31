'use strict';
/**
 * 远程游戏 · 玩家端（Windows 桌面壳）
 *
 * 原理：窗口加载服务端地址（默认地址见下，可在连接设置页修改）。
 * 前端页面由服务端下发，本壳只负责：
 *   1. 记住用户配置的服务端地址（可改）
 *   2. 提供一个极简的「连接设置」页，地址不可达时让用户修改
 *   3. 全屏、菜单等桌面体验
 */
const { app, BrowserWindow, ipcMain, shell, Menu, nativeTheme } = require('electron');
const dgram = require('dgram');
const http = require('http');
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

// 占位地址：首次运行必须填自己的主机地址（连接设置页会引导）
const DEFAULT_URL = 'http://127.0.0.1:8765/';

const CONFIG_DIR = path.join(app.getPath('userData'));
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

// ---------------------------------------------------------------- 关键：WebCodecs 需要安全上下文
// 服务端是 http:// 私网地址，默认 isSecureContext=false，导致 VideoDecoder 等 API 不存在。
// 必须把 http 地址标记为安全源，否则前端报「浏览器不支持视频解码」。
// 注意：必须在 app ready 之前设置。
function readRawConfigUrl() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const cfg = JSON.parse(raw);
    if (cfg && typeof cfg.url === 'string' && cfg.url.trim()) return cfg.url.trim().replace(/\/+$/, '');
  } catch (err) { /* ignore */ }
  return DEFAULT_URL.replace(/\/+$/, '');
}

const SECURE_ORIGINS = [
  DEFAULT_URL.replace(/\/+$/, ''),
  readRawConfigUrl(),
  'http://127.0.0.1:8765',
  'http://localhost:8765',
];
app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', Array.from(new Set(SECURE_ORIGINS)).join(','));
app.commandLine.appendSwitch('enable-features', 'WebCodecs');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function windowBgColor() {
  return nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff';
}

function isTrustedCertHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  if (h === 'localhost' || h === '::1') return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true; // 内网 / Tailscale / 公网 IP 直连（自签 9443）
  if (h.includes(':')) return true; // IPv6 字面量
  return /\.(local|lan|home|internal)$/.test(h);
}

// 自签证书：IP 字面量、内网域名或当前配置的主机（用户主动填写的地址）允许继续加载
app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  try {
    const u = new URL(url);
    const host = String(u.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    let cfgHost = '';
    try { cfgHost = new URL(normalizeUrl(loadConfig().url)).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch (_) { cfgHost = ''; }
    if (isTrustedCertHost(host) || (cfgHost && cfgHost === host)) {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch (_) { /* ignore */ }
  callback(false);
});

// ---------------------------------------------------------------- 配置读写
// 配置文件：{ url: 服务端地址, wol: { mac, broadcast, port } }
// wol 由玩家端设置页通过 preload 桥保存，用于主机离线时在连接设置页「开启主机」
const EMPTY_WOL = { mac: '', broadcast: '', port: 9, lanIps: [], peers: [] };

function normalizeMac(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (s.length !== 12 || /^0{12}$/.test(s) || s === 'ffffffffffff') return '';
  return s.match(/../g).join(':');
}

function isValidIpv4(raw) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(raw || '').trim());
  if (!m) return false;
  return m.slice(1).every((x) => Number(x) >= 0 && Number(x) <= 255);
}

function clampPort(raw) {
  const n = parseInt(raw, 10);
  return (Number.isFinite(n) && n >= 1 && n <= 65535) ? n : 9;
}

function sanitizeWol(raw) {
  const w = (raw && typeof raw === 'object') ? raw : {};
  const ipList = (arr) => (Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(isValidIpv4) : []);
  const peerList = Array.isArray(w.peers) ? w.peers.map((p) => ({
    ip: String((p && p.ip) || '').trim(),
    name: String((p && p.name) || '').slice(0, 80),
  })).filter((p) => isValidIpv4(p.ip)) : [];
  return {
    mac: normalizeMac(w.mac),
    broadcast: isValidIpv4(w.broadcast) ? String(w.broadcast).trim() : '',
    port: clampPort(w.port),
    lanIps: ipList(w.lanIps),
    peers: peerList,
  };
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const cfg = JSON.parse(raw);
    const out = { url: DEFAULT_URL, wol: Object.assign({}, EMPTY_WOL) };
    if (cfg && typeof cfg.url === 'string' && cfg.url.trim()) out.url = cfg.url.trim();
    if (cfg && cfg.wol) out.wol = sanitizeWol(cfg.wol);
    return out;
  } catch (err) { /* 首次运行或损坏，用默认 */ }
  return { url: DEFAULT_URL, wol: Object.assign({}, EMPTY_WOL) };
}

function saveConfig(patch) {
  try {
    const cur = loadConfig();
    const next = {
      url: (patch && typeof patch.url === 'string' && patch.url.trim()) ? patch.url.trim() : cur.url,
      wol: (patch && patch.wol !== undefined) ? sanitizeWol(patch.wol) : cur.wol,
    };
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2), 'utf8');
    return next;
  } catch (err) {
    console.error('保存配置失败', err);
    return null;
  }
}

// ---------------------------------------------------------------- 远程开机（Wake-on-LAN）
function detectBroadcast() {
  try {
    const ifs = os.networkInterfaces() || {};
    for (const name of Object.keys(ifs)) {
      if (/tailscale|vethernet|hyper-v|wsl|vmware|virtualbox|vbox|docker|loopback|bluetooth|zerotier|^tun|^tap/i.test(name)) continue;
      for (const a of ifs[name] || []) {
        if (!a || a.internal) continue;
        if (a.family !== 'IPv4' && a.family !== 4) continue;
        const ip = String(a.address || '').split('%')[0];
        const mask = String(a.netmask || '').split('%')[0];
        if (!isValidIpv4(ip) || !isValidIpv4(mask) || /^169\.254\./.test(ip)) continue;
        const ipN = ip.split('.').reduce((n, x) => ((n << 8) | Number(x)) >>> 0, 0);
        const mN = mask.split('.').reduce((n, x) => ((n << 8) | Number(x)) >>> 0, 0);
        if (!mN) continue;
        const bcN = ((ipN & mN) | (~mN >>> 0)) >>> 0;
        return [24, 16, 8, 0].map((s) => (bcN >>> s) & 255).join('.');
      }
    }
  } catch (err) { /* ignore */ }
  return '';
}

function buildMagicPacket(mac) {
  const norm = normalizeMac(mac);
  if (!norm) return null;
  const bytes = Buffer.from(norm.split(':').map((h) => parseInt(h, 16)));
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) bytes.copy(packet, 6 + i * 6);
  return packet;
}

function sendMagicPacket(wol) {
  return new Promise((resolve) => {
    const cfg = sanitizeWol(wol);
    const packet = buildMagicPacket(cfg.mac);
    if (!packet) { resolve({ ok: false, error: '尚未缓存主机网卡 MAC，请先连接一次主机并在「设置 → 远程开机」保存配置' }); return; }
    const targets = [];
    const add = (t) => { if (isValidIpv4(t) && !targets.includes(String(t).trim())) targets.push(String(t).trim()); };
    add(cfg.broadcast);
    add(detectBroadcast());
    add('255.255.255.255');
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let packets = 0;
    const errors = [];
    const sendAll = async () => {
      try { sock.setBroadcast(true); } catch (err) { /* ignore */ }
      for (let r = 0; r < 3; r++) {
        for (const t of targets) {
          await new Promise((done) => {
            sock.send(packet, 0, packet.length, cfg.port, t, (err) => {
              if (err) errors.push(`${t}: ${err.message || err}`); else packets += 1;
              done();
            });
          });
        }
        if (r < 2) await new Promise((done) => setTimeout(done, 90));
      }
    };
    sock.bind(0, () => {
      sendAll().catch((err) => errors.push(String(err && err.message || err))).finally(() => {
        try { sock.close(); } catch (err) { /* ignore */ }
        if (!packets) resolve({ ok: false, error: errors[0] || '发送失败（请确认电脑与主机在同一局域网）' });
        else resolve({ ok: true, mac: cfg.mac, targets, port: cfg.port, packets });
      });
    });
    sock.once('error', (err) => {
      try { sock.close(); } catch (_) { /* ignore */ }
      resolve({ ok: false, error: err.message || '发送失败' });
    });
  });
}

// ---------------------------------------------------------------- 远程开机：局域网判断 + Tailscale 设备转发
function ipToInt(ip) {
  return String(ip || '').split('.').reduce((n, x) => ((n << 8) | (Number(x) & 255)) >>> 0, 0);
}

/** 本机所有物理网卡（非 VPN/虚拟网卡）的 IPv4 与掩码 */
function localIpv4List() {
  const out = [];
  try {
    const ifs = os.networkInterfaces() || {};
    for (const name of Object.keys(ifs)) {
      if (/tailscale|vethernet|hyper-v|wsl|vmware|virtualbox|vbox|docker|loopback|bluetooth|zerotier|^tun|^tap/i.test(name)) continue;
      for (const a of ifs[name] || []) {
        if (!a || a.internal) continue;
        if (a.family !== 'IPv4' && a.family !== 4) continue;
        const ip = String(a.address || '').split('%')[0];
        const mask = String(a.netmask || '').split('%')[0];
        if (!isValidIpv4(ip) || !isValidIpv4(mask) || /^169\.254\./.test(ip)) continue;
        out.push({ ip, mask });
      }
    }
  } catch (err) { /* ignore */ }
  return out;
}

function listLocalLanIps() {
  return localIpv4List().map((x) => x.ip);
}

/** 本机是否与主机在同一局域网（按本机网卡掩码判断主机任一局域网 IP 是否同网段） */
function isLocalOnSameLan(hostLanIps) {
  const hosts = Array.isArray(hostLanIps) ? hostLanIps.filter(isValidIpv4) : [];
  if (!hosts.length) return false;
  const locals = localIpv4List();
  for (const l of locals) {
    const lN = ipToInt(l.ip);
    const mN = ipToInt(l.mask);
    if (!mN) continue;
    for (const h of hosts) {
      if (((lN & mN) >>> 0) === ((ipToInt(h) & mN) >>> 0)) return true;
    }
  }
  return false;
}

/** 两个局域网 IP 列表是否属于同一网段（按前三段判断，常见家庭/办公 /24） */
function sameLanPrefix(aList, bList) {
  const pref = (ip) => String(ip || '').split('.').slice(0, 3).join('.');
  const setA = new Set((aList || []).filter(isValidIpv4).map(pref));
  return (bList || []).filter(isValidIpv4).some((ip) => setA.has(pref(ip)));
}

/** 读取本机 Tailscale 在线设备（未安装/未登录时返回空数组） */
function tailscaleOnlinePeersLocal() {
  const out = [];
  const candidates = ['tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];
  for (const exe of candidates) {
    try {
      const raw = execFileSync(exe, ['status', '--json'], { timeout: 3500, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const j = JSON.parse(String(raw || '{}'));
      const map = (j && j.Peer && typeof j.Peer === 'object') ? j.Peer : {};
      for (const k of Object.keys(map)) {
        const p = map[k];
        if (!p || !p.Online) continue;
        const ip = (Array.isArray(p.TailscaleIPs) ? p.TailscaleIPs : []).find((x) => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(x)));
        if (ip) out.push({ ip, name: p.HostName || '' });
      }
      break;
    } catch (err) { /* ignore */ }
  }
  return out;
}

function relayHttpJson(ip, method, urlPath, body, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
      const req = http.request({
        host: ip, port: 8765, path: urlPath, method,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
        timeout: timeoutMs || 2000,
      }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (d) => { raw += d; if (raw.length > 65536) { req.destroy(); finish(null); } });
        res.on('end', () => {
          try { finish(JSON.parse(raw)); } catch (err) { finish(null); }
        });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (err) { /* ignore */ } finish(null); });
      req.on('error', () => finish(null));
      if (payload) req.write(payload);
      req.end();
    } catch (err) { finish(null); }
  });
}

/**
 * 智能远程开机：
 *   1. 发起者与主机在同一局域网 → 直接发送 Magic Packet；
 *   2. 不在同一局域网 → 检查 Tailscale 在线设备，找一台与主机同一局域网的设备代为转发；
 *   3. 都不满足 → 返回「无设备和电脑在同一局域网」。
 */
async function wakeHostSmart() {
  const cfg = loadConfig();
  const wol = cfg.wol;
  if (!wol.mac) return { ok: false, code: 'no-mac', error: '尚未缓存主机网卡 MAC，请先连接一次主机并在「设置 → 远程开机」保存配置' };
  const hostLan = wol.lanIps || [];
  // 1) 同局域网直接发；没有缓存主机局域网信息时也按旧逻辑直接广播
  if (!hostLan.length || isLocalOnSameLan(hostLan)) {
    const r = await sendMagicPacket(wol);
    return r.ok ? Object.assign({}, r, { mode: 'lan' }) : r;
  }
  // 2) 找 Tailscale 在线设备里与主机同局域网的设备转发
  const candidates = [];
  const seen = new Set();
  const addCand = (ip, name) => {
    if (!isValidIpv4(ip) || seen.has(ip)) return;
    seen.add(ip);
    candidates.push({ ip, name: name || '' });
  };
  for (const p of tailscaleOnlinePeersLocal()) addCand(p.ip, p.name);
  for (const p of (wol.peers || [])) addCand(p.ip, p.name);
  for (const c of candidates) {
    const info = await relayHttpJson(c.ip, 'GET', '/api/wol/relay-info', null, 1600);
    if (!info || !info.ok) continue;
    const peerLan = Array.isArray(info.lanIps) ? info.lanIps.filter(isValidIpv4) : [];
    if (!sameLanPrefix(hostLan, peerLan)) continue;
    const r = await relayHttpJson(c.ip, 'POST', '/api/wol/relay', { mac: wol.mac, port: wol.port }, 3500);
    if (r && r.ok) {
      return {
        ok: true, mode: 'relay', mac: wol.mac, port: r.port || wol.port,
        relay: r.relay || info.name || c.name || c.ip,
        targets: Array.isArray(r.targets) ? r.targets : [],
        packets: r.packets || 0,
      };
    }
  }
  return { ok: false, code: 'no-lan-peer', error: '无设备和电脑在同一局域网' };
}

/** 作为局域网中继的 HTTP 服务（监听 8765）：供 Tailscale 上其他设备请求本机代为发送 Magic Packet */
function startRelayServer() {
  try {
    const srv = http.createServer((req, res) => {
      const send = (code, obj) => {
        try {
          res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(obj));
        } catch (err) { /* ignore */ }
      };
      let pathname = '';
      try { pathname = new URL(req.url, 'http://relay.local').pathname; } catch (err) { pathname = ''; }
      if (req.method === 'GET' && pathname === '/api/wol/relay-info') {
        return send(200, { ok: true, relay: true, name: os.hostname(), lanIps: listLocalLanIps() });
      }
      if (req.method === 'POST' && pathname === '/api/wol/relay') {
        let raw = '';
        req.on('data', (d) => { raw += d; if (raw.length > 4096) { try { req.destroy(); } catch (err) { /* ignore */ } } });
        req.on('end', async () => {
          try {
            const b = JSON.parse(raw || '{}');
            const mac = normalizeMac(b && b.mac);
            if (!mac) return send(400, { error: 'MAC 地址格式不正确' });
            const r = await sendMagicPacket({ mac, broadcast: detectBroadcast(), port: clampPort(b && b.port) });
            if (r.ok) return send(200, { ok: true, relay: os.hostname(), mac, targets: r.targets, port: r.port, packets: r.packets });
            return send(500, { error: r.error || '转发失败' });
          } catch (err) {
            send(500, { error: String((err && err.message) || err) });
          }
        });
        return;
      }
      send(404, { error: 'not found' });
    });
    srv.on('error', () => { /* 端口被占用（例如本机同时运行 FIREFLY 主机服务端）时忽略 */ });
    srv.listen(8765, () => { /* relay ready */ });
  } catch (err) { /* ignore */ }
}

function normalizeUrl(input) {
  let u = (input || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  // 去掉结尾多余斜杠，但保留根
  u = u.replace(/\/+$/, '');
  return u;
}

// ---------------------------------------------------------------- 窗口
let mainWindow = null;
let currentUrl = '';

function createMainWindow(url) {
  currentUrl = url;
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: windowBgColor(),
    title: '远程游戏',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 允许播放音视频（自动播放）
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  mainWindow.loadURL(url);

  mainWindow.webContents.on('did-navigate', (event, navUrl) => {
    if (!navUrl || !/^https?:\/\//i.test(navUrl)) return;
    currentUrl = navUrl;
    try {
      // 保存时去掉连接方式页跨源携带的临时参数
      const u = new URL(navUrl);
      u.searchParams.delete('conn');
      u.searchParams.delete('tsaddr');
      u.searchParams.delete('pubaddr');
      saveConfig({ url: u.toString() });
    } catch (err) { /* ignore */ }
  });

  mainWindow.webContents.on('did-fail-load', (event, code, desc, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    // 主文档加载失败（服务端不可达）→ 切到设置页
    if (code === -102 || code === -105 || code === -106 || code === -118 || code === -324) {
      showSetup('无法连接主机：请检查服务端地址与 Tailscale 连接；若主机已关机且已开启 Wake-on-LAN，可点「开启主机」发送唤醒包（同局域网直接发送，否则由同一局域网内的在线设备转发）。');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showSetup(hint) {
  if (!mainWindow) return;
  const setupPath = path.join(__dirname, 'setup.html');
  const q = hint ? '?hint=' + encodeURIComponent(hint) : '';
  mainWindow.loadFile(setupPath, { query: hint ? { hint } : {} }).catch(() => {});
}

// ---------------------------------------------------------------- IPC
ipcMain.handle('get-config', () => {
  const cfg = loadConfig();
  return { url: currentUrl || cfg.url, defaultUrl: DEFAULT_URL, wol: cfg.wol };
});

ipcMain.handle('save-url', (event, rawUrl) => {
  const url = normalizeUrl(rawUrl);
  if (!url) return { ok: false, error: '地址不能为空' };
  saveConfig({ url });
  // 新地址需要加入「安全源」列表才能启用 WebCodecs 解码，
  // 而该开关只在启动时生效，所以保存后直接重启应用。
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 300);
  return { ok: true, url };
});

// 玩家端连接方式页保存新线路后调用：静默写入配置并更新当前地址（页面自行跳转，无需重启）
ipcMain.handle('set-server-url', (event, rawUrl) => {
  const url = normalizeUrl(rawUrl);
  if (!url) return { ok: false, error: '地址不能为空' };
  saveConfig({ url });
  currentUrl = url;
  return { ok: true, url };
});

// 玩家端设置页读到主机 /api/wol 后通过桥接保存到这里，主机离线时「开启主机」可直接使用
ipcMain.handle('save-wol', (event, mac, broadcast, port, extra) => {
  const cur = loadConfig().wol || {};
  const merged = {
    mac, broadcast, port,
    lanIps: (extra && Array.isArray(extra.lanIps)) ? extra.lanIps : cur.lanIps,
    peers: (extra && Array.isArray(extra.peers)) ? extra.peers : cur.peers,
  };
  const wol = sanitizeWol(merged);
  const saved = saveConfig({ wol });
  return { ok: !!saved, wol: saved ? saved.wol : wol };
});

ipcMain.handle('wake-host', async () => {
  return wakeHostSmart();
});

ipcMain.handle('reconnect', () => {
  const url = currentUrl || loadConfig().url;
  if (mainWindow && url) {
    mainWindow.loadURL(url).catch(() => {});
    return { ok: true, url };
  }
  return { ok: false };
});

ipcMain.handle('open-external', (event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
  }
});

// ---------------------------------------------------------------- 菜单（保留 F5 刷新、全屏等快捷键）
function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '刷新', accelerator: 'F5', click: () => { if (mainWindow) mainWindow.webContents.reloadIgnoringCache(); } },
        { label: '全屏', role: 'togglefullscreen' },
        { type: 'separator' },
        { label: '连接设置', click: () => showSetup('') },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '重置缩放', role: 'resetZoom' },
        { type: 'separator' },
        { label: '开发者工具', role: 'toggleDevTools' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- 启动
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    buildMenu();
    startRelayServer();
    nativeTheme.on('updated', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(windowBgColor());
    });
    const cfg = loadConfig();
    createMainWindow(cfg.url);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
