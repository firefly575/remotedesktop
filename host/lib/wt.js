'use strict';
/**
 * WebTransport（QUIC/UDP）传输层
 *
 * 为什么用它：
 *   - 视频走「可靠单向流」（长度前缀分帧）：QUIC 丢包会自动重传，解码链不会断 → 不花屏；
 *   - 控制/输入/心跳走「客户端创建的双向流」：和视频流是两条独立流，
 *     视频排队或重传时，键鼠输入与延迟探测不会被队头阻塞（TCP 单连接做不到）。
 *
 * 对外提供一个与 WebSocket 兼容的连接对象（WtPeer）：
 *   readyState / bufferedAmount / send(data, opts) / close(code, reason) / on('message'|'close'|'error')
 * 这样 server.js 里 onPlayerSocket / sendWsJson / encoder 发送逻辑完全复用。
 *
 * 帧格式（服务端→客户端单向流）：
 *   [4 字节 LE 长度 = payload 长度][payload = 原 WebSocket 二进制帧：1B flag + 8B LE double tsUs + H.264 Annex-B]
 * 控制流（双向流，换行分隔 JSON）：
 *   客户端→服务端：每行一个 JSON（与 WS 文本帧相同的输入/心跳消息）
 *   服务端→客户端：每行一个 JSON（ready / pong / uac / kicked ...）
 */

const { EventEmitter } = require('events');
const crypto = require('crypto');
const util = require('./util');

const log = util.log;
const WT_PATH = '/wt';
const MAX_VIDEO_QUEUE_BYTES = 2 * 1024 * 1024;

// ---------------- 鼠标移动数据报（QUIC datagram：不可靠、无序、不重传） ----------------
// 鼠标移动是高频、幂等的事件：用户只关心最终位置，中间坐标过期即可丢弃。
// 走可靠有序流时，丢包重传/队头阻塞会让旧坐标拖住新坐标；数据报不重传，且带单调序号，
// 服务端只接受比上一个更新的序号（乱序到达的旧移动直接丢弃）。
// 二进制紧凑编码（小端）：
//   0x01 | u32 seq | f32 x | f32 y    绝对移动（画面内容内 0..1 归一化坐标） 13 字节
//   0x02 | u32 seq | i16 dx | i16 dy  相对移动（指针锁定 / 游戏视角）        9 字节
function encodeMoveDatagram(seq, x, y) {
  const b = Buffer.allocUnsafe(13);
  b.writeUInt8(1, 0);
  b.writeUInt32LE(seq >>> 0, 1);
  b.writeFloatLE(x, 5);
  b.writeFloatLE(y, 9);
  return b;
}

function encodeMoveRelDatagram(seq, dx, dy) {
  const b = Buffer.allocUnsafe(9);
  b.writeUInt8(2, 0);
  b.writeUInt32LE(seq >>> 0, 1);
  const cx = Math.max(-32768, Math.min(32767, Math.round(dx)));
  const cy = Math.max(-32768, Math.min(32767, Math.round(dy)));
  b.writeInt16LE(cx, 5);
  b.writeInt16LE(cy, 7);
  return b;
}

/**
 * 解码客户端鼠标移动数据报
 * @param {Uint8Array} u8
 * @returns {{seq: number, msg: object}|null}
 */
function decodeInputDatagram(u8) {
  if (!u8 || u8.byteLength < 5) return null;
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const type = u8[0];
  const seq = view.getUint32(1, true);
  if (type === 1) {
    if (u8.byteLength < 13) return null;
    const x = view.getFloat32(5, true);
    const y = view.getFloat32(9, true);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
      seq,
      msg: { t: 'm', a: 'move', x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) },
    };
  }
  if (type === 2) {
    if (u8.byteLength < 9) return null;
    return { seq, msg: { t: 'mr', dx: view.getInt16(5, true), dy: view.getInt16(7, true) } };
  }
  return null;
}

class WtPeer extends EventEmitter {
  /**
   * @param {any} session HttpWTSession
   * @param {{ip?: string, url?: string}} info
   */
  constructor(session, info) {
    super();
    // 默认吞掉 error 事件：没有监听者时 EventEmitter 会直接抛错，不能让它带崩服务端
    this.on('error', () => {});
    this.session = session;
    this.info = info || {};
    this.kind = 'wt';
    this.readyState = 1; // 与 WebSocket.OPEN 一致
    this._pendingBytes = 0;
    this._closed = false;
    this._closeEmitted = false;
    this._ctrlWriter = null;
    this._ctrlChain = Promise.resolve();
    this._videoWriter = null;
    this._videoQueue = [];
    // 音频独立单向流：和视频流分开，避免音频包排在关键帧后面被队头阻塞
    this._audioWriter = null;
    this._audioOpening = false;
    this._audioQueue = [];
    this._audioPendingBytes = 0;
    this.audioPackets = 0;
    // 数据报输入（不可靠鼠标移动）：datagramCount 供管理后台/测试确认走了数据报通道
    this.datagramCount = 0;
    this._lastMoveSeq = -1;
  }

