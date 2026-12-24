'use strict';
/**
 * 远程开机（Wake-on-LAN）辅助
 *   - MAC 规范化与校验
 *   - 自动探测本机主网卡的 MAC / 广播地址（用于默认值与管理台展示）
 *   - 构造 102 字节 Magic Packet，并通过 UDP 广播发送
 */
const dgram = require('dgram');
const os = require('os');

// 虚拟网卡/隧道通常不是主板有线网卡，自动探测时跳过
const VIRTUAL_IF_RE = /tailscale|vethernet|hyper-v|wsl|vmware|virtualbox|vbox|docker|loopback|bluetooth|zerotier|radmin|hamachi|npcap|isatap|teredo|^tun|^tap|virtual|meta|mihomo|clash/i;
// 常见物理网卡命名：优先选择有线/无线主网卡
const PREFERRED_IF_RE = /wi-?fi|wlan|wireless|无线|ethernet|以太网|^en\d|^eth\d|^wlp|^enp|^eno/i;

/** 规范化 MAC：接受 aa:bb:cc:dd:ee:ff / aa-bb-.. / aabb.ccdd.eeff / aabbccddeeff；非法返回 '' */
function normalizeMac(raw) {
  const s = String(raw == null ? '' : raw).trim().replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (s.length !== 12) return '';
  if (/^0{12}$/.test(s) || s === 'ffffffffffff') return '';
  return s.match(/../g).join(':');
}

function isValidMac(raw) {
  return !!normalizeMac(raw);
}

function ipv4ToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip || ''));
  if (!m) return null;
  const parts = m.slice(1).map((x) => Number(x));
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIpv4(n) {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.');
}

/** 校验 IPv4 地址（用于广播/单播目标地址） */
function isValidIpv4(raw) {
  return ipv4ToInt(raw) != null;
}

function broadcastOf(ip, netmask) {
  const a = ipv4ToInt(ip);
  const m = ipv4ToInt(netmask);
  if (a == null || m == null || m === 0) return '';
  return intToIpv4(((a & m) | (~m >>> 0)) >>> 0);
}

/** 列出所有可用的物理 IPv4 网卡候选（按优先级排序） */
function listCandidates() {
  const out = [];
  let ifs = {};
  try { ifs = os.networkInterfaces() || {}; } catch (_) { ifs = {}; }
  for (const name of Object.keys(ifs)) {
    const virtual = VIRTUAL_IF_RE.test(name);
    for (const a of ifs[name] || []) {
      if (!a || a.internal) continue;
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      const ip = String(a.address || '').split('%')[0];
      if (!isValidIpv4(ip) || /^169\.254\./.test(ip)) continue;
      const mac = normalizeMac(a.mac);
      const broadcast = broadcastOf(ip, a.netmask);
      const preferred = PREFERRED_IF_RE.test(name);
      out.push({ name, ip, netmask: a.netmask || '', broadcast, mac, virtual, preferred });
    }
  }
  out.sort((x, y) => {
    const score = (it) => (it.virtual ? 0 : 4) + (it.mac ? 2 : 0) + (it.broadcast ? 1 : 0) + (it.preferred ? 2 : 0);
    return score(y) - score(x);
  });
  return out;
}

/** 自动探测主网卡：返回 { mac, ip, broadcast, iface }（探测不到时字段为空串） */
function detectPrimary() {
  const list = listCandidates();
  const pick = list.find((x) => !x.virtual && x.mac) || list.find((x) => x.mac && !/^0{2}(:|$)/.test(x.mac)) || list[0];
  if (!pick) return { mac: '', ip: '', broadcast: '', iface: '' };
  return { mac: pick.mac || '', ip: pick.ip || '', broadcast: pick.broadcast || '', iface: pick.name || '' };
}

/** 构造 Wake-on-LAN Magic Packet：6 字节 0xFF + 16 次重复 MAC */
function buildMagicPacket(mac) {
  const norm = normalizeMac(mac);
  if (!norm) throw new Error('无效的 MAC 地址');
  const bytes = Buffer.from(norm.split(':').map((h) => parseInt(h, 16)));
  const packet = Buffer.alloc(6 + 16 * 6, 0xff);
  for (let i = 0; i < 16; i++) bytes.copy(packet, 6 + i * 6);
  return packet;
}

