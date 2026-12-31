'use strict';
/**
 * 远程游戏 · 游戏声音路由管理（虚拟声卡模式）
 *
 * 目标：远程游戏模式下只把游戏进程树的声音路由到虚拟声卡（VB-Audio Virtual Cable 的
 * 2 声道 CABLE Input），采集端从 CABLE Output 采集转发给玩家；主机物理扬声器不静音，
 * 其它软件（音乐/语音/网页）仍照常从系统默认输出出声。
 *
 * 生效方式：
 *   1) 启动前预写：HKCU\Software\Microsoft\Multimedia\Audio\DefaultEndpoint\<hash33(ntPath)>_0
 *      写入虚拟声卡端点，游戏第一条音频流就直接进入虚拟声卡（否则首流会从主机扬声器漏出）。
 *      预写前备份该键原值，并保存整棵 DefaultEndpoint 树快照（ClearAll 兜底后恢复其它应用）。
 *   2) 运行中：每秒对游戏进程树调用 SetPersistedDefaultAudioEndpoint(pid, CABLE)，对支持
 *      实时迁移的游戏立即生效；无活动音频会话时返回 E_INVALIDARG，下个 tick 继续重试。
 *
 * 清理（玩家断开 / 切到桌面模式 / 关开关 / 停游戏 / 游戏退出 / 服务端退出 / 异常重启恢复）：
 *   - 对仍存活且有音频会话的进程先 SetPersisted(主机默认输出) 迁回，再 SetPersisted(NULL) 清除；
 *   - 删除 PropertyStore 中该 exe 指向虚拟声卡的规则；恢复 / 删除预写的 DefaultEndpoint 键；
 *   - 若进程已退出或内存策略清不掉（AudioSrv 会缓存策略，删注册表无效），调用
 *     ClearAllPersistedApplicationDefaultEndpoints 兜底清空全部应用策略，然后按快照恢复
 *     其它应用的 DefaultEndpoint 键（PropertyStore 不受 ClearAll 影响，单独清理目标 exe）。
 */
const fs = require('fs');
const path = require('path');
const util = require('./util');
const win = require('./win');
const approute = require('./audioapproute');

const log = util.log;
const STATE_PATH = path.join(util.DATA_DIR, 'audio_route_state.json');

function readProcMap() {
  const m = new Map();
  try {
    for (const p of win.listProcesses()) m.set(Number(p.pid) || 0, String(p.name || ''));
  } catch (_) { /* ignore */ }
  return m;
}

function procAlive(procs, pid, name) {
  const id = Number(pid) || 0;
  if (!id) return false;
  if (!procs.has(id)) return false;
  if (!name) return true;
  const cur = String(procs.get(id) || '');
  return cur.toLowerCase() === String(name).toLowerCase();
}

function uniqNames(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const base = s.split(/[\\/]/).pop();
    if (!base) continue;
    const k = base.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(base);
  }
  return out;
}

class GameAudioRouter {
  constructor() {
    this.cable = null;          // { renderId, renderName, captureName, captureId }
    this.cfg = { enabled: true, forwardGame: true };
    this.routed = new Map();    // pid -> { pid, name, ok, attempts, lastTryAt, lastErr, lastLogAt, routedAt, verifyAt }
    this.currentGame = null;    // { id, name, exe, pid, started }
    this.prepared = null;       // { keyName, ntPath, exePath, exeName, ownerPid, ownerStarted, everRouted, backup }
    this.snapshot = null;       // DefaultEndpoint 整树快照（ClearAll 兜底后恢复）
    this.pendingFallback = false;
    this.ruleBackups = {};      // exe 小写名 -> 路由前的 PropertyStore 规则快照 [{ name, value }]
    this.lastActive = [];       // [{ pid, name }]
    this._lastActiveSig = '';
    this.lastTickAt = 0;
    this.lastError = '';
    this._busy = false;
  }

  configure(cfg) {
    const c = cfg || {};
    this.cfg.enabled = c.enabled !== false;
    this.cfg.forwardGame = c.forwardGame !== false;
  }

  setCable(cable) {
    this.cable = cable && cable.renderId ? cable : null;
  }

  canRoute() {
    return !!(this.cfg.enabled && this.cfg.forwardGame && this.cable && this.cable.renderId);
  }

