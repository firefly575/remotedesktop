'use strict';
/**
 * 萤火云游戏 · 桌面采集与 H.264 编码
 * ffmpeg(gdigrab 抓屏区间 + draw_mouse 叠加指针 → libx264 超低延迟 baseline) → pipe:1 Annex-B
 * 解析出每个访问单元(Access Unit)，通过事件 'frame' 交给 WebSocket 推给玩家轻端。
 */
const { spawn, spawnSync } = require('child_process');
const { EventEmitter } = require('events');
const path = require('path');
const { FFMPEG_PATH, log } = require('./util');
const displays = require('./displays');

const START4 = Buffer.from([0, 0, 0, 1]);
const THREE = Buffer.from([0, 0, 1]);

// ---------------------------------------------------------------- 采集引擎（gdigrab / ddagrab）
// 默认使用 gdigrab（CPU GDI 抓指定区域）：实测本机 1920x1080 虚拟屏 → 960x540@30 稳定 29~30fps。
// ddagrab（DXGI Desktop Duplication）虽然抓帧本身能到 30fps，但 hwdownload（GPU→CPU 回读）在这台机器上
// 只有约 4~11fps（4K 4fps / 1080p 10fps，且和游戏抢占 GPU），会导致画面一顿一顿、甚至像卡死；
// 因此 auto 默认走 gdigrab，只有显式配置 captureEngine=ddagrab 时才使用 ddagrab。
// ddagrab 的 offset_x/offset_y 是相对「单个 DXGI output（显示器）」的局部坐标，
// 所以先探测 DXGI 输出列表（output_idx + 分辨率），再按显示器矩形匹配。
// 任何探测失败/启动失败都会自动退回 gdigrab（config.capture.engine = auto|ddagrab|gdigrab）。
let dxgiOutputs = null;      // [{ idx, width, height }]
let dxgiProbeAt = 0;
let ddagrabBrokenUntil = 0;  // ddagrab 失败后的冷却截止时间（期间退回 gdigrab）