/** 根据配置计算实际生效的 WOL 参数（未配置时自动探测本机主网卡） */
function effectiveConfig(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const detected = detectPrimary();
  const configuredMac = normalizeMac(c.mac);
  const mac = configuredMac || detected.mac || '';
  const broadcast = isValidIpv4(c.broadcast) ? String(c.broadcast).trim() : (detected.broadcast || '');
  const port = clampPort(c.port);
  return {
    mac,
    macSource: configuredMac ? 'config' : (detected.mac ? 'auto' : ''),
    detectedMac: detected.mac || '',
    broadcast,
    broadcastSource: isValidIpv4(c.broadcast) ? 'config' : (detected.broadcast ? 'auto' : ''),
    detectedBroadcast: detected.broadcast || '',
    port,
    iface: detected.iface || '',
    ip: detected.ip || '',
    enabled: c.enabled !== false,
    relay: c.relay !== false,
  };
}

function clampPort(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) return 9;
  return n;
}

/** 对外（玩家端/管理台）公开的 WOL 信息：不包含任何密钥类数据 */
function publicInfo(cfg) {
  const e = effectiveConfig(cfg);
  let lanIps = [];
  try {
    lanIps = listCandidates()
      .filter((x) => !x.virtual && x.ip)
      .map((x) => x.ip)
      .filter((ip, i, arr) => arr.indexOf(ip) === i);
  } catch (_) { /* ignore */ }
  return {
    enabled: e.enabled,
    mac: e.mac,
    macSource: e.macSource,
    detectedMac: e.detectedMac,
    broadcast: e.broadcast,
    broadcastSource: e.broadcastSource,
    detectedBroadcast: e.detectedBroadcast,
    port: e.port,
    ip: e.ip || (lanIps[0] || ''),
    lanIps,
    relay: e.relay !== false,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 发送 Magic Packet
 * @param {object} opts { mac, broadcast, port, repeats }
 * @returns {Promise<{ok:boolean, mac:string, targets:string[], port:number, bytes:number, packets:number}>}
 */
async function sendMagicPacket(opts) {
  const o = opts || {};
  const mac = normalizeMac(o.mac);
  if (!mac) throw new Error('无效的 MAC 地址');
  const packet = buildMagicPacket(mac);
  const port = clampPort(o.port);
  const targets = [];
  const addTarget = (t) => {
    const ip = String(t || '').trim();
    if (!isValidIpv4(ip)) return;
    if (!targets.includes(ip)) targets.push(ip);
  };
  addTarget(o.broadcast);
  // 广播地址 + 受限广播 255.255.255.255 兜底；若配置的是单播目标则按单播发送
  if (!targets.length || targets[0] !== '255.255.255.255') addTarget('255.255.255.255');
  const repeats = Math.max(1, Math.min(8, parseInt(o.repeats, 10) || 3));

  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let packets = 0;
  const errors = [];
  try {
    await new Promise((resolve, reject) => {
      const onErr = (err) => { sock.removeListener('listening', onListening); reject(err); };
      const onListening = () => { sock.removeListener('error', onErr); resolve(); };
      sock.once('error', onErr);
      sock.once('listening', onListening);
      sock.bind(0);
    });
    try { sock.setBroadcast(true); } catch (_) { /* ignore */ }
    for (let r = 0; r < repeats; r++) {
      for (const target of targets) {
        try {
          await new Promise((resolve) => {
            sock.send(packet, 0, packet.length, port, target, (err) => {
              if (err) errors.push(`${target}: ${err.message || err}`);
              else packets += 1;
              resolve();
            });
          });
        } catch (err) {
          errors.push(`${target}: ${err.message || err}`);
        }
      }
      if (r < repeats - 1) await sleep(90);
    }
  } finally {
    try { sock.close(); } catch (_) { /* ignore */ }
  }
  if (!packets) throw new Error(errors[0] || '发送失败（请检查网络与广播地址）');
  return { ok: true, mac, targets, port, bytes: packet.length, packets, errors };
}

module.exports = {
  normalizeMac,
  isValidMac,
  isValidIpv4,
  clampPort,
  detectPrimary,
  listCandidates,
  buildMagicPacket,
  effectiveConfig,
  publicInfo,
  sendMagicPacket,
};
