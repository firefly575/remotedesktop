'use strict';
/**
 * FIREFLY 主机声音采集 · 渲染进程
 *   getDisplayMedia(audio) → AudioWorklet(切 20ms PCM) → WebCodecs AudioEncoder(Opus 48k 立体声)
 *   → 本机 WebSocket(ws://127.0.0.1) 发给 host/server.js
 *
 * 上行协议（本机回环，仅 127.0.0.1）：
 *   文本帧 JSON：{ t:'config', codec:'opus', sampleRate, channels, description(base64 OpusHead), bitrate }
 *                { t:'stats', ... }（每 2s 一条，供服务端日志/管理后台显示）
 *   二进制帧  ：[1B type=1][4B seq][8B tsUs(double LE)][Opus 包]
 */
const fs = require('fs');
const params = new URLSearchParams(location.search);
const WS_URL = params.get('ws') || '';
const LOG_PATH = params.get('log') || '';
const MODE = params.get('mode') || 'loopbackWithMute';
const DEVICE = params.get('device') || '';
const BITRATE = parseInt(params.get('bitrate'), 10) || 64000;
const CHUNK_FRAMES = 960; // 20ms @ 48kHz
const SAMPLE_RATE = 48000;
const CHANNELS = 2;

function log(...args) {
  const line = '[' + new Date().toISOString() + '] [audiocap/renderer] ' + args.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  try { if (LOG_PATH) fs.appendFileSync(LOG_PATH, line + '\n'); } catch (_) { /* ignore */ }
}
function nowEpochUs() {
  return Math.round((performance.timeOrigin + performance.now()) * 1000);
}

let ws = null;
let wsOpen = false;
let wsRetryTimer = null;
let lastConfigMsg = '';
let encoder = null;
let audioCtx = null;
let workletNode = null;
let mediaStream = null;
let seq = 0;
let started = false;

// 统计（每 2 秒上报一次，服务端记录到日志 / 管理后台）
const stats = {
  chunks: 0, encoded: 0, sent: 0, bytes: 0, dropped: 0,
  rms: 0, peak: 0, chunkBytes: 0, chunkDurUs: 0, lastSentAt: 0,
  wsReconnects: 0, silentChunks: 0,
};

function sendJson(obj) {
  const text = JSON.stringify(obj);
  if (obj && obj.t === 'config') lastConfigMsg = text;
  if (ws && wsOpen && ws.readyState === 1) {
    try { ws.send(text); } catch (_) { /* ignore */ }
  }
}

function sendBinary(payload, tsUs) {
  if (!ws || !wsOpen || ws.readyState !== 1) { stats.dropped += 1; return; }
  const buf = new Uint8Array(13 + payload.byteLength);
  const view = new DataView(buf.buffer);
  buf[0] = 1; // type=audio packet
  view.setUint32(1, seq >>> 0, true);
  view.setFloat64(5, tsUs, true);
  buf.set(payload, 13);
  seq = (seq + 1) >>> 0;
  try {
    ws.send(buf);
    stats.sent += 1;
    stats.bytes += buf.byteLength;
    stats.lastSentAt = Date.now();
  } catch (_) {
    stats.dropped += 1;
  }
}