// 同步探测 DXGI 输出列表（每个输出约 0.2s；仅在首次/过期 5 分钟时执行一次）。
// framerate 用 100 让 ffmpeg 立即吐出首帧，否则 framerate=1 要等 1s。
function probeDxgiOutputs() {
  const found = [];
  for (let i = 0; i < 4; i++) {
    let r;
    try {
      r = spawnSync(FFMPEG_PATH, [
        '-hide_banner', '-loglevel', 'debug', '-nostdin',
        '-f', 'lavfi', '-i', `ddagrab=output_idx=${i}:framerate=100`,
        '-frames:v', '1', '-f', 'null', '-',
      ], { encoding: 'utf8', timeout: 2500, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    } catch (_) { break; }
    const err = (r && r.stderr) || '';
    const m = new RegExp(`Opened dxgi output ${i} with dimensions (\\d+)x(\\d+)`).exec(err);
    if (!m) break;
    found.push({ idx: i, width: Number(m[1]), height: Number(m[2]) });
  }
  if (found.length) { dxgiOutputs = found; dxgiProbeAt = Date.now(); }
  return found;
}

function getDxgiOutputs() {
  const now = Date.now();
  if (!dxgiOutputs || now - dxgiProbeAt > 5 * 60 * 1000) probeDxgiOutputs();
  return dxgiOutputs;
}

// 服务启动后预热一次，避免首个客户端连接时同步探测阻塞事件循环
setTimeout(() => { try { getDxgiOutputs(); } catch (_) { /* ignore */ } }, 1500).unref();

// H.264 Baseline Profile 等级表（按宏块数、宏块率与码率选择最低可用 level）
// 720p@60 需要 3.2；1080p@30 需要 4.0；1080p@45/60 需要 4.2。
const H264_LEVELS = [
  { name: '3.0', idc: '1E', maxFs: 1620, maxMbps: 40500, maxBr: 10000 },
  { name: '3.1', idc: '1F', maxFs: 3600, maxMbps: 108000, maxBr: 14000 },
  { name: '3.2', idc: '20', maxFs: 5120, maxMbps: 216000, maxBr: 20000 },
  { name: '4.0', idc: '28', maxFs: 8192, maxMbps: 245760, maxBr: 20000 },
  { name: '4.1', idc: '29', maxFs: 8192, maxMbps: 245760, maxBr: 50000 },
  { name: '4.2', idc: '2A', maxFs: 8704, maxMbps: 522240, maxBr: 50000 },
  { name: '5.0', idc: '32', maxFs: 22080, maxMbps: 589824, maxBr: 135000 },
  { name: '5.1', idc: '33', maxFs: 36864, maxMbps: 983040, maxBr: 240000 },
];

function h264ProfileFor(width, height, fps, bitrate) {
  const w = Math.max(16, parseInt(width, 10) || 1280);
  const h = Math.max(16, parseInt(height, 10) || 720);
  const f = Math.max(1, parseInt(fps, 10) || 30);
  const br = Math.max(1, parseInt(bitrate, 10) || 6000);
  const mbs = Math.ceil(w / 16) * Math.ceil(h / 16);
  const mbps = mbs * f;
  const lv = H264_LEVELS.find((l) => mbs <= l.maxFs && mbps <= l.maxMbps && br <= l.maxBr) || H264_LEVELS[H264_LEVELS.length - 1];
  return {
    level: lv.name,
    codec: `avc1.42C0${lv.idc}`,
  };
}

function validRect(r) {
  return !!(r && typeof r === 'object'
    && Number.isFinite(r.left) && Number.isFinite(r.top)
    && Number.isFinite(r.width) && Number.isFinite(r.height)
    && r.width >= 64 && r.height >= 64);
}

/** 采集源特征串：窗口模式=窗口矩形；桌面模式=显示器矩形（物理/虚拟） */
function makeSig(s) {
  if (s.mode === 'desktop') {
    const r = s.desktopRect;
    return r
      ? `desktop:${s.desktopTarget || 'primary'}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}`
      : 'desktop';
  }
  const r = s.windowRect;
  return r ? `window:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}` : '';
}

/**
 * FLV 解复用器：把 ffmpeg `-f flv` 的输出还原为「一帧一个 Annex-B 访问单元」。
 * 为什么不用 `-f h264`(Annex-B) 直接切 AUD：Annex-B 必须看到「下一帧」的 AUD 才能确认当前帧结束，
 * 会固定多等 1 帧（30fps 约 33ms）才把当前帧发出去；FLV 每个 tag 就是一帧，零等待，
 * 而且时间戳记在帧真正输出的时刻，客户端 HUD 的延迟才真实。
 */
class FlvDemuxer {
  constructor(onFrame) {
    this.onFrame = onFrame;
    this.buf = Buffer.alloc(0);
    this.started = false;
    this.sps = null;
    this.pps = null;
    this.nalLenSize = 4;
  }

  push(chunk) {
    if (!chunk || !chunk.length) return;
    const buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    let off = 0;
    if (!this.started) {
      if (buf.length < 13) { this.buf = buf; return; }
      if (buf[0] !== 0x46 || buf[1] !== 0x4c || buf[2] !== 0x56) {
        // 不是 FLV 头：丢弃，避免异常数据无限增长
        this.buf = Buffer.alloc(0);
        return;
      }
      off = 13; // 9 字节文件头 + 4 字节 PreviousTagSize0
      this.started = true;
    }
    while (buf.length - off >= 11) {
      const tagType = buf[off];
      const dataSize = (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3];
      const total = 11 + dataSize + 4;
      if (buf.length - off < total) break;
      if (tagType === 9 && dataSize > 5) {
        this._videoTag(buf.subarray(off + 11, off + 11 + dataSize));
      }
      off += total;
    }
    this.buf = off >= buf.length ? Buffer.alloc(0) : buf.subarray(off);
  }

  _videoTag(d) {
    const codec = d[0] & 0x0f;
    if (codec !== 7) return; // 只处理 H.264/AVC
    const frameType = d[0] >> 4;
    const pktType = d[1];
    if (pktType === 0) { this._config(d.subarray(5)); return; } // AVC sequence header
    if (pktType !== 1) return; // 2=end of sequence
    const nals = [];
    let p = 5;
    while (p + this.nalLenSize <= d.length) {
      let len = 0;
      for (let i = 0; i < this.nalLenSize; i++) len = len * 256 + d[p + i];
      p += this.nalLenSize;
      if (len <= 0 || p + len > d.length) break;
      nals.push(d.subarray(p, p + len));
      p += len;
    }
    if (!nals.length) return;
    const key = frameType === 1;
    const useCfg = !!(key && this.sps && this.pps);
    const out = [];
    if (useCfg) out.push(this.sps, this.pps);
    for (const n of nals) {
      const t = n[0] & 0x1f;
      if (t === 9) continue; // AUD 对解码无用
      if (useCfg && (t === 7 || t === 8)) continue; // 统一用配置里的 SPS/PPS，避免重复
      out.push(n);
    }
    if (!out.length) return;
    const parts = [];
    for (const n of out) parts.push(START4, n);
    this.onFrame(Buffer.concat(parts), key);
  }

  _config(rec) {
    if (rec.length < 7) return;
    this.nalLenSize = (rec[4] & 0x03) + 1;
    let p = 5;
    const numSps = rec[p] & 0x1f;
    p += 1;
    for (let i = 0; i < numSps; i++) {
      if (p + 2 > rec.length) return;
      const len = (rec[p] << 8) | rec[p + 1];
      p += 2;
      if (len <= 0 || p + len > rec.length) return;
      this.sps = Buffer.from(rec.subarray(p, p + len));
      p += len;
    }
    if (p >= rec.length) return;
    const numPps = rec[p];
    p += 1;
    for (let i = 0; i < numPps; i++) {
      if (p + 2 > rec.length) return;
      const len = (rec[p] << 8) | rec[p + 1];
      p += 2;
      if (len <= 0 || p + len > rec.length) return;
      this.pps = Buffer.from(rec.subarray(p, p + len));
      p += len;
    }
  }
}

/** 把字节流切分为 NAL 单元（返回不含起始码的 NAL 负载） */
class AnnexBParser {
  constructor() {
    this.buf = Buffer.alloc(0);
  }

  push(chunk) {
    if (!chunk || !chunk.length) return [];
    const buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const nals = [];
    let lastStart = -1; // 当前（最后一个）起始码的位置
    let payloadStart = -1;
    let cur = 0;
    let idx;
    while ((idx = buf.indexOf(THREE, cur)) !== -1) {
      let sc = idx;
      if (sc > 0 && buf[sc - 1] === 0) sc -= 1; // 4 字节起始码 00 00 00 01
      if (lastStart !== -1 && sc > payloadStart) {
        nals.push(buf.subarray(payloadStart, sc));
      }
      lastStart = sc;
      payloadStart = idx + 3;
      cur = idx + 3;
    }
    if (lastStart === -1) {
      // 还没见到起始码：只保留尾巴，防止异常流撑爆内存
      this.buf = buf.length > 4096 ? buf.subarray(buf.length - 3) : buf;
    } else {
      this.buf = buf.subarray(lastStart);
    }
    return nals;
  }
}

class StreamEncoder extends EventEmitter {
  constructor(getSettings) {
    super();
    this.getSettings = getSettings; // () => {width,height,fps,bitrate,cursor}
    this.proc = null;
    this.parser = null;
    this.running = false;
    this.stopping = false;
    this.restartTimer = null;
    this.lastError = '';
    this.lastExit = '';
    this.startedAt = 0;
    this.fpsEma = 0;
    this.lastFrameAt = 0;
    this.framesEncoded = 0;
    this.lastTs = 0;
    this._crashTimes = [];
    this.currentWindowTitle = ''; // 记录当前正在采集的窗口标题
    this.currentCaptureSig = '';  // 记录当前采集源特征（hwnd + 客户区矩形）
    this.engine = '';             // 当前实际使用的采集引擎：ddagrab / gdigrab
    this.currentSrc = '';         // 当前采集源描述（日志/状态用）
  }

  settings() {
    const s = this.getSettings() || {};
    const width = Math.max(640, Math.min(1920, (parseInt(s.width, 10) || 1280) & ~1));
    const height = Math.max(360, Math.min(1080, (parseInt(s.height, 10) || 720) & ~1));
    const fps = Math.max(15, Math.min(60, parseInt(s.fps, 10) || 30));
    const bitrate = Math.max(500, Math.min(20000, parseInt(s.bitrate, 10) || 6000));
    const profile = h264ProfileFor(width, height, fps, bitrate);
    return {
      width,
      height,
      fps,
      bitrate,
      profile,
      level: profile.level,
      codec: profile.codec,
      cursor: s.cursor === true,
      mode: s.mode === 'desktop' ? 'desktop' : 'game',
      desktopTarget: s.mode === 'desktop' ? (s.desktopTarget || 'physical') : '',
      windowTitle: (s.windowTitle && String(s.windowTitle).trim()) || '',
      // 游戏模式采集「窗口客户区在屏幕上的矩形」；句柄/标题会变，矩形由 server 每次实时计算
      windowRect: s.windowRect && typeof s.windowRect === 'object'
        && Number.isFinite(s.windowRect.left) && Number.isFinite(s.windowRect.top)
        && Number.isFinite(s.windowRect.width) && Number.isFinite(s.windowRect.height)
        && s.windowRect.width >= 64 && s.windowRect.height >= 64
        ? s.windowRect : null,
      // 控制电脑模式：采集所选显示器（物理桌面 / 虚拟桌面）的整屏矩形
      desktopRect: s.mode === 'desktop' && validRect(s.desktopRect) ? s.desktopRect : null,
      // 采集引擎：auto（默认 gdigrab；本机 ddagrab 的 GPU 回读只有 4~11fps）/ ddagrab / gdigrab
      captureEngine: (s.captureEngine === 'gdigrab' || s.captureEngine === 'ddagrab') ? s.captureEngine : 'auto',
    };
  }

  /**
   * 计算 ddagrab 采集目标：匹配显示器 → DXGI output_idx，并把采集区域换算成该显示器内的局部坐标
   * @returns {{idx:number,x:number,y:number,w:number,h:number}|null}
   */
  _ddagrabTarget(s) {
    if (Date.now() < ddagrabBrokenUntil) return null;
    const outputs = getDxgiOutputs();
    if (!outputs || !outputs.length) return null;
    let list;
    try { list = displays.listMonitors(); } catch (_) { return null; }
    if (!list || !list.length) return null;
    let rect = null;
    if (s.mode === 'game') {
      if (!s.windowRect) return null;
      rect = s.windowRect;
    } else if (s.desktopRect) {
      rect = s.desktopRect;
    }
    let mon = null;
    if (rect) {
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      mon = list.find((m) => cx >= m.left && cx < m.left + m.width && cy >= m.top && cy < m.top + m.height) || null;
    } else {
      // 桌面模式没拿到显示器矩形：抓主屏整屏
      mon = list.find((m) => m.primary) || list[0];
      rect = { left: mon.left, top: mon.top, width: mon.width, height: mon.height };
    }
    if (!mon) return null;
    // 同分辨率显示器可能有多个：只在唯一匹配时使用 ddagrab，避免抓错屏
    const matches = outputs.filter((o) => o.width === mon.width && o.height === mon.height);
    if (matches.length !== 1) return null;
    const idx = matches[0].idx;
    let x = Math.round(rect.left - mon.left);
    let y = Math.round(rect.top - mon.top);
    let w = Math.round(rect.width);
    let h = Math.round(rect.height);
    // 对齐到偶数（yuv420p 要求；偏移按偶数向下取整后补偿宽度）
    const x2 = Math.max(0, Math.floor(x / 2) * 2);
    const y2 = Math.max(0, Math.floor(y / 2) * 2);
    w += x - x2;
    h += y - y2;
    x = x2; y = y2;
    w = Math.min(mon.width - x, w);
    h = Math.min(mon.height - y, h);
    w = Math.max(2, Math.floor(w / 2) * 2);
    h = Math.max(2, Math.floor(h / 2) * 2);
    if (w < 64 || h < 64) return null;
    return { idx, x, y, w, h };
  }

  /** 返回 { args, engine, src }；游戏模式找不到窗口时返回 null（绝不回退整屏） */
  buildArgs() {
    const s = this.settings();
    // 关键帧间隔缩短到约 1.2 秒：客户端解码异常/重建解码器时只需等下一个关键帧即可恢复，
    // 不再需要请求服务端重启 ffmpeg（重启一次画面会冻结 0.5~1.5 秒）。
    const gop = Math.max(15, Math.min(300, Math.round(s.fps * 1.2)));
    const minKeyint = Math.max(8, Math.floor(s.fps / 2));
    const encodeTail = [
      '-an',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      '-profile:v', 'baseline', '-level', s.level,
      '-g', String(gop), '-bf', '0',
      '-b:v', `${s.bitrate}k`, '-maxrate', `${s.bitrate}k`, '-bufsize', `${Math.round(s.bitrate * 1.0)}k`,
      '-x264-params', `aud=1:repeat-headers=1:keyint=${gop}:min-keyint=${minKeyint}:scenecut=0:sync-lookahead=0:rc-lookahead=0`,
      '-flush_packets', '1',
      '-f', 'flv', '-flvflags', 'no_duration_filesize', 'pipe:1',
    ];
    const vf = `scale=${s.width}:${s.height}:force_original_aspect_ratio=decrease:flags=fast_bilinear,` +
      `pad=${s.width}:${s.height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`;

    // 游戏模式必须有窗口矩形
    if (s.mode === 'game' && !s.windowRect) return null;

    // 1) ddagrab 仅在显式配置 captureEngine=ddagrab 时使用（本机 GPU 回读太慢，默认不用）
    if (s.captureEngine === 'ddagrab') {
      const d = this._ddagrabTarget(s);
      if (d) {
        const filter = `ddagrab=output_idx=${d.idx}:framerate=${s.fps}:draw_mouse=${s.cursor ? 1 : 0}` +
          `:video_size=${d.w}x${d.h}:offset_x=${d.x}:offset_y=${d.y},hwdownload,format=bgra`;
        const src = s.mode === 'game'
          ? `窗口 ${d.w}x${d.h} @${d.x},${d.y}(out${d.idx}) "${s.windowTitle}"`
          : `整屏(${s.desktopTarget || 'physical'} out${d.idx} ${d.w}x${d.h})`;
        return {
          engine: 'ddagrab',
          src,
          args: [
            '-hide_banner', '-loglevel', 'error', '-nostdin',
            '-f', 'lavfi', '-i', filter,
            '-vf', vf,
            ...encodeTail,
          ],
        };
      }
    }

    // 2) gdigrab（CPU GDI 抓屏）：兼容旧环境 / 显示器无法匹配 DXGI 输出 / ddagrab 失败时回退
    if (s.mode === 'game') {
      const r = s.windowRect;
      // yuv420p 要求偶数宽高
      const cw = Math.max(2, Math.floor(r.width) & ~1);
      const ch = Math.max(2, Math.floor(r.height) & ~1);
      // 注意：gdigrab 的选项必须写在 -i 之前。desktop 源 + 偏移/尺寸 = 只抓客户区，
      // 不再用 title= 精确匹配（标题带空格/动态变化会让 ffmpeg 直接 I/O error）。
      return {
        engine: 'gdigrab',
        src: `窗口 ${Math.round(r.width)}x${Math.round(r.height)} @${Math.round(r.left)},${Math.round(r.top)} "${s.windowTitle}"`,
        args: [
          '-hide_banner', '-loglevel', 'error', '-nostdin',
          '-framerate', String(s.fps),
          '-f', 'gdigrab', '-draw_mouse', s.cursor ? '1' : '0',
          '-offset_x', String(Math.round(r.left)),
          '-offset_y', String(Math.round(r.top)),
          '-video_size', `${cw}x${ch}`,
          '-i', 'desktop',
          '-vf', vf,
          ...encodeTail,
        ],
      };
    }

    // 控制电脑模式：采集所选显示器（物理桌面 / 虚拟桌面）整屏矩形。
    // 用 gdigrab 按屏幕偏移截取指定显示器，物理屏和虚拟屏（扩展桌面区域）都能准确抓取。
    const dr = s.desktopRect;
    if (dr) {
      const cw = Math.max(2, Math.floor(dr.width) & ~1);
      const ch = Math.max(2, Math.floor(dr.height) & ~1);
      return {
        engine: 'gdigrab',
        src: `整屏(${s.desktopTarget || 'physical'} ${Math.round(dr.left)},${Math.round(dr.top)} ${Math.round(dr.width)}x${Math.round(dr.height)})`,
        args: [
          '-hide_banner', '-loglevel', 'error', '-nostdin',
          '-framerate', String(s.fps),
          '-f', 'gdigrab', '-draw_mouse', s.cursor ? '1' : '0',
          '-offset_x', String(Math.round(dr.left)),
          '-offset_y', String(Math.round(dr.top)),
          '-video_size', `${cw}x${ch}`,
          '-i', 'desktop',
          '-vf', vf,
          ...encodeTail,
        ],
      };
    }
    // 没拿到显示器矩形时退回 ddagrab 主屏采集
    const filter = `ddagrab=output_idx=0:framerate=${s.fps}:draw_mouse=${s.cursor ? 1 : 0},` +
      `hwdownload,format=bgra`;
    return {
      engine: 'ddagrab',
      src: '整屏(主屏 ddagrab)',
      args: [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        '-f', 'lavfi', '-i', filter,
        '-vf', vf,
        ...encodeTail,
      ],
    };
  }

  start() {
    if (this.proc) return;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.stopping = false;
    this.parser = new FlvDemuxer((data, key) => this._emitFrame(data, key));
    const s = this.settings();
    this.currentWindowTitle = s.windowTitle || ''; // 记录本次采集的窗口
    const sig = makeSig(s);
    const built = this.buildArgs();
    if (!built) {
      this.currentCaptureSig = '';
      this.lastError = '游戏窗口尚未找到，已暂停采集（不会串流整个桌面）';
      log.warn(this.lastError);
      return;
    }
    const { args, engine, src } = built;
    this.currentCaptureSig = sig;
    this.engine = engine;
    this.currentSrc = src;
    let proc;
    try {
      proc = spawn(FFMPEG_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      this.lastError = '无法启动 ffmpeg: ' + err.message;
      log.error(this.lastError);
      return;
    }
    this.proc = proc;
    this.running = true;
    this.startedAt = Date.now();
    this.lastError = '';
    this.lastExit = '';
    let stderrTail = '';
    proc.stdout.on('data', (chunk) => this._onData(chunk));
    proc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1200);
    });
    proc.on('error', (err) => {
      this.lastError = 'ffmpeg 启动失败: ' + err.message;
      log.error(this.lastError);
    });
    proc.on('exit', (code, signal) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.running = false;
      const tail = stderrTail.trim();
      this.lastExit = tail.split('\n').slice(-3).join(' | ');
      if (tail) this.lastError = tail.split('\n').slice(-2).join(' | ');
      if (this.stopping) {
        this.emit('exit', { code, signal });
        return;
      }
      log.warn('ffmpeg 意外退出', `code=${code}`, this.lastExit || '');
      // ddagrab（DXGI Desktop Duplication）在锁屏/驱动异常/显示器热插拔时可能直接退出：
      // 冷却 60s 并立即用 gdigrab 重启，避免反复失败卡死画面。
      if (engine === 'ddagrab') {
        ddagrabBrokenUntil = Date.now() + 60000;
        log.warn('ddagrab 采集失败，60s 内退回 gdigrab');
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          if (!this.stopping && !this.proc) this.start();
        }, 200);
        this.emit('exit', { code, signal });
        return;
      }
      // 崩溃自恢复：短时间内反复失败则退避
      const now = Date.now();
      this._crashTimes = this._crashTimes.filter((t) => now - t < 15000);
      this._crashTimes.push(now);
      const delay = this._crashTimes.length >= 3 ? 3000 : 600;
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (!this.stopping && !this.proc) this.start();
      }, delay);
      this.emit('exit', { code, signal });
    });
    log.info(`encoder started ${s.width}x${s.height}@${s.fps} ${s.bitrate}kbps level=${s.level} cursor=${s.cursor} engine=${engine} capture=${src}`);
  }

  stop() {
    this.stopping = true;
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const proc = this.proc;
    this.proc = null;
    this.running = false;
    this.parser = null;
    if (proc) {
      try {
        proc.kill();
      } catch (_) { /* ignore */ }
    }
  }

  restart() {
    const wasRunning = !!this.proc;
    this.stop();
    // stop() 会把 stopping 设为 true；这里恢复为 false，让重启定时器可以执行，
    // 同时 close 时再次调用的 stop() 仍能取消这个定时器，避免无客户端时遗留 ffmpeg。
    this.stopping = false;
    if (wasRunning) {
      // 稍等旧进程退出后再起，避免两个采集进程抢占（kill 后进程很快退出，30ms 足够）
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        this.restartTimer = null;
        if (!this.stopping && !this.proc) this.start();
      }, 30);
    } else {
      this.start();
    }
  }

  stats() {
    const s = this.settings(); // 只解析一次（getSettings 里可能要做窗口枚举）
    const running = this.running && this.proc;
    return {
      running: !!running,
      targetFps: s.fps,
      fps: Math.round(this.fpsEma * 10) / 10,
      frames: this.framesEncoded,
      width: s.width,
      height: s.height,
      bitrate: s.bitrate,
      cursor: s.cursor,
      level: s.level,
      codec: s.codec,
      captureMode: s.mode === 'desktop' ? 'desktop' : (s.windowRect ? 'window' : 'waiting'),
      engine: this.engine || '',
      captureSrc: this.currentSrc || '',
      desktopTarget: s.desktopTarget || '',
      desktopRect: s.desktopRect || null,
      windowTitle: this.currentWindowTitle || '',
      windowRect: s.windowRect || null,
      startedAt: this.startedAt || null,
      error: this.lastError || '',
      lastExit: this.lastExit || '',
    };
  }

  // ------------------------------------------------------------ 内部

  _onData(chunk) {
    if (this.parser) this.parser.push(chunk);
  }

  _emitFrame(data, key) {
    const now = Date.now();
    if (this.lastFrameAt) {
      const dt = now - this.lastFrameAt;
      if (dt > 0) {
        const inst = 1000 / dt;
        this.fpsEma = this.fpsEma <= 0 ? inst : this.fpsEma * 0.88 + inst * 0.12;
      }
    }
    this.lastFrameAt = now;
    this.framesEncoded += 1;
    // 微秒级时间戳：用「Unix 纪元微秒」（≈ performance.timeOrigin + performance.now()），
    // 客户端可用它直接算出每帧从编码输出到送达的延迟（配合 ping/pong 的时钟偏移）。
    let tsUs = Math.round((performance.timeOrigin + performance.now()) * 1000);
    if (tsUs <= this.lastTs) tsUs = this.lastTs + 1000;
    this.lastTs = tsUs;
    this.emit('frame', { data, key, tsUs });
  }
}

module.exports = { StreamEncoder, FlvDemuxer, AnnexBParser, h264ProfileFor, makeSig };
