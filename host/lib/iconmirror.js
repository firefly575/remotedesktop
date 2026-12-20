'use strict';
/**
 * 萤火云游戏 · 桌面图标镜像层进程管理
 *
 * 虚拟显示器（MttVDD）是一块标准 Windows 显示设备，但 Windows 桌面图标只画在主屏上。
 * 这里在应用层为虚拟屏启动一个 Electron 透明置底窗口（host/iconmirror），
 * 把桌面图标镜像到虚拟屏；当虚拟屏是主屏时镜像层自动隐藏，避免与系统图标重复。
 *
 * 用法：
 *   const iconMirror = require('./lib/iconmirror');
 *   iconMirror.ensure();   // 确保镜像层进程在运行（幂等，可在定时器里反复调用）
 *   iconMirror.stop();     // 服务端退出时结束进程
 */
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const APP_DIR = path.join(ROOT, 'host', 'iconmirror');
const ELECTRON_EXE = path.join(ROOT, 'client', 'node_modules', 'electron', 'dist', 'electron.exe');
const LOG_PATH = path.join(ROOT, 'host', 'data', 'icon_mirror.log');

let child = null;
let childPid = 0;
let stopping = false;
let restartTimer = null;
let lastMissingLog = 0;
let startCount = 0;

function alive() {
  return !!(child && child.exitCode === null && !child.killed);
}

function spawnMirror() {
  if (alive()) return true;
  if (!fs.existsSync(ELECTRON_EXE)) {
    const now = Date.now();
    if (now - lastMissingLog > 60000) {
      lastMissingLog = now;
      console.warn('[iconmirror] 找不到 Electron 可执行文件:', ELECTRON_EXE);
    }
    return false;
  }
  if (!fs.existsSync(APP_DIR)) return false;
  const env = { ...process.env };
  // 某些宿主/沙箱会注入 ELECTRON_RUN_AS_NODE，必须清掉，否则 electron.exe 会以 node 模式运行
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  try {
    child = spawn(ELECTRON_EXE, [APP_DIR, '--target=virtual', '--log=' + LOG_PATH], {
      cwd: APP_DIR,
      env,
      detached: false,
      windowsHide: false,
      stdio: 'ignore',
    });
    childPid = child.pid || 0;
    startCount += 1;
    console.log(`[iconmirror] started pid=${childPid} (start #${startCount})`);
    child.once('exit', (code, signal) => {
      const pid = childPid;
      child = null;
      childPid = 0;
      console.log(`[iconmirror] exited pid=${pid} code=${code} signal=${signal || ''}`);
      if (!stopping) {
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => { ensure(); }, 2000);
        if (restartTimer.unref) restartTimer.unref();
      }
    });
    child.once('error', (err) => {
      console.warn('[iconmirror] spawn error:', err.message);
    });
    return true;
  } catch (err) {
    console.warn('[iconmirror] spawn failed:', err.message);
    return false;
  }
}

/** 确保图标镜像层在运行（幂等） */
function ensure() {
  if (stopping) return false;
  if (alive()) return true;
  return spawnMirror();
}

/** 结束镜像层进程（连带 Electron 子进程） */
function stop() {
  stopping = true;
  clearTimeout(restartTimer);
  restartTimer = null;
  const pid = childPid || (child && child.pid) || 0;
  child = null;
  childPid = 0;
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else if (child) {
      child.kill('SIGTERM');
    }
  } catch (_) { /* ignore */ }
}

function status() {
  return { running: alive(), pid: childPid, starts: startCount, logPath: LOG_PATH };
}

module.exports = { ensure, stop, status, LOG_PATH, ELECTRON_EXE, APP_DIR };