  get bufferedAmount() {
    return this._pendingBytes;
  }

  /**
   * 初始化：创建服务端→客户端的视频单向流，并等待客户端建立控制双向流
   */
  async init() {
    await this._openVideoStream();
    await this._waitControlStream(4000);
    // 数据报接收不阻塞初始化：不支持 datagram 时静默忽略，客户端会自动退回控制流
    this._pumpDatagrams().catch(() => {});
  }

  /**
   * 接收客户端通过 QUIC datagram 发来的鼠标移动（不可靠、无序）：只接受比上一个更新的序号
   */
  async _pumpDatagrams() {
    let dg;
    try { dg = this.session && this.session.datagrams; } catch (_) { return; }
    if (!dg || !dg.readable) return;
    try {
      const r = dg.readable.getReader();
      while (!this._closed) {
        const { done, value } = await r.read();
        if (done) break;
        if (!value || !value.byteLength) continue;
        const dec = decodeInputDatagram(value);
        if (!dec) continue;
        if (this._lastMoveSeq >= 0) {
          // 32 位序号回绕安全比较：差值 <= 0 表示过期/重复/乱序旧包 → 丢弃
          const d = (dec.seq - this._lastMoveSeq) | 0;
          if (d <= 0) continue;
        }
        this._lastMoveSeq = dec.seq;
        this.datagramCount += 1;
        if (!this._closed) this.emit('inputmsg', dec.msg);
      }
    } catch (_) { /* 会话关闭或不支持 datagram，忽略 */ }
  }

  _openVideoStream() {
    return this.session.createUnidirectionalStream().then((stream) => {
      if (this._closed) {
        try { stream.abort().catch(() => {}); } catch (_) { /* ignore */ }
        return;
      }
      const writer = stream.getWriter();
      this._videoWriter = writer;
      try { if (writer.closed && typeof writer.closed.catch === 'function') writer.closed.catch(() => {}); } catch (_) { /* ignore */ }
      // 把初始化期间排队的帧发出去
      const queued = this._videoQueue;
      this._videoQueue = [];
      for (const frame of queued) this._writeVideo(frame);
    });
  }

