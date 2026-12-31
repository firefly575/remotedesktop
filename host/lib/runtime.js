'use strict';
/**
 * 远程游戏 · 主机游戏运行时
 * 白名单游戏的启动 / 窗口定位 / 前台聚焦 / 输入注入 / 退出监测 / 结束
 */
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const util = require('./util');
const win = require('./win');
const displays = require('./displays');
const vhidMod = require('./vhid');

const { log } = util;

class GameRuntime {
  /**
   * @param {(running:boolean, game:object)=>void} onGameChange 游戏意外退出 / 结束时的回调
   */
  constructor(onGameChange) {
    this.onGameChange = onGameChange || (() => {});
    this.active = null;
    this.wheelAcc = 0;
    this._lastFocusTryAt = 0;
    this._launching = false;
    this.audioHooks = null;
    this._timer = setInterval(() => this._tick(), 800);
    if (this._timer.unref) this._timer.unref();
  }

  /** 声音路由钩子：{ prepare(game, exe), started(game, pid), stopped(game, reason) } */
  setAudioHooks(hooks) {
    const h = hooks || {};
    this.audioHooks = {
      prepare: typeof h.prepare === 'function' ? h.prepare : null,
      started: typeof h.started === 'function' ? h.started : null,
      stopped: typeof h.stopped === 'function' ? h.stopped : null,
    };
  }

  _callAudio(name, ...args) {
    try {
      const fn = this.audioHooks && this.audioHooks[name];
      if (fn) fn(...args);
    } catch (err) {
      log.warn(`audio hook ${name} failed:`, (err && err.message) || err);
    }
  }

  dispose() {
    clearInterval(this._timer);
    this.stop();
  }

  // ------------------------------------------------------------ 状态

  state() {
    const e = this.active;
    if (!e) return { running: false };
    return {
      running: true,
      id: e.game.id,
      name: e.game.name,
      pid: e.pid,
      hwnd: e.hwnd || 0,
      startedAt: Math.floor(e.startedAt / 1000),
      uptime: Math.floor((Date.now() - e.startedAt) / 1000),
      exited: !!e.exited,
      target: e.target || 'physical',
      focusTries: this._focusTries || 0,
      focusFails: this._focusFails || 0,
    };
  }

  _clear(entry) {
    if (entry && entry.findTimer) {
      clearTimeout(entry.findTimer);
      entry.findTimer = null;
    }
    if (this.active === entry) this.active = null;
  }

  // ------------------------------------------------------------ 虚拟屏

  /** 启动游戏前切到虚拟屏为主屏（游戏以原生分辨率在虚拟屏启动）；桌面图标/任务栏保持正常显示 */
  _activateVirtual(entry) {
    try {
      // 虚拟屏的分辨率 / 缩放倍率先对齐物理屏（MttVDD 重建后可能回到默认 200% 缩放）
      try {
        if (typeof displays.ensureVirtualMatchesPhysical === 'function') {
          const mr = displays.ensureVirtualMatchesPhysical();
          if (mr && (mr.resolutionChanged || mr.scaleChanged)) log.info(`virtual monitor matched to physical: ${mr.physical.width}x${mr.physical.height} scale ${mr.physical.scale || '?'}%`);
        }
      } catch (_) { /* ignore */ }
      const vr = displays.ensureVirtualPrimary();
      if (!vr.ok) {
        log.warn('virtual display not available, game will run on physical display:', vr.reason || ('code ' + vr.code));
        return;
      }
      entry.virtualPrimary = true;
      if (vr.changed) log.info(`primary display switched to virtual monitor (${vr.monitor && vr.monitor.device}) for game launch`);
      try {
        if (win.desktopIconsHidden()) win.setDesktopIconsVisible(true);
        win.setTaskbarOnAllDisplays(true);
      } catch (_) { /* ignore */ }
    } catch (err) {
      log.warn('virtual display switch failed:', err.message);
    }
  }

