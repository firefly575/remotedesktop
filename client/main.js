'use strict';
/**
 * 萤火云游戏 · 玩家端（Windows 桌面壳）
 *
 * 原理：窗口加载服务端地址（默认地址见下，可在连接设置页修改）。
 * 前端页面由服务端下发，本壳只负责：
 *   1. 记住用户配置的服务端地址（可改）
 *   2. 提供一个极简的「连接设置」页，地址不可达时让用户修改
 *   3. 全屏、菜单等桌面体验
 */
const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

// 占位地址：首次运行必须填自己的主机地址（连接设置页会引导）
const DEFAULT_URL = 'http://127.0.0.1:8765/';

const CONFIG_DIR = path.join(app.getPath('userData'));
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

// ---------------------------------------------------------------- 关键：WebCodecs 需要安全上下文
// 服务端是 http:// 私网地址，默认 isSecureContext=false，导致 VideoDecoder 等 API 不存在。
// 必须把 http 地址标记为安全源，否则前端报「浏览器不支持视频解码」。
// 注意：必须在 app ready 之前设置。
function readRawConfigUrl() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const cfg = JSON.parse(raw);
    if (cfg && typeof cfg.url === 'string' && cfg.url.trim()) return cfg.url.trim().replace(/\/+$/, '');
  } catch (err) { /* ignore */ }
  return DEFAULT_URL.replace(/\/+$/, '');
}

const SECURE_ORIGINS = [
  DEFAULT_URL.replace(/\/+$/, ''),
  readRawConfigUrl(),
  'http://127.0.0.1:8765',
  'http://localhost:8765',
];
app.commandLine.appendSwitch('unsafely-treat-insecure-origin-as-secure', Array.from(new Set(SECURE_ORIGINS)).join(','));
app.commandLine.appendSwitch('enable-features', 'WebCodecs');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---------------------------------------------------------------- 配置读写
function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const cfg = JSON.parse(raw);
    if (cfg && typeof cfg.url === 'string' && cfg.url.trim()) {
      return { url: cfg.url.trim() };
    }
  } catch (err) { /* 首次运行或损坏，用默认 */ }
  return { url: DEFAULT_URL };
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (err) {
    console.error('保存配置失败', err);
  }
}

function normalizeUrl(input) {
  let u = (input || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  // 去掉结尾多余斜杠，但保留根
  u = u.replace(/\/+$/, '');
  return u;
}

// ---------------------------------------------------------------- 窗口
let mainWindow = null;
let currentUrl = '';

function createMainWindow(url) {
  currentUrl = url;
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#070b16',
    title: '萤火云游戏',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 允许播放音视频（自动播放）
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  mainWindow.loadURL(url);

  mainWindow.webContents.on('did-fail-load', (event, code, desc, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    // 主文档加载失败（服务端不可达）→ 切到设置页
    if (code === -102 || code === -105 || code === -106 || code === -118 || code === -324) {
      showSetup('加载失败，请检查服务端地址与 Tailscale 连接。');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function showSetup(hint) {
  if (!mainWindow) return;
  const setupPath = path.join(__dirname, 'setup.html');
  const q = hint ? '?hint=' + encodeURIComponent(hint) : '';
  mainWindow.loadFile(setupPath, { query: hint ? { hint } : {} }).catch(() => {});
}

// ---------------------------------------------------------------- IPC
ipcMain.handle('get-config', () => {
  return { url: currentUrl || loadConfig().url, defaultUrl: DEFAULT_URL };
});

ipcMain.handle('save-url', (event, rawUrl) => {
  const url = normalizeUrl(rawUrl);
  if (!url) return { ok: false, error: '地址不能为空' };
  saveConfig({ url });
  // 新地址需要加入「安全源」列表才能启用 WebCodecs 解码，
  // 而该开关只在启动时生效，所以保存后直接重启应用。
  setTimeout(() => {
    app.relaunch();
    app.exit(0);
  }, 300);
  return { ok: true, url };
});

ipcMain.handle('open-external', (event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
  }
});

// ---------------------------------------------------------------- 菜单（保留 F5 刷新、全屏等快捷键）
function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '刷新', accelerator: 'F5', click: () => { if (mainWindow) mainWindow.webContents.reloadIgnoringCache(); } },
        { label: '全屏', role: 'togglefullscreen' },
        { type: 'separator' },
        { label: '连接设置', click: () => showSetup('') },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '重置缩放', role: 'resetZoom' },
        { type: 'separator' },
        { label: '开发者工具', role: 'toggleDevTools' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------- 启动
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    buildMenu();
    const cfg = loadConfig();
    createMainWindow(cfg.url);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