  hasActiveState() {
    return !!(this.routed.size || this.prepared || this.snapshot || this.pendingFallback);
  }

  // ------------------------------------------------------------ 状态文件

  _collectState() {
    const pids = new Map();
    for (const info of this.routed.values()) {
      pids.set(info.pid, { pid: info.pid, name: info.name || '', ok: !!info.ok });
    }
    for (const it of this.lastActive) {
      if (!it || !it.pid || pids.has(it.pid)) continue;
      pids.set(it.pid, { pid: it.pid, name: it.name || '', ok: false });
    }
    if (this.prepared && this.prepared.ownerPid && !pids.has(this.prepared.ownerPid)) {
      pids.set(this.prepared.ownerPid, {
        pid: this.prepared.ownerPid,
        name: this.prepared.exeName || '',
        ok: false,
      });
    }
    return {
      at: Date.now(),
      cable: this.cable ? { renderId: this.cable.renderId, renderName: this.cable.renderName || '' } : null,
      pids: Array.from(pids.values()),
      game: this.currentGame ? { ...this.currentGame } : null,
      prepared: this.prepared ? { ...this.prepared } : null,
      snapshot: Array.isArray(this.snapshot) ? this.snapshot : null,
      pendingFallback: !!this.pendingFallback,
      ruleBackups: this.ruleBackups,
    };
  }