  _waitControlStream(timeoutMs) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new Error('control stream timeout'));
      }, timeoutMs);
      const finish = (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      this._pumpControl().then(() => finish(), (err) => finish(err));
    });
  }

  async _pumpControl() {
    const reader = this.session.incomingBidirectionalStreams.getReader();
    let stream = null;
    try {
      const first = await reader.read();
      if (first && !first.done) stream = first.value;
    } catch (err) {
      throw new Error('no control stream: ' + (err && err.message));
    }
    if (!stream) throw new Error('no control stream');
    // 注意：不要 cancel() incomingBidirectionalStreams，否则库在会话关闭时 close() 控制器会抛
    // ERR_INVALID_STATE（在 native 回调里直接成为未捕获异常）。不再读第二条流即可。
    const writer = stream.writable.getWriter();
    this._ctrlWriter = writer;
    try { if (writer.closed && typeof writer.closed.catch === 'function') writer.closed.catch(() => {}); } catch (_) { /* ignore */ }
    const r = stream.readable.getReader();
    const dec = new TextDecoder('utf-8');
    let buf = '';
    (async () => {
      try {
        while (!this._closed) {
          const { done, value } = await r.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (!line.trim()) continue;
            if (this._closed) return;
            this.emit('message', Buffer.from(line, 'utf8'), false);
          }
          if (buf.length > 64 * 1024 * 1024) buf = ''; // 异常客户端保护（放宽以允许长文本）
        }
      } catch (_) { /* 关闭时读会抛错，忽略 */ }
      // 客户端控制流结束（断开/退出）→ 立即结束本连接，保证 close 事件一定触发
      this._finish();
    })();
  }

  _writeVideo(frame) {
    const writer = this._videoWriter;
    if (!writer) return;
    this._pendingBytes += frame.length;
    let p;
    try {
      p = writer.write(frame);
    } catch (err) {
      this._pendingBytes -= frame.length;
      this._fail(err);
      return;
    }
    Promise.resolve(p).then(
      () => { this._pendingBytes = Math.max(0, this._pendingBytes - frame.length); },
      (err) => {
        this._pendingBytes = Math.max(0, this._pendingBytes - frame.length);
        this._fail(err);
      }
    );
  }

  _queueVideo(frame) {
    if (this._videoWriter) { this._writeVideo(frame); return; }
    // 视频流还没建好时先缓存；超过上限丢帧（重连后首个关键帧会重新同步）
    this._videoQueue.push(frame);
    this._pendingBytes += frame.length;
    while (this._pendingBytes > MAX_VIDEO_QUEUE_BYTES && this._videoQueue.length > 1) {
      const dropped = this._videoQueue.shift();
      this._pendingBytes = Math.max(0, this._pendingBytes - dropped.length);
    }
  }

  /**
   * 发送音频帧（与 WebSocket 二进制帧相同的负载格式：[1B flag=3][8B tsUs][Opus]）。
   * 走单独的服务端单向流（首次发送时创建），不与视频流共享顺序；积压过多时丢弃旧包保证低延迟。
   */
  sendAudio(payload) {
    if (this.readyState !== 1) return false;
    if (this._audioPendingBytes > 96 * 1024) return false;
    if (this._audioWriter) {
      this._writeAudio(payload);
      return true;
    }
    if (this._audioQueue.length >= 200) this._audioQueue.shift();
    this._audioQueue.push(payload);
    if (!this._audioOpening) {
      this._audioOpening = true;
      this._openAudioStream().catch(() => { this._audioOpening = false; });
    }
    return true;
  }

  _openAudioStream() {
    return this.session.createUnidirectionalStream().then((stream) => {
      this._audioOpening = false;
      if (this._closed) {
        try { stream.abort().catch(() => {}); } catch (_) { /* ignore */ }
        return;
      }
      const writer = stream.getWriter();
      this._audioWriter = writer;
      try { if (writer.closed && typeof writer.closed.catch === 'function') writer.closed.catch(() => {}); } catch (_) { /* ignore */ }
      const queued = this._audioQueue;
      this._audioQueue = [];
      for (const payload of queued) this._writeAudio(payload);
    });
  }

  _writeAudio(payload) {
    const writer = this._audioWriter;
    if (!writer) return;
    const frame = Buffer.allocUnsafe(4 + payload.length);
    frame.writeUInt32LE(payload.length, 0);
    payload.copy(frame, 4);
    this._audioPendingBytes += frame.length;
    let p;
    try {
      p = writer.write(frame);
    } catch (_) {
      this._audioPendingBytes = Math.max(0, this._audioPendingBytes - frame.length);
      return;
    }
    Promise.resolve(p).then(
      () => { this._audioPendingBytes = Math.max(0, this._audioPendingBytes - frame.length); },
      () => { this._audioPendingBytes = Math.max(0, this._audioPendingBytes - frame.length); }
    );
  }

  /**
   * 与 WebSocket.send 兼容：字符串=控制消息（JSON），二进制=视频帧
   * @param {string|Buffer|Uint8Array} data
   */
  send(data) {
    if (this.readyState !== 1) return;
    if (typeof data === 'string') {
      const writer = this._ctrlWriter;
      if (!writer) return;
      const chunk = Buffer.from(data + '\n', 'utf8');
      this._ctrlChain = this._ctrlChain
        .then(() => writer.write(chunk))
        .catch(() => {});
      return;
    }
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const frame = Buffer.allocUnsafe(4 + payload.length);
    frame.writeUInt32LE(payload.length, 0);
    payload.copy(frame, 4);
    this._queueVideo(frame);
  }

  close(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    const closeCode = Number(code) || 0;
    const closeReason = String(reason || '');
    // 先给控制流里已排队的消息（例如 kicked）一点发送时间，再关闭 QUIC 会话：
    // QUIC 的控制流数据与连接关闭不保证顺序，立即关闭可能让 kicked 消息来不及送达
    setTimeout(() => {
      try { this.session.close({ closeCode, reason: closeReason }); } catch (_) { /* ignore */ }
    }, 120);
    // 主动关闭也保证触发 close 事件（与 WebSocket 行为一致）
    setTimeout(() => this._finish(), 60);
  }

  _fail(err) {
    if (this._closed) return;
    try { this.emit('error', err || new Error('webtransport error')); } catch (_) { /* ignore */ }
    this._finish();
  }

  _finish() {
    if (this._closed) return;
    this._closed = true;
    this.readyState = 3;
    this._pendingBytes = 0;
    this._videoQueue = [];
    this._audioQueue = [];
    this._audioWriter = null;
    this._audioPendingBytes = 0;
    if (this._closeEmitted) return;
    this._closeEmitted = true;
    this.emit('close');
  }
}

