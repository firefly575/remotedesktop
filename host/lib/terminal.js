'use strict';
/**
 * 命令指示符（手机端独立终端）后端
 *
 * 每个 WebSocket（/ws/terminal?shell=cmd|powershell）对应一个持久化 shell 进程：
 *   - PowerShell：自建 REPL（-EncodedCommand），Invoke-Expression 在当前会话执行，变量/当前目录持久；
 *   - CMD：cmd.exe /Q /D /K，通过自定义 PROMPT 标记回传当前目录；
 *   - 画面不经过 ffmpeg / 视频通道，仅通过 WS 传输终端文本。
 *
 * 协议（JSON）：
 *   客户端 → 服务端：{ t:'cmd', s:'...' } / { t:'key', k:'ctrl+c' } / { t:'ping' }
 *   服务端 → 客户端：{ t:'ready', shell, cwd, home } / { t:'out', s:'...' }
 *                    { t:'prompt', cwd } / { t:'exit', code } / { t:'error', message }
 */
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { WebSocketServer } = require('ws');

const MAX_LINE_LEN = 8192;
const MAX_SESSIONS_HARD_LIMIT = 8;
const OUTPUT_BUFFER_CHARS = 64 * 1024;

// ---------------------------------------------------------------- 编码（CMD 跟随系统控制台代码页）

function detectConsoleEncoding() {
  if (process.platform !== 'win32') return 'utf-8';
  let cp = 936;
  try {
    const out = execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'chcp'], {
      windowsHide: true, encoding: 'latin1', timeout: 3000,
    });
    const m = /(\d{3,5})\s*$/.exec(String(out || '').trim());
    if (m) cp = parseInt(m[1], 10) || 936;
  } catch (_) { /* 默认中文 Windows */ }
  if (cp === 65001) return 'utf-8';
  if (cp === 936) return 'gbk';
  if (cp === 950) return 'big5';
  if (cp === 932) return 'shift_jis';
  if (cp === 949) return 'euc-kr';
  if (cp >= 1250 && cp <= 1258) return `windows-${cp}`;
  return 'windows-1252';
}

/** 给 CMD 生成编解码器：输出支持流式解码；输入用 TextDecoder 反查表实现编码（无需第三方依赖） */
function createCodec(label) {
  const decoder = new TextDecoder(label);
  if (label === 'utf-8') {
    return {
      label,
      decode: (buf) => decoder.decode(buf, { stream: true }),
      encode: (str) => Buffer.from(String(str), 'utf8'),
    };
  }
  const dbcs = ['gbk', 'big5', 'shift_jis', 'euc-kr'].includes(label);
  const map = new Map();
  const td = new TextDecoder(label);
  if (dbcs) {
    for (let b1 = 0x80; b1 <= 0xff; b1++) {
      for (let b2 = 0x40; b2 <= 0xff; b2++) {
        if (b2 === 0x7f) continue;
        const ch = td.decode(Uint8Array.of(b1, b2));
        if (ch.length === 1 && ch !== '\ufffd' && !map.has(ch)) map.set(ch, [b1, b2]);
      }
    }
  } else {
    for (let b = 0x80; b <= 0xff; b++) {
      const ch = td.decode(Uint8Array.of(b));
      if (ch.length === 1 && ch !== '\ufffd' && !map.has(ch)) map.set(ch, [b]);
    }
  }
  return {
    label,
    decode: (buf) => decoder.decode(buf, { stream: true }),
    encode(str) {
      const out = [];
      for (const ch of String(str)) {
        const cp = ch.codePointAt(0);
        if (cp < 0x80) { out.push(cp); continue; }
        const bytes = map.get(ch);
        if (bytes) { for (const b of bytes) out.push(b); }
        else out.push(0x3f); // 该代码页无法表示的字符（如 emoji）用 ? 代替
      }
      return Buffer.from(out);
    },
  };
}

// ---------------------------------------------------------------- 平台辅助

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    } catch (_) { /* ignore */ }
  } else {
    try { process.kill(-pid, 'SIGKILL'); } catch (_) {
      try { process.kill(pid, 'SIGKILL'); } catch (_) { /* ignore */ }
    }
  }
}