// ---------------- 本机 WebSocket（服务端音频接收端） ----------------
function connectWs() {
  if (!WS_URL) return;
  clearTimeout(wsRetryTimer);
  let sock;
  try {
    sock = new WebSocket(WS_URL);
  } catch (err) {
    log('ws create failed: ' + err.message);
    wsRetryTimer = setTimeout(connectWs, 1000);
    return;
  }
  sock.binaryType = 'arraybuffer';
  ws = sock;
  sock.onopen = () => {
    if (ws !== sock) return;
    wsOpen = true;
    stats.wsReconnects += 1;
    log('ws connected');
    // 重连后把编码器配置（OpusHead）重新发一遍，服务端/客户端才能解码
    if (lastConfigMsg) {
      try { sock.send(lastConfigMsg); } catch (_) { /* ignore */ }
    }
  };
  sock.onmessage = (ev) => {
    if (ws !== sock) return;
    if (typeof ev.data !== 'string') return;
    let msg = null;
    try { msg = JSON.parse(ev.data); } catch (_) { return; }
    if (msg && msg.t === 'ping') {
      try { sock.send(JSON.stringify({ t: 'pong', ts: msg.ts })); } catch (_) { /* ignore */ }
    } else if (msg && msg.t === 'quit') {
      log('quit requested by server');
      appQuitSoon();
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    wsOpen = false;
    log('ws closed, retry in 1s');
    wsRetryTimer = setTimeout(connectWs, 1000);
  };
  sock.onerror = () => { /* onclose 紧跟 */ };
}

// ---------------- 采集 + 编码 ----------------
async function acquireAudioStream() {
  // 关闭 AGC / 降噪 / 回声消除：否则 loopback / 设备采集会被自动增益「抽吸」，
  // 游戏音量忽大忽小且电平被压低（实测：默认约束下纯音电平几秒内从 0.06 掉到 0.027）
  const audioConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  if (MODE === 'device' || DEVICE) {
    // 虚拟声卡模式：按友好名找到 CABLE Output 等采集设备，直接 getUserMedia 采集
    let inputs = [];
    for (let attempt = 0; attempt < 20; attempt++) {
      let devices = [];
      try { devices = await navigator.mediaDevices.enumerateDevices(); } catch (_) { devices = []; }
      inputs = devices.filter((d) => d.kind === 'audioinput');
      const want = String(DEVICE || '').trim();
      let dev = inputs.find((d) => d.label === want)
        || inputs.find((d) => d.label && want && (d.label.includes(want) || want.includes(d.label)))
        || inputs.find((d) => /cable\s*output/i.test(d.label || ''));
      if (dev && dev.deviceId) {
        log('using capture device: ' + dev.label + ' id=' + String(dev.deviceId).slice(0, 16) + '...');
        return await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { exact: dev.deviceId }, ...audioConstraints },
          video: false,
        });
      }
      if (attempt === 0) {
        log('capture device not found yet: "' + want + '", inputs=[' + inputs.map((d) => d.label || '(no label)').join(' | ') + ']');
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new Error('audio capture device not found: ' + DEVICE);
  }
  log('requesting display media (audio only, mode=' + MODE + ')');
  return await navigator.mediaDevices.getDisplayMedia({
    audio: audioConstraints,
    video: false,
  });
}

async function startCapture() {
  if (started) return;
  started = true;
  mediaStream = await acquireAudioStream();
  const track = mediaStream.getAudioTracks()[0];
  if (!track) throw new Error('no audio track from capture');
  log('audio track ready: ' + track.label + ' settings=' + JSON.stringify(track.getSettings()));
  track.onended = () => {
    log('audio track ended (system capture stopped)');
    // 采集中断（设备切换/会话结束）：退出进程，由服务端 watchdog 重新拉起
    setTimeout(() => { appQuitSoon(); }, 300);
  };

  // 2) AudioContext + worklet
  audioCtx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
  await audioCtx.audioWorklet.addModule('capture-worklet.js');
  const src = audioCtx.createMediaStreamSource(new MediaStream([track]));
  workletNode = new AudioWorkletNode(audioCtx, 'capture-processor', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [CHANNELS],
    channelCount: CHANNELS,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: { chunkFrames: CHUNK_FRAMES, channels: CHANNELS },
  });
  // 必须连到 destination 才会被音频线程持续拉动；中间串一个 0 增益节点，不产生任何本地回声
  const zero = audioCtx.createGain();
  zero.gain.value = 0;
  src.connect(workletNode);
  workletNode.connect(zero);
  zero.connect(audioCtx.destination);
  await audioCtx.resume();
  log('audio context running state=' + audioCtx.state + ' rate=' + audioCtx.sampleRate + ' baseLatency=' + audioCtx.baseLatency);

  // 3) Opus 编码器
  encoder = new AudioEncoder({
    output: (chunk, meta) => {
      try {
        if (meta && meta.decoderConfig) {
          const dc = meta.decoderConfig;
          if (dc.description && !lastConfigMsg) {
            const desc = dc.description;
            const bytes = desc instanceof ArrayBuffer ? new Uint8Array(desc) : new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
            sendJson({
              t: 'config',
              codec: 'opus',
              sampleRate: dc.sampleRate || SAMPLE_RATE,
              channels: dc.numberOfChannels || CHANNELS,
              description: Buffer.from(bytes).toString('base64'),
              bitrate: BITRATE,
            });
            log('encoder config: codec=' + dc.codec + ' sr=' + dc.sampleRate + ' ch=' + dc.numberOfChannels + ' descBytes=' + bytes.byteLength);
          }
        }
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        stats.encoded += 1;
        stats.chunkBytes = data.byteLength;
        stats.chunkDurUs = chunk.duration || 0;
        sendBinary(data, chunk.timestamp);
      } catch (err) {
        log('encoder output error: ' + err.message);
      }
    },
    error: (err) => {
      log('AudioEncoder error: ' + (err && err.message));
    },
  });
  try {
    encoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: CHANNELS, bitrate: BITRATE, opus: { frameDuration: 20000 } });
  } catch (err) {
    log('configure with opus.frameDuration failed (' + err.message + '), retry plain config');
    encoder.configure({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: CHANNELS, bitrate: BITRATE });
  }
  log('AudioEncoder configured state=' + encoder.state + ' codec=opus bitrate=' + BITRATE);

  // 4) 20ms PCM → AudioData → encode
  workletNode.port.onmessage = (ev) => {
    const m = ev.data;
    if (!m || !m.l || !m.r) return;
    stats.chunks += 1;
    stats.rms = m.rms;
    stats.peak = m.peak;
    if (m.rms < 0.00005) stats.silentChunks += 1;
    if (!wsOpen) { stats.dropped += 1; return; }
    if (!encoder || encoder.state !== 'configured') return;
    try {
      const frames = m.frames;
      const planar = new Float32Array(frames * CHANNELS);
      planar.set(m.l, 0);
      planar.set(m.r, frames);
      const ad = new AudioData({
        format: 'f32-planar',
        sampleRate: SAMPLE_RATE,
        numberOfFrames: frames,
        numberOfChannels: CHANNELS,
        timestamp: nowEpochUs(),
        data: planar,
      });
      encoder.encode(ad);
      ad.close();
    } catch (err) {
      log('encode error: ' + err.message);
    }
  };
}