/**
 * 启动 WebTransport（QUIC）服务
 * @param {object} opts
 * @param {number} opts.port UDP 端口
 * @param {string} opts.cert 证书 PEM 内容
 * @param {string} opts.key 私钥 PEM 内容
 * @param {(ctx: {url: URL, ip: string, header: object}) => ({ok: boolean, status?: number})} opts.onRequest 鉴权
 * @param {(peer: WtPeer, req: object, url: URL) => void} opts.onSession 新会话回调（等价于 onPlayerSocket）
 */
async function createWtServer(opts) {
  const mod = await import('@fails-components/webtransport');
  const { Http3Server } = mod;
  const server = new Http3Server({
    port: opts.port,
    host: '0.0.0.0',
    secret: crypto.randomBytes(16).toString('hex'),
    cert: opts.cert,
    privKey: opts.key,
    defaultDatagramsReadableMode: 'bytes',
  });

  // 会话建立前先鉴权：解析 :path、来源 IP、Origin，返回 200 或拒绝状态码
  server.setRequestCallback(async (args) => {
    try {
      const header = (args && args.header) || {};
      const rawPath = String(header[':path'] || '');
      let url;
      try {
        url = new URL(rawPath, 'https://localhost');
      } catch (_) {
        return { status: 400, path: WT_PATH };
      }
      if (url.pathname !== WT_PATH) return { status: 404, path: url.pathname };
      let res;
      try {
        // 注意：库的 requestCallback 只拿得到 header（拿不到来源 IP），IP 绑定类校验放到 onSession 里做
        res = await opts.onRequest({ url, header });
      } catch (err) {
        log.warn('wt auth error:', err && err.message);
        res = { ok: false, status: 500 };
      }
      if (!res || !res.ok) return { status: (res && res.status) || 403, path: url.pathname };
      return { status: 200, path: WT_PATH, header, userData: { url: rawPath } };
    } catch (err) {
      log.warn('wt request callback error:', err && err.message);
      return { status: 500, path: WT_PATH };
    }
  });

  const sessionStream = server.sessionStream(WT_PATH);
  const reader = sessionStream.getReader();
  (async () => {
    try {
      while (true) {
        const { done, value: session } = await reader.read();
        if (done) break;
        handleSession(session).catch((err) => log.warn('wt session error:', err && err.message));
      }
    } catch (err) {
      log.warn('wt session reader stopped:', err && err.message);
    }
  })();

  async function handleSession(session) {
    const ud = session.userData || {};
    // 来源 IP：库在会话对象上给出 "ip:port"（IPv6 为 "[ip]:port"）
    const peerAddr = String(session.peerAddress_ || '');
    let ip = peerAddr;
    const m6 = /^\[([^\]]+)\]:\d+$/.exec(peerAddr);
    if (m6) ip = m6[1];
    else {
      const i = peerAddr.lastIndexOf(':');
      if (i > 0) ip = peerAddr.slice(0, i);
    }
    const req = { socket: { remoteAddress: ip }, headers: {} };
    let url;
    try {
      url = new URL(String(ud.url || WT_PATH), 'https://localhost');
    } catch (_) {
      url = new URL(WT_PATH, 'https://localhost');
    }
    try {
      await session.ready;
    } catch (err) {
      log.warn('wt session not ready:', err && err.message);
      return;
    }
    const peer = new WtPeer(session, ud);
    session.closed.then(() => peer._finish(), () => peer._finish());
    try {
      await peer.init();
    } catch (err) {
      log.warn('wt init failed:', err && err.message);
      try { session.close({ closeCode: 0, reason: '' }); } catch (_) { /* ignore */ }
      return;
    }
    try {
      opts.onSession(peer, req, url);
    } catch (err) {
      log.error('wt onSession error:', err);
      peer.close(1011, 'server error');
    }
  }

  server.startServer();
  await Promise.race([
    server.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('webtransport start timeout')), 6000)),
  ]);

  return {
    server,
    stop() {
      try { server.stopServer(); } catch (_) { /* ignore */ }
    },
    updateCert(certPem, keyPem) {
      try { server.updateCert(certPem, keyPem, false); return true; } catch (_) { return false; }
    },
  };
}

module.exports = {
  createWtServer, WtPeer, WT_PATH,
  encodeMoveDatagram, encodeMoveRelDatagram, decodeInputDatagram,
};