function isExistingDir(p) {
  try { return !!p && fs.statSync(p).isDirectory(); } catch (_) { return false; }
}

function stripOneEol(s) {
  if (s.endsWith('\r\n')) return s.slice(0, -2);
  if (s.endsWith('\n')) return s.slice(0, -1);
  return s;
}

// ---------------------------------------------------------------- PowerShell REPL 脚本

function powershellScript(token) {
  // 输出统一 UTF-8；$ErrorActionPreference=Stop 让非终止错误进入 catch（避免 CLIXML 噪音与乱序）；
  // 结果经 Out-String -Stream 同步写到 Console.Out，保证在 prompt 标记之前输出完成且逐行流式。
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::InputEncoding = [System.Text.Encoding]::UTF8 } catch {}
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$OutputEncoding = [System.Text.Encoding]::UTF8
$__cp_tok = '${token}'
function global:__cp_emit_prompt {
  $p = ''
  try { $p = (Get-Location).ProviderPath } catch {}
  if (-not $p) { try { $p = (Get-Location).Path } catch {} }
  if (-not $p) { $p = $HOME }
  $b = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes([string]$p))
  [Console]::Out.Write([Environment]::NewLine + $__cp_tok + $b + [Environment]::NewLine)
  [Console]::Out.Flush()
}
__cp_emit_prompt
while ($true) {
  $__cp_line = [Console]::In.ReadLine()
  if ($null -eq $__cp_line) { break }
  try {
    Invoke-Expression $__cp_line 2>&1 | Out-String -Stream -Width 200 | ForEach-Object {
      [Console]::Out.WriteLine($_)
    }
  } catch {
    [Console]::Out.WriteLine([string]$_.Exception.Message)
  }
  __cp_emit_prompt
}
`;
}

// ---------------------------------------------------------------- 会话

class TerminalSession {
  constructor(ws, opts) {
    this.ws = ws;
    this.shell = opts.shell;
    this.cfg = opts.cfg || {};
    this.log = opts.log;
    this.ip = opts.ip || '';
    this.codec = opts.codec;
    this.token = `__CPP_${crypto.randomBytes(8).toString('hex')}__`;
    this.home = os.homedir();
    this.cwd = opts.cwd || this.home;
    this.child = null;
    this.busy = false;
    this.initialPrompt = true;
    this.closed = false;
    this.restarting = false;
    this.buf = '';
    this.outWait = '';
    this.outTimer = null;
    this.lastActiveAt = Date.now();
    this.startedAt = Date.now();
    this.pingTimer = null;
    this.stats = { outBytes: 0, cmds: 0 };

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      this.lastActiveAt = Date.now();
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'ping') { this.send({ t: 'pong', now: Date.now() }); return; }
      if (msg.t === 'cmd') { this.handleCmd(msg.s); return; }
      if (msg.t === 'key') { this.handleKey(msg.k); return; }
    });
    ws.on('close', () => this.dispose('ws close'));
    ws.on('error', () => { /* close 紧随其后 */ });
    const idleMs = Math.max(60000, Math.min(12 * 3600 * 1000, parseInt(this.cfg.idleTimeoutMs, 10) || 30 * 60 * 1000));
    this.idleTimer = setInterval(() => {
      if (this.closed) return;
      if (Date.now() - this.lastActiveAt > idleMs) {
        this.notice('会话空闲超时，已断开');
        try { this.ws.close(1000, 'idle'); } catch (_) { /* ignore */ }
      }
    }, 15000);
    if (this.idleTimer.unref) this.idleTimer.unref();
  }

  start() {
    this.send({ t: 'ready', shell: this.shell, cwd: this.cwd, home: this.home });
    this.spawnShell(true);
    this.log.info(`terminal session started from ${this.ip} shell=${this.shell}`);
  }

  spawnShell(initial) {
    if (this.closed) return;
    this.initialPrompt = !!initial;
    this.busy = false;
    this.buf = '';
    this.stats.outBytes = 0;
    const cwd = isExistingDir(this.cwd) ? this.cwd : this.home;
    let cmd;
    let args;
    let env = process.env;
    if (this.shell === 'cmd') {
      cmd = process.env.ComSpec || 'cmd.exe';
      // /Q 关闭回显；自定义 PROMPT 带唯一标记，便于服务端识别「命令结束」与当前目录
      args = ['/Q', '/D', '/K', `prompt ${this.token}$P$G`];
    } else {
      cmd = 'powershell.exe';
      args = ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
        Buffer.from(powershellScript(this.token), 'utf16le').toString('base64')];
    }
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      this.send({ t: 'error', message: `无法启动 ${this.shell}: ${err.message || err}` });
      return;
    }
    this.child = child;
    const onData = (chunk) => {
      if (this.closed || this.child !== child) return;
      const text = this.shell === 'cmd'
        ? this.codec.decode(chunk)
        : chunk.toString('utf8');
      this.feedStdout(text);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', (chunk) => {
      if (this.closed || this.child !== child) return;
      const text = this.shell === 'cmd'
        ? this.codec.decode(chunk)
        : chunk.toString('utf8');
      if (text) this.queueOut(text);
    });
    child.stdin.on('error', () => { /* 进程已退出时写入失败 */ });
    child.on('error', (err) => {
      if (this.closed) return;
      this.log.warn(`terminal spawn error (${this.shell}): ${err.message || err}`);
      this.send({ t: 'error', message: `无法启动 ${this.shell}: ${err.message || err}` });
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.closed) return;
      if (this.restarting) { this.restarting = false; return; }
      this.flushOut();
      this.send({ t: 'exit', code: code == null ? -1 : code, signal: signal || '' });
      try { this.ws.close(1000, 'exit'); } catch (_) { /* ignore */ }
    });
  }

  feedStdout(text) {
    if (!text) return;
    this.buf += text;
    const tok = this.token;
    if (this.shell === 'cmd') {
      for (;;) {
        const idx = this.buf.indexOf(tok);
        if (idx >= 0) {
          const after = this.buf.slice(idx + tok.length);
          const gt = after.indexOf('>');
          if (gt < 0) break; // prompt 尚未完整到达
          const cwdRaw = after.slice(0, gt).trim();
          const before = this.buf.slice(0, idx);
          const out = stripOneEol(before);
          if (out) { this.stats.outBytes += out.length; this.queueOut(out); }
          this.buf = after.slice(gt + 1);
          this.flushOut();
          this.onPrompt(cwdRaw, false);
          continue;
        }
        // 输出流中可能恰好截断在标记前缀处：保留可能的标记前缀后缀，其余即时输出
        const keep = partialSuffix(this.buf, tok);
        const cut = this.buf.length - keep;
        if (cut > 0) {
          const out = this.buf.slice(0, cut);
          this.stats.outBytes += out.length;
          this.queueOut(out);
          this.buf = this.buf.slice(cut);
        }
        break;
      }
    } else {
      for (;;) {
        const idx = this.buf.indexOf(tok);
        if (idx < 0) {
          const keep = partialSuffix(this.buf, tok);
          const cut = this.buf.length - keep;
          if (cut > 0) {
            const out = this.buf.slice(0, cut);
            this.stats.outBytes += out.length;
            this.queueOut(out);
            this.buf = this.buf.slice(cut);
          }
          break;
        }
        const after = this.buf.slice(idx + tok.length);
        const m = /^([A-Za-z0-9+/=]+)(?:\r?\n|$)/.exec(after);
        if (!m) break; // 等待完整 base64
        if (!after.slice(m[0].length).length && !/\r?\n$/.test(after)) break; // 等待换行
        let cwdRaw = this.cwd;
        try { cwdRaw = Buffer.from(m[1], 'base64').toString('utf8'); } catch (_) { /* ignore */ }
        const before = this.buf.slice(0, idx);
        const out = stripOneEol(before);
        if (out) { this.stats.outBytes += out.length; this.queueOut(out); }
        this.buf = after.slice(m[0].length);
        this.flushOut();
        this.onPrompt(cwdRaw, true);
      }
    }
  }

  onPrompt(cwd, isPs) {
    const next = String(cwd || '').trim();
    if (next && isExistingDir(next)) this.cwd = next;
    if (this.initialPrompt) { this.initialPrompt = false; return; }
    this.busy = false;
    this.send({ t: 'prompt', cwd: this.cwd });
  }

  queueOut(s) {
    if (!s || this.closed) return;
    this.outWait += s;
    if (this.outWait.length >= OUTPUT_BUFFER_CHARS) { this.flushOut(); return; }
    if (!this.outTimer) this.outTimer = setTimeout(() => this.flushOut(), 12);
  }

  flushOut() {
    if (this.outTimer) { clearTimeout(this.outTimer); this.outTimer = null; }
    if (!this.outWait) return;
    const s = this.outWait;
    this.outWait = '';
    this.send({ t: 'out', s });
  }

  send(obj) {
    if (this.closed) return;
    try {
      if (this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
    } catch (_) { /* ignore */ }
  }

  notice(message) {
    this.send({ t: 'error', message, soft: true });
  }

  handleCmd(raw) {
    if (this.closed) return;
    let line = String(raw == null ? '' : raw).replace(/[\r\n]+/g, ' ');
    if (line.length > MAX_LINE_LEN) {
      this.notice('命令过长，已忽略');
      this.send({ t: 'prompt', cwd: this.cwd });
      return;
    }
    if (this.busy) {
      this.notice('上一条命令仍在运行，可先点 Ctrl+C 中断');
      return;
    }
    if (!this.child) {
      this.send({ t: 'error', message: '终端进程未运行，请重新打开命令指示符' });
      return;
    }
    this.stats.cmds += 1;
    this.busy = true;
    this.lastActiveAt = Date.now();
    try {
      if (this.shell === 'cmd') {
        this.child.stdin.write(this.codec.encode(line + '\r\n'));
      } else {
        this.child.stdin.write(Buffer.from(line + '\n', 'utf8'));
      }
    } catch (err) {
      this.busy = false;
      this.send({ t: 'error', message: `发送命令失败：${err.message || err}` });
    }
  }

  handleKey(key) {
    if (this.closed) return;
    if (key !== 'ctrl+c') return;
    this.lastActiveAt = Date.now();
    if (!this.busy) {
      this.send({ t: 'prompt', cwd: this.cwd });
      return;
    }
    // 管道模式下无法向 shell 投递真实 Ctrl+C 事件：结束当前 shell 进程树并在同一目录重启
    this.flushOut();
    this.queueOut('^C\r\n');
    this.flushOut();
    this.restartShell();
  }

  restartShell() {
    const old = this.child;
    this.child = null;
    this.restarting = true;
    this.busy = false;
    this.buf = '';
    if (old && old.pid) killTree(old.pid);
    else if (old) { try { old.kill(); } catch (_) { /* ignore */ } }
    // 先重置标记，让新 shell 的初始 prompt 正常通知客户端（解除「运行中」状态）
    this.initialPrompt = false;
    setTimeout(() => {
      this.restarting = false;
      this.initialPrompt = false;
      this.spawnShell(false);
      this.initialPrompt = false;
    }, 60);
  }

  dispose(reason) {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) { clearInterval(this.idleTimer); this.idleTimer = null; }
    if (this.outTimer) { clearTimeout(this.outTimer); this.outTimer = null; }
    const child = this.child;
    this.child = null;
    if (child && child.pid) killTree(child.pid);
    else if (child) { try { child.kill(); } catch (_) { /* ignore */ } }
    try {
      this.log.info(`terminal session closed (${reason || 'closed'}) shell=${this.shell} cmds=${this.stats.cmds} outKB=${Math.round(this.stats.outBytes / 1024)} from=${this.ip}`);
    } catch (_) { /* ignore */ }
  }
}

function partialSuffix(buf, token) {
  const max = Math.min(token.length - 1, buf.length);
  for (let k = max; k > 0; k--) {
    if (buf.endsWith(token.slice(0, k))) return k;
  }
  return 0;
}

// ---------------------------------------------------------------- Hub（挂到现有 HTTP/HTTPS upgrade）

function createHub(deps) {
  const getConfig = deps.getConfig || (() => ({}));
  const playerAllowed = deps.playerAllowed || (() => false);
  const log = deps.log || console;
  const remoteIp = deps.remoteIp || (() => '');
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 128 * 1024 });
  const active = new Set();
  let cmdCodec = null;
  function codec() {
    if (!cmdCodec) {
      try { cmdCodec = createCodec(detectConsoleEncoding()); }
      catch (_) { cmdCodec = createCodec('windows-1252'); }
    }
    return cmdCodec;
  }

  function reject(ws, message, code) {
    try { ws.send(JSON.stringify({ t: 'error', message, code: code || '' })); } catch (_) { /* ignore */ }
    setTimeout(() => { try { ws.close(1008, code || 'rejected'); } catch (_) { /* ignore */ } }, 30);
  }

  wss.on('connection', (ws, req, url) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    try { ws.setNoDelay && ws.setNoDelay(true); } catch (_) { /* ignore */ }
    if (!playerAllowed(req, url)) { reject(ws, '需要访问口令', 'auth'); return; }
    const cfg = getConfig() || {};
    const term = (cfg && cfg.terminal) || {};
    if (term.enabled === false) { reject(ws, '主机已关闭命令指示符', 'disabled'); return; }
    const wanted = String(url.searchParams.get('shell') || 'powershell').toLowerCase();
    const shell = wanted === 'cmd' || wanted === 'powershell' ? wanted : '';
    if (!shell) { reject(ws, '不支持的终端类型（仅支持 cmd / powershell）', 'bad_shell'); return; }
    if (shell === 'cmd' && term.allowCmd === false) { reject(ws, '主机已禁用 CMD', 'disabled'); return; }
    if (shell === 'powershell' && term.allowPowerShell === false) { reject(ws, '主机已禁用 PowerShell', 'disabled'); return; }
    if (process.platform !== 'win32') { reject(ws, '主机不是 Windows，无法启动 CMD / PowerShell', 'unsupported'); return; }
    const maxSessions = Math.max(1, Math.min(MAX_SESSIONS_HARD_LIMIT, parseInt(term.maxSessions, 10) || 4));
    if (active.size >= maxSessions) { reject(ws, '终端会话数已达上限，请关闭其他终端后重试', 'busy'); return; }
    const configured = typeof term.cwd === 'string' ? term.cwd.trim() : '';
    const cwd = configured && isExistingDir(configured) ? configured : os.homedir();
    let session;
    try {
      session = new TerminalSession(ws, {
        shell, cfg: term, log, ip: remoteIp(req), codec: codec(), cwd,
      });
    } catch (err) {
      reject(ws, `终端初始化失败：${err.message || err}`, 'init');
      return;
    }
    active.add(session);
    ws.on('close', () => { active.delete(session); session.dispose('ws close'); });
    ws.on('error', () => { /* close 由 ws 处理 */ });
    session.start();
  });

  const pingTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { try { ws.terminate(); } catch (_) { /* ignore */ } continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch (_) { /* ignore */ }
    }
  }, 30000);
  if (pingTimer.unref) pingTimer.unref();

  return {
    handleUpgrade(req, socket, head, url) {
      try { socket.setNoDelay(true); } catch (_) { /* ignore */ }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, url);
      });
    },
    activeCount() { return active.size; },
    closeAll() {
      clearInterval(pingTimer);
      for (const s of Array.from(active)) {
        try { s.send({ t: 'error', message: '主机服务正在停止', soft: true }); } catch (_) { /* ignore */ }
        try { s.ws.close(1001, 'server shutdown'); } catch (_) { /* ignore */ }
        s.dispose('server shutdown');
      }
      active.clear();
      try { wss.close(); } catch (_) { /* ignore */ }
    },
  };
}

module.exports = { createHub, detectConsoleEncoding, createCodec };