  /**
   * 游戏窗口出现后把主屏还给物理屏：物理桌面保留图标/任务栏并可正常操作，
   * 游戏窗口继续留在虚拟屏（切换主屏后 Windows 会保持窗口在原来的显示器上）。
   * 启动器类游戏（TapTap / 鹰角 / NTE 等 Launcher）要等游戏本体窗口（pid 与启动器不同）出现再切回。
   */
  _restorePhysicalForGame(entry, hwnd) {
    if (!entry || entry.target !== 'virtual' || !entry.virtualPrimary) return;
    try {
      if (entry.isLauncher) {
        const pid = hwnd ? win.windowPid(hwnd) : 0;
        const waited = Date.now() - entry.startedAt;
        if (waited < 90000) {
          if (!pid || pid === entry.pid) return; // 仍是启动器自己的窗口
          const wr = win.windowRect(hwnd);
          const v = displays.virtualMonitor();
          const area = wr ? wr.width * wr.height : 0;
          const vArea = v ? v.width * v.height : 0;
          if (!wr || !vArea || area < vArea * 0.5) return; // 启动器弹窗/更新器小窗口：继续等游戏本体窗口
        }
      }
      // 原神（Unity）启动初期若主屏从虚拟屏切回物理屏，会按物理屏分辨率重新设置渲染分辨率
      // （例如 3840x2137），之后被拉到 1920x1080 就会被轻微压扁；等游戏窗口稳定一会儿再还主屏。
      if (entry.settleMs && entry.hwndFoundAt && Date.now() - entry.hwndFoundAt < entry.settleMs) return;
      const r = displays.restorePhysicalPrimary();
      if (r.ok) {
        entry.virtualPrimary = false;
        log.info('primary display restored to physical monitor (game stays on virtual display)');
      } else {
        log.warn('restore physical primary failed:', r.reason || ('code ' + r.code));
      }
    } catch (err) {
      log.warn('restore physical primary error:', err.message);
    }
  }

  /** 游戏窗口保持在虚拟屏内（窗口被系统/游戏放回物理屏时移回来） */
  _keepOnVirtual(entry, hwnd) {
    if (!entry || entry.target !== 'virtual' || !hwnd) return;
    try {
      const v = displays.virtualMonitor();
      if (!v) return;
      if (win.ensureWindowOnMonitor(hwnd, v)) {
        log.info(`moved game window hwnd=${hwnd} to virtual display (${v.device} ${v.left},${v.top} ${v.width}x${v.height})`);
      }
    } catch (_) { /* ignore */ }
  }

  /** 游戏结束/停止后恢复物理屏为主屏与桌面图标显示 */
  _restorePrimary(entry) {
    if (!entry) return;
    const needRestore = !!entry.virtualPrimary;
    entry.virtualPrimary = false;
    if (needRestore) {
      try {
        const r = displays.restorePhysicalPrimary();
        if (r.ok) log.info('primary display restored to physical monitor');
        else log.warn('restore physical primary failed:', r.reason || ('code ' + r.code));
      } catch (err) {
        log.warn('restore physical primary error:', err.message);
      }
    }
    try {
      if (win.desktopIconsHidden()) win.setDesktopIconsVisible(true);
    } catch (_) { /* ignore */ }
  }

  // ------------------------------------------------------------ 启动

  _friendlyError(err) {
    const code = err && (err.code || '');
    const msg = String((err && err.message) || err || '');
    if (code === 'ENOENT') return new Error('找不到程序文件，请检查白名单中的路径。');
    if (code === 'EACCES' || code === 'EPERM' || code === 'UNKNOWN' || /UNKNOWN|740|privilege/i.test(msg)) {
      return new Error('该程序需要管理员权限（UAC）才能启动。请双击桌面上的「启动云游戏服务端.bat」以管理员身份启动服务端（服务端是管理员时，启动游戏会直接继承管理员权限，不会再弹 UAC）。');
    }
    return new Error('启动失败: ' + msg);
  }

  /** 检测本机端口是否已有服务在监听（TCP 127.0.0.1） */
  _portOpen(port, timeoutMs) {
    return new Promise((resolve) => {
      let done = false;
      const sock = net.connect({ host: '127.0.0.1', port });
      const finish = (ok) => {
        if (done) return;
        done = true;
        try { sock.destroy(); } catch (_) { /* ignore */ }
        resolve(ok);
      };
      sock.setTimeout(timeoutMs || 500);
      sock.once('connect', () => finish(true));
      sock.once('timeout', () => finish(false));
      sock.once('error', () => finish(false));
    });
  }

  async _allPortsOpen(ports) {
    for (const p of ports) {
      if (!(await this._portOpen(p))) return false;
    }
    return true;
  }