  _saveState() {
    try {
      if (!this.hasActiveState()) {
        try { fs.unlinkSync(STATE_PATH); } catch (_) { /* ignore */ }
        return;
      }
      try { fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true }); } catch (_) { /* ignore */ }
      fs.writeFileSync(STATE_PATH, JSON.stringify(this._collectState()), 'utf8');
    } catch (err) {
      this.lastError = 'save state: ' + ((err && err.message) || err);
    }
  }

  _loadState() {
    try {
      const st = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
      if (!st || typeof st !== 'object') return null;
      return st;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------ 启动前预写策略

  /**
   * 启动游戏前调用（runtime spawn 之前）：预写 DefaultEndpoint 策略到虚拟声卡。
   * 即使当前还没有玩家连接也会预写（玩家通常在启动游戏后才连上串流）。
   * 仅在启用声音、forwardGame 打开、虚拟声卡可用且是本地 .exe 时生效。
   */
  prepareLaunch(game, exePath) {
    const exe = String(exePath || (game && game.exe) || '');
    const prevGame = this.currentGame;
    if (prevGame && this.hasActiveState()) {
      // 上一个游戏如果没走正常 stop 流程，先彻底清理
      this.cleanupRouting('prepare new game');
    }
    this.currentGame = {
      id: (game && game.id) || '',
      name: (game && game.name) || '',
      exe,
      pid: 0,
      started: false,
    };
    if (!this.canRoute()) return;
    if (!/\.exe$/i.test(exe)) return; // .bat/.lnk/.url 无法预知实际 exe，运行时按进程树动态路由
    try {
      this._ensurePolicy(exe);
      this._saveState();
    } catch (err) {
      this.lastError = 'prepare: ' + ((err && err.message) || err);
      log.warn(`audio-route: 预写启动策略失败 exe=${exe}: ${this.lastError}`);
    }
  }

  /** runtime 真正 spawn 成功后调用（或接管已运行游戏时调用） */
  onGameStart(game, pid) {
    const id = Number(pid) || 0;
    if (!this.currentGame || this.currentGame.exe !== String((game && game.exe) || this.currentGame.exe)) {
      this.currentGame = {
        id: (game && game.id) || '',
        name: (game && game.name) || '',
        exe: String((game && game.exe) || ''),
        pid: id,
        started: true,
      };
      this.currentGame.started = !!id;
    } else {
      this.currentGame.pid = id;
      this.currentGame.started = !!id;
    }
    if (this.prepared && id) {
      this.prepared.ownerPid = id;
      this.prepared.ownerStarted = true;
      this.prepared.ownerName = String((game && game.exe) || '').split(/[\\/]/).pop() || this.prepared.exeName || '';
    }
    // 接管已运行的游戏：把策略补上（对下一条音频流生效；支持实时迁移的会由 tick 立即迁移）
    if (this.canRoute() && /\.exe$/i.test(this.currentGame.exe)) {
      try { this._ensurePolicy(this.currentGame.exe); } catch (_) { /* ignore */ }
    }
    this._saveState();
  }

  /** 玩家断开后重连 / 切回游戏模式时，按运行时里的当前游戏重新布防策略 */
  armGame(game, pid) {
    if (!game) return;
    const id = String(game.id || '');
    const exe = String(game.exe || '');
    const p = Number(pid) || 0;
    const cur = this.currentGame;
    if (cur && cur.id === id && cur.exe === exe && cur.pid === p) return;
    this.currentGame = { id, name: String(game.name || ''), exe, pid: p, started: !!p };
    if (this.prepared && p) {
      const base = exe.split(/[\\/]/).pop() || '';
      if (base && base.toLowerCase() === String(this.prepared.exeName || '').toLowerCase()) {
        this.prepared.ownerPid = p;
        this.prepared.ownerName = base;
        this.prepared.ownerStarted = true;
      }
    }
  }

  /** runtime 停游戏 / 游戏退出 / 启动失败时调用 */
  onGameStop(reason) {
    this.currentGame = null;
    this.cleanupRouting(reason || 'game stopped');
  }

  // ------------------------------------------------------------ 策略预写 / 恢复

  /** 在第一次修改某 exe 的路由之前，备份它当前的 PropertyStore 规则（幂等） */
  _ensureRuleBackup(exeName) {
    const base = String(exeName || '').split(/[\\/]/).pop();
    if (!base) return null;
    const key = base.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(this.ruleBackups, key)) return this.ruleBackups[key];
    let snap = [];
    try { snap = approute.snapshotAppPolicyRules([base]) || []; } catch (_) { snap = []; }
    this.ruleBackups[key] = snap;
    if (this.hasActiveState()) this._saveState();
    return snap;
  }

  /** 清理某 exe 的 PropertyStore 规则：有备份则精确恢复路由前状态，否则只删虚拟声卡规则 */
  _restoreAppRules(exeName) {
    const base = String(exeName || '').split(/[\\/]/).pop();
    if (!base) return;
    const key = base.toLowerCase();
    try {
      if (Object.prototype.hasOwnProperty.call(this.ruleBackups, key)) {
        approute.restoreAppPolicyRules([base], this.ruleBackups[key] || []);
      } else {
        approute.purgeVirtualCablePolicy({ exeNames: [base] });
      }
    } catch (_) { /* ignore */ }
  }

  _ensurePolicy(exePath) {
    if (!this.cable || !this.cable.renderId) return;
    const info = approute.defaultEndpointKeyForExe(exePath);
    if (!info) return;
    if (this.prepared && this.prepared.keyName === info.keyName && this.prepared.ntPath === info.ntPath) return;
    if (this.prepared) {
      // 理论上一次只有一个游戏；出现异常切换时先恢复旧的预写键
      try {
        if (this.prepared.backup) approute.restoreDefaultEndpointKey(this.prepared.backup);
        else approute.deleteDefaultEndpointKey(this.prepared.keyName);
      } catch (_) { /* ignore */ }
      this.prepared = null;
    }
    if (!this.snapshot) {
      try { this.snapshot = approute.snapshotDefaultEndpoints(); } catch (_) { this.snapshot = []; }
    }
    // 预写前先备份该 exe 的路由规则（游戏启动后 Windows 可能自动写入指向虚拟声卡的规则）
    const exeBase = info.exePath.split(/[\\/]/).pop() || '';
    this._ensureRuleBackup(exeBase);
    if (this.currentGame) {
      const curBase = String(this.currentGame.exe || '').split(/[\\/]/).pop() || '';
      if (curBase && curBase.toLowerCase() !== exeBase.toLowerCase()) this._ensureRuleBackup(curBase);
    }
    const backup = approute.readDefaultEndpointKey(info.keyName);
    const ok = approute.writeDefaultEndpointPolicy(info.keyName, info.ntPath, this.cable.renderId);
    if (!ok) {
      log.warn(`audio-route: 预写 DefaultEndpoint 失败 key=${info.keyName} exe=${exePath}`);
      return;
    }
    this.prepared = {
      keyName: info.keyName,
      ntPath: info.ntPath,
      exePath: info.exePath,
      exeName: info.exePath.split(/[\\/]/).pop() || '',
      ownerName: '',
      ownerPid: this.currentGame ? (this.currentGame.pid || 0) : 0,
      ownerStarted: !!(this.currentGame && this.currentGame.started),
      everRouted: false,
      backup,
    };
    if (this.currentGame && this.currentGame.pid && this.prepared.exeName &&
        this.prepared.exeName.toLowerCase() === String((this.currentGame.exe || '').split(/[\\/]/).pop()).toLowerCase()) {
      this.prepared.ownerPid = this.currentGame.pid;
      this.prepared.ownerName = this.prepared.exeName;
      this.prepared.ownerStarted = true;
    }
    log.info(`audio-route: 预写策略 ${this.prepared.exeName || exePath} key=${info.keyName} -> ${this.cable.renderName || this.cable.renderId}${backup.existed ? ' (已备份原值)' : ''}`);
  }

  _restorePrepared(st) {
    const p = st && st.prepared;
    if (!p) return;
    try {
      if (p.backup && p.backup.name) {
        approute.restoreDefaultEndpointKey(p.backup);
      } else if (p.keyName) {
        approute.deleteDefaultEndpointKey(p.keyName);
      }
    } catch (_) { /* ignore */ }
  }

  // ------------------------------------------------------------ 运行中路由

  /** 当前正在路由的进程 pid 列表 */
  tick(activePids) {
    const now = Date.now();
    this.lastTickAt = now;
    const c = this.cable;
    const activeSet = new Set();
    for (const p of (activePids || [])) {
      const n = Number(p) || 0;
      if (n > 0) activeSet.add(n);
    }

    // 记录活跃进程（含名字），供清理 / 状态文件使用
    let procs = null;
    const procMap = () => {
      if (!procs) procs = readProcMap();
      return procs;
    };
    const nextActive = [];
    for (const pid of activeSet) nextActive.push({ pid, name: procMap().get(pid) || '' });
    const sig = nextActive.map((x) => x.pid + ':' + x.name).sort().join(',');
    if (sig !== this._lastActiveSig) {
      this._lastActiveSig = sig;
      this.lastActive = nextActive;
      if (this.hasActiveState()) this._saveState();
    }

    if (!c || !c.renderId) return;

    // 1) 不再活跃的进程：清除该进程的路由
    for (const [pid, info] of Array.from(this.routed.entries())) {
      if (!activeSet.has(pid)) this._releaseOne(pid, info, procMap(), 'game process exited');
    }

    if (!activeSet.size) return;

    // 确保当前游戏的 exe 策略已预写（接管已运行游戏 / 断开后重连重新布防）
    if (this.currentGame && /\.exe$/i.test(this.currentGame.exe || '')) {
      try { this._ensurePolicy(this.currentGame.exe); } catch (_) { /* ignore */ }
    }
    for (const pid of activeSet) {
      let info = this.routed.get(pid);
      if (!info) {
        info = {
          pid,
          name: procMap().get(pid) || '',
          ok: false,
          attempts: 0,
          lastTryAt: 0,
          lastErr: '',
          lastLogAt: 0,
          routedAt: 0,
          verifyAt: 0,
        };
        this.routed.set(pid, info);
      }
      if (!info.name) info.name = procMap().get(pid) || '';
      if (!info.ruleBackupDone) {
        info.ruleBackupDone = true;
        this._ensureRuleBackup(info.name);
      }

      if (info.ok) {
        if (now - (info.verifyAt || 0) > 15000) {
          info.verifyAt = now;
          let cur = '';
          try { cur = approute.getAppEndpoint(pid, 1); } catch (_) { cur = ''; }
          if (cur !== c.renderId) {
            info.ok = false;
            info.lastErr = 'route lost';
          }
        }
        continue;
      }

      // 先看系统当前是否已经把该进程路由到虚拟声卡（例如启动前预写的策略生效）
      let cur = '';
      try { cur = approute.getAppEndpoint(pid, 1); } catch (_) { cur = ''; }
      if (cur === c.renderId) {
        info.ok = true;
        info.routedAt = now;
        info.verifyAt = now;
        info.lastErr = '';
        this._markRouted(info);
        continue;
      }

      if (now - (info.lastTryAt || 0) < 700) continue;
      info.lastTryAt = now;
      info.attempts += 1;
      let r = null;
      try { r = approute.setAppEndpoint(pid, c.renderId); } catch (err) { r = { ok: false, hr: -1, error: err && err.message }; }
      if (r && r.ok) {
        info.ok = true;
        info.routedAt = now;
        info.verifyAt = now;
        info.lastErr = '';
        this._markRouted(info);
      } else {
        info.lastErr = r && r.hr >= 0 ? '0x' + (r.hr >>> 0).toString(16) : 'fail';
        // 常见原因：进程还没有音频会话（E_INVALIDARG）；每个 tick 重试，首次 + 每 10 秒记一条日志
        if (info.attempts === 1 || now - (info.lastLogAt || 0) > 10000) {
          info.lastLogAt = now;
          log.info(`audio-route: 等待音频会话 pid=${pid} (${info.name || '?'}) hr=${info.lastErr} attempts=${info.attempts}`);
        }
      }
    }
  }

  _markRouted(info) {
    const c = this.cable;
    log.info(`audio-route: pid=${info.pid} (${info.name || '?'}) -> ${c ? (c.renderName || c.renderId) : '?'}`);
    if (this.prepared) this.prepared.everRouted = true;
    this._saveState();
  }

  _releaseOne(pid, info, procs, reason) {
    this.routed.delete(pid);
    const name = info && info.name ? String(info.name) : (procs && procs.get(pid)) || '';
    const alive = procAlive(procs || readProcMap(), pid, name);
    let cleared = false;
    if (alive) {
      cleared = this._clearPid(pid);
    }
    if (name) {
      // 同一 exe 还有其它进程在路由中时先不恢复规则，等全部释放或统一清理时再恢复
      const base = name.toLowerCase();
      const stillRouted = Array.from(this.routed.values()).some((x) => String(x.name || '').toLowerCase() === base);
      if (!stillRouted) this._restoreAppRules(name);
    }
    if (info && info.ok) {
      if (!alive) this.pendingFallback = true; // 进程已退出：内存策略无法再按 pid 清除，收尾时 ClearAll 兜底
      else if (!cleared) this.pendingFallback = true;
      log.info(`audio-route: 释放 pid=${pid} (${name || '?'}) reason=${reason} alive=${alive} cleared=${cleared ? 'ok' : 'fail'}`);
    }
    this._saveState();
  }

  /** 把某个进程当前音流迁回主机默认输出，再清除该进程的按应用策略 */
  _clearPid(pid, defaultId) {
    try {
      let dev = defaultId;
      if (dev === undefined) dev = this._hostDefaultEndpoint();
      const cableId = this.cable ? this.cable.renderId : '';
      if (dev && dev !== cableId) {
        try { approute.setAppEndpoint(pid, dev); } catch (_) { /* 不支持实时迁移的游戏忽略 */ }
      }
      const r = approute.clearAppEndpoint(pid);
      return !!(r && r.ok);
    } catch (_) {
      return false;
    }
  }

  _hostDefaultEndpoint() {
    const cableId = this.cable ? this.cable.renderId : '';
    let d = '';
    try { d = approute.getDefaultRenderEndpointId() || ''; } catch (_) { d = ''; }
    if (d && d !== cableId) return d;
    try {
      const eps = approute.listEndpoints(true);
      const cand = eps.render.find((e) => e.id !== cableId && !/vb-audio|virtual cable/i.test(e.name || ''));
      if (cand) return cand.id;
    } catch (_) { /* ignore */ }
    return d && d !== cableId ? d : '';
  }

  // ------------------------------------------------------------ 清理（完整）

  /** 清除所有路由与预写策略（玩家断开 / 切模式 / 关开关 / 游戏退出 / 服务端退出） */
  cleanupRouting(reason) {
    if (this._busy) return false;
    if (!this.hasActiveState()) {
      this.currentGame = null;
      this.lastActive = [];
      this._lastActiveSig = '';
      return false;
    }
    this._busy = true;
    try {
      const st = this._collectState();
      st.currentGame = this.currentGame;
      this._finalize(st, reason || 'cleanup');
    } catch (err) {
      this.lastError = 'cleanup: ' + ((err && err.message) || err);
      log.warn('audio-route: 清理路由失败:', (err && err.message) || err);
    } finally {
      this.routed.clear();
      this.currentGame = null;
      this.prepared = null;
      this.snapshot = null;
      this.pendingFallback = false;
      this.ruleBackups = {};
      this.lastActive = [];
      this._lastActiveSig = '';
      this._busy = false;
      this._saveState();
    }
    return true;
  }

  clearAll(reason) {
    return this.cleanupRouting(reason || 'clearAll');
  }

  /**
   * 清理相关 exe 的 PropertyStore 规则：
   * 有路由前备份的 exe 精确恢复（路由期间 Windows 新写入的规则会被删掉，原有规则原样写回）；
   * 没有备份的 exe 只删除指向虚拟声卡的规则。
   */
  _applyRuleCleanup(st, exeNames) {
    const res = { restored: 0, deleted: 0, purged: 0 };
    const backups = (st && st.ruleBackups && typeof st.ruleBackups === 'object') ? st.ruleBackups : {};
    const bases = new Map(); // lower -> 原始大小写名
    const addBase = (raw) => {
      const b = String(raw || '').split(/[\\/]/).pop();
      if (!b) return;
      const k = b.toLowerCase();
      if (!bases.has(k)) bases.set(k, b);
    };
    for (const n of (exeNames || [])) addBase(n);
    for (const k of Object.keys(backups)) addBase(k);
    const noBackup = [];
    for (const [k, base] of bases) {
      if (Object.prototype.hasOwnProperty.call(backups, k)) {
        try {
          const r = approute.restoreAppPolicyRules([base], backups[k] || []);
          if (r) {
            res.deleted += r.deleted || 0;
            res.restored += r.restored || 0;
          }
        } catch (_) { /* ignore */ }
      } else {
        noBackup.push(base);
      }
    }
    if (noBackup.length) {
      try { res.purged = approute.purgeVirtualCablePolicy({ exeNames: noBackup }); } catch (_) { res.purged = 0; }
    }
    return res;
  }

  /**
   * 通用收尾：清除活跃进程路由、清理 PropertyStore 规则、恢复预写键；
   * 需要时 ClearAll + 快照恢复兜底。st 可以是实时状态或状态文件内容。
   */
  _finalize(st, reason) {
    const procs = readProcMap();
    const cableId = (st.cable && st.cable.renderId) || (this.cable && this.cable.renderId) || '';
    const defaultId = this._hostDefaultEndpoint();
    const fallbackBefore = !!st.pendingFallback;
    let fallback = fallbackBefore;
    const clearedOk = new Set();
    const names = [];
    if (st.game && st.game.exe) names.push(st.game.exe);
    if (st.prepared) {
      if (st.prepared.exePath) names.push(st.prepared.exePath);
      if (st.prepared.exeName) names.push(st.prepared.exeName);
    }
    for (const it of (st.pids || [])) {
      if (it && it.name) names.push(it.name);
    }
    const exeNames = uniqNames(names);

    // 1) 逐个进程迁回默认输出并清除策略
    let aliveCnt = 0;
    let clearedCnt = 0;
    for (const it of (st.pids || [])) {
      const pid = Number(it && it.pid) || 0;
      if (!pid) continue;
      const name = String((it && it.name) || '');
      const alive = procAlive(procs, pid, name);
      if (!alive) {
        if (it && it.ok) fallback = true;
        continue;
      }
      aliveCnt += 1;
      const ok = this._clearPid(pid, defaultId);
      if (ok) {
        clearedCnt += 1;
        clearedOk.add(pid);
      } else if (it && it.ok) {
        fallback = true;
      }
    }

    // 2) 预写策略的应用是否已经运行过（自然退出 / 被结束时内存缓存可能残留）
    const p = st.prepared;
    if (p) {
      const ownerPid = Number(p.ownerPid) || 0;
      const ownerName = p.ownerName || p.exeName || '';
      const ownerAlive = ownerPid ? procAlive(procs, ownerPid, ownerName) : false;
      const everUsed = !!(p.everRouted || (p.ownerStarted && ownerPid));
      if (everUsed) {
        if (!ownerPid || !ownerAlive) {
          fallback = true;
        } else if (!clearedOk.has(ownerPid)) {
          // 主进程还活着但没能清除它的内存策略：可能仍缓存着虚拟声卡策略
          fallback = true;
        }
      }
    }

    // 3) 清理相关 exe 的 PropertyStore 持久化规则（有备份则精确恢复路由前状态）
    const ruleRes = this._applyRuleCleanup(st, exeNames);

    // 4) 恢复 / 删除预写的 DefaultEndpoint 键
    this._restorePrepared(st);

    // 5) 兜底：ClearAllPersistedApplicationDefaultEndpoints 会清空所有应用的 DefaultEndpoint 键与内存策略
    //    （PropertyStore 不受影响）；随后按启动前的快照恢复其它应用的注册表键
    let clearAllOk = false;
    if (fallback) {
      try {
        const r = approute.clearAllPersisted();
        clearAllOk = !!(r && r.ok);
      } catch (_) { clearAllOk = false; }
      if (clearAllOk && Array.isArray(st.snapshot) && st.snapshot.length) {
        try { approute.restoreDefaultEndpointSnapshot(st.snapshot, []); } catch (_) { /* ignore */ }
      }
      // ClearAll 之后再清一遍 PropertyStore，避免期间又被写入
      if (exeNames.length || Object.keys(st.ruleBackups || {}).length) {
        const again = this._applyRuleCleanup(st, exeNames);
        ruleRes.restored += again.restored;
        ruleRes.deleted += again.deleted;
        ruleRes.purged += again.purged;
      }
      if (!clearAllOk) {
        log.warn(`audio-route: ClearAll 兜底失败 reason=${reason}，已尽力清理注册表键并恢复快照`);
      }
    }

    log.info(`audio-route: 清理完成 reason=${reason} pids=${(st.pids || []).length} alive=${aliveCnt} cleared=${clearedCnt} fallback=${fallback ? (clearAllOk ? 'clearAll+restore' : 'clearAll-failed') : 'none'} restored=${(st.snapshot || []).length} purged=${ruleRes.purged} rulesRestored=${ruleRes.restored} rulesDeleted=${ruleRes.deleted}${exeNames.length ? ' exe=' + exeNames.join(',') : ''}`);
  }

  // ------------------------------------------------------------ 启动残留清理

  /** 服务端启动时调用：清理上次异常退出残留的路由规则 / 预写策略 / 缓存 */
  cleanupStale() {
    const st = this._loadState();
    if (!st) return;
    this._busy = true;
    try {
      // 兼容旧状态文件格式 { pids: [{pid,name}] }：旧实现只保存已路由成功的 pid
      const pids = (Array.isArray(st.pids) ? st.pids : []).map((it) => ({
        pid: Number(it && it.pid) || 0,
        name: String((it && it.name) || ''),
        ok: it && 'ok' in it ? !!it.ok : true,
      })).filter((x) => x.pid);
      const state = {
        at: st.at || 0,
        cable: st.cable || (this.cable ? { renderId: this.cable.renderId, renderName: this.cable.renderName || '' } : null),
        pids,
        game: st.game || null,
        prepared: st.prepared || null,
        snapshot: Array.isArray(st.snapshot) ? st.snapshot : null,
        pendingFallback: !!st.pendingFallback,
        ruleBackups: (st.ruleBackups && typeof st.ruleBackups === 'object') ? st.ruleBackups : {},
      };
      if (!state.cable && state.prepared && this.cable) state.cable = { renderId: this.cable.renderId };
      this._finalize(state, 'stale startup recovery');
    } catch (err) {
      log.warn('audio-route: 清理残留路由失败:', (err && err.message) || err);
    } finally {
      this._busy = false;
      try { fs.unlinkSync(STATE_PATH); } catch (_) { /* ignore */ }
    }
  }

  // ------------------------------------------------------------ 状态

  status() {
    const list = [];
    for (const info of this.routed.values()) {
      list.push({ pid: info.pid, name: info.name || '', ok: !!info.ok, attempts: info.attempts || 0, error: info.lastErr || '' });
    }
    return {
      enabled: !!(this.cfg.enabled && this.cfg.forwardGame),
      cable: this.cable ? { renderId: this.cable.renderId, renderName: this.cable.renderName } : null,
      game: this.currentGame ? { id: this.currentGame.id, name: this.currentGame.name, pid: this.currentGame.pid || 0 } : null,
      prepared: this.prepared ? {
        keyName: this.prepared.keyName,
        exeName: this.prepared.exeName || '',
        ownerPid: this.prepared.ownerPid || 0,
        everRouted: !!this.prepared.everRouted,
      } : null,
      routed: list,
      routedOk: list.filter((x) => x.ok).length,
      pendingFallback: !!this.pendingFallback,
      lastTickAt: this.lastTickAt || null,
      lastError: this.lastError || '',
    };
  }
}

module.exports = { GameAudioRouter };
