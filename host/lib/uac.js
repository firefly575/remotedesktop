'use strict';
/**
 * 萤火云游戏 · UAC 远程协助
 *
 * 目标：启动需要管理员权限的游戏时，如果主机弹出 UAC 授权框，
 * 玩家在手机端也能看到这个弹窗并直接点击「是 / 否」。
 *
 * 原理：
 *   1. 服务端以管理员身份运行时（桌面上的「启动云游戏服务端.bat」会自动提权），
 *      由它启动的 requireAdministrator 程序会直接继承管理员令牌，不会再弹 UAC。
 *   2. 如果仍然出现 UAC（例如启动器自己再次请求提权），consent.exe 会弹窗。
 *      默认的 UAC 弹窗显示在「安全桌面」上，普通桌面的采集和键鼠注入都碰不到它。
 *      所以服务端启动时会把 PromptOnSecureDesktop 设为 0，让 UAC 弹窗显示在普通桌面上，
 *      采集切到整屏后手机就能看到，并把手机上的点击映射到整屏坐标（即 UAC 的「是 / 否」按钮）。
 *   3. 只改 PromptOnSecureDesktop（不关闭 UAC、不改通知级别），需要管理员权限；
 *      可在 config.json 里设置 "uac": { "remote": false } 关闭自动修改。
 */
const { spawnSync } = require('child_process');
const win = require('./win');
const util = require('./util');

const { log } = util;
const REG_PATH = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const REG_NAME = 'PromptOnSecureDesktop';

function ps(command) {
  try {
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    });
    return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || '').trim() };
  } catch (err) {
    return { ok: false, out: '', err: err.message };
  }
}

/** 读取 PromptOnSecureDesktop：1=UAC 在安全桌面（默认），0=UAC 在普通桌面 */
function readSecureDesktop() {
  const r = ps(`(Get-ItemProperty -Path '${REG_PATH}' -Name ${REG_NAME} -ErrorAction SilentlyContinue).${REG_NAME}`);
  if (!r.ok) return null;
  const v = parseInt(r.out, 10);
  return Number.isFinite(v) ? v : null;
}

function setSecureDesktop(value) {
  const v = value ? 1 : 0;
  const r = ps(`Set-ItemProperty -Path '${REG_PATH}' -Name ${REG_NAME} -Value ${v} -Type DWord -Force; (Get-ItemProperty -Path '${REG_PATH}' -Name ${REG_NAME}).${REG_NAME}`);
  return r.ok;
}

/**
 * 启动时调用：管理员身份下把 UAC 弹窗切到普通桌面，方便手机端显示与点击。
 * @param {{remote?:boolean}} opts
 */
function initRemoteUac(opts) {
  const remote = !opts || opts.remote !== false;
  const info = { remote, admin: win.isAdmin(), secureDesktop: null, changed: false };
  info.secureDesktop = readSecureDesktop();
  if (info.secureDesktop === null) return info;
  if (!remote) return info;
  if (info.secureDesktop === 0) return info;
  if (!info.admin) {
    log.warn('UAC 提示当前位于安全桌面，且服务端不是管理员：无法自动改为普通桌面（请用「启动云游戏服务端.bat」启动）');
    return info;
  }
  if (setSecureDesktop(0)) {
    info.changed = true;
    info.secureDesktop = 0;
    log.info('已将 PromptOnSecureDesktop 设为 0：UAC 弹窗会显示在普通桌面，手机端可远程查看并点击');
  } else {
    log.warn('修改 PromptOnSecureDesktop 失败，UAC 弹窗可能仍在安全桌面（手机端无法显示）');
  }
  return info;
}

/** 检测当前是否有 UAC 授权弹窗（consent.exe 正在运行） */
function detect() {
  try {
    const procs = win.listProcesses();
    const hit = procs.find((p) => String(p.name || '').toLowerCase() === 'consent.exe');
    return hit ? { active: true, pid: hit.pid } : { active: false, pid: 0 };
  } catch (_) {
    return { active: false, pid: 0 };
  }
}

module.exports = { initRemoteUac, readSecureDesktop, setSecureDesktop, detect };