  /**
   * 用 cmd.exe 启动 .bat / .cmd（路径可能含中文与空格，用 windowsVerbatimArguments 保留原始引号）。
   * 服务端自身是隐藏控制台启动的：直接 spawn 的 cmd 会继承隐藏控制台（看不到窗口），
   * detached 又没有控制台（bat 里的管道命令会各自弹出卡住的 findstr 窗口）。
   * 因此统一用 PowerShell Start-Process 在新控制台窗口里运行 bat（等价于双击），路径经环境变量传入避免转义问题。
   */
  _spawnBat(bat, cwd, extra) {
    const env = Object.assign({}, process.env, { FF_BAT: bat, FF_CWD: cwd });
    const ps = 'Start-Process -FilePath $env:FF_BAT -WorkingDirectory $env:FF_CWD';
    return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      Object.assign({ cwd, windowsHide: true, stdio: 'ignore', env }, extra || {}));
  }

  /**
   * 启动前置依赖（例如私服：MongoDB + Grasscutter）。
   * prePorts 最后一个端口视为「主服务就绪端口」：已监听则视为前置服务已运行，直接跳过（避免重复运行带 pause 的启动脚本）；
   * 否则运行 preExe（bat/exe，独立进程、不随游戏结束而关闭），等待 prePorts 全部监听（最长 preWaitMs）。
   */
  async _ensurePre(game) {
    const preExe = game.preExe;
    const ports = Array.isArray(game.prePorts) ? game.prePorts : [];
    if (!preExe || !ports.length) return;
    const readyPort = ports[ports.length - 1];
    if (await this._portOpen(readyPort)) {
      log.info(`pre-service already running (port ${readyPort} listening), skip "${path.basename(preExe)}"`);
      return;
    }
    if (!fs.existsSync(preExe)) throw new Error('前置启动脚本不存在: ' + preExe);
    let cwd = path.dirname(preExe);
    if (game.cwd) {
      try { if (fs.statSync(game.cwd).isDirectory()) cwd = game.cwd; } catch (_) { /* ignore */ }
    }
    const t0 = Date.now();
    log.info(`starting pre-service "${path.basename(preExe)}" (waiting ports ${ports.join(',')})`);
    let child;
    let spawnErr = null;
    try {
      child = this._spawnBat(preExe, cwd, { detached: false, stdio: 'ignore' });
    } catch (err) {
      throw this._friendlyError(err);
    }
    if (child) {
      child.once('error', (err) => { spawnErr = err; log.warn('pre-service spawn error:', err.message); });
    }
    const waitMs = game.preWaitMs || 120000;
    const deadline = Date.now() + waitMs;
    let nextLog = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (await this._allPortsOpen(ports)) {
        log.info(`pre-service ready (ports ${ports.join(',')}) in ${Math.round((Date.now() - t0) / 1000)}s`);
        return;
      }
      if (spawnErr) throw this._friendlyError(spawnErr);
      if (Date.now() >= nextLog) {
        nextLog = Date.now() + 5000;
        log.info(`waiting for pre-service ports ${ports.join(',')} ...`);
      }
      await new Promise((r) => setTimeout(r, 800));
    }
    throw new Error(`前置服务启动超时（${Math.round(waitMs / 1000)} 秒内端口 ${ports.join('、')} 未全部就绪），请检查: ${preExe}`);
  }

  /**
   * 原神（官方 / 私服，同为 miHoYo Unity 客户端）把窗口分辨率记在
   * HKCU\Software\miHoYo\Genshin Impact 的 Screenmanager Resolution Width/Height。
   * 如果记录的是 1680x1050(16:10) 之类非 16:9 分辨率，游戏会按该分辨率渲染再拉伸到窗口，
   * 被我们拉到 1920x1080 后画面就会横向拉伸/纵向压扁。启动前统一改成目标 16:9 窗口模式，
   * 让游戏自己按 16:9 渲染。
   */
  _ensureGenshinResolution(width, height) {
    const key = 'HKCU\\Software\\miHoYo\\Genshin Impact';
    try {
      const queryOne = (name) => {
        const r = spawnSync('reg', ['query', key, '/v', name], { windowsHide: true, encoding: 'utf8', timeout: 3000 });
        if (!r || r.status !== 0 || !r.stdout) return null;
        const m = new RegExp('REG_DWORD\\s+0x([0-9a-fA-F]+)').exec(String(r.stdout));
        return m ? parseInt(m[1], 16) : null;
      };
      const addOne = (name, val) => {
        spawnSync('reg', ['add', key, '/v', name, '/t', 'REG_DWORD', '/d', String(val), '/f'], { windowsHide: true, timeout: 3000 });
      };
      // 已知的原神（Unity 7.x）分辨率值名；若客户端版本变化导致名字不同，再退回完整查询解析
      const NAMES = {
        width: 'Screenmanager Resolution Width_h182942802',
        height: 'Screenmanager Resolution Height_h2627697771',
        fullscreen: 'Screenmanager Is Fullscreen mode_h3981298716',
      };
      let wVal = queryOne(NAMES.width);
      let hVal = queryOne(NAMES.height);
      let fVal = queryOne(NAMES.fullscreen);
      if (wVal == null || hVal == null) {
        // 完整查询输出很大（几百 KB），给足超时
        const q = spawnSync('reg', ['query', key], { windowsHide: true, encoding: 'utf8', timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
        if (!q || !q.stdout) return;
        const lines = String(q.stdout).split(/\r?\n/);
        const findLine = (prefix) => {
          const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp('^\\s*(' + esc + '\\S*)\\s+REG_DWORD\\s+0x([0-9a-fA-F]+)');
          for (const line of lines) {
            const m = re.exec(line);
            if (m) return { name: m[1], value: parseInt(m[2], 16) };
          }
          return null;
        };
        const wl = findLine('Screenmanager Resolution Width');
        const hl = findLine('Screenmanager Resolution Height');
        const fl = findLine('Screenmanager Is Fullscreen mode');
        if (!wl || !hl) return;
        NAMES.width = wl.name; NAMES.height = hl.name;
        if (fl) NAMES.fullscreen = fl.name;
        wVal = wl.value; hVal = hl.value; fVal = fl ? fl.value : null;
      }
      const sets = [];
      if (wVal !== width) sets.push([NAMES.width, width]);
      if (hVal !== height) sets.push([NAMES.height, height]);
      if (fVal != null && fVal !== 0) sets.push([NAMES.fullscreen, 0]);
      if (!sets.length) return;
      for (const [name, val] of sets) addOne(name, val);
      log.info(`genshin registry resolution -> ${width}x${height} windowed (was ${wVal}x${hVal}${fVal != null ? ' fullscreen=' + fVal : ''})`);
    } catch (err) {
      log.warn('set genshin resolution failed:', err.message);
    }
  }

  start(game, opts) {
    if (this._launching) return Promise.reject(new Error('游戏正在启动中，请稍候…'));
    this._launching = true;
    return this._startInner(game, opts).finally(() => { this._launching = false; });
  }

  async _startInner(game, opts) {
    this.stop();
    if (!game || !util.gameExists(game)) {
      throw new Error('找不到程序文件: ' + ((game && game.exe) || ''));
    }
    const target = opts && opts.target === 'virtual' ? 'virtual' : 'physical';
    if (target === 'virtual' && !displays.virtualMonitor()) {
      throw new Error('主机未检测到虚拟显示器，请确认已安装虚拟屏驱动（MttVDD）。');
    }
    // 显示目标：virtual = 先切虚拟屏为主屏让游戏在虚拟屏启动，窗口出现后再把主屏还给物理屏；
    // physical = 保持/恢复物理屏为主屏
    const dispState = { virtualPrimary: false };
    if (target === 'virtual') this._activateVirtual(dispState);
    else this._ensurePhysicalPrimary();

    // 前置依赖（私服等）：未运行则先启动并等待端口就绪
    if (game.preExe) {
      try {
        await this._ensurePre(game);
      } catch (err) {
        this._restorePrimary(dispState);
        throw err;
      }
    }

    const exe = game.exe;
    const isBat = /\.(bat|cmd)$/i.test(exe);
    // Steam 快捷方式（.url）/ Windows 快捷方式（.lnk）：由 ShellExecute 交给系统处理，cmd 会很快退出，
    // 需要按「启动器」处理并给 Steam/UAC 留出较长的窗口出现宽限期。
    const isLink = /\.(url|lnk)$/i.test(exe);
    const isGenshin = /genshin/i.test(String(game.id || '')) || /^(yuanshen|genshinimpact)\.exe$/i.test(path.basename(exe));
    if (isGenshin) this._ensureGenshinResolution(1920, 1080);
    let cwd = path.dirname(exe);
    if (game.cwd) {
      try {
        if (fs.statSync(game.cwd).isDirectory()) cwd = game.cwd;
      } catch (_) { /* 回退程序目录 */ }
    }
    const args = util.parseArgsString(game.args || '');
    let before;
    let beforePids;
    try {
      before = new Set(win.listWindows().map((w) => w.hwnd));
      beforePids = new Set(win.listProcesses().map((p) => p.pid));
    } catch (_) {
      before = new Set();
      beforePids = new Set();
    }

    // 声音路由：启动前预写该游戏 exe 的默认输出策略（虚拟声卡模式且开启转发游戏声音时）
    this._callAudio('prepare', game, exe);

    return new Promise((resolve, reject) => {
      let child;
      try {
        if (isBat) {
          child = this._spawnBat(exe, cwd, { detached: false, stdio: 'ignore' });
        } else if (isLink) {
          // .url / .lnk 不是可执行文件：必须用 ShellExecute（cmd start）交给系统处理（Steam 协议 / 快捷方式目标）。
          child = spawn('cmd.exe', ['/d', '/s', '/c', 'start', '""', exe], {
            cwd, detached: false, windowsHide: true, stdio: 'ignore',
          });
        } else {
          child = spawn(exe, args, { cwd, detached: false, windowsHide: false, stdio: 'ignore' });
        }
      } catch (err) {
        this._callAudio('stopped', game, 'spawn failed');
        this._restorePrimary(dispState);
        reject(this._friendlyError(err));
        return;
      }
      let settled = false;
      child.once('spawn', () => {
        settled = true;
        const entry = {
          game: { ...game },
          pid: child.pid,
          child,
          startedAt: Date.now(),
          hwnd: 0,
          before,
          beforePids,
          exited: false,
          exitAt: 0,
          exitTime: null,
          lastRefindAt: 0,
          findTimer: null,
          target,
          virtualPrimary: dispState.virtualPrimary,
          isLauncher: /launcher|启动器/i.test(path.basename(exe)) || isBat || isLink,
          isBat,
          isLink,
          hwndFoundAt: 0,
          settleMs: isGenshin ? 15000 : 0,
        };
        child.on('exit', () => {
          entry.exited = true;
          entry.exitAt = Date.now();
        });
        this._focusTries = 0;
        this._focusFails = 0;
        this.active = entry;
        log.info(`launched game "${game.name}" pid=${child.pid} exe=${exe} target=${target}`);
        this._callAudio('started', entry.game, child.pid);
        this._startFindWindow(entry);
        resolve(this.state());
      });
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          this._callAudio('stopped', game, 'launch failed');
          this._restorePrimary(dispState);
          reject(this._friendlyError(err));
          return;
        }
        log.warn('game process error:', err.message);
        if (this.active && this.active.child === child) {
          const entry = this.active;
          this._callAudio('stopped', entry.game, 'process error');
          this._restorePrimary(entry);
          this._clear(entry);
          this.onGameChange(false, entry.game);
        }
      });
    });
  }

  /**
   * 接管主机上已经手动启动的游戏进程（不重新启动、不切显示器）：
   * 找到该进程的窗口后按正常游戏会话跟踪，玩家即可串流并注入输入。
   */
  adopt(game, pid) {
    if (this.active) return this.state();
    if (!game || !pid) return null;
    const entry = {
      game: { ...game },
      pid: Number(pid),
      child: null,
      startedAt: Date.now(),
      hwnd: 0,
      before: null,
      beforePids: null,
      exited: false,
      exitAt: 0,
      exitTime: null,
      lastRefindAt: 0,
      findTimer: null,
      target: 'physical',
      virtualPrimary: false,
      adopted: true,
      lastPidCheckAt: 0,
      isLauncher: false,
      isBat: false,
      hwndFoundAt: 0,
      settleMs: 0,
    };
    this._focusTries = 0;
    this._focusFails = 0;
    this.active = entry;
    log.info(`adopted running game "${game.name}" pid=${entry.pid}`);
    this._callAudio('started', entry.game, entry.pid);
    this._startFindWindow(entry);
    return this.state();
  }

  /** 物理桌面目标：若之前残留虚拟屏为主屏，恢复物理屏 */
  _ensurePhysicalPrimary() {    try {
      const list = displays.listMonitors();
      const v = displays.virtualMonitor(list);
      if (v && v.primary) {
        const r = displays.restorePhysicalPrimary();
        if (r.ok) log.info('primary display restored to physical monitor');
      }
      if (win.desktopIconsHidden()) win.setDesktopIconsVisible(true);
      win.setTaskbarOnAllDisplays(true);
    } catch (_) { /* ignore */ }
  }

  _startFindWindow(entry) {
    const tick = () => {
      entry.findTimer = null;
      if (this.active !== entry) return;
      const hwnd = win.findGameWindow(new Set([entry.pid]), util.windowTokens(entry.game), entry.before, entry.beforePids,
        { allowPreexisting: !!entry.exited });
      if (hwnd) {
        if (entry.hwnd !== hwnd) entry.hwndFoundAt = Date.now();
        entry.hwnd = hwnd;
        this._keepOnVirtual(entry, hwnd);
        this._restorePhysicalForGame(entry, hwnd);
        win.focusWindow(hwnd);
        log.info(`game window found hwnd=${hwnd} pid=${entry.pid} target=${entry.target || 'physical'} admin=${win.isAdmin()}`);
        return;
      }
      const findTimeoutMs = entry.isLink ? 180000 : 120000;
      if (Date.now() - entry.startedAt > findTimeoutMs) {
        log.warn(`game window not found in ${Math.round(findTimeoutMs / 1000)}s, fallback to new-window matching`);
        return;
      }
      entry.findTimer = setTimeout(tick, 400);
    };
    entry.findTimer = setTimeout(tick, 350);
  }

  /**
   * 重新定位游戏窗口。
   * allowNew=true 时才允许「启动后新出现的大窗口」兜底（只用于启动初期的启动器交接），
   * 启动较久之后只用 pid / 标题关键词匹配，避免把别的新弹窗误认成游戏。
   */
  _refind(entry) {
    // 启动器交接 / UAC 授权等待 / Steam 拉起游戏可能比较久，放宽到 120 秒（.url/.lnk 180 秒）内允许「启动后新出现的大窗口」兜底
    const allowNew = Date.now() - entry.startedAt < (entry.isLink ? 180000 : 120000);
    const hwnd = win.findGameWindow(new Set([entry.pid]), util.windowTokens(entry.game), allowNew ? entry.before : null, entry.beforePids,
      { allowPreexisting: !!entry.exited });
    if (hwnd && hwnd !== entry.hwnd) {
      entry.hwnd = hwnd;
      entry.hwndFoundAt = Date.now();
    } else if (hwnd) {
      entry.hwnd = hwnd;
    }
    return hwnd;
  }

  refindWindow(entry) {
    return this._refind(entry);
  }

  // ------------------------------------------------------------ 监测

  _tick() {
    try {
      const entry = this.active;
      if (!entry) return;
      // 接管的外部游戏没有 child 的 'exit' 事件：每 4 秒确认进程还在，否则按退出处理
      if (entry.adopted && !entry.child) {
        const now = Date.now();
        if (!entry.lastPidCheckAt || now - entry.lastPidCheckAt >= 4000) {
          entry.lastPidCheckAt = now;
          let alive = false;
          try {
            alive = win.listProcesses().some((p) => p.pid === entry.pid);
          } catch (_) {
            alive = !!entry.hwnd && win.isWindowVisible(entry.hwnd);
          }
          if (!alive && !entry.exited) {
            log.info(`adopted game process exited pid=${entry.pid} (${entry.game.name})`);
            entry.exited = true;
            entry.exitAt = now;
          }
        }
      }
      // 持续重新匹配最佳窗口：适配「先出现启动器窗口、随后游戏本体另起进程」的启动器游戏
      // （例如终末地：Launcher.exe → Games.exe → Endfield.exe），游戏窗口出现后自动从启动器切到游戏。
      // 窗口已稳定超过 10 秒后降低轮询频率（findGameWindow 要枚举全部窗口，约 5ms 一次，别频繁占用事件循环）
      const refindMs = entry.hwnd && Date.now() - (entry.hwndFoundAt || 0) > 10000 ? 3000 : 900;
      if (Date.now() - (entry.lastRefindAt || 0) >= refindMs) {
        entry.lastRefindAt = Date.now();
        const best = this._refind(entry);
        if (best && best !== entry.hwnd) {
          const prev = entry.hwnd || 0;
          entry.hwnd = best;
          log.info(`game window switched hwnd=${prev} -> ${best} (${entry.game.name})`);
        }
      }
      // 虚拟屏运行的游戏：窗口出现后把主屏还给物理屏；窗口被移回物理屏/改变位置时拉回虚拟屏
      if (entry.target === 'virtual') {
        if (entry.virtualPrimary) this._restorePhysicalForGame(entry, entry.hwnd);
        if (entry.hwnd && win.isWindowVisible(entry.hwnd)) this._keepOnVirtual(entry, entry.hwnd);
      }
      if (entry.exited) {
        // 进程已退出：窗口还在（启动器交接 / 商店应用外壳进程）就继续算运行中；
        // 只有窗口真的消失、且兜底也找不到新窗口时，才开始 5 秒退出倒计时。
        if (!win.isWindowVisible(entry.hwnd)) {
          const h = this._refind(entry);
          if (h || win.isWindowVisible(entry.hwnd)) {
            entry.exitTime = null;
          } else if ((entry.isBat || entry.isLink) && !entry.hwnd && Date.now() - entry.startedAt < (entry.isLink ? 180000 : 120000)) {
            // .bat / .url / .lnk 启动的外壳进程（cmd / Steam 协议处理器）会很快退出，
            // 与游戏本体窗口出现之间可能隔了 UAC 确认 + Steam 启动：等窗口出现再判断退出
            entry.exitTime = null;
          } else if (entry.exitTime == null) {
            entry.exitTime = Date.now();
          }
        } else {
          entry.exitTime = null;
        }
        if (entry.exitTime != null && Date.now() - entry.exitTime > 5000) {
          const game = entry.game;
          this._callAudio('stopped', game, 'game exited');
          this._restorePrimary(entry);
          this._clear(entry);
          log.info('game exited:', game.name);
          this.onGameChange(false, game);
        }
      } else {
        entry.exitTime = null;
        if (entry.hwnd && !win.isWindowVisible(entry.hwnd)) entry.hwnd = 0;
      }
    } catch (err) {
      log.error('runtime monitor error:', err);
    }
  }

  // ------------------------------------------------------------ 结束

  /** 清空滚轮累积（断开/停止时调用） */
  resetInput() {
    this.wheelAcc = 0;
  }

  stop() {
    this.resetInput();
    const entry = this.active;
    if (!entry) return false;
    try { vhidMod.vhid.releaseAll(); } catch (_) { /* ignore */ }
    this._clear(entry);
    const child = entry.child;
    if (child && !entry.exited && child.exitCode === null) {
      try {
        spawnSync('taskkill', ['/F', '/T', '/PID', String(entry.pid)], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
      } catch (_) { /* ignore */ }
      try {
        child.kill();
      } catch (_) { /* ignore */ }
    }
    const hwnd = entry.hwnd;
    if (hwnd && win.isWindowVisible(hwnd)) {
      // 启动器已退出 / 进程不在手里：向游戏窗口发关闭消息
      try {
        win.postMessage(hwnd, 0x0010, 0, 0); // WM_CLOSE
        util.sleepMs(350);
        if (win.isWindowVisible(hwnd)) win.postMessage(hwnd, 0x0012, 0, 0); // WM_QUIT
        util.sleepMs(150);
      } catch (_) { /* ignore */ }
      if (win.isWindowVisible(hwnd)) {
        // 脚本/启动器拉起的游戏本体不是 entry.child 的子进程（例如 .bat 里用 start 启动），按窗口 pid 结束进程树
        try {
          const wpid = win.windowPid(hwnd);
          if (wpid && wpid !== process.pid) {
            spawnSync('taskkill', ['/F', '/T', '/PID', String(wpid)], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
          }
        } catch (_) { /* ignore */ }
      }
    }
    this._restorePrimary(entry);
    this._callAudio('stopped', entry.game, 'game stopped');
    log.info('stopped game "' + entry.game.name + '"');
    return true;
  }

  // ------------------------------------------------------------ 焦点 / 输入

  /** 聚焦目标游戏窗口；返回当前应作为输入目标的窗口句柄（0 表示没有窗口） */
  ensureFocus() {
    const entry = this.active;
    if (!entry) return 0;
    let hwnd = Number(entry.hwnd || 0);
    if (!win.isWindowVisible(hwnd)) hwnd = this.refindWindow(entry) || 0;
    if (hwnd && win.getForegroundWindow() !== hwnd) {
      // 输入路径上每条消息都会调用这里；focusWindow 内部有 sleepSync(30) 同步等待，
      // 如果窗口暂时抢不到前台，绝不能每个鼠标事件都阻塞 30ms（会拖慢整条输入链路）。
      // 每秒最多尝试聚焦一次。
      const now = Date.now();
      if (now - (this._lastFocusTryAt || 0) > 1000) {
        this._lastFocusTryAt = now;
        this._focusTries = (this._focusTries || 0) + 1;
        const ok = win.focusWindow(hwnd);
        if (!ok) this._focusFails = (this._focusFails || 0) + 1;
        if (now - (this._lastFocusLogAt || 0) > 5000) {
          this._lastFocusLogAt = now;
          log.info(`refocus game window hwnd=${hwnd} ok=${ok} foreground=${win.getForegroundWindow()} tries=${this._focusTries} fails=${this._focusFails || 0}`);
        }
      }
    }
    return hwnd || 0;
  }

  applyInput(msg, opts) {
    if (!msg || typeof msg !== 'object') return;
    const t = msg.t;
    if (t !== 'm' && t !== 'mr' && t !== 'k' && t !== 'w' && t !== 'text' && t !== 'focus') return;
    const desktop = !!(opts && opts.desktop); // 控制电脑：不聚焦/不依赖任何游戏窗口，直接操作主机当前桌面
    const desktopRect = opts && opts.desktopRect && Number(opts.desktopRect.width) > 0 && Number(opts.desktopRect.height) > 0
      ? opts.desktopRect : null;
    // 游戏模式：实际被采集并送进画面的窗口矩形（已裁剪到所在显示器内，且视频按它的比例等比缩放+补黑边）。
    // 玩家端按这块矩形的比例换算触控坐标，主机也按它注入，窗口超出显示器被裁剪时也不会错位。
    const gameRect = !desktop && opts && opts.gameRect && Number(opts.gameRect.width) > 8 && Number(opts.gameRect.height) > 8
      ? opts.gameRect : null;
    const hwnd = desktop ? 0 : this.ensureFocus();
    const hidReady = () => vhidMod.vhid.ready || vhidMod.open();
    if (t === 'm') {
      const action = msg.a;
      const button = Number(msg.b || 0);
      const x = Number(msg.x);
      const y = Number(msg.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      // 鼠标统一走 SendInput 绝对定位（以前的低延迟方案）：
      // 虚拟 HID 鼠标是相对设备，绝对定位必须闭环校正，实测点击阻塞事件循环 30~60ms、
      // 拖动滞后 15~40px，手机端体感延迟明显；这里不再使用虚拟 HID 鼠标。
      // 玩家端给的是「画面内容内 0..1」坐标；游戏模式按目标窗口客户区映射，
      // 控制电脑模式按所选显示器（物理桌面 / 虚拟桌面）矩形映射到物理像素。
      if (desktop) {
        if (desktopRect) {
          if (action === 'move') win.mouseMoveToRect(desktopRect, x, y);
          else if (action === 'down') win.mouseButtonInRect(button, true, x, y, desktopRect);
          else if (action === 'up') win.mouseButtonInRect(button, false, x, y, desktopRect);
        } else {
          if (action === 'move') win.mouseMoveTo(0, x, y);
          else if (action === 'down') win.mouseButton(button, true, x, y, 0);
          else if (action === 'up') win.mouseButton(button, false, x, y, 0);
        }
      } else if (gameRect) {
        if (action === 'move') win.mouseMoveToRect(gameRect, x, y);
        else if (action === 'down') win.mouseButtonInRect(button, true, x, y, gameRect);
        else if (action === 'up') win.mouseButtonInRect(button, false, x, y, gameRect);
      } else if (action === 'move') win.mouseMoveTo(hwnd, x, y);
      else if (action === 'down') win.mouseButton(button, true, x, y, hwnd);
      else if (action === 'up') win.mouseButton(button, false, x, y, hwnd);
    } else if (t === 'mr') {
      const dx = Number(msg.dx);
      const dy = Number(msg.dy);
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) win.mouseMoveRel(dx, dy);
    } else if (t === 'k') {
      const code = String(msg.c || '');
      if (hidReady()) {
        const info = win.scanInfo(code);
        const usage = info ? vhidMod.usageOfScan(info[0], !!info[1]) : 0;
        if (usage) {
          vhidMod.vhid.keyUsage(usage, !!msg.d);
          return;
        }
      }
      win.sendKey(code, !!msg.d);
    } else if (t === 'w') {
      let dy = Number(msg.dy);
      if (!Number.isFinite(dy)) return;
      dy = Math.max(-600, Math.min(600, dy));
      this.wheelAcc += -dy * 1.2;
      if (Math.abs(this.wheelAcc) >= 30) {
        const delta = Math.trunc(this.wheelAcc);
        this.wheelAcc = 0;
        win.mouseWheel(delta);
      }
    } else if (t === 'text') {
      // 不限制远程发送文本长度（由用户自行控制，避免粘长文被截断）
      const text = String(msg.s || '');
      if (text) win.typeUnicode(text);
    }
  }
}

module.exports = { GameRuntime };