function appQuitSoon() {
  try { window.close(); } catch (_) { /* ignore */ }
}

// 每 2 秒上报统计（服务端写入日志/管理后台）
setInterval(() => {
  const s = {
    t: 'stats',
    chunks: stats.chunks,
    encoded: stats.encoded,
    sent: stats.sent,
    bytes: stats.bytes,
    dropped: stats.dropped,
    rms: Math.round(stats.rms * 10000) / 10000,
    peak: Math.round(stats.peak * 1000) / 1000,
    chunkBytes: stats.chunkBytes,
    chunkDurUs: stats.chunkDurUs,
    silent: stats.silentChunks,
    wsReconnects: stats.wsReconnects,
    state: audioCtx ? audioCtx.state : 'none',
    mode: MODE,
    device: DEVICE,
  };
  stats.bytes = 0;
  stats.silentChunks = 0;
  if (ws && wsOpen && ws.readyState === 1) {
    try { ws.send(JSON.stringify(s)); } catch (_) { /* ignore */ }
  }
}, 2000);

// 启动：先连服务端（失败会自动重试），再开始采集
const startedAt = Date.now();
let lastWsOpenAt = 0;
connectWs();
startCapture().catch((err) => {
  log('startCapture failed: ' + (err && err.stack || err));
  setTimeout(() => { try { window.close(); } catch (_) { /* ignore */ } }, 500);
});

// 服务端长时间不可达（服务端崩溃/被关闭）：自行退出，释放 loopback 采集并恢复主机静音状态
setInterval(() => {
  if (wsOpen) { lastWsOpenAt = Date.now(); return; }
  const base = lastWsOpenAt || startedAt;
  if (Date.now() - base > 8000) {
    log('server unreachable for 8s, exiting');
    appQuitSoon();
  }
}, 1000);

// 页面被关闭/进程退出时释放采集（Chromium 会恢复主机端点静音状态）
window.addEventListener('beforeunload', () => {
  try { if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop()); } catch (_) { /* ignore */ }
  try { if (encoder && encoder.state !== 'closed') encoder.close(); } catch (_) { /* ignore */ }
  try { if (audioCtx) audioCtx.close(); } catch (_) { /* ignore */ }
  try { if (ws) ws.close(); } catch (_) { /* ignore */ }
});
