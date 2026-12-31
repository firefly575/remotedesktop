'use strict';
/**
 * FIREFLY 主机声音采集进程（Electron 隐藏窗口）
 *
 * 为什么用 Electron：
 *   1) Chromium 在 Windows 上自带 WASAPI loopback 采集，且 Electron 的 setDisplayMediaRequestHandler
 *      支持 audio:'loopbackWithMute'：采集「系统正在播放的声音」的同时把主机默认输出端点静音
 *      （本机听不到，但采集到的仍是静音前的混音），不需要额外驱动/虚拟声卡；
 *   2) 项目里已有 Electron 可执行文件（client/node_modules/electron），直接复用，无需额外下载。
 *
 * 本进程只负责「采集 + 编码 + 通过本机 WebSocket 把 Opus 包交给 host/server.js」，
 * 声音是否只保留游戏、是否转发给玩家、什么时候停，全由 server.js 决定。
 *
 * 启动参数：
 *   --ws=ws://127.0.0.1:PORT/audio?token=...   本机服务端音频接收地址（必需）
 *   --log=path                                 日志文件
 *   --mode=loopbackWithMute|loopback|device   采集模式（默认 loopbackWithMute=本机静音；
 *                                             device=直接从指定采集设备采集，如虚拟声卡 CABLE Output）
 *   --device=名称                              device 模式下要采集的音频输入设备友好名
 *   --bitrate=64000                            Opus 码率
 */
const { app, BrowserWindow, desktopCapturer, session } = require('electron');
const fs = require('fs');
const path = require('path');

function argValue(name) {
  const prefix = '--' + name + '=';
  for (const a of process.argv) {
    if (a.startsWith(prefix)) return a.slice(prefix.length);
  }
  return '';
}

const wsUrl = argValue('ws');
const logPath = argValue('log');
const modeArg = argValue('mode');
const mode = modeArg === 'loopback' ? 'loopback' : (modeArg === 'device' ? 'device' : 'loopbackWithMute');
const device = argValue('device');
const bitrate = parseInt(argValue('bitrate'), 10) || 64000;

function log(msg) {
  const line = '[' + new Date().toISOString() + '] [audiocap] ' + msg;
  try {
    if (logPath) fs.appendFileSync(logPath, line + '\n');
  } catch (_) { /* ignore */ }
}

// 自动播放策略：隐藏窗口里创建的 AudioContext 不需要用户手势即可运行
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 多实例：每个服务端只启动一个；这里不用 requestSingleInstanceLock，避免服务端重启时旧进程未退出导致新进程直接退出

let win = null;

app.whenReady().then(async () => {
  app.setName('FIREFLY Audio Capture');
  if (process.platform === 'win32') app.setAppUserModelId('com.firefly.audiocap');
  log(`starting mode=${mode}${mode === 'device' ? ' device="' + device + '"' : ''} bitrate=${bitrate} ws=${wsUrl ? 'yes' : 'NO'} pid=${process.pid}`);
  if (!wsUrl) {
    log('missing --ws argument, quitting');
    app.quit();
    return;
  }
  if (mode === 'device') {
    // 直接采集指定输入设备（虚拟声卡 CABLE Output）：需要放行 media 权限（隐藏窗口无用户手势）
    try {
      session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => {
        cb(permission === 'media');
      });
      session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media');
    } catch (_) { /* ignore */ }
  }
  // 只捕获音频：Electron 的 handler 需要给出 video 源参数（用于屏幕选择），
  // 但渲染进程 getDisplayMedia({audio:true, video:false}) 不会真正开启屏幕视频采集
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      if (!sources || !sources.length) {
        log('no screen source available');
        callback({});
        return;
      }
      callback({ video: sources[0], audio: mode });
    } catch (err) {
      log('display media handler error: ' + (err && err.message));
      callback({});
    }
  }, { useSystemPicker: false });

  win = new BrowserWindow({
    show: false,
    width: 320,
    height: 200,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  try { win.setMenu(null); } catch (_) { /* ignore */ }
  win.webContents.on('console-message', (e, level, message) => {
    if (message) log('renderer: ' + message);
  });
  win.webContents.on('render-process-gone', (e, details) => {
    log('renderer gone: ' + JSON.stringify(details));
    setTimeout(() => { try { app.quit(); } catch (_) { /* ignore */ } }, 200);
  });
  win.on('closed', () => { win = null; app.quit(); });

  const query = '?ws=' + encodeURIComponent(wsUrl)
    + '&log=' + encodeURIComponent(logPath || '')
    + '&mode=' + encodeURIComponent(mode)
    + '&device=' + encodeURIComponent(device || '')
    + '&bitrate=' + bitrate;
  win.loadFile(path.join(__dirname, 'index.html'), { search: query }).catch((err) => {
    log('loadFile failed: ' + (err && err.message));
    app.quit();
  });
}).catch((err) => {
  log('startup error: ' + (err && err.stack || err));
  app.quit();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { log('quitting'); });
process.on('SIGTERM', () => { try { app.quit(); } catch (_) { /* ignore */ } });
process.on('SIGINT', () => { try { app.quit(); } catch (_) { /* ignore */ } });
