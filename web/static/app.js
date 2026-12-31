/* 远程游戏 · 玩家轻端 (H5) —— 纯原生 JS，无外部依赖
 * 传输：WebSocket（文本=控制/输入 JSON，二进制=H.264 访问单元帧）
 * 解码：WebCodecs VideoDecoder（Annex-B，超低延迟）→ Canvas 绘制
 */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    home: $('home'), player: $('player'),
    hostPill: $('hostPill'), hostPillText: $('hostPillText'),
    activeBanner: $('activeBanner'), activeName: $('activeName'),
    btnResume: $('btnResume'), btnStopActive: $('btnStopActive'),
    gameGrid: $('gameGrid'), emptyState: $('emptyState'), gameCount: $('gameCount'),
    homeTabs: $('homeTabs'), tabBtnGames: $('tabBtnGames'), tabBtnDesktop: $('tabBtnDesktop'), tabBtnSettings: $('tabBtnSettings'),
    tabGames: $('tabGames'), tabDesktop: $('tabDesktop'), tabSettings: $('tabSettings'), btnControlDesktop: $('btnControlDesktop'),
    video: $('remoteVideo'), touchLayer: $('touchLayer'), virtualCursor: $('virtualCursor'),
    uacBanner: $('uacBanner'), uacBannerText: $('uacBannerText'),
    btnBack: $('btnBack'), hudGameName: $('hudGameName'), hudStats: $('hudStats'),
    btnSettings: $('btnSettings'), settingsModal: $('settingsModal'), btnSettingsClose: $('btnSettingsClose'),
    keyModeOpts: $('keyModeOpts'),
    zoomInput: $('zoomInput'), zoomHint: $('zoomHint'), btnZoomIn: $('btnZoomIn'), btnZoomOut: $('btnZoomOut'),
    panPad: $('panPad'), btnPanCenter: $('btnPanCenter'),
    zoomPad: $('zoomPad'), zpZoomIn: $('zpZoomIn'), zpZoomOut: $('zpZoomOut'), zpCenter: $('zpCenter'),
    connModeOpts: $('connModeOpts'), connModeHint: $('connModeHint'),
    launchTargetOpts: $('launchTargetOpts'), launchTargetHint: $('launchTargetHint'),
    desktopTargetOpts: $('desktopTargetOpts'),
    btnLockMouse: $('btnLockMouse'), btnRightMode: $('btnRightMode'),
    btnKeyboard: $('btnKeyboard'), btnFullscreen: $('btnFullscreen'), btnEndGame: $('btnEndGame'),
    btnSound: $('btnSound'), btnSound2: $('btnSound2'), btnAudioCompat: $('btnAudioCompat'),
    lockHint: $('lockHint'),
    btnVkToggle: $('btnVkToggle'), virtualKeypad: $('virtualKeypad'),
    vkTabs: $('vkTabs'), vkBody: $('vkBody'), btnVkClose: $('btnVkClose'),
    gamepad: $('gamepad'), gpStick: $('gpStick'), gpKnob: $('gpKnob'),
    overlay: $('overlay'), overlaySpinner: $('overlaySpinner'), overlayTitle: $('overlayTitle'),
    overlaySub: $('overlaySub'), btnRetry: $('btnRetry'), btnSecure: $('btnSecure'),
    toast: $('toast'), toastHome: $('toastHome'),
    textModal: $('textModal'), textInput: $('textInput'), textCancel: $('textCancel'),
    textSend: $('textSend'), textSendEnter: $('textSendEnter'),
    keyModal: $('keyModal'), keyInput: $('keyInput'), keySubmit: $('keySubmit'),
    desktopAuthModal: $('desktopAuthModal'), desktopToken: $('desktopToken'),
    desktopPassword: $('desktopPassword'), desktopAuthError: $('desktopAuthError'),
    desktopAuthCancel: $('desktopAuthCancel'), desktopAuthSubmit: $('desktopAuthSubmit'),
    qualityOpts: $('qualityOpts'), fpsOpts: $('fpsOpts'), streamBr: $('streamBr'), streamBrLabel: $('streamBrLabel'), streamNote: $('streamNote'),
    streamApply: $('streamApply'), streamRefresh: $('streamRefresh'),
    audioForwardGame: $('audioForwardGame'), audioForwardDesktop: $('audioForwardDesktop'),
    audioModePill: $('audioModePill'), audioHint: $('audioHint'), audioRefresh: $('audioRefresh'),
    desktopIconsToVirtual: $('desktopIconsToVirtual'), vdPill: $('vdPill'), desktopHint: $('desktopHint'), desktopRefresh: $('desktopRefresh'),
    homeConnModeOpts: $('homeConnModeOpts'), homeConnModeHint: $('homeConnModeHint'),
    btnTermPowerShell: $('btnTermPowerShell'), btnTermCmd: $('btnTermCmd'), termHomeHint: $('termHomeHint'),
    wolMac: $('wolMac'), wolBroadcast: $('wolBroadcast'), wolPort: $('wolPort'), wolStatePill: $('wolStatePill'),
    wolSave: $('wolSave'), wolWake: $('wolWake'), wolHint: $('wolHint'),
    winStatePill: $('winStatePill'), winPhysicalMeta: $('winPhysicalMeta'), winVirtualMeta: $('winVirtualMeta'),
    winListPhysical: $('winListPhysical'), winListVirtual: $('winListVirtual'), winRefresh: $('winRefresh'),
    termView: $('termView'), termBack: $('termBack'), termTitle: $('termTitle'), termShellSwitch: $('termShellSwitch'),
    termHideBar: $('termHideBar'), termStatus: $('termStatus'), termStatusText: $('termStatusText'), termReconnect: $('termReconnect'),
    termScreen: $('termScreen'), termOutput: $('termOutput'), termInputLine: $('termInputLine'), termPrompt: $('termPrompt'),
    termInputBefore: $('termInputBefore'), termInputAfter: $('termInputAfter'), termCaret: $('termCaret'), termKbd: $('termKbd'),
    termSheet: $('termSheet'), termHistoryList: $('termHistoryList'), termHistoryClear: $('termHistoryClear'), termSheetClose: $('termSheetClose'),
    termToolbar: $('termToolbar'), termHistoryBtn: $('termHistoryBtn'), termKeyboardBtn: $('termKeyboardBtn'), termCollapseBtn: $('termCollapseBtn'),
    btnFileDownload: $('btnFileDownload'), btnFileUpload: $('btnFileUpload'),
    uploadStatus: $('uploadStatus'), phoneFileInput: $('phoneFileInput'),
    fileModal: $('fileModal'), fileClose: $('fileClose'), fileUp: $('fileUp'),
    fileRefresh: $('fileRefresh'), filePath: $('filePath'), fileList: $('fileList'),
    fileSelected: $('fileSelected'), fileDownloadBtn: $('fileDownloadBtn'),
  };

  const state = {
    view: 'home',
    key: localStorage.getItem('cp_access_key') || '',
    authRequired: false,
    // 连接线路：auto=自动；lan=内网连接；ts=Tailscale 连接；pub=公网连接
    // 不同线路可能属于不同源（origin），localStorage 不互通：切换时通过 ?conn= 等参数带过去并落地
    connMode: (() => {
      let qs = null;
      try { qs = new URLSearchParams(location.search); } catch (err) { qs = null; }
      const fromUrl = qs ? (qs.get('conn') || '') : '';
      const valid = fromUrl === 'auto' || fromUrl === 'lan' || fromUrl === 'ts' || fromUrl === 'pub';
      if (valid) {
        try { localStorage.setItem('cp_conn_mode', fromUrl); } catch (err) { /* ignore */ }
      }
      try {
        const tsAddr = qs && qs.get('tsaddr');
        const pubAddr = qs && qs.get('pubaddr');
        if (tsAddr) localStorage.setItem('cp_ts_addr', tsAddr);
        if (pubAddr) localStorage.setItem('cp_public_addr', pubAddr);
      } catch (err) { /* ignore */ }
      try {
        if (qs && (qs.has('conn') || qs.has('tsaddr') || qs.has('pubaddr'))) {
          qs.delete('conn'); qs.delete('tsaddr'); qs.delete('pubaddr');
          const q = qs.toString();
          history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
        }
      } catch (err) { /* ignore */ }
      if (valid) return fromUrl;
      const v = localStorage.getItem('cp_conn_mode');
      return (v === 'lan' || v === 'ts' || v === 'pub') ? v : 'auto';
    })(),
    lanUrls: [], lanSwitchTried: false,
    keyModalOpen: false,
    secureUrl: '',
    directHttpsPort: 0,
    games: [],
    active: null,
    busy: false,
    starting: false,
    // stream
    ws: null, wsOpen: false,
    decoder: null, decoderKeySeen: false, ctx: null,
    decoderFailCount: 0, decoderFailAt: 0,
    needKey: false, lastKeyReqAt: 0, keyReqTimer: null,
    exitIntent: false, kicked: false, configReload: false,
    reconnectScheduled: false, reconnectAttempts: 0, reconnectTimer: null,
    watchdog: null, statsTimer: null, pingTimer: null,
    connState: 'idle', streamInfo: null, rtt: null, rttRaw: null, fps: 0, frameCount: 0, fpsWindowStart: 0,
    // 主机当前采集的源矩形（屏幕像素）：视频按它的比例等比缩放+补黑边进 16:9 的流，
    // 触控坐标要按画面内容（去掉黑边后）的区域换算，不然非 16:9 的窗口/桌面在边缘会点偏
    captureRect: null,
    // 低延迟传输：wt=WebTransport(QUIC/UDP)，ws=WebSocket；vlat=视频帧端到端延迟(ms)
    wtInfo: null, wtFallbackUntil: 0, wtFailCount: 0, transportKind: '', connSeq: 0,
    clockOffsetUs: null, vlat: null,
    // 输入低延迟优化开关（由 /api/ping 下发，服务端 host/config.json 的 input 段可单独关闭）
    inputFlags: { coalesce: true, datagram: false },
    // 诊断统计：drawMs=解码输出到画布提交耗时(ms)，movesSent/movesDatagram=鼠标移动发送数
    drawMs: null, movesSent: 0, movesDatagram: 0, keyReqs: 0, decoderErrors: 0,
    // 画面卡死自检：最近一次收到视频帧 / 最近一次解码出画面 / 首帧后开始计时 / 上次自愈时间
    lastVideoRecvAt: 0, lastDecodedAt: 0, videoConnectedAt: 0, lastFreezeKickAt: 0,
    highLatencySince: 0, latencyFallbackDone: false,
    // 输入→画面反馈延迟(ms)：从发送输入到收到第一帧「该输入之后编码」的画面（含网络、主机处理、采集/编码、回传）
    fbLat: null, inputSentAt: null,
    // 主机声音（Opus 解码 + Web Audio 播放）：available=主机已开启声音转发，muted=手机端静音开关
    audio: {
      available: false, supported: true, config: null, decoder: null, decoderFails: 0,
      ctx: null, gain: null, ctxRate: 0, playAt: 0, sources: new Set(),
      // 静音只在本次串流内有效：不再从 localStorage 恢复，避免旧偏好导致「一进游戏就没声音」
      muted: false,
      // 兼容播放（MSE 封装 <audio>）手动开关：WebCodecs 看似正常但手机仍无声时可用
      compat: localStorage.getItem('cp_audio_compat') === '1',
      packets: 0, decoded: 0, drops: 0, bytes: 0, lat: null, errors: 0, underruns: 0, lastPacketAt: 0,
      // 手机兼容：WebCodecs AudioDecoder 不可用/解码失败时切到 MSE(WebM/Opus) 兜底
      mode: '', reason: '', useFallback: false, fallbackActive: false, fallback: null,
      hintShown: '', lastDiagAt: 0, lastDiagWhy: '', diagUaSent: false, lastResumeTryAt: 0,
    },
    homeTab: 'games',
    videoStarted: false, currentGame: null, currentMode: 'game',
    rightMode: false, touchId: null, secondTouchId: null, twoFingerHandled: false,
    // 常规（远程控制）模式：长按锁定鼠标左键（拖拽锁定），手指可抬起重新落点继续拖，轻点松开
    dragTimer: null, dragLock: false,
    keysDown: new Set(), wakeLock: null, textModalOpen: false,
    fullscreenOn: false,
    streamApplying: false, streamDraft: null, streamDraftDirty: false, streamReloadAt: 0,
    // 声音转发设置（主机 /api/audio）：forwardGame=转发游戏声音（仅远程游戏），forwardDesktop=转发远程控制声音（仅远程控制）
    audioSettings: null, audioSaving: false, audioLoaded: false, audioSavedNote: '',
    // 虚拟桌面设置（主机 /api/desktop）：iconsToVirtual=远程控制虚拟桌面期间是否把物理桌面图标移到虚拟屏
    desktopSettings: null, desktopSaving: false, desktopLoaded: false,
    // 首页 ping 下发的能力开关与在线状态
    hostOnline: null,
    terminalInfo: { enabled: true, cmd: true, powershell: true },
    // 远程开机：主机配置（也缓存到 localStorage + Android 原生桥，供离线唤醒使用）
    wolInfo: null, wolFetchedAt: 0, wolBusy: false,
    // 桌面窗口（设置页：主屏/虚拟屏窗口列表、移动窗口、结束软件）
    windowInfo: null, windowError: '', windowBusy: false, windowTimer: null,
    // 命令指示符（独立终端页面）运行态
    term: {
      open: false, shell: 'powershell', ws: null, connected: false, busy: false, closing: false,
      cwd: '', home: '', prompt: '', input: '', history: [], historyByShell: { cmd: [], powershell: [] },
      histIdx: -1, draft: '', ctrlArmed: false, out: '', lineBuf: '', sheetOpen: false, toolbarHidden: false,
      lastError: '', lastErrorCode: '', reconnectTimer: null,
    },
    // 控制电脑独立凭证（10 分钟有效，与游戏串流隔离）
    desktopAuthOpen: false, desktopTicket: '', desktopAuthRequired: false, desktopAuthBusy: false,
    // 主机配置了桌面密码时才显示密码框；密码为空时只校验令牌
    desktopAuthNeedPassword: false,
    // 手机端虚拟键盘
    vkOpen: false, vkPage: 'basic', vkToggled: new Set(), isTouch: false,
    settingsOpen: false,
    // 画面缩放（本地显示层：只缩放/平移画布，不改变主机分辨率与编码）；panX/panY 为放大后的平移像素
    zoom: 100, panX: 0, panY: 0,
    // 按键模式：normal=常规（右侧虚拟键盘）；game=游戏模式（屏幕摇杆 + 按键）
    keyMode: localStorage.getItem('cp_key_mode') === 'game' ? 'game' : 'normal',
    // 启动/控制目标：physical=物理桌面；virtual=虚拟桌面（MttVDD 虚拟屏）
    launchTarget: localStorage.getItem('cp_launch_target') === 'virtual' ? 'virtual' : 'physical',
    desktopTarget: localStorage.getItem('cp_desktop_target') === 'virtual' ? 'virtual' : 'physical',
    virtualAvailable: true, displays: null,
    // 文件传输：浏览电脑目录下载 / 选择手机文件上传
    uploadDir: '下载目录', uploading: false,
    fileModalOpen: false, fileDir: '', fileParent: null, fileEntries: [],
    fileSelectedEntry: null, fileReqSeq: 0,
    // UAC 远程协助：主机弹出 UAC 时切整屏采集，手机可直接点击授权框
    uacActive: false, uacSecure: false, uacRemote: true,
    // 游戏模式触控转视角：滑动只发相对鼠标移动（不按住左键），轻点才是左键点击
    gpLook: null,
    // 双击支持：手机两次落点不可能完全重合，第二次点击复用第一次的精确坐标，Windows 才会判定为双击
    lastTap: null, dblPending: null,
    touchDownAt: 0, touchStartX: 0, touchStartY: 0, touchMoved: false,
    // 文件列表双击下载
    fileLastTap: null,
  };

  const lastPointer = { x: 0.5, y: 0.5 };

  // 画质档位（分辨率 + 推荐码率）与帧率选项
  const QUALITY_PRESETS = [
    { id: '540p', label: '流畅', res: '960×540', width: 960, height: 540, bitrate: 2500 },
    { id: '720p', label: '均衡', res: '1280×720', width: 1280, height: 720, bitrate: 5000 },
    { id: '900p', label: '高清', res: '1600×900', width: 1600, height: 900, bitrate: 8000 },
    { id: '1080p', label: '超清', res: '1920×1080', width: 1920, height: 1080, bitrate: 12000 },
  ];
  const FPS_OPTIONS = [30, 45, 60];
  const DEFAULT_STREAM = { width: 1280, height: 720, fps: 30, bitrate: 6000, cursor: false };

  // ============================================================ 通用
  function showHomeToast(msg) {
    els.toastHome.textContent = msg;
    els.toastHome.hidden = false;
    clearTimeout(showHomeToast._t);
    showHomeToast._t = setTimeout(() => { els.toastHome.hidden = true; }, 3400);
  }
  function showToast(msg, ms = 2400) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => { els.toast.hidden = true; }, ms);
  }
  function setHostPill(cls, text) {
    if (els.hostPillText.textContent === text && els.hostPill.classList.contains(cls || '')) return;
    els.hostPill.classList.remove('ok', 'bad');
    if (cls) els.hostPill.classList.add(cls);
    els.hostPillText.textContent = text;
  }
  function setOverlay(title, sub, spinner, showRetry, secureUrl) {
    els.overlayTitle.textContent = title || '';
    els.overlaySub.textContent = sub || '';
    els.overlaySpinner.hidden = !spinner;
    els.btnRetry.hidden = !showRetry;
    els.btnSecure.hidden = !secureUrl;
    if (secureUrl) els.btnSecure.dataset.url = secureUrl;
    els.overlay.hidden = false;
  }

  // 直连模式：通过公网 IPv6 / 局域网 IPv4 字面量地址访问（不经过 Tailscale 域名）
  // 注意：Tailscale 的 100.64.0.0/10 地址虽然是 IPv4 字面量，但仍属于 Tailscale 组网，
  // 必须走 Tailscale Serve 的受信任 HTTPS 域名（自签 9443 在 WebView 里会被直接拒绝）。
  function isTailscaleIp(h) {
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
    if (!m) return false;
    return Number(m[1]) === 100 && Number(m[2]) >= 64 && Number(m[2]) <= 127;
  }
  function isIpv4Host(h) {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h || '');
    return !!m && m.slice(1).every((x) => Number(x) >= 0 && Number(x) <= 255);
  }
  function isLiteralHost() {
    const h = location.hostname || '';
    return isIpv4Host(h) || /^\[.*\]$/.test(h);
  }
  function isDirectHost() {
    const h = location.hostname || '';
    if (/^\[.*\]$/.test(h)) return true;
    if (isIpv4Host(h)) return !isTailscaleIp(h);
    return false;
  }
  function directHttpsUrl() {
    const port = state.directHttpsPort || 9443;
    return `https://${location.hostname}:${port}${location.pathname || '/'}`;
  }
  function isLanHost() {
    const h = location.hostname || '';
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return (a === 192 && b === 168) || a === 10 || (a === 172 && b >= 16 && b <= 31);
  }
  function directLabel() {
    if (isLanHost()) return '内网连接';
    if (isDirectHost()) return '直连';
    if (isTailscaleIp(location.hostname || '')) return 'Tailscale';
    if (state.connMode === 'pub') return '公网连接';
    return 'Tailscale';
  }
  function connFailHint(withServer) {
    const tail = withServer ? '与服务端在线' : '';
    if (isDirectHost()) return '无法连接到主机，请确认主机地址与服务端在线';
    if (state.connMode === 'pub') return '无法连接到主机，请确认公网地址与服务端在线';
    if (state.connMode === 'lan') return '无法连接到主机，请确认手机与主机在同一 Wi-Fi、服务端正在运行';
    if (state.connMode === 'ts') return '无法连接到主机，请确认 Tailscale ' + (withServer ? '与服务端在线' : '在线');
    return '无法连接到主机，请确认 Tailscale ' + (withServer ? '与服务端在线' : '在线');
  }

  // ---------------- 连接线路：自动 / 内网连接 / Tailscale 连接 / 公网连接 ----------------
  // 内网连接：点击「查找服务器」从主机 /api/ping 下发的局域网地址（以及当前内网源）整理候选并探测，供用户选择后连接。
  // Tailscale / 公网连接：用户填写地址并「保存并连接」，同时写入本地与原生壳，下次启动仍使用该地址。
  const LAN_FAIL_COOLDOWN_MS = 5 * 60 * 1000;
  const CONN_STORAGE_KEYS = { ts: 'cp_ts_addr', pub: 'cp_public_addr' };
  const connUi = { lanFound: [], lanSelected: '', lanBusy: false, lanSearched: false, lanProbed: new Map() };

  function clearLanCooldown() {
    try { localStorage.removeItem('cp_lan_fail_until'); } catch (_) { /* ignore */ }
  }
  function lanCooldownUntil() {
    try { return Number(localStorage.getItem('cp_lan_fail_until') || 0) || 0; } catch (_) { return 0; }
  }
  function tsHomeUrl(ping) {
    const u = (ping && ping.httpsUrl) || state.secureUrl || '';
    if (u) return u;
    if (!isDirectHost()) return location.origin + '/';
    try { return localStorage.getItem('cp_ts_url') || ''; } catch (_) { return ''; }
  }
  function saveTsUrl(url) {
    if (!url) return;
    try { localStorage.setItem('cp_ts_url', url); } catch (_) { /* ignore */ }
  }
  // 跨源切换线路时把连接方式与已保存的地址通过 query 带过去（localStorage 按域名隔离）
  function withConnParam(url, mode) {
    if (!url) return url;
    try {
      const u = new URL(url, location.href);
      u.searchParams.set('conn', mode || state.connMode || 'auto');
      try {
        const ts = localStorage.getItem(CONN_STORAGE_KEYS.ts);
        const pub = localStorage.getItem(CONN_STORAGE_KEYS.pub);
        if (ts) u.searchParams.set('tsaddr', ts);
        if (pub) u.searchParams.set('pubaddr', pub);
      } catch (_) { /* ignore */ }
      return u.toString();
    } catch (_) {
      return url;
    }
  }
  async function probeUrl(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => { try { ctrl.abort(); } catch (_) { /* ignore */ } }, timeoutMs || 1200);
    try {
      const target = /\/$/.test(url) ? url + 'api/ping' : url;
      await fetch(target, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
      return true;
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  function connModeLabel(mode) {
    if (mode === 'lan') return '内网连接';
    if (mode === 'ts') return 'Tailscale 连接';
    if (mode === 'pub') return '公网连接';
    return '自动';
  }
  // 解析用户输入的地址：无协议时默认 https；IPv4 字面量（含 Tailscale IP）无端口时默认 9443，域名默认 443
  function buildEndpointUrl(raw) {
    let s = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      if (!u.hostname) return '';
      if (u.protocol === 'https:' && !u.port && isIpv4Host(u.hostname)) {
        u.port = String(state.directHttpsPort || 9443);
      }
      u.pathname = '/';
      u.search = '';
      u.hash = '';
      return u.toString();
    } catch (_) {
      return '';
    }
  }
  function connDetailEl(box) {
    if (!box) return null;
    const scope = box.closest('.set-card') || box.parentElement;
    return scope ? scope.querySelector('[data-conn-detail]') : null;
  }
  function setConnMsg(detail, kind, text) {
    if (!detail) return;
    const pane = detail.querySelector(`[data-pane="${kind}"]`);
    const el = pane && pane.querySelector('[data-conn-msg]');
    if (!el) return;
    el.textContent = text || '';
    el.hidden = !text;
  }
  function lanServerLabel(url) {
    try {
      const u = new URL(url);
      return u.host;
    } catch (_) {
      return url;
    }
  }
  function renderConnServers() {
    for (const box of [els.connModeOpts, els.homeConnModeOpts]) {
      const detail = connDetailEl(box);
      if (!detail) continue;
      const pane = detail.querySelector('[data-pane="lan"]');
      if (!pane) continue;
      const list = pane.querySelector('[data-conn-servers]');
      const tip = pane.querySelector('[data-conn-tip]');
      const connectBtn = pane.querySelector('[data-conn-connect]');
      const found = connUi.lanFound || [];
      if (tip) {
        if (connUi.lanBusy) tip.textContent = '正在搜索同一内网中的服务器…';
        else if (found.length) {
          const okCount = found.filter((u) => connUi.lanProbed.get(u) === true).length;
          tip.textContent = okCount
            ? `找到 ${found.length} 个内网地址（${okCount} 个可连接），请选择要连接的服务器`
            : `找到 ${found.length} 个内网地址，均未响应；请确认手机与主机在同一 Wi-Fi`;
        } else if (connUi.lanSearched) tip.textContent = '未发现同一内网中的服务器，请确认手机与主机在同一 Wi-Fi，且主机服务端正在运行';
        else tip.textContent = '搜索同一内网中的服务器';
      }
      if (!list) continue;
      list.innerHTML = '';
      if (connUi.lanBusy) {
        list.hidden = true;
      } else if (!found.length) {
        list.hidden = true;
      } else {
        list.hidden = false;
        for (const url of found) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'conn-server' + (url === connUi.lanSelected ? ' selected' : '');
          btn.dataset.url = url;
          const host = document.createElement('span');
          host.className = 'cs-host';
          host.textContent = lanServerLabel(url);
          const st = document.createElement('span');
          st.className = 'cs-state';
          const pr = connUi.lanProbed.get(url);
          st.textContent = pr === true ? '可连接' : pr === false ? '未响应' : '待检测';
          btn.appendChild(host);
          btn.appendChild(st);
          list.appendChild(btn);
        }
      }
      if (connectBtn) connectBtn.disabled = !connUi.lanSelected || connUi.lanBusy;
    }
  }
  function updateConnModeUI() {
    for (const box of [els.connModeOpts, els.homeConnModeOpts]) {
      if (!box) continue;
      box.querySelectorAll('.keymode-card').forEach((c) => {
        c.classList.toggle('active', c.dataset.cmode === state.connMode);
      });
      const detail = connDetailEl(box);
      if (!detail) continue;
      const show = state.connMode === 'lan' || state.connMode === 'ts' || state.connMode === 'pub';
      detail.hidden = !show;
      detail.querySelectorAll('[data-pane]').forEach((p) => {
        p.hidden = p.dataset.pane !== state.connMode;
      });
      if (show) {
        for (const kind of ['ts', 'pub']) {
          const inp = detail.querySelector(`[data-conn-input="${kind}"]`);
          if (!inp || document.activeElement === inp) continue;
          let saved = '';
          try { saved = localStorage.getItem(CONN_STORAGE_KEYS[kind]) || ''; } catch (_) { /* ignore */ }
          if (saved) inp.value = saved;
        }
      }
    }
    renderConnServers();
    let hint;
    if (state.connMode === 'pub') hint = '公网连接';
    else if (state.connMode === 'ts') hint = 'Tailscale 连接';
    else if (state.connMode === 'lan') hint = isLanHost() ? `内网连接 ${location.hostname}` : '内网连接';
    else if (isLanHost()) hint = `当前：内网连接 ${location.hostname}`;
    else if (isDirectHost()) hint = '当前：直连主机';
    else if (state.lanUrls && state.lanUrls.length) hint = '当前：自动（已发现内网地址）';
    else hint = '当前：自动';
    if (els.connModeHint) els.connModeHint.textContent = hint;
    if (els.homeConnModeHint) els.homeConnModeHint.textContent = hint;
  }
  async function maybeAutoSwitchLan(ping) {
    state.lanUrls = Array.isArray(ping.lanUrls) ? ping.lanUrls.filter(Boolean) : state.lanUrls;
    if (state.connMode !== 'auto') return false;
    if (isDirectHost()) return false;
    const lan = state.lanUrls && state.lanUrls.length ? state.lanUrls : (Array.isArray(ping.lanUrls) ? ping.lanUrls.filter(Boolean) : []);
    if (!lan.length) return false;
    if (Date.now() < lanCooldownUntil()) return false;
    if (state.lanSwitchTried) return false;
    state.lanSwitchTried = true;
    saveTsUrl(tsHomeUrl(ping));
    for (const url of lan) {
      if (await probeUrl(url, 1200)) {
        location.replace(withConnParam(url, 'auto'));
        return true;
      }
    }
    try { localStorage.setItem('cp_lan_fail_until', String(Date.now() + LAN_FAIL_COOLDOWN_MS)); } catch (_) { /* ignore */ }
    return false;
  }
  function bindConnDetail(detail) {
    if (!detail || detail.dataset.bound === '1') return;
    detail.dataset.bound = '1';
    detail.addEventListener('click', (e) => {
      const discover = e.target.closest('[data-conn-discover]');
      if (discover) { discoverLanServers(); return; }
      const srv = e.target.closest('.conn-server');
      if (srv) {
        connUi.lanSelected = srv.dataset.url || '';
        renderConnServers();
        return;
      }
      if (e.target.closest('[data-conn-connect]')) { connectSelectedLan(); return; }
      const save = e.target.closest('[data-conn-save]');
      if (save) { saveConnAddress(save.dataset.connSave, detail); }
    });
    detail.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.matches || !e.target.matches('[data-conn-input]')) return;
      e.preventDefault();
      saveConnAddress(e.target.dataset.connInput, detail);
    });
  }
  function setServerUrlEverywhere(url, kind) {
    try { localStorage.setItem(CONN_STORAGE_KEYS[kind], url); } catch (_) { /* ignore */ }
    state.connMode = kind;
    try { localStorage.setItem('cp_conn_mode', kind); } catch (_) { /* ignore */ }
    for (const box of [els.connModeOpts, els.homeConnModeOpts]) {
      const detail = connDetailEl(box);
      if (!detail) continue;
      const inp = detail.querySelector(`[data-conn-input="${kind}"]`);
      if (inp) inp.value = url;
      setConnMsg(detail, kind, '');
    }
    // 同步到原生壳：下次启动 / 离线仍使用这个地址，并记录当前连接方式与已保存地址
    try {
      const tsSaved = (function () { try { return localStorage.getItem(CONN_STORAGE_KEYS.ts) || ''; } catch (_) { return ''; } })();
      const pubSaved = (function () { try { return localStorage.getItem(CONN_STORAGE_KEYS.pub) || ''; } catch (_) { return ''; } })();
      if (window.FireflyNative && typeof window.FireflyNative.saveServerUrlWithMode === 'function') {
        window.FireflyNative.saveServerUrlWithMode(url, kind, tsSaved, pubSaved);
      } else if (window.FireflyNative && typeof window.FireflyNative.saveServerUrl === 'function') {
        window.FireflyNative.saveServerUrl(url);
      }
    } catch (_) { /* ignore */ }
    updateConnModeUI();
  }
  function saveConnAddress(kind, detail) {
    if (kind !== 'ts' && kind !== 'pub') return;
    const inp = detail && detail.querySelector(`[data-conn-input="${kind}"]`);
    const raw = inp ? inp.value.trim() : '';
    if (!raw) {
      setConnMsg(detail, kind, kind === 'ts' ? '请填写 Tailscale IP 地址' : '请填写公网 IP 或域名');
      if (inp) inp.focus();
      return;
    }
    const url = buildEndpointUrl(raw);
    if (!url) {
      setConnMsg(detail, kind, '地址格式不正确，请重新输入');
      if (inp) inp.focus();
      return;
    }
    setServerUrlEverywhere(url, kind);
    const go = () => {
      if (state.settingsOpen) closeSettings();
      location.replace(withConnParam(url, kind));
    };
    try {
      if (window.cloudplay && typeof window.cloudplay.setServerUrl === 'function') {
        Promise.resolve(window.cloudplay.setServerUrl(url)).catch(() => {}).then(go);
        return;
      }
    } catch (_) { /* ignore */ }
    go();
  }
  function connectSelectedLan() {
    if (!connUi.lanSelected) {
      notifyHome('请先查找并选择一台内网服务器');
      return;
    }
    const target = connUi.lanSelected;
    try {
      if (new URL(target).origin === location.origin) {
        notifyHome('当前已连接该内网服务器');
        return;
      }
    } catch (_) { /* ignore */ }
    clearLanCooldown();
    saveTsUrl(tsHomeUrl(null));
    state.connMode = 'lan';
    try { localStorage.setItem('cp_conn_mode', 'lan'); } catch (_) { /* ignore */ }
    updateConnModeUI();
    if (state.settingsOpen) closeSettings();
    location.replace(withConnParam(target, 'lan'));
  }
  async function discoverLanServers() {
    if (connUi.lanBusy) return;
    connUi.lanBusy = true;
    connUi.lanSearched = false;
    connUi.lanFound = [];
    connUi.lanSelected = '';
    connUi.lanProbed = new Map();
    renderConnServers();
    const urls = [];
    const add = (raw) => {
      if (!raw) return;
      let s = String(raw).trim();
      if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
      try {
        const u = new URL(s);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
        if (!isLanHostName(u.hostname)) return;
        u.pathname = '/'; u.search = ''; u.hash = '';
        const out = u.toString();
        if (!urls.includes(out)) urls.push(out);
      } catch (_) { /* ignore */ }
    };
    for (const u of (state.lanUrls || [])) add(u);
    if (isLanHost()) add(`https://${location.hostname}:${state.directHttpsPort || 9443}/`);
    try {
      const ping = await fetch('/api/ping', { cache: 'no-store' }).then((r) => (r && r.ok ? r.json() : null));
      if (ping) {
        state.directHttpsPort = Number(ping.directHttpsPort) || state.directHttpsPort;
        if (Array.isArray(ping.lanUrls)) state.lanUrls = ping.lanUrls;
        for (const u of (ping.lanUrls || [])) add(u);
        if (isLanHost()) add(`https://${location.hostname}:${state.directHttpsPort || 9443}/`);
      }
    } catch (_) { /* ignore */ }
    if (!urls.length) {
      connUi.lanBusy = false;
      connUi.lanSearched = true;
      renderConnServers();
      return;
    }
    const results = await Promise.all(urls.map(async (u) => [u, await probeUrl(u, 1600)]));
    for (const [u, ok] of results) connUi.lanProbed.set(u, ok);
    const reachable = results.filter((r) => r[1]).map((r) => r[0]);
    const reachSet = new Set(reachable);
    connUi.lanFound = reachable.concat(urls.filter((u) => !reachSet.has(u)));
    if (reachable.length) connUi.lanSelected = reachable[0];
    connUi.lanBusy = false;
    connUi.lanSearched = true;
    renderConnServers();
  }
  function isLanHostName(host) {
    if (!host) return false;
    const h = String(host).toLowerCase();
    if (h === 'localhost' || isIpv4Host(h)) {
      const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
      if (!m) return h === 'localhost';
      const a = Number(m[1]), b = Number(m[2]);
      return (a === 192 && b === 168) || a === 10 || (a === 172 && b >= 16 && b <= 31);
    }
    return /\.(local|lan|home|internal)$/i.test(h);
  }

  // 手机浏览器只有在 HTTPS 安全上下文中才会提供 WebCodecs（VideoDecoder）
  function securePlayerUrl() {
    if (isDirectHost()) return directHttpsUrl();
    // 兜底：从服务端下发的 httpsUrl；服务端没下发时只能让用户改用 HTTPS 地址访问
    return state.secureUrl || `https://${location.hostname}/`;
  }

  function streamCompatibilityIssue() {
    if (!window.isSecureContext) {
      const url = securePlayerUrl();
      return {
        title: isDirectHost() ? '请改用 HTTPS 直连地址' : '手机端需要 HTTPS 安全连接',
        sub: `当前是 HTTP 非安全连接，浏览器不会启用视频解码。请改用 ${url} 访问本页面。`,
        secureUrl: url,
      };
    }
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') {
      return {
        title: '当前浏览器不支持视频解码',
        sub: '请使用新版 Chrome / Edge / Safari（iOS 16.4 及以上）打开本页面，不要在微信 / QQ 等内置浏览器中打开。',
        secureUrl: '',
      };
    }
    return null;
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (state.key) headers['X-Access-Key'] = state.key;
    let res;
    try {
      res = await fetch(path, Object.assign({}, opts, { headers }));
    } catch (err) {
      throw new Error(connFailHint(true));
    }
    if (res.status === 401) {
      showKeyModal();
      throw new Error('需要访问口令');
    }
    let data = {};
    try { data = await res.json(); } catch (err) { /* ignore */ }
    if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
    return data;
  }

  // ============================================================ 访问口令
  function showKeyModal() {
    if (state.keyModalOpen) return;
    state.keyModalOpen = true;
    els.keyModal.hidden = false;
    setTimeout(() => els.keyInput.focus(), 60);
  }
  function hideKeyModal() {
    state.keyModalOpen = false;
    els.keyModal.hidden = true;
    els.keyInput.value = '';
    try { els.keyInput.blur(); } catch (err) { /* ignore */ }
    nativeHideKeyboard();
  }
  els.keySubmit.addEventListener('click', async () => {
    const v = els.keyInput.value.trim();
    if (!v) { els.keyInput.focus(); return; }
    state.key = v;
    localStorage.setItem('cp_access_key', v);
    hideKeyModal();
    await refreshHome(true);
  });
  els.keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); els.keySubmit.click(); }
  });

  // ============================================================ 首页选项栏
  function switchHomeTab(tab) {
    const t = tab === 'desktop' || tab === 'settings' ? tab : 'games';
    state.homeTab = t;
    const tabs = [
      ['games', els.tabBtnGames, els.tabGames],
      ['desktop', els.tabBtnDesktop, els.tabDesktop],
      ['settings', els.tabBtnSettings, els.tabSettings],
    ];
    for (const [name, btn, panel] of tabs) {
      if (!btn || !panel) continue;
      const on = name === t;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
      panel.hidden = !on;
    }
    if (t === 'settings') onHomeSettingsShown();
    else stopWindowPoll();
  }
  els.tabBtnGames.addEventListener('click', () => switchHomeTab('games'));
  els.tabBtnDesktop.addEventListener('click', () => switchHomeTab('desktop'));
  if (els.tabBtnSettings) els.tabBtnSettings.addEventListener('click', () => switchHomeTab('settings'));

  // ============================================================ 启动/控制目标（物理桌面 / 虚拟桌面）
  function renderTargetOptions() {
    const avail = state.virtualAvailable !== false;
    if (!avail) {
      if (state.launchTarget === 'virtual') {
        state.launchTarget = 'physical';
        try { localStorage.setItem('cp_launch_target', 'physical'); } catch (err) { /* ignore */ }
      }
      if (state.desktopTarget === 'virtual') {
        state.desktopTarget = 'physical';
        try { localStorage.setItem('cp_desktop_target', 'physical'); } catch (err) { /* ignore */ }
      }
    }
    const paint = (box, current) => {
      if (!box) return;
      box.querySelectorAll('.target-opt').forEach((btn) => {
        const t = btn.dataset.target === 'virtual' ? 'virtual' : 'physical';
        btn.classList.toggle('active', t === current);
        if (t === 'virtual') {
          btn.disabled = !avail;
          btn.classList.toggle('unavailable', !avail);
          btn.title = avail ? '在虚拟屏（MttVDD）中运行/显示' : '主机未检测到虚拟显示器';
        }
      });
    };
    paint(els.launchTargetOpts, state.launchTarget);
    paint(els.desktopTargetOpts, state.desktopTarget);
    if (els.launchTargetHint) {
      if (!avail) els.launchTargetHint.textContent = '主机未检测到虚拟显示器（需安装虚拟屏驱动）';
      else if (state.launchTarget === 'virtual') els.launchTargetHint.textContent = '游戏在虚拟屏中运行，物理屏保持正常使用';
      else els.launchTargetHint.textContent = '游戏在物理显示器上启动';
    }
  }

  function bindTargetOpts(box, key, storageKey) {
    if (!box) return;
    box.addEventListener('click', (e) => {
      const btn = e.target.closest('.target-opt');
      if (!btn || btn.disabled) return;
      const t = btn.dataset.target === 'virtual' ? 'virtual' : 'physical';
      if (t === 'virtual' && !state.virtualAvailable) {
        showHomeToast('主机未检测到虚拟显示器');
        return;
      }
      if (state[key] === t) return;
      state[key] = t;
      try { localStorage.setItem(storageKey, t); } catch (err) { /* ignore */ }
      renderTargetOptions();
    });
  }
  bindTargetOpts(els.launchTargetOpts, 'launchTarget', 'cp_launch_target');
  bindTargetOpts(els.desktopTargetOpts, 'desktopTarget', 'cp_desktop_target');
  renderTargetOptions();

  // ============================================================ 首页
  async function refreshHome(showError) {
    try {
      const ping = await fetch('/api/ping', { cache: 'no-store' }).then((r) => r.json());
      state.hostOnline = true;
      state.authRequired = !!ping.authRequired && ping.local !== true;
      state.desktopAuthRequired = !!ping.desktopAuth;
      state.desktopAuthNeedPassword = ping.desktopAuthPassword === true;
      state.secureUrl = ping.httpsUrl || '';
      state.directHttpsPort = Number(ping.directHttpsPort) || 0;
      state.wtInfo = (ping.wt && ping.wt.host && ping.wt.port) ? ping.wt : null;
      // 直连 IP / Tailscale IP / IPv6 字面量：不使用 Tailscale 域名/WebTransport
      if (isLiteralHost()) state.wtInfo = null;
      {
        const inf = ping.input || {};
        state.inputFlags = {
          coalesce: inf.coalesce !== false,
          datagram: inf.datagram !== false && !!(ping.wt && ping.wt.datagrams),
        };
      }
      if (ping.uploadDir) state.uploadDir = ping.uploadDir;
      if (ping.displays) state.displays = ping.displays;
      state.virtualAvailable = !!(ping.displays && ping.displays.virtual && ping.displays.virtual.available);
      renderTargetOptions();
      {
        const tm = ping.terminal;
        state.terminalInfo = (tm && typeof tm === 'object')
          ? { enabled: tm.enabled !== false, cmd: tm.enabled !== false && tm.cmd !== false, powershell: tm.enabled !== false && tm.powershell !== false }
          : { enabled: false, cmd: false, powershell: false };
        updateTerminalHomeUI();
      }
      // IPv6 / IP 直连：HTTP 非安全上下文没有 WebCodecs，自动切到同地址的自签 HTTPS 端口（不经过 Tailscale）
      if (isDirectHost() && location.protocol === 'http:') {
        location.replace(directHttpsUrl());
        return;
      }
      // 手机浏览器直接访问 http://100.x:8765 时没有 WebCodecs，自动改用同主机的 HTTPS 入口
      if (!window.isSecureContext && ping.httpsUrl && ping.viaTailnet) {
        location.replace(ping.httpsUrl);
        return;
      }
      state.lanUrls = Array.isArray(ping.lanUrls) ? ping.lanUrls : [];
      if (isLanHost()) clearLanCooldown();
      if (!isDirectHost()) {
        const switched = await maybeAutoSwitchLan(ping);
        updateConnModeUI();
        if (switched) return;
      } else {
        updateConnModeUI();
      }
      setHostPill('ok', '主机在线');
      // 首次进入首页时后台读取一次远程开机配置（缓存到本机与 Android 原生桥）；设置页打开时会再刷新
      if (!state.wolInfo && !(state.authRequired && !state.key) && Date.now() - (state.wolFetchedAt || 0) > 12000) {
        state.wolFetchedAt = Date.now();
        refreshWolInfo();
      } else {
        renderWolPanel();
      }
    } catch (err) {
      state.hostOnline = false;
      setHostPill('bad', '主机不可达');
      updateTerminalHomeUI();
      renderWolPanel();
      if (showError) showHomeToast(connFailHint(false));
      return;
    }
    if (state.authRequired && !state.key) {
      showKeyModal();
      return;
    }
    try {
      const data = await api('/api/games');
      state.games = data.games || [];
      state.active = data.active || null;
      renderHome();
    } catch (err) {
      if (err.message !== '需要访问口令') {
        setHostPill('bad', '主机不可达');
        if (showError) showHomeToast(err.message);
      }
    }
  }

  function coverClass(index) { return 'g' + (index % 6); }

  let homeGridSig = '';
  function gamesSignature(games) {
    return (games || []).map((g) => [g.id, g.name || '', g.desc || '', g.cover || ''].join('\u0001')).join('\u0002');
  }
  // 只更新「运行中」角标与按钮文案，不重建卡片（避免首页图片/标题每 4 秒闪烁重载）
  function patchGameRunningStates(games) {
    const map = new Map((games || []).map((g) => [String(g.id), g]));
    els.gameGrid.querySelectorAll('.game-card').forEach((card) => {
      const g = map.get(card.dataset.gid);
      if (!g) return;
      const running = !!g.running;
      const btn = card.querySelector('.game-foot .btn');
      if (btn) {
        btn.textContent = running ? '进入游戏' : '开始游戏';
        btn.classList.toggle('glow', running);
      }
      const cover = card.querySelector('.game-cover');
      let badge = cover ? cover.querySelector('.badge-running') : null;
      if (running && cover && !badge) {
        badge = document.createElement('span');
        badge.className = 'badge-running';
        badge.innerHTML = '<i></i>运行中';
        cover.appendChild(badge);
      } else if (!running && badge) {
        badge.remove();
      }
    });
  }
  function renderHome() {
    if (state.active) {
      els.activeBanner.hidden = false;
      els.activeName.textContent = state.active.name || '';
    } else {
      els.activeBanner.hidden = true;
    }
    const grid = els.gameGrid;
    const games = state.games || [];
    const sig = gamesSignature(games);
    if (sig === homeGridSig && grid.children.length === games.length) {
      // 游戏列表没变：只同步运行状态，不重建 DOM
      patchGameRunningStates(games);
      return;
    }
    homeGridSig = sig;
    grid.innerHTML = '';
    els.gameCount.textContent = games.length ? `共 ${games.length} 款` : '';
    els.emptyState.hidden = games.length > 0;
    const currentGame = (id) => (state.games || []).find((x) => String(x.id) === String(id)) || null;
    games.forEach((game, index) => {
      const card = document.createElement('article');
      card.className = 'game-card';
      card.dataset.gid = String(game.id);
      const cover = document.createElement('div');
      cover.className = 'game-cover ' + coverClass(index);
      const coverSrc = (game.cover || '').trim();
      if (/^(https?:\/\/|\/)/.test(coverSrc)) {
        const img = document.createElement('img');
        img.className = 'cover-img';
        img.src = coverSrc;
        img.alt = game.name || '';
        img.loading = 'lazy';
        cover.appendChild(img);
      } else {
        const glyph = document.createElement('span');
        glyph.className = 'glyph';
        glyph.textContent = coverSrc || Array.from(game.name || '游')[0];
        cover.appendChild(glyph);
      }
      if (game.running) {
        const badge = document.createElement('span');
        badge.className = 'badge-running';
        badge.innerHTML = '<i></i>运行中';
        cover.appendChild(badge);
      }
      const body = document.createElement('div');
      body.className = 'game-body';
      const name = document.createElement('h3');
      name.className = 'game-name';
      name.textContent = game.name || '未命名游戏';
      name.title = game.name || '';
      const desc = document.createElement('p');
      desc.className = 'game-desc';
      desc.textContent = game.desc || '主机本地游戏 · 点击即可远程开玩';
      const foot = document.createElement('div');
      foot.className = 'game-foot';
      const meta = document.createElement('span');
      meta.className = 'game-meta';
      meta.innerHTML = '<i></i>主机本地 · 云串流';
      const btn = document.createElement('button');
      btn.className = 'btn primary sm' + (game.running ? ' glow' : '');
      btn.textContent = game.running ? '进入游戏' : '开始游戏';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleGameClick(currentGame(game.id) || game);
      });
      foot.appendChild(meta);
      foot.appendChild(btn);
      body.appendChild(name);
      body.appendChild(desc);
      body.appendChild(foot);
      card.appendChild(cover);
      card.appendChild(body);
      card.addEventListener('click', () => handleGameClick(currentGame(game.id) || game));
      grid.appendChild(card);
    });
  }

  async function handleGameClick(game) {
    if (state.busy || state.view !== 'home') return;
    if (game.running) {
      enterPlayerView(game, { start: false });
      return;
    }
    if (state.active && state.active.id !== game.id) {
      const ok = window.confirm(`主机正在运行「${state.active.name}」。\n开始「${game.name}」会先结束它，继续吗？`);
      if (!ok) return;
    }
    enterPlayerView(game, { start: true });
  }

  els.btnResume.addEventListener('click', () => {
    if (!state.active || state.busy) return;
    const g = state.active;
    enterPlayerView({ id: g.id, name: g.name }, { start: false });
  });
  els.btnStopActive.addEventListener('click', async () => {
    if (state.busy) return;
    state.busy = true;
    try {
      await api('/api/session/stop', { method: 'POST', body: '{}' });
      showHomeToast('已结束主机上的游戏');
      await refreshHome(false);
    } catch (err) {
      showHomeToast(err.message);
    } finally {
      state.busy = false;
    }
  });

  // ============================================================ 视图切换
  function showView(view) {
    state.view = view;
    els.home.hidden = view !== 'home';
    els.player.hidden = view !== 'player';
    document.body.style.overflow = view === 'player' ? 'hidden' : '';
    if (view === 'home') {
      // 回到游戏选择页：确保退出全屏并恢复竖屏（Android 壳锁定 PORTRAIT）
      try { const b = nativeBridge(); if (b && typeof b.exitFullscreen === 'function') b.exitFullscreen(); } catch (err) { /* ignore */ }
    } else {
      stopWindowPoll();
    }
    updateGamepadVisibility();
  }

  // Android 壳（MainActivity）注入的原生桥：横屏锁定/沉浸式全屏与软键盘
  function nativeBridge() {
    const b = window.FireflyNative;
    return (b && typeof b.enterFullscreen === 'function') ? b : null;
  }
  function nativeShowKeyboard() {
    const b = nativeBridge();
    if (b && typeof b.showKeyboard === 'function') {
      try { b.showKeyboard(); } catch (err) { /* ignore */ }
    }
  }
  function nativeHideKeyboard() {
    const b = nativeBridge();
    if (b && typeof b.hideKeyboard === 'function') {
      try { b.hideKeyboard(); } catch (err) { /* ignore */ }
    }
  }

  async function tryEnterFullscreen() {
    state.fullscreenOn = true;
    const native = nativeBridge();
    if (native) {
      // Android 壳：原生锁横屏 + 沉浸式（WebView 内 requestFullscreen / orientation.lock 在部分机型不生效）
      try { native.enterFullscreen(); } catch (err) { /* ignore */ }
    } else {
      try {
        if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
        }
      } catch (err) { /* 桌面浏览器可能拒绝，忽略 */ }
      try {
        if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape');
      } catch (err) { /* 仅移动端且需全屏后可用 */ }
    }
    try {
      if (navigator.wakeLock && !state.wakeLock) {
        state.wakeLock = await navigator.wakeLock.request('screen');
        state.wakeLock.addEventListener('release', () => { state.wakeLock = null; });
      }
    } catch (err) { /* ignore */ }
  }

  async function leaveFullscreen() {
    state.fullscreenOn = false;
    const native = nativeBridge();
    if (native) {
      try { native.exitFullscreen(); } catch (err) { /* ignore */ }
    }
    try { if (document.fullscreenElement) await document.exitFullscreen(); } catch (err) { /* ignore */ }
    try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (err) { /* ignore */ }
    try { if (state.wakeLock) { await state.wakeLock.release(); state.wakeLock = null; } } catch (err) { /* ignore */ }
  }

  function applyPlayerModeChrome() {
    const desktop = state.currentMode === 'desktop';
    els.btnEndGame.hidden = desktop; // 控制电脑模式没有启动任何软件，因此不显示「结束游戏」
    els.btnBack.title = desktop ? '返回列表' : '返回列表（游戏保持运行）';
    els.hudGameName.textContent = desktop
      ? (state.desktopTarget === 'virtual' ? '远程控制 · 虚拟桌面' : '远程控制 · 物理桌面')
      : ((state.currentGame && state.currentGame.name) || '游戏');
  }

  // UAC 授权弹窗状态：显示提示条，并临时隐藏游戏模式手柄，让触控直接点到 UAC 按钮
  function setUacState(active, secureDesktop, remote, announce) {
    const was = state.uacActive;
    state.uacActive = !!active;
    if (secureDesktop !== undefined && secureDesktop !== null) state.uacSecure = Number(secureDesktop) === 1;
    if (remote !== undefined) state.uacRemote = remote !== false;
    els.player.classList.toggle('uac-mode', state.uacActive);
    if (state.uacActive) {
      const blocked = state.uacSecure || !state.uacRemote;
      els.uacBannerText.textContent = blocked
        ? '主机正在等待管理员授权（UAC），但 UAC 在安全桌面，手机端无法显示，请在电脑上点「是」'
        : '主机正在等待管理员授权（UAC），请直接点击画面中的「是」';
      els.uacBanner.classList.toggle('warn', blocked);
      els.uacBanner.hidden = false;
      if (announce && !was) showToast('检测到 UAC 授权弹窗，请点击画面中的「是」', 3800);
      releaseGamepad();
    } else {
      els.uacBanner.hidden = true;
      els.uacBanner.classList.remove('warn');
    }
    updateGamepadVisibility();
  }

  // 控制电脑：先做独立令牌验证，通过后凭证随 WS 连接发送
  function enterDesktopView() {
    openDesktopAuth();
  }

  // 主机密码为空时隐藏密码框，只让玩家输入令牌
  function syncDesktopAuthFields() {
    const need = state.desktopAuthNeedPassword;
    if (els.desktopPassword) {
      els.desktopPassword.hidden = !need;
      els.desktopPassword.disabled = !need;
    }
    const label = document.getElementById('desktopPasswordLabel');
    if (label) label.hidden = !need;
  }

  function openDesktopAuth() {
    if (state.desktopAuthOpen) return;
    state.desktopAuthOpen = true;
    syncDesktopAuthFields();
    els.desktopAuthModal.hidden = false;
    els.desktopAuthError.hidden = true;
    els.desktopToken.value = '';
    els.desktopPassword.value = '';
    // 必须在点击手势的同步调用栈内聚焦，WebView 才会允许弹出软键盘
    try { els.desktopToken.focus(); } catch (err) { /* ignore */ }
    nativeShowKeyboard();
  }
  function closeDesktopAuth() {
    state.desktopAuthOpen = false;
    els.desktopAuthModal.hidden = true;
    try { els.desktopToken.blur(); els.desktopPassword.blur(); } catch (err) { /* ignore */ }
    nativeHideKeyboard();
    els.desktopToken.value = '';
    els.desktopPassword.value = '';
  }
  async function submitDesktopAuth() {
    if (state.desktopAuthBusy) return;
    ensureAudioContext(); // 点击手势内先恢复/创建音频上下文（后面有 await，手势会失效）
    const token = els.desktopToken.value.trim();
    const needPassword = state.desktopAuthNeedPassword;
    const password = needPassword ? els.desktopPassword.value : '';
    if (!token || (needPassword && !password)) {
      els.desktopAuthError.textContent = needPassword ? '请填写令牌和密码' : '请填写令牌';
      els.desktopAuthError.hidden = false;
      return;
    }
    state.desktopAuthBusy = true;
    els.desktopAuthSubmit.disabled = true;
    try {
      const r = await api('/api/desktop/auth', {
        method: 'POST',
        body: JSON.stringify({ token, password }),
      });
      state.desktopTicket = r.disabled ? '' : (r.ticket || '');
      closeDesktopAuth();
      // 纯远程桌面：只打开串流，不调用任何启动/停止游戏的接口
      enterPlayerView(null, { mode: 'desktop' });
    } catch (err) {
      els.desktopAuthError.textContent = err.message || '验证失败';
      els.desktopAuthError.hidden = false;
    } finally {
      state.desktopAuthBusy = false;
      els.desktopAuthSubmit.disabled = false;
    }
  }

  async function enterPlayerView(game, opts = {}) {
    if (state.busy) return;
    const mode = opts.mode === 'desktop' ? 'desktop' : 'game';
    const isDesktop = mode === 'desktop';
    state.currentMode = mode;
    if (!isDesktop) state.desktopTicket = ''; // 游戏串流不携带桌面凭证
    state.currentGame = isDesktop ? null : game;
    const issue = streamCompatibilityIssue();
    if (issue) {
      showView('player');
      applyPlayerModeChrome();
      els.hudStats.textContent = '当前环境不支持画面解码';
      setOverlay(issue.title, issue.sub, false, false, issue.secureUrl);
      return;
    }
    state.busy = true;
    state.exitIntent = false;
    state.kicked = false;
    state.configReload = false;
    state.reconnectAttempts = 0;
    state.reconnectScheduled = false;
    tryEnterFullscreen(); // 必须在点击手势同步栈内触发
    // 每次进入串流都默认开启声音（静音仅本次串流内有效），避免旧静音偏好导致听不到游戏声音
    state.audio.muted = false;
    if (state.audio.gain) { try { state.audio.gain.gain.value = 1; } catch (err) { /* ignore */ } }
    updateSoundButton();
    ensureAudioContext(); // 手机浏览器要求 AudioContext 在用户手势内创建/恢复

    showView('player');
    initVirtualKeyboard(); // 每次进入串流重新判定，仅在手机/触屏端显示呼出按钮
    closeTextModal();
    applyPlayerModeChrome();
    state.panX = 0; state.panY = 0; // 每次进入串流画面回到居中
    applyVideoTransform();
    els.hudStats.textContent = '正在建立串流…';
    els.overlay.hidden = false;
    if (isDesktop) {
      setOverlay('正在连接主机桌面…', state.desktopTarget === 'virtual' ? '仅串流主机虚拟桌面，不会启动任何程序' : '仅串流主机物理桌面，不会启动任何程序', true, false);
    } else if (opts.start) {
      setOverlay('正在启动游戏…', `主机正在${state.launchTarget === 'virtual' ? '虚拟桌面' : '物理桌面'}拉起「${game.name}」，请稍候`, true, false);
      try {
        await api('/api/session/start', { method: 'POST', body: JSON.stringify({ id: game.id, target: state.launchTarget }) });
        state.active = { id: game.id, name: game.name };
      } catch (err) {
        showHomeToast(err.message || '启动失败');
        state.busy = false;
        goHome(false);
        return;
      }
    } else {
      setOverlay('正在连接主机…', isDirectHost() ? `${directLabel()}主机（不经过 Tailscale）` : '通过 Tailscale 建立低延迟串流', true, false);
    }
    state.busy = false;
    connectStream();
  }

  function goHome(withRefresh = true) {
    state.exitIntent = true;
    if (state.settingsOpen) closeSettings();
    if (state.vkOpen) openVirtualKeyboard(false);
    cleanupStream();
    closeAudio();
    closeTextModal();
    showView('home');
    leaveFullscreen();
    els.overlay.hidden = true;
    releaseAllKeys();
    if (withRefresh) refreshHome(true);
  }

  // ============================================================ 串流连接
  function closeDecoder() {
    const dec = state.decoder;
    state.decoder = null;
    state.decoderKeySeen = false;
    if (dec) {
      try { if (dec.state !== 'closed') dec.close(); } catch (err) { /* ignore */ }
    }
  }

  function cleanupStream() {
    clearTimeout(state.watchdog);
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    state.reconnectScheduled = false;
    state.configReload = false;
    stopTimers();
    if (state.ws) {
      const ws = state.ws;
      state.ws = null;
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try { ws.close(); } catch (err) { /* ignore */ }
    }
    closeDecoder();
    resetAudio();
    state.wsOpen = false;
    if (document.pointerLockElement) {
      try { document.exitPointerLock(); } catch (err) { /* ignore */ }
    }
    releaseAllKeys();
    state.connState = 'idle';
    state.streamInfo = null;
    state.captureRect = null;
    applyRemoteCursorMode();
    hideVirtualCursor();
    state.rtt = null;
    state.rttRaw = null;
    state.clockOffsetUs = null;
    state.pongEst = null;
    state.vlat = null;
    state.transportKind = '';
    resetMoveQueue();
    state.drawMs = null;
    state.movesSent = 0;
    state.movesDatagram = 0;
    state.keyReqs = 0;
    state.decoderErrors = 0;
    state.fbLat = null;
    state.inputSentAt = null;
    state.fps = 0;
    state.frameCount = 0;
    state.videoStarted = false;
    state.lastVideoRecvAt = 0;
    state.lastDecodedAt = 0;
    state.videoConnectedAt = 0;
    state.lastFreezeKickAt = 0;
    state.highLatencySince = 0;
    state.latencyFallbackDone = false;
    state.needKey = false;
    clearTimeout(state.keyReqTimer); state.keyReqTimer = null;
    state.touchId = null;
    state.secondTouchId = null;
    state.twoFingerHandled = false;
    state.gpLook = null;
    state.lastTap = null;
    state.dblPending = null;
    clearTimeout(state.dragTimer); state.dragTimer = null;
    state.dragLock = false;
    setUacState(false);
  }

  function stopTimers() {
    clearInterval(state.statsTimer); state.statsTimer = null;
    clearInterval(state.pingTimer); state.pingTimer = null;
  }

  function nowEpochUs() {
    return Math.round((performance.timeOrigin + performance.now()) * 1000);
  }
  // 当前感受延迟(ms)：控制通道往返 rtt 与视频帧端到端延迟 vlat 取较大值
  function currentLatency() {
    const r = state.rttRaw == null ? -1 : state.rttRaw;
    const v = state.vlat == null ? -1 : state.vlat;
    const m = Math.max(r, v);
    return m < 0 ? null : Math.round(m);
  }
  // 诊断入口（控制台可执行 __firefly() 查看当前传输方式与延迟构成，不影响正常功能）
  window.__firefly = () => ({
    transport: state.transportKind,
    rtt: state.rttRaw,
    vlat: state.vlat,
    latency: currentLatency(),
    offsetUs: state.clockOffsetUs,
    pongEst: state.pongEst == null ? null : state.pongEst,
    fps: state.fps,
    connState: state.connState,
    wtFallbackUntil: state.wtFallbackUntil,
    drawMs: state.drawMs == null ? null : Math.round(state.drawMs * 1000) / 1000,
    movesSent: state.movesSent || 0,
    movesDatagram: state.movesDatagram || 0,
    keyReqs: state.keyReqs || 0,
    decoderErrors: state.decoderErrors || 0,
    fbLat: state.fbLat == null ? null : Math.round(state.fbLat),
    inputCoalesce: state.inputFlags.coalesce,
    inputDatagram: state.inputFlags.datagram,
    audio: {
      available: state.audio.available,
      supported: state.audio.supported,
      muted: state.audio.muted,
      mode: state.audio.mode || '',
      fallback: !!state.audio.fallbackActive,
      reason: state.audio.reason || '',
      ctxRate: state.audio.ctxRate || 0,
      packets: state.audio.packets,
      decoded: state.audio.decoded,
      drops: state.audio.drops,
      lat: state.audio.lat == null ? null : Math.round(state.audio.lat),
      errors: state.audio.errors,
      underruns: state.audio.underruns,
      level: state.audio.level == null ? null : Math.round(state.audio.level * 1000) / 1000,
      ctxState: state.audio.ctx ? state.audio.ctx.state : '',
    },
  });

  function startPing() {
    clearInterval(state.pingTimer);
    // 每 0.5s 测一次往返延迟并上报「实际延迟」给主机：主机据此自动降低/恢复码率（低延迟自适应）
    state.pingTimer = setInterval(() => {
      const lat = currentLatency();
      sendControl({ t: 'ping', ts: performance.now(), rtt: lat == null ? undefined : lat });
    }, 500);
  }

  // 请求主机给一个关键帧：节流 1.2s，避免解码异常时反复重启主机 ffmpeg（会造成 1~2 秒卡顿）
  function requestKeyframe() {
    const now = performance.now();
    const wait = 1200 - (now - state.lastKeyReqAt);
    if (wait <= 0) {
      state.lastKeyReqAt = now;
      state.keyReqs += 1;
      sendControl({ t: 'keyframe' });
      return;
    }
    if (state.keyReqTimer) return;
    state.keyReqTimer = setTimeout(() => {
      state.keyReqTimer = null;
      state.lastKeyReqAt = performance.now();
      state.keyReqs += 1;
      sendControl({ t: 'keyframe' });
    }, wait);
  }

  function updateHudStats() {
    const parts = [];
    if (state.connState === 'connected') parts.push('已连接');
    else if (state.connState === 'lost') parts.push('重连中…');
    else parts.push('连接中…');
    const lat = currentLatency();
    if (lat != null) parts.push(`${lat}ms`);
    if (state.fbLat != null) parts.push(`反馈${Math.round(state.fbLat)}ms`);
    if (state.fps) parts.push(`${state.fps}fps`);
    if (state.audio.available) {
      if (!state.audio.supported) parts.push('声音不可用');
      else if (state.audio.muted) parts.push('声音关');
      else if (state.audio.ctx && state.audio.ctx.state === 'suspended') parts.push('声音待解锁');
      else parts.push('声音开');
    }
    const si = state.streamInfo;
    if (si && si.width) parts.push(`${si.width}×${si.height}`);
    els.hudStats.textContent = parts.join(' · ');
  }

  // ============================================================ 传输画质 / 帧率设置
  function normalizeStream(s) {
    if (!s || typeof s !== 'object') return null;
    const n = {
      width: parseInt(s.width, 10) || DEFAULT_STREAM.width,
      height: parseInt(s.height, 10) || DEFAULT_STREAM.height,
      fps: parseInt(s.fps, 10) || DEFAULT_STREAM.fps,
      bitrate: parseInt(s.bitrate, 10) || DEFAULT_STREAM.bitrate,
      cursor: s.cursor === true, // 默认不把主机指针烧录进视频，避免与本地指针重影
    };
    if (s.codec) n.codec = String(s.codec);
    if (s.level) n.level = String(s.level);
    return n;
  }

  function applyRemoteCursorMode() {
    // 主机开启「画面中叠加鼠标指针」时隐藏本地指针；关闭时显示本地指针（默认，操作跟手不闪烁）
    const remote = !!(state.streamInfo && state.streamInfo.cursor);
    els.player.classList.toggle('remote-cursor', remote);
  }

  function streamText(s) {
    if (!s) return '—';
    return `${s.width}×${s.height} @ ${s.fps} fps · ${s.bitrate} kbps`;
  }
  function draftText(d) {
    return `${d.width}×${d.height} @ ${d.fps} fps · ${d.bitrate} kbps`;
  }
  function draftKey(d) {
    return d ? [d.width, d.height, d.fps, d.bitrate, d.cursor ? 1 : 0].join('|') : '';
  }
  function sameStream(a, b) {
    return !!a && !!b && a.width === b.width && a.height === b.height && a.fps === b.fps && a.bitrate === b.bitrate && (a.cursor === undefined || a.cursor === b.cursor);
  }
  function notifyStream(msg, isError) {
    if (state.view === 'player') showToast(msg, 3000);
    else showHomeToast(msg);
  }

  function renderStreamSummary() {
    const d = state.streamDraft;
    if (!d) return;
    if (els.streamBr) els.streamBr.value = String(d.bitrate);
    if (els.streamBrLabel) els.streamBrLabel.textContent = `${d.bitrate} kbps`;
    const cur = state.streamInfo || DEFAULT_STREAM;
    if (els.streamNote) {
      els.streamNote.classList.remove('error');
      if (sameStream(cur, d)) {
        els.streamNote.textContent = `当前设置：${draftText(d)}`;
      } else {
        els.streamNote.textContent = `当前：${streamText(cur)} → 保存后：${draftText(d)}`;
      }
    }
    if (els.streamApply) {
      els.streamApply.disabled = !!state.streamApplying;
      els.streamApply.textContent = state.streamApplying ? '正在保存…' : '保存设置';
    }
  }

  // 首页「设置」里的画质/帧率控件（原弹窗已迁移到设置 tab）
  function renderStreamModal() {
    const d = state.streamDraft;
    if (!d || !els.qualityOpts || !els.fpsOpts) return;
    // 画质档位
    els.qualityOpts.innerHTML = '';
    for (const q of QUALITY_PRESETS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt-btn' + (d.width === q.width && d.height === q.height ? ' active' : '');
      const title = document.createElement('b');
      title.textContent = `${q.label} ${q.id.toUpperCase()}`;
      const sub = document.createElement('span');
      sub.textContent = q.res;
      b.appendChild(title);
      b.appendChild(sub);
      b.addEventListener('click', () => {
        state.streamDraftDirty = true;
        d.width = q.width;
        d.height = q.height;
        d.bitrate = q.bitrate;
        renderStreamModal();
      });
      els.qualityOpts.appendChild(b);
    }
    // 帧率
    els.fpsOpts.innerHTML = '';
    for (const fps of FPS_OPTIONS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'opt-btn' + (d.fps === fps ? ' active' : '');
      const title = document.createElement('b');
      title.textContent = `${fps} fps`;
      const sub = document.createElement('span');
      sub.textContent = fps === 30 ? '省带宽' : fps === 45 ? '更顺滑' : '高刷电竞';
      b.appendChild(title);
      b.appendChild(sub);
      b.addEventListener('click', () => {
        state.streamDraftDirty = true;
        d.fps = fps;
        renderStreamModal();
      });
      els.fpsOpts.appendChild(b);
    }
    renderStreamSummary();
  }

  function initStreamDraft(s) {
    const src = s || DEFAULT_STREAM;
    state.streamDraft = {
      width: src.width, height: src.height, fps: src.fps, bitrate: src.bitrate,
      cursor: src.cursor === true,
    };
    state.streamDraftDirty = false;
  }

  // 从主机读取当前画质设置；force=true 时丢弃未保存的草稿
  async function refreshStreamSettings(force) {
    if (!els.streamNote) return;
    try {
      const res = await api('/api/stream');
      if (res && res.stream) {
        const cur = normalizeStream(res.stream);
        if (cur) {
          state.streamInfo = cur;
          applyRemoteCursorMode();
          if (force || !state.streamDraft || !state.streamDraftDirty) initStreamDraft(cur);
        }
      }
    } catch (err) {
      if (!state.streamDraft) initStreamDraft(state.streamInfo || DEFAULT_STREAM);
      if (force) {
        els.streamNote.classList.add('error');
        els.streamNote.textContent = `读取主机画质设置失败：${err.message || err}`;
        return;
      }
    }
    if (!state.streamDraft) initStreamDraft(state.streamInfo || DEFAULT_STREAM);
    els.streamNote.classList.remove('error');
    renderStreamModal();
  }

  function reconnectForStreamChange(stream) {
    if (stream) {
      state.streamInfo = Object.assign({}, state.streamInfo || {}, normalizeStream(stream) || {});
      applyRemoteCursorMode();
    }
    if (Date.now() - (state.streamReloadAt || 0) < 2500) return; // 同一次切换只处理一次（WS 广播 + 请求返回竞态）
    state.streamReloadAt = Date.now();
    state.configReload = true;
    if (stream && stream.width) {
      showToast(`已切换为 ${stream.width}×${stream.height} @ ${stream.fps} fps · ${stream.bitrate} kbps，正在重连…`, 3000);
    } else {
      showToast('主机已更新画面设置，正在重连…', 3000);
    }
    const ws = state.ws;
    if (ws && (ws.readyState === 1 || ws.readyState === 0)) {
      try { ws.close(); } catch (err) { /* onclose 会处理重连 */ }
    } else if (state.view === 'player' && !state.exitIntent) {
      cleanupStream();
      state.reconnectScheduled = true;
      state.reconnectTimer = setTimeout(() => {
        state.reconnectScheduled = false;
        if (state.view === 'player' && !state.exitIntent) connectStream();
      }, 150);
    }
  }

  async function applyStreamSettings() {
    if (state.streamApplying || !state.streamDraft) return;
    const d = state.streamDraft;
    if (!state.streamInfo) {
      try {
        const r = await api('/api/stream');
        if (r && r.stream) state.streamInfo = normalizeStream(r.stream);
      } catch (err) { /* 保持默认值，继续尝试保存 */ }
    }
    const cur = state.streamInfo || DEFAULT_STREAM;
    if (sameStream(cur, d)) {
      state.streamDraftDirty = false;
      notifyStream('当前已是该画质设置');
      renderStreamSummary();
      return;
    }
    state.streamApplying = true;
    state.streamDraftDirty = true;
    renderStreamSummary();
    try {
      const res = await api('/api/stream', {
        method: 'POST',
        body: JSON.stringify({
          width: d.width, height: d.height, fps: d.fps, bitrate: d.bitrate, cursor: d.cursor,
        }),
      });
      const saved = normalizeStream((res && res.stream) || d) || Object.assign({}, d);
      state.streamInfo = saved;
      applyRemoteCursorMode();
      state.streamApplying = false;
      initStreamDraft(saved);
      renderStreamModal();
      const msg = `已保存画质设置：${draftText(saved)}`;
      if (state.view === 'player') {
        showToast(msg, 3000);
        // 正常情况下服务端会通过 WS 广播 config 触发重连；这里做一次时序兜底
        setTimeout(() => {
          if (state.view === 'player' && !state.exitIntent && Date.now() - (state.streamReloadAt || 0) > 1200) {
            reconnectForStreamChange(saved);
          }
        }, 300);
      } else {
        showHomeToast(msg);
      }
    } catch (err) {
      state.streamApplying = false;
      renderStreamSummary();
      els.streamNote.classList.add('error');
      els.streamNote.textContent = `保存失败：${err.message || err}`;
    }
  }

  // ============================================================ 主机声音转发设置（设置页两个开关）
  const DEFAULT_AUDIO_SETTINGS = { forwardGame: true, forwardDesktop: true };

  function normalizeAudioSettings(a) {
    const src = a && typeof a === 'object' ? a : {};
    return { forwardGame: src.forwardGame !== false, forwardDesktop: src.forwardDesktop !== false };
  }

  function audioSettingsEqual(a, b) {
    const x = normalizeAudioSettings(a);
    const y = normalizeAudioSettings(b);
    return x.forwardGame === y.forwardGame && x.forwardDesktop === y.forwardDesktop;
  }

  function renderAudioSettings(pillText, hintText, hintClass) {
    const cur = normalizeAudioSettings(state.audioSettings || DEFAULT_AUDIO_SETTINGS);
    if (els.audioForwardGame) els.audioForwardGame.checked = cur.forwardGame;
    if (els.audioForwardDesktop) els.audioForwardDesktop.checked = cur.forwardDesktop;
    const info = state.audioSettings || {};
    if (els.audioModePill) {
      let text = '虚拟声卡模式';
      let cls = 'set-pill ok';
      if (info.enabled === false) { text = '声音总开关已关闭'; cls = 'set-pill bad'; }
      else if (!info.virtualCable) { text = '未检测到虚拟声卡'; cls = 'set-pill bad'; }
      else if (!cur.forwardGame && !cur.forwardDesktop) { text = '不转发声音'; cls = 'set-pill'; }
      els.audioModePill.className = cls;
      els.audioModePill.textContent = pillText || text;
    }
    if (els.audioHint) {
      let text = hintText || '';
      let cls = 'set-inline-note';
      if (!text) {
        if (state.audioSaving) {
          text = '正在保存并应用到主机…';
        } else if (info.enabled === false) {
          text = '主机端声音转发总开关（audio.enabled）已关闭，下面的开关保存后也不会生效。';
          cls += ' warn';
        } else if (!info.virtualCable) {
          text = '主机未检测到 VB-Audio Virtual Cable：游戏声音无法单独路由，会回退为整机声音采集（主机也会听到游戏声音）。';
          cls += ' warn';
        } else {
          const g = cur.forwardGame ? '转发' : '不转发';
          const d = cur.forwardDesktop ? '转发' : '不转发';
          text = `已保存：远程游戏时${g}游戏声音（主机不播放游戏声音，其它软件正常出声）；远程控制时${d}主机声音。`;
          cls += state.audioSavedNote ? ' ok' : '';
        }
      } else if (hintClass) {
        cls += ' ' + hintClass;
      }
      els.audioHint.className = cls;
      els.audioHint.textContent = text;
    }
  }

  async function refreshAudioSettings(force) {
    if (!els.audioHint) return;
    try {
      const res = await api('/api/audio');
      if (res && res.audio) {
        state.audioSettings = res.audio;
        state.audioLoaded = true;
        if (!state.audioSaving) {
          state.audioSavedNote = '';
          renderAudioSettings();
        }
      }
    } catch (err) {
      if (!state.audioSettings) {
        state.audioSettings = Object.assign({ enabled: true, virtualCable: true }, DEFAULT_AUDIO_SETTINGS);
        renderAudioSettings();
      }
      if (force || !state.audioLoaded) {
        renderAudioSettings('读取失败', `读取主机声音转发设置失败：${err.message || err}`, 'bad');
      }
    }
  }

  async function saveAudioSettingsFromPanel() {
    if (state.audioSaving || !els.audioForwardGame || !els.audioForwardDesktop) return;
    const next = {
      forwardGame: !!els.audioForwardGame.checked,
      forwardDesktop: !!els.audioForwardDesktop.checked,
    };
    const prev = normalizeAudioSettings(state.audioSettings || DEFAULT_AUDIO_SETTINGS);
    if (state.audioLoaded && state.audioSettings && audioSettingsEqual(prev, next)) {
      renderAudioSettings();
      return;
    }
    state.audioSaving = true;
    const box = els.audioForwardGame.closest('.audio-opts');
    if (box) box.classList.add('busy');
    renderAudioSettings();
    try {
      const res = await api('/api/audio', { method: 'POST', body: JSON.stringify(next) });
      if (res && res.audio) state.audioSettings = res.audio;
      else state.audioSettings = Object.assign({}, state.audioSettings || DEFAULT_AUDIO_SETTINGS, next);
      state.audioLoaded = true;
      state.audioSavedNote = 'saved';
      state.audioSaving = false;
      if (box) box.classList.remove('busy');
      renderAudioSettings();
      showHomeToast(next.forwardGame || next.forwardDesktop ? '声音转发设置已保存' : '已关闭全部声音转发');
    } catch (err) {
      state.audioSaving = false;
      if (box) box.classList.remove('busy');
      state.audioSettings = Object.assign({}, state.audioSettings || DEFAULT_AUDIO_SETTINGS, prev);
      renderAudioSettings('保存失败', `保存主机声音转发设置失败：${err.message || err}`, 'bad');
    }
  }

  // ============================================================ 虚拟桌面设置（设置页：远程控制虚拟桌面时是否把桌面图标移到虚拟屏）
  const DEFAULT_DESKTOP_SETTINGS = { iconsToVirtual: false };

  function normalizeDesktopSettings(d) {
    const src = d && typeof d === 'object' ? d : {};
    return { iconsToVirtual: !!src.iconsToVirtual };
  }

  function renderDesktopSettings(pillText, hintText, hintClass) {
    const cur = normalizeDesktopSettings(state.desktopSettings || DEFAULT_DESKTOP_SETTINGS);
    if (els.desktopIconsToVirtual) els.desktopIconsToVirtual.checked = cur.iconsToVirtual;
    if (els.vdPill) {
      els.vdPill.className = cur.iconsToVirtual ? 'set-pill ok' : 'set-pill';
      els.vdPill.textContent = pillText || (cur.iconsToVirtual ? '图标移到虚拟屏' : '物理桌面保持不动');
    }
    if (els.desktopHint) {
      let text = hintText || '';
      let cls = 'set-inline-note';
      if (!text) {
        if (state.desktopSaving) {
          text = '正在保存并应用到主机…';
        } else if (cur.iconsToVirtual) {
          text = '已开启：远程控制「虚拟桌面」期间虚拟屏临时切为主屏，Windows 原生桌面图标（含桌面快捷方式）显示在虚拟屏上；退出或断开后主屏自动还给物理屏。';
        } else {
          text = '已关闭：远程控制「虚拟桌面」期间物理屏保持主屏，物理桌面图标和窗口完全不动；虚拟屏只显示壁纸和任务栏。';
        }
      } else if (hintClass) {
        cls += ' ' + hintClass;
      }
      els.desktopHint.className = cls;
      els.desktopHint.textContent = text;
    }
  }

  async function refreshDesktopSettings(force) {
    if (!els.desktopHint) return;
    try {
      const res = await api('/api/desktop');
      if (res && res.desktop) {
        state.desktopSettings = normalizeDesktopSettings(res.desktop);
        state.desktopLoaded = true;
        if (!state.desktopSaving) renderDesktopSettings();
      }
    } catch (err) {
      if (!state.desktopSettings) {
        state.desktopSettings = Object.assign({}, DEFAULT_DESKTOP_SETTINGS);
        renderDesktopSettings();
      }
      if (force || !state.desktopLoaded) {
        renderDesktopSettings('读取失败', `读取主机虚拟桌面设置失败：${err.message || err}`, 'bad');
      }
    }
  }

  async function saveDesktopSettingsFromPanel() {
    if (state.desktopSaving || !els.desktopIconsToVirtual) return;
    const next = { iconsToVirtual: !!els.desktopIconsToVirtual.checked };
    const prev = normalizeDesktopSettings(state.desktopSettings || DEFAULT_DESKTOP_SETTINGS);
    if (state.desktopLoaded && prev.iconsToVirtual === next.iconsToVirtual) {
      renderDesktopSettings();
      return;
    }
    state.desktopSaving = true;
    const box = els.desktopIconsToVirtual.closest('.audio-opts');
    if (box) box.classList.add('busy');
    renderDesktopSettings();
    try {
      const res = await api('/api/desktop', { method: 'POST', body: JSON.stringify(next) });
      if (res && res.desktop) state.desktopSettings = normalizeDesktopSettings(res.desktop);
      else state.desktopSettings = next;
      state.desktopLoaded = true;
      state.desktopSaving = false;
      if (box) box.classList.remove('busy');
      renderDesktopSettings();
      showHomeToast(next.iconsToVirtual ? '已开启：虚拟桌面将显示桌面图标' : '已关闭：远程控制虚拟桌面不再移动物理桌面图标');
    } catch (err) {
      state.desktopSaving = false;
      if (box) box.classList.remove('busy');
      state.desktopSettings = Object.assign({}, prev);
      renderDesktopSettings('保存失败', `保存主机虚拟桌面设置失败：${err.message || err}`, 'bad');
    }
  }

  // 画面卡死自检（每 0.8s 执行一次）：
  //   1) 主机帧还在到达、但解码器长时间没有输出（解码器卡住/花屏）→ 重建解码器并等下一个关键帧；
  //   2) 连视频帧都长时间收不到（例如 WebTransport 单向流阻塞）→ 主动重连。
  function checkVideoFreeze(now) {
    if (state.view !== 'player' || document.hidden || state.exitIntent || state.kicked) return;
    if (state.connState !== 'connected' || !state.videoStarted) return;
    if (!state.ws || state.ws.readyState !== 1) return;
    const recvAge = now - (state.lastVideoRecvAt || 0);
    const decAge = now - (state.lastDecodedAt || 0);
    const sinceKick = now - (state.lastFreezeKickAt || 0);
    if (recvAge < 1500 && decAge > 2000) {
      // 帧在到达但解码器不出画面：重建解码器（requestKeyframe 自带 1.2s 节流）
      if (sinceKick > 2500) {
        state.lastFreezeKickAt = now;
        createDecoder(true);
      }
      return;
    }
    if (recvAge > 5000 && now - (state.videoConnectedAt || 0) > 6000) {
      if (sinceKick > 5000) {
        state.lastFreezeKickAt = now;
        showToast('画面长时间没有更新，正在重新连接主机…', 2500);
        scheduleReconnect('画面长时间没有更新');
      }
    }
  }

  // 高延迟自愈：DERP 中继下 QUIC(WebTransport) 容易流控卡死，vlat 会涨到数秒。
  // 连续 4 秒感受延迟超过 2.5 秒就切回 WebSocket（TCP 在该路径上更稳），并重置队列。
  function checkHighLatency(now) {
    if (state.view !== 'player' || state.exitIntent || state.kicked || !state.videoStarted || state.latencyFallbackDone) return;
    const lat = currentLatency();
    if (lat != null && lat > 2500) {
      if (!state.highLatencySince) state.highLatencySince = now;
      else if (now - state.highLatencySince > 4000) {
        state.highLatencySince = 0;
        state.latencyFallbackDone = true;
        state.wtFallbackUntil = Date.now() + 5 * 60 * 1000;
        showToast('网络延迟过高，正在切换到更稳定的连接…', 3000);
        scheduleReconnect('网络延迟过高，正在切换连接');
      }
    } else {
      state.highLatencySince = 0;
    }
  }

  function startStatsTimer() {
    state.frameCount = 0;
    state.fps = 0;
    state.fpsWindowStart = performance.now();
    clearInterval(state.statsTimer);
    state.statsTimer = setInterval(() => {
      const now = performance.now();
      const dt = (now - state.fpsWindowStart) / 1000;
      if (dt >= 0.5) {
        state.fps = Math.round(state.frameCount / dt);
        state.frameCount = 0;
        state.fpsWindowStart = now;
      }
      checkVideoFreeze(now);
      checkHighLatency(now);
      updateHudStats();
    }, 800);
  }

  function scheduleReconnect(reason) {
    if (state.view !== 'player' || state.exitIntent || state.kicked) return;
    if (state.reconnectScheduled) return;
    state.reconnectScheduled = true;
    state.connState = 'lost';
    state.reconnectAttempts += 1;
    updateHudStats();
    if (state.reconnectAttempts <= 4) {
      const delay = Math.min(4000, 800 * state.reconnectAttempts);
      setOverlay(reason || '连接中断', `正在重新连接主机…（第 ${state.reconnectAttempts} 次）`, true, false);
      state.reconnectTimer = setTimeout(() => {
        state.reconnectScheduled = false;
        if (state.view === 'player' && !state.exitIntent) connectStream();
      }, delay);
    } else {
      state.reconnectScheduled = false;
      setOverlay('无法连接到主机', isDirectHost() ? '请确认主机端服务正在运行、主机地址正确，然后点击重试。' : '请确认主机端服务正在运行、Tailscale 在线，然后点击重试。', false, true);
    }
  }

  // ---------------- 视频解码（WebCodecs） ----------------
  function onDecodedFrame(frame) {
    const drawStart = performance.now();
    try {
      const canvas = els.video;
      if (!canvas) { frame.close(); return; }
      const w = frame.displayWidth || frame.codedWidth || 1280;
      const h = frame.displayHeight || frame.codedHeight || 720;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        layoutVideo();
      }
      if (!state.ctx) state.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
      if (state.ctx) state.ctx.drawImage(frame, 0, 0, w, h);
    } catch (err) { /* 绘制异常忽略 */ }
    try { frame.close(); } catch (err) { /* ignore */ }
    // 解码输出→画布提交耗时（同一页面渲染线程内直接绘制 VideoFrame，无跨进程/跨语言交接）
    const drawDt = performance.now() - drawStart;
    state.drawMs = state.drawMs == null ? drawDt : state.drawMs * 0.9 + drawDt * 0.1;
    state.decoderFailCount = 0;
    state.lastDecodedAt = performance.now();
    state.frameCount += 1;
    if (!state.videoStarted) {
      state.videoStarted = true;
      state.videoConnectedAt = state.lastDecodedAt;
      state.connState = 'connected';
      state.reconnectAttempts = 0;
      clearTimeout(state.watchdog);
      els.overlay.hidden = true;
      updateHudStats();
    }
  }

  function onDecoderError(err) {
    if (state.view !== 'player') return;
    state.decoderErrors += 1;
    const now = performance.now();
    if (now - state.decoderFailAt > 5000) state.decoderFailCount = 0;
    state.decoderFailAt = now;
    state.decoderFailCount += 1;
    if (state.decoderFailCount > 6) {
      setOverlay('视频解码失败', '主机画面解码出现异常，点击重试重新连接。', false, true);
      return;
    }
    // 重建解码器，并请求主机给一个关键帧（请求带节流，避免反复重启主机编码器）
    createDecoder(true);
  }

  function createDecoder(requestKey) {
    closeDecoder();
    const issue = streamCompatibilityIssue();
    if (issue) {
      setOverlay(issue.title, issue.sub, false, false, issue.secureUrl);
      return false;
    }
    let dec;
    const codec = (state.streamInfo && state.streamInfo.codec) || 'avc1.42C01F';
    try {
      dec = new VideoDecoder({
        output: (frame) => onDecodedFrame(frame),
        error: (e) => { onDecoderError(e); },
      });
      dec.configure({ codec, optimizeForLatency: true });
    } catch (err) {
      setOverlay('视频解码初始化失败', String((err && err.message) || err), false, true);
      return false;
    }
    state.decoder = dec;
    state.decoderKeySeen = false;
    state.needKey = true;
    if (requestKey) requestKeyframe();
    return true;
  }

  function onVideoBinary(ab) {
    if (ab.byteLength < 9) return;
    // flag=3 是主机声音（Opus 包），与视频帧共用 9 字节头（1B flag + 8B LE double tsUs）
    if (new Uint8Array(ab, 0, 1)[0] === 3) { onAudioBinary(ab); return; }
    if (ab.byteLength < 10) return;
    const view = new DataView(ab);
    const flag = view.getUint8(0);
    if (flag !== 1 && flag !== 2) return;
    const tsUs = view.getFloat64(1, true);
    const key = flag === 2;
    state.lastVideoRecvAt = performance.now();
    // 视频帧端到端延迟估计：收到时刻 - 主机采集时刻(Unix 微秒) - 时钟偏移（由 ping/pong 估计）
    // clockOffsetUs = 主机时钟 - 本机时钟，所以换算到本机时钟的采集时刻 = tsUs - offset
    if (state.clockOffsetUs != null && tsUs > 1e14) {
      const lat = Math.round((nowEpochUs() - tsUs + state.clockOffsetUs) / 1000);
      if (lat >= 0 && lat < 30000) {
        state.vlat = state.vlat == null ? lat : Math.round(state.vlat * 0.7 + lat * 0.3);
      }
    }
    // 输入→画面反馈延迟：该帧是在最近一次输入之后才编码输出的（tsUs >= 输入到达主机的时间），
    // 所以「收到该帧的时刻 - 发送输入的时刻」就是用户按下到看到画面变化的大致耗时。
    if (state.inputSentAt != null && state.clockOffsetUs != null && tsUs > 1e14) {
      const sentHostUs = state.inputSentAt + state.clockOffsetUs;
      if (tsUs >= sentHostUs) {
        const fb = Math.round((nowEpochUs() - state.inputSentAt) / 1000);
        if (fb >= 0 && fb < 5000) state.fbLat = state.fbLat == null ? fb : Math.round(state.fbLat * 0.75 + fb * 0.25);
        state.inputSentAt = null;
      }
    }
    if (!state.decoder || state.decoder.state !== 'configured') return;
    if (key) { state.decoderKeySeen = true; state.needKey = false; }
    if (!state.decoderKeySeen) return; // 等关键帧
    let dec = state.decoder;
    if (dec.decodeQueueSize > 12) {
      // 解码积压（客户端解码跟不上或画面突发）：延迟已经会越积越大。
      // 阈值放宽到 12 帧（约 0.4s）：解码本身远快于实时，普通突发会自动追平，
      // 只有持续积压才丢帧等关键帧，避免误触发主机重启编码器。
      if (!key) {
        // 丢弃增量帧，等下一个关键帧重新同步，并请求主机尽快给关键帧
        state.needKey = true;
        requestKeyframe();
        return;
      }
      // 关键帧到达：重建解码器清空积压，直接从关键帧重新开始
      createDecoder(false);
      dec = state.decoder;
      if (!dec || dec.state !== 'configured') return;
      state.decoderKeySeen = true;
      state.needKey = false;
    }
    if (state.needKey && !key) return;
    try {
      dec.decode(new EncodedVideoChunk({
        type: key ? 'key' : 'delta',
        timestamp: Math.round(tsUs),
        data: new Uint8Array(ab, 9),
      }));
    } catch (err) {
      onDecoderError(err);
    }
  }

  // ============================================================ 主机声音（Opus 解码 + Web Audio 播放）
  // 服务端把主机声音（桌面模式=整机；游戏模式=仅游戏进程）用 Opus 编码，经 WebTransport 独立单向流
  // 或 WebSocket 二进制帧（flag=3）发来；这里用 WebCodecs AudioDecoder 解码，再用 AudioBufferSourceNode
  // 按到达节奏排队播放（约 60ms 抖动缓冲，欠载/积压时自动重新对齐，保持低延迟）。
  function ensureAudioContext() {
    const a = state.audio;
    if (a.ctx) {
      if (a.ctx.state === 'suspended') { try { a.ctx.resume().catch(() => {}); } catch (err) { /* ignore */ } }
      return a.ctx;
    }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { a.supported = false; a.reason = 'no-audio-ctx'; return null; }
      try { a.ctx = new Ctx({ sampleRate: 48000, latencyHint: 'interactive' }); }
      catch (err) { a.ctx = new Ctx({ latencyHint: 'interactive' }); }
      a.ctxRate = a.ctx.sampleRate;
      a.gain = a.ctx.createGain();
      a.gain.gain.value = a.muted ? 0 : 1;
      a.gain.connect(a.ctx.destination);
      a.playAt = 0;
      try {
        a.ctx.onstatechange = () => {
          const st = a.ctx ? a.ctx.state : '';
          if (st === 'running') {
            if (a.reason === 'ctx-suspended') a.reason = '';
            reportAudioDiag('ctx-running', true);
          } else if (st === 'suspended') {
            a.reason = 'ctx-suspended';
            reportAudioDiag('ctx-suspended', true);
          }
          updateSoundButton();
          updateHudStats();
        };
      } catch (err) { /* ignore */ }
      if (a.ctx.state === 'suspended') {
        a.reason = 'ctx-suspended';
        try { a.ctx.resume().catch(() => {}); } catch (err) { /* ignore */ }
      }
    } catch (err) {
      a.ctx = null;
      a.gain = null;
      a.supported = false;
      a.reason = 'ctx-failed';
    }
    return a.ctx;
  }

  // 任何用户手势内调用：恢复被浏览器挂起的 AudioContext，并唤醒兜底 <audio>
  function unlockAudioOutput() {
    const a = state.audio;
    const ctx = a.ctx;
    if (ctx && ctx.state === 'suspended') {
      try { ctx.resume().catch(() => {}); } catch (err) { /* ignore */ }
      // Chrome 规则：用户手势内调用 source.start() 也能恢复 AudioContext
      try {
        const b = ctx.createBuffer(1, 1, ctx.sampleRate || 44100);
        const s = ctx.createBufferSource();
        s.buffer = b;
        s.connect(ctx.destination);
        s.start(0);
      } catch (err) { /* ignore */ }
    }
    const fb = a.fallback;
    if (fb && fb.audioEl) {
      try {
        if (fb.audioEl.paused) {
          const pr = fb.audioEl.play();
          if (pr && pr.catch) pr.catch(() => {});
        }
      } catch (err) { /* ignore */ }
    }
  }

  function bindAudioUnlock() {
    const onGesture = () => { if (state.view === 'player') unlockAudioOutput(); };
    for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) {
      window.addEventListener(ev, onGesture, true);
    }
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.view === 'player') {
        unlockAudioOutput();
        reportAudioDiag('visible', true);
      }
    });
    window.addEventListener('pageshow', () => { if (state.view === 'player') unlockAudioOutput(); });
  }

  function audioHintOnce(kind, text) {
    const a = state.audio;
    if (a.hintShown === kind) return;
    a.hintShown = kind;
    showToast(text, 4200);
  }

  // 把手机端音频管线状态上报到主机日志（每 3 秒/状态变化），便于定位手机无声原因
  function reportAudioDiag(why, force) {
    const a = state.audio;
    const now = Date.now();
    if (!force && now - (a.lastDiagAt || 0) < 3000) return;
    a.lastDiagAt = now;
    if (why) a.lastWhy = String(why).slice(0, 60);
    const msg = {
      t: 'adiag',
      why: force ? String(why || '').slice(0, 60) : '',
      mode: a.mode || '',
      supported: !!a.supported,
      fallback: !!a.fallbackActive,
      compat: !!a.compat,
      muted: !!a.muted,
      pkts: a.packets | 0,
      dec: a.decoded | 0,
      drops: a.drops | 0,
      err: a.errors | 0,
      under: a.underruns | 0,
      level: a.level == null ? null : Math.round(a.level * 1000) / 1000,
      ctx: a.ctx ? a.ctx.state : '',
      ctxRate: a.ctxRate || 0,
      decState: a.decoder ? a.decoder.state : '',
      vis: document.visibilityState || '',
      reason: a.reason || '',
    };
    if (!a.diagUaSent) { a.diagUaSent = true; msg.ua = String(navigator.userAgent || '').slice(0, 180); }
    try { if (state.ws && state.ws.readyState === 1) state.ws.send(JSON.stringify(msg)); } catch (err) { /* ignore */ }
  }

  function closeAudioDecoder() {
    const a = state.audio;
    const dec = a.decoder;
    a.decoder = null;
    if (dec) { try { if (dec.state !== 'closed') dec.close(); } catch (err) { /* ignore */ } }
  }

  function stopAudioSources() {
    const a = state.audio;
    for (const s of Array.from(a.sources)) {
      try { s.onended = null; s.stop(); } catch (err) { /* ignore */ }
      try { s.disconnect(); } catch (err) { /* ignore */ }
    }
    a.sources.clear();
    a.playAt = 0;
  }

  // 断开/重连时重置声音管线（保留 AudioContext：重连后无需重新手势解锁，也能立刻出声）
  function resetAudio() {
    stopAudioSources();
    closeAudioDecoder();
    closeFallbackAudio();
    const a = state.audio;
    a.available = false;
    a.config = null;
    a.playAt = 0;
    a.packets = 0; a.decoded = 0; a.drops = 0; a.bytes = 0; a.lat = null; a.errors = 0; a.underruns = 0; a.decoderFails = 0; a.level = null;
    a.mode = ''; a.reason = ''; a.useFallback = false; a.fallbackActive = false; a.hintShown = '';
    updateSoundButton();
  }

  // 返回首页时彻底释放 AudioContext（释放手机音频输出）
  function closeAudio() {
    resetAudio();
    const a = state.audio;
    const ctx = a.ctx;
    if (ctx) { try { ctx.onstatechange = null; } catch (err) { /* ignore */ } }
    a.ctx = null; a.gain = null; a.ctxRate = 0;
    if (ctx) { try { ctx.close().catch(() => {}); } catch (err) { /* ignore */ } }
    a.lastDiagAt = 0; a.lastWhy = '';
  }

  function base64ToBytes(b64) {
    const bin = atob(String(b64 || ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function updateSoundButton() {
    const a = state.audio;
    let label = '声音';
    let off = false;
    let title = '主机未开启声音或尚未连接';
    if (a.available) {
      if (a.muted) { label = '声音 关'; off = true; title = '手机当前静音，点击开启主机声音'; }
      else if (!a.supported) { label = '声音不可用'; off = true; title = '当前浏览器不支持声音解码'; }
      else if (a.ctx && a.ctx.state === 'suspended') { label = '点此开声'; off = true; title = '浏览器暂停了音频，点击恢复播放'; }
      else { label = '声音 开'; title = '主机声音正在手机上播放，点击静音'; }
    }
    for (const el of [els.btnSound, els.btnSound2]) {
      if (!el) continue;
      el.textContent = label;
      el.classList.toggle('off', off);
      el.title = title;
    }
    if (els.btnAudioCompat) {
      els.btnAudioCompat.textContent = a.compat ? '兼容声 开' : '兼容声 关';
      els.btnAudioCompat.title = a.compat
        ? '当前使用兼容播放（MSE 封装 <audio>）；点击切回默认 WebCodecs 解码'
        : '手机听不到声音时可开启兼容播放（MSE 封装 <audio>）';
    }
  }

  // 切换默认 WebCodecs 与 MSE 兼容播放，立即重建当前声音管线
  function reinitAudioPipeline() {
    const a = state.audio;
    if (!a.available || !a.config) { updateSoundButton(); return; }
    const cfg = a.config;
    closeAudioDecoder();
    stopAudioSources();
    closeFallbackAudio();
    a.decoder = null;
    a.mode = ''; a.reason = ''; a.useFallback = false; a.fallbackActive = false;
    a.supported = true;
    a.errors = 0; a.decoderFails = 0; a.hintShown = '';
    setupAudio({ enabled: true, codec: cfg.codec, sampleRate: cfg.sampleRate, channels: cfg.channels, description: cfg.description });
  }

  function toggleAudioCompat() {
    const a = state.audio;
    a.compat = !a.compat;
    try { localStorage.setItem('cp_audio_compat', a.compat ? '1' : '0'); } catch (err) { /* ignore */ }
    reinitAudioPipeline();
    updateSoundButton();
    updateHudStats();
    showToast(a.compat ? '已开启声音兼容模式（如仍无声请检查手机媒体音量）' : '已切回默认声音模式');
  }

  function toggleAudioMuted() {
    const a = state.audio;
    a.muted = !a.muted;
    if (a.gain) { try { a.gain.gain.value = a.muted ? 0 : 1; } catch (err) { /* ignore */ } }
    const fb = a.fallback;
    if (fb && fb.audioEl) {
      try { fb.audioEl.muted = !!a.muted; fb.audioEl.volume = a.muted ? 0 : 1; } catch (err) { /* ignore */ }
    }
    ensureAudioContext();
    unlockAudioOutput();
    updateSoundButton();
    updateHudStats();
    reportAudioDiag(a.muted ? 'user-muted' : 'user-unmuted', true);
    showToast(a.muted ? '手机已静音（主机仍然不会播放声音）' : '已开启手机播放主机声音');
  }

  function makeAudioDecoderConfig(cfg, withDescription) {
    const conf = { codec: cfg.codec, sampleRate: cfg.sampleRate, numberOfChannels: cfg.channels };
    if (withDescription && cfg.description) conf.description = base64ToBytes(cfg.description);
    return conf;
  }

  // 创建并配置 WebCodecs 解码器；先带 OpusHead，失败再尝试不带 description 的配置
  function createWebCodecsDecoder(withDescription) {
    const a = state.audio;
    const cfg = a.config;
    if (!cfg || typeof window.AudioDecoder !== 'function') return null;
    let dec = null;
    try {
      dec = new AudioDecoder({
        output: (data) => onAudioData(data),
        error: (err) => { a.errors += 1; onAudioDecoderError(err); },
      });
      dec.configure(makeAudioDecoderConfig(cfg, withDescription));
      return dec;
    } catch (err) {
      try { if (dec && dec.state !== 'closed') dec.close(); } catch (e) { /* ignore */ }
      return null;
    }
  }

  function setupAudio(msg) {
    const a = state.audio;
    if (!msg || msg.enabled === false) { teardownAudio(); return; }
    a.available = true;
    const codec = msg.codec || 'opus';
    const sampleRate = parseInt(msg.sampleRate, 10) || 48000;
    const channels = parseInt(msg.channels, 10) || 2;
    const descB64 = msg.description || '';
    // 相同配置且解码器已就绪：不重建（重连/重复广播时保持播放连续）
    if (a.decoder && a.config && a.config.codec === codec && a.config.sampleRate === sampleRate && a.config.channels === channels && a.config.description === descB64) {
      updateSoundButton();
      return;
    }
    if (a.fallback && a.config && a.config.codec === codec && a.config.sampleRate === sampleRate && a.config.channels === channels && a.config.description === descB64) {
      a.available = true;
      updateSoundButton();
      return;
    }
    closeAudioDecoder();
    stopAudioSources();
    closeFallbackAudio();
    a.supported = true;
    a.reason = '';
    a.mode = '';
    a.useFallback = false;
    a.fallbackActive = false;
    a.hintShown = '';
    a.config = { codec, sampleRate, channels, description: descB64 };
    a.decoderFails = 0;
    ensureAudioContext();
    if (a.compat) {
      // 用户手动开启「兼容声」：无视 WebCodecs，直接用 MSE 封装 <audio> 播放
      a.useFallback = true;
      if (startFallbackAudio('compat-mode')) { a.mode = 'fallback'; }
      else { a.supported = false; a.reason = 'unsupported'; }
      updateSoundButton();
      reportAudioDiag('setup:fallback-compat', true);
      return;
    }
    if (typeof window.AudioDecoder !== 'function') {
      // 老版本 WebView / 浏览器没有 AudioDecoder：直接用 MSE(WebM/Opus) 兜底
      a.useFallback = true;
      if (startFallbackAudio('no-audiodecoder')) { a.mode = 'fallback'; }
      else { a.supported = false; a.reason = 'unsupported'; }
      updateSoundButton();
      reportAudioDiag('setup:fallback-no-decoder', true);
      return;
    }
    let dec = createWebCodecsDecoder(true);
    if (!dec) dec = createWebCodecsDecoder(false);
    if (dec) {
      a.decoder = dec;
      a.mode = 'webcodecs';
    } else {
      // 有 AudioDecoder 但配置失败（部分手机 WebView 不支持 Opus 解码）：切兜底
      a.useFallback = true;
      if (startFallbackAudio('configure-failed')) { a.mode = 'fallback'; }
      else { a.supported = false; a.reason = 'unsupported'; }
    }
    updateSoundButton();
    reportAudioDiag('setup:' + (a.mode || 'failed'), true);
  }

  function teardownAudio() {
    const a = state.audio;
    closeAudioDecoder();
    stopAudioSources();
    closeFallbackAudio();
    a.available = false;
    a.config = null;
    a.mode = ''; a.reason = ''; a.useFallback = false; a.fallbackActive = false; a.hintShown = '';
    updateSoundButton();
  }

  function onAudioDecoderError(err) {
    const a = state.audio;
    const msg = String((err && err.message) || err || 'decoder-error');
    a.decoderFails = (a.decoderFails || 0) + 1;
    reportAudioDiag('decoder-error:' + msg.slice(0, 40), true);
    closeAudioDecoder();
    stopAudioSources();
    // WebCodecs 解码报错：优先切换到更稳的 MSE 兜底
    if (startFallbackAudio('decoder-error')) {
      a.useFallback = true;
      a.supported = true;
      a.mode = 'fallback';
      updateSoundButton();
      return;
    }
    const cfg = a.config;
    if (!cfg || a.decoderFails > 5) { a.reason = 'decoder-failed'; updateSoundButton(); return; }
    const dec = createWebCodecsDecoder(true) || createWebCodecsDecoder(false);
    if (dec) { a.decoder = dec; a.supported = true; a.reason = ''; }
    else { a.supported = false; a.reason = 'decoder-failed'; }
    updateSoundButton();
  }

  // ---------------- MSE(WebM/Opus) 兜底播放 ----------------
  // 手机 WebView/浏览器缺少 WebCodecs AudioDecoder 或解码失败时，把收到的 Opus 包现场封装成
  // WebM 流喂给 <audio>（MediaSource），无需 WebCodecs 也能出声。
  function ebmlId(hex) {
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
    return out;
  }
  function ebmlSize(n) {
    let len = 1;
    while (len < 7 && n >= Math.pow(2, 7 * len) - 1) len++;
    const out = new Uint8Array(len);
    let v = n;
    for (let i = len - 1; i >= 0; i--) { out[i] = v & 0xff; v = Math.floor(v / 256); }
    out[0] |= (1 << (8 - len));
    return out;
  }
  function concatBytes(list) {
    let total = 0;
    for (const x of list) total += x.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const x of list) { out.set(x, off); off += x.length; }
    return out;
  }
  function uintBytes(n) {
    if (!(n > 0)) return new Uint8Array([0]);
    const arr = [];
    let v = n;
    while (v > 0) { arr.unshift(v & 0xff); v = Math.floor(v / 256); }
    return new Uint8Array(arr);
  }
  function ebmlElem(idHex, payload) {
    const id = ebmlId(idHex);
    const size = ebmlSize(payload.length);
    const out = new Uint8Array(id.length + size.length + payload.length);
    out.set(id, 0);
    out.set(size, id.length);
    out.set(payload, id.length + size.length);
    return out;
  }
  function f64Bytes(v) {
    const b = new ArrayBuffer(8);
    new DataView(b).setFloat64(0, v, false);
    return new Uint8Array(b);
  }
  function buildWebmHeader(opusHead) {
    const enc = new TextEncoder();
    const ebml = ebmlElem('1A45DFA3', concatBytes([
      ebmlElem('4286', new Uint8Array([1])),
      ebmlElem('42F7', new Uint8Array([1])),
      ebmlElem('42F2', new Uint8Array([4])),
      ebmlElem('42F3', new Uint8Array([8])),
      ebmlElem('4282', enc.encode('webm')),
      ebmlElem('4287', new Uint8Array([4])),
      ebmlElem('4285', new Uint8Array([2])),
    ]));
    const info = ebmlElem('1549A966', concatBytes([
      ebmlElem('2AD7B1', new Uint8Array([0x0F, 0x42, 0x40])), // TimecodeScale = 1ms
      ebmlElem('4D80', enc.encode('FIREFLY')),
      ebmlElem('5741', enc.encode('FIREFLY')),
    ]));
    const audio = ebmlElem('E1', concatBytes([
      ebmlElem('B5', f64Bytes(48000)),
      ebmlElem('9F', new Uint8Array([2])),
    ]));
    const track = ebmlElem('AE', concatBytes([
      ebmlElem('D7', new Uint8Array([1])),
      ebmlElem('73C5', new Uint8Array([1])),
      ebmlElem('83', new Uint8Array([2])),
      ebmlElem('86', enc.encode('A_OPUS')),
      ebmlElem('63A2', opusHead), // CodecPrivate = OpusHead
      ebmlElem('56AA', new Uint8Array([0x06, 0x33, 0x14, 0x00])), // CodecDelay 6.5ms
      ebmlElem('56BB', new Uint8Array([0x04, 0xC4, 0xB4, 0x00])), // SeekPreRoll 80ms
      audio,
    ]));
    const tracks = ebmlElem('1654AE6B', track);
    // Segment：未知大小（与 MediaRecorder 输出一致的流式写法）
    const segHdr = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]);
    return concatBytes([ebml, segHdr, info, tracks]);
  }
  function buildWebmCluster(timecodeMs, opusPacket) {
    const tc = ebmlElem('E7', uintBytes(timecodeMs));
    const block = new Uint8Array(4 + opusPacket.length);
    block[0] = 0x81; // TrackNumber 1 (vint)
    block[1] = 0; block[2] = 0; // relative timecode = 0
    block[3] = 0x80; // keyframe
    block.set(opusPacket, 4);
    return ebmlElem('1F43B675', concatBytes([tc, ebmlElem('A3', block)]));
  }

  function closeFallbackAudio() {
    const a = state.audio;
    const fb = a.fallback;
    a.fallback = null;
    a.fallbackActive = false;
    if (!fb) return;
    fb.closed = true;
    try { if (fb.audioEl) { fb.audioEl.pause(); fb.audioEl.removeAttribute('src'); fb.audioEl.load(); fb.audioEl.remove(); } } catch (err) { /* ignore */ }
    try { if (fb.url) URL.revokeObjectURL(fb.url); } catch (err) { /* ignore */ }
  }

  function startFallbackAudio(why) {
    const a = state.audio;
    if (a.fallback) { a.fallbackActive = true; return true; }
    const MS = window.MediaSource || window.ManagedMediaSource;
    const type = 'audio/webm; codecs="opus"';
    if (!MS || typeof MS.isTypeSupported !== 'function' || !MS.isTypeSupported(type)) {
      a.supported = false; a.reason = 'fallback-unsupported';
      reportAudioDiag('fallback-unsupported:' + why, true);
      return false;
    }
    const cfg = a.config || {};
    let opusHead = null;
    try { opusHead = cfg.description ? base64ToBytes(cfg.description) : null; } catch (err) { opusHead = null; }
    if (!opusHead || opusHead.length < 19) {
      a.supported = false; a.reason = 'fallback-no-opushead';
      reportAudioDiag('fallback-no-opushead', true);
      return false;
    }
    try {
      const audioEl = new Audio();
      audioEl.preload = 'auto';
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      audioEl.style.cssText = 'position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0;pointer-events:none';
      document.body.appendChild(audioEl);
      const ms = new MS();
      const url = URL.createObjectURL(ms);
      const fb = {
        audioEl, mediaSource: ms, url, sourceBuffer: null, queue: [], retry: null, retryTries: 0,
        closed: false, baseTsUs: null, lastMs: -1, packets: 0, appended: 0, appendErrors: 0,
      };
      fb.openHandler = () => {
        if (fb.closed) return;
        try {
          const sb = ms.addSourceBuffer(type);
          fb.sourceBuffer = sb;
          sb.addEventListener('updateend', () => { if (fb.closed) return; pumpFallback(fb); trimFallback(fb); });
          sb.addEventListener('error', () => { fb.appendErrors += 1; reportAudioDiag('fallback-sb-error', true); });
          pumpFallback(fb);
        } catch (err) {
          fb.appendErrors += 1;
          reportAudioDiag('fallback-sb-add-failed', true);
        }
      };
      ms.addEventListener('sourceopen', fb.openHandler);
      audioEl.src = url;
      audioEl.muted = !!a.muted;
      audioEl.volume = a.muted ? 0 : 1;
      audioEl.load();
      try { const pr = audioEl.play(); if (pr && pr.catch) pr.catch(() => {}); } catch (err) { /* ignore */ }
      a.fallback = fb;
      a.fallbackActive = true;
      a.supported = true;
      a.reason = '';
      a.mode = 'fallback';
      fb.queue.push(buildWebmHeader(opusHead));
      reportAudioDiag('fallback-start:' + why, true);
      return true;
    } catch (err) {
      a.supported = false; a.reason = 'fallback-failed';
      reportAudioDiag('fallback-failed:' + String((err && err.message) || err).slice(0, 40), true);
      return false;
    }
  }

  function pumpFallback(fb) {
    if (!fb || fb.closed) return;
    const sb = fb.sourceBuffer;
    const ms = fb.mediaSource;
    if (!sb || sb.updating || ms.readyState !== 'open') return;
    if (fb.retry) {
      const data = fb.retry;
      fb.retry = null;
      try { sb.appendBuffer(data); return; }
      catch (err) {
        fb.appendErrors += 1;
        if (fb.retryTries < 3) { fb.retry = data; fb.retryTries += 1; }
        return;
      }
    }
    if (!fb.queue.length) return;
    const data = fb.queue.length === 1 ? fb.queue[0] : concatBytes(fb.queue);
    fb.queue.length = 0;
    try {
      sb.appendBuffer(data);
      fb.retryTries = 0;
      fb.appended += 1;
    } catch (err) {
      fb.appendErrors += 1;
      fb.retry = data;
      const ct = fb.audioEl.currentTime || 0;
      try {
        if (ct > 0.5 && ms.readyState === 'open') sb.remove(0, ct - 0.5);
        else fb.retryTries = 3;
      } catch (e2) { fb.retryTries = 3; }
      reportAudioDiag('fallback-append-error:' + String((err && err.name) || err).slice(0, 30), true);
    }
  }

  function trimFallback(fb) {
    if (!fb || fb.closed || fb.retry) return;
    const el = fb.audioEl, sb = fb.sourceBuffer, ms = fb.mediaSource;
    if (!el || !sb || sb.updating || ms.readyState !== 'open') return;
    try {
      const ct = el.currentTime || 0;
      const b = sb.buffered;
      if (!b.length) return;
      const start = b.start(0);
      const end = b.end(b.length - 1);
      // 延迟超过 0.45s 时跳到实时边缘（保留 0.12s 缓冲），避免声音越来越慢
      if (end - ct > 0.45) el.currentTime = Math.max(start, end - 0.12);
      const cut = ct - 1.0;
      if (cut > start + 2 && end - cut > 0.5) sb.remove(start, cut);
    } catch (err) { /* ignore */ }
  }

  function appendFallbackPacket(tsUs, payload) {
    const fb = state.audio.fallback;
    if (!fb || fb.closed) return;
    let ms;
    if (tsUs > 1e14) {
      if (fb.baseTsUs == null) fb.baseTsUs = tsUs;
      ms = Math.round((tsUs - fb.baseTsUs) / 1000);
    } else if (fb.lastMs < 0) {
      ms = 0;
    } else {
      ms = fb.lastMs + 20;
    }
    if (fb.lastMs >= 0 && (ms <= fb.lastMs || ms - fb.lastMs > 2000)) ms = fb.lastMs + 20;
    fb.lastMs = ms;
    fb.packets += 1;
    // SourceBuffer 长时间堵塞时丢弃旧包，只保留最近约 0.5 秒
    if (fb.queue.length > 40) fb.queue.splice(0, fb.queue.length - 25);
    fb.queue.push(buildWebmCluster(ms, payload));
    pumpFallback(fb);
  }

  function onAudioData(audioData) {
    const a = state.audio;
    const ctx = a.ctx;
    try {
      const frames = audioData.numberOfFrames;
      const chs = audioData.numberOfChannels;
      const sr = audioData.sampleRate;
      if (!ctx || ctx.state === 'closed' || !frames || a.muted) {
        try { audioData.close(); } catch (e) { /* ignore */ }
        return;
      }
      const L = new Float32Array(frames);
      const R = new Float32Array(frames);
      // 统一转成 f32-planar 双声道（Opus 解码输出通常为 f32-planar；其他格式走兼容分支）
      try {
        audioData.copyTo(L, { planeIndex: 0, format: 'f32-planar' });
        if (chs > 1) audioData.copyTo(R, { planeIndex: 1, format: 'f32-planar' });
        else R.set(L);
      } catch (e) {
        const raw = new Float32Array(frames * chs);
        audioData.copyTo(raw, { planeIndex: 0 });
        for (let i = 0; i < frames; i++) {
          L[i] = raw[i * chs];
          R[i] = chs > 1 ? raw[i * chs + 1] : raw[i * chs];
        }
      }
      try { audioData.close(); } catch (e) { /* ignore */ }
      // 诊断：解码后音频电平（0..1），用于确认主机声音真的传到了手机
      let sumSq = 0;
      for (let i = 0; i < frames; i++) { const v = (L[i] + R[i]) * 0.5; sumSq += v * v; }
      a.level = Math.sqrt(sumSq / frames);
      const buf = ctx.createBuffer(2, frames, sr);
      buf.copyToChannel(L, 0);
      buf.copyToChannel(R, 1);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(a.gain || ctx.destination);
      const now = ctx.currentTime;
      const dur = frames / sr;
      const lead = 0.06; // 60ms 抖动缓冲
      let reset = false;
      if (!a.playAt || a.playAt < now + 0.004) {
        if (a.playAt && a.playAt < now + 0.004) a.underruns += 1;
        reset = true;
      } else if (a.playAt > now + 0.32) {
        // 排队积压过多（例如页面刚从后台恢复）：丢弃已排队的旧音频，重新对齐到当前时刻
        a.drops += 1;
        reset = true;
      }
      if (reset) {
        stopAudioSources();
        a.playAt = now + lead;
      }
      a.sources.add(src);
      src.onended = () => { a.sources.delete(src); try { src.disconnect(); } catch (e) { /* ignore */ } };
      src.start(a.playAt);
      a.playAt += dur;
      a.decoded += 1;
    } catch (err) {
      a.errors += 1;
      try { audioData.close(); } catch (e) { /* ignore */ }
    }
  }

  function onAudioBinary(ab) {
    if (ab.byteLength < 10) return;
    const a = state.audio;
    const view = new DataView(ab);
    const tsUs = view.getFloat64(1, true);
    a.packets += 1;
    a.bytes += ab.byteLength - 9;
    a.lastPacketAt = Date.now();
    // 音频包延迟估计（与视频帧相同的时钟偏移修正）：主机采集/编码时刻 → 本机收到
    if (state.clockOffsetUs != null && tsUs > 1e14) {
      const lat = Math.round((nowEpochUs() - tsUs + state.clockOffsetUs) / 1000);
      if (lat >= -100 && lat < 5000) a.lat = a.lat == null ? lat : Math.round(a.lat * 0.8 + lat * 0.2);
    }
    // 收到声音包但 AudioContext 被浏览器挂起（移动端自动播放策略）：提示点击画面解锁并重试恢复
    if (a.ctx && a.ctx.state === 'suspended' && Date.now() - (a.lastResumeTryAt || 0) > 1000) {
      a.lastResumeTryAt = Date.now();
      a.reason = 'ctx-suspended';
      try { a.ctx.resume().catch(() => {}); } catch (err) { /* ignore */ }
      audioHintOnce('ctx-suspended', '浏览器暂停了声音，点一下画面即可开启声音');
      updateSoundButton();
      updateHudStats();
    }
    // WebCodecs 已配置但持续没有任何解码输出（手机 WebView 兼容问题）：自动切到 MSE 兜底
    if (!a.useFallback && a.decoder && a.decoder.state === 'configured' && a.packets >= 80 && a.decoded === 0) {
      a.useFallback = true;
      closeAudioDecoder();
      stopAudioSources();
      if (startFallbackAudio('decoder-no-output')) a.mode = 'fallback';
    }
    // 兜底播放：直接封装 Opus 包到 WebM/MSE，不依赖 WebCodecs
    if (a.fallback) {
      appendFallbackPacket(tsUs, new Uint8Array(ab, 9));
      reportAudioDiag('', false);
      return;
    }
    const dec = a.decoder;
    if (!dec || dec.state !== 'configured') {
      if (a.available && !a.supported) audioHintOnce('unsupported', '当前浏览器不支持声音解码，可尝试更新系统 WebView 或使用 Chrome 浏览器');
      reportAudioDiag('', false);
      return;
    }
    if (dec.decodeQueueSize > 24) { a.drops += 1; return; }
    try {
      dec.decode(new EncodedAudioChunk({
        type: 'key',
        timestamp: Math.round(tsUs > 1e14 ? tsUs : nowEpochUs()),
        duration: 20000,
        data: new Uint8Array(ab, 9),
      }));
    } catch (err) {
      a.errors += 1;
      reportAudioDiag('decode-throw', true);
    }
    reportAudioDiag('', false);
  }

  // ---------------- 连接 ----------------
  // WebTransport（QUIC/UDP）连接：视频走可靠单向流（丢包自动重传，不花屏），
  // 控制/输入/心跳走客户端创建的双向流（与视频流独立，不会被视频排队阻塞）。
  // 返回一个与 WebSocket 行为兼容的对象（readyState/send/close/onopen/onmessage/onclose/onerror）。
  function createWtTransport(qs) {
    return new Promise((resolve, reject) => {
      const info = state.wtInfo;
      const url = `https://${info.host}:${info.port}/wt${qs}`;
      let wt;
      try {
        wt = new WebTransport(url);
      } catch (err) {
        reject(err);
        return;
      }
      let settled = false;
      const t = {
        kind: 'wt',
        readyState: 0, // 0=CONNECTING 1=OPEN 3=CLOSED（与 WebSocket 常量一致）
        bufferedAmount: 0,
        onopen: null, onmessage: null, onclose: null, onerror: null,
        _attached: false, _queue: [], _closed: false,
        _ctrlWriter: null, _ctrlChain: Promise.resolve(), _pendingCtrl: 0,
        _dgWriter: null,
        _videoPending: new Uint8Array(0),
        // QUIC datagram（不可靠、无序、不重传）：用于高频幂等的鼠标移动。
        // 写入失败（对端/中间层不支持 datagram）返回 false，调用方退回可靠控制流。
        sendDatagram(u8) {
          if (t.readyState !== 1) return false;
          const w = t._dgWriter;
          if (!w) return false;
          try {
            const p = w.write(u8);
            if (p && typeof p.catch === 'function') p.catch(() => { t._dgWriter = null; });
            return true;
          } catch (_) {
            t._dgWriter = null;
            return false;
          }
        },
        send(data) {
          if (t.readyState !== 1) return;
          const writer = t._ctrlWriter;
          if (!writer) return;
          const chunk = new TextEncoder().encode(String(data) + '\n');
          t._pendingCtrl += chunk.length;
          t.bufferedAmount = t._pendingCtrl;
          t._ctrlChain = t._ctrlChain
            .then(() => writer.write(chunk))
            .catch(() => {})
            .then(() => {
              t._pendingCtrl = Math.max(0, t._pendingCtrl - chunk.length);
              t.bufferedAmount = t._pendingCtrl;
            });
        },
        close() {
          if (t.readyState === 3) return;
          t.readyState = 3;
          try { wt.close({ closeCode: 0, reason: '' }); } catch (_) { /* ignore */ }
          setTimeout(() => t._finish(), 60);
        },
        _deliver(type, payload) {
          const h = t['on' + type];
          if (typeof h === 'function') {
            try { h(payload); } catch (_) { /* ignore */ }
          }
        },
        _dispatch(type, payload) {
          if (!t._attached) { t._queue.push([type, payload]); return; }
          t._deliver(type, payload);
        },
        // connectStream 挂好 onopen/onmessage/onclose 后调用：把握手期间收到的消息/事件按顺序补发
        flush() {
          if (t._attached) return;
          t._attached = true;
          const q = t._queue;
          t._queue = [];
          for (const [type, payload] of q) t._deliver(type, payload);
        },
        _finish() {
          if (t._closed) return;
          t._closed = true;
          t.readyState = 3;
          t._dispatch('close', {});
        },
        _fail(err) {
          if (t._closed) return;
          t._dispatch('error', err || new Error('webtransport error'));
          t._finish();
        },
      };

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        try { wt.close({ closeCode: 0, reason: '' }); } catch (_) { /* ignore */ }
        reject(err || new Error('webtransport failed'));
      };
      const readyTimer = setTimeout(() => fail(new Error('webtransport ready timeout')), 2500);

      // 服务端单向流：每条流都是 [4B LE len][payload] 分帧（payload[0]=1 视频增量 / 2 视频关键帧 / 3 音频）。
      // 第一条流是视频流；主机开始转发声音时服务端会再开一条独立的音频单向流（避免音频排在关键帧后面）。
      const onMediaChunk = (stateObj, chunk) => {
        if (!chunk || !chunk.length) return;
        const merged = new Uint8Array(stateObj.pending.length + chunk.length);
        merged.set(stateObj.pending, 0);
        merged.set(chunk, stateObj.pending.length);
        stateObj.pending = merged;
        let off = 0;
        const total = stateObj.pending.length;
        while (total - off >= 4) {
          const len = stateObj.pending[off] | (stateObj.pending[off + 1] << 8) | (stateObj.pending[off + 2] << 16) | (stateObj.pending[off + 3] << 24);
          if (len < 9 || len > 8 * 1024 * 1024) {
            stateObj.pending = new Uint8Array(0);
            return;
          }
          if (total - off < 4 + len) break;
          const frame = stateObj.pending.slice(off + 4, off + 4 + len);
          off += 4 + len;
          if (t.readyState === 1) t._dispatch('message', { data: frame.buffer });
        }
        if (off > 0) stateObj.pending = stateObj.pending.slice(off);
      };
      const readMediaStream = async (stream) => {
        const stateObj = { pending: new Uint8Array(0) };
        try {
          const r = stream.getReader();
          while (true) {
            const { done, value } = await r.read();
            if (done) break;
            onMediaChunk(stateObj, value);
          }
        } catch (_) { /* ignore */ }
        t._fail(new Error('media stream closed'));
      };

      (async () => {
        try {
          await wt.ready;
          if (settled) return;
          // 控制双向流（客户端创建）
          const bidi = await wt.createBidirectionalStream();
          t._ctrlWriter = bidi.writable.getWriter();
          // QUIC 数据报写入器（鼠标移动走不可靠数据报；浏览器不支持时保持 null，自动回退控制流）
          try {
            if (wt.datagrams && wt.datagrams.writable) {
              t._dgWriter = wt.datagrams.writable.getWriter();
              if (t._dgWriter.closed && typeof t._dgWriter.closed.catch === 'function') t._dgWriter.closed.catch(() => {});
            }
          } catch (_) { t._dgWriter = null; }
          // 读控制消息：换行分隔 JSON
          (async () => {
            try {
              const reader = bidi.readable.getReader();
              const dec = new TextDecoder('utf-8');
              let buf = '';
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                let idx;
                while ((idx = buf.indexOf('\n')) >= 0) {
                  const line = buf.slice(0, idx);
                  buf = buf.slice(idx + 1);
                  if (!line.trim()) continue;
                  if (t.readyState === 1) t._dispatch('message', { data: line });
                }
                if (buf.length > 1024 * 1024) buf = '';
              }
            } catch (_) { /* ignore */ }
            t._fail(new Error('control stream closed'));
          })();
          // 媒体流：服务端创建的单向流（视频流，之后可能还有独立的音频流）
          (async () => {
            try {
              const ur = wt.incomingUnidirectionalStreams.getReader();
              while (true) {
                const { done, value } = await ur.read();
                if (done) break;
                if (value) readMediaStream(value);
              }
            } catch (_) { /* ignore */ }
            t._fail(new Error('media streams ended'));
          })();
          settled = true;
          clearTimeout(readyTimer);
          t.readyState = 1;
          t._dispatch('open', {});
          resolve(t);
        } catch (err) {
          fail(err);
        }
      })();

      wt.closed.then(() => t._finish(), () => t._finish());
    });
  }

  async function connectStream() {
    cleanupStream();
    ensureAudioContext(); // 重试/自动重连也尝试恢复音频上下文（在用户手势内时生效）
    state.exitIntent = false;
    state.kicked = false;
    state.connState = 'connecting';
    state.decoderFailCount = 0;
    const mySeq = ++state.connSeq;
    if (state.currentMode === 'desktop') {
      setOverlay('正在连接主机桌面…', isDirectHost() ? `${directLabel()}主机桌面（不经过 Tailscale）` : '仅串流主机当前屏幕，不会启动任何程序', true, false);
    } else {
      setOverlay('正在连接主机…', isDirectHost() ? `${directLabel()}主机（不经过 Tailscale）` : '通过 Tailscale 建立低延迟串流', true, false);
    }
    els.hudStats.textContent = '正在建立串流…';
    applyPlayerModeChrome();

    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const query = new URLSearchParams();
    if (state.key) query.set('key', state.key);
    if (state.currentMode === 'desktop') {
      query.set('mode', 'desktop');
      query.set('target', state.desktopTarget === 'virtual' ? 'virtual' : 'physical');
      // 桌面模式凭证。游戏模式即使残留 ticket 也不会带上。
      if (state.desktopTicket) query.set('ticket', state.desktopTicket);
    }
    const qs = query.toString() ? `?${query.toString()}` : '';
    let ws = null;
    // 优先 WebTransport（QUIC/UDP）：需要 HTTPS 安全上下文 + 浏览器支持 + 主机已启用
    // 直连 IP 模式强制 WebSocket（WSS）：WebTransport 需要受信任的域名证书，自签 IPv6 证书无法使用
    const wtReady = !isDirectHost() && state.wtInfo && window.isSecureContext && typeof WebTransport === 'function' && Date.now() >= (state.wtFallbackUntil || 0);
    if (wtReady) {
      try {
        ws = await createWtTransport(qs);
        state.wtFailCount = 0;
      } catch (err) {
        ws = null;
        // WT 握手失败：退避一段时间内直接用 WebSocket，避免每次重连都白等 2.5 秒超时（失败越多等待越久）
        state.wtFailCount = (state.wtFailCount || 0) + 1;
        state.wtFallbackUntil = Date.now() + Math.min(5 * 60 * 1000, 10000 * Math.pow(2, state.wtFailCount - 1));
      }
      // 握手期间用户可能已退出或重新连接：丢弃过期结果
      if (mySeq !== state.connSeq) {
        if (ws) { try { ws.close(); } catch (_) { /* ignore */ } }
        return;
      }
    }
    if (!ws) {
      try {
        ws = new WebSocket(`${wsProto}//${location.host}/ws${qs}`);
      } catch (err) {
        setOverlay('无法连接主机', String(err.message || err), false, true);
        return;
      }
      ws.binaryType = 'arraybuffer';
    }
    state.ws = ws;
    state.transportKind = ws.kind || 'ws';

    ws.onopen = () => {
      if (ws !== state.ws) return;
      state.wsOpen = true;
      startPing();
    };

    ws.onmessage = (ev) => {
      if (ws !== state.ws) return;
      if (typeof ev.data !== 'string') {
        if (ev.data instanceof ArrayBuffer) onVideoBinary(ev.data);
        else if (ev.data && typeof ev.data.arrayBuffer === 'function') {
          ev.data.arrayBuffer().then((b) => { if (ws === state.ws) onVideoBinary(b); }).catch(() => {});
        }
        return;
      }
      let msg;
      try { msg = JSON.parse(ev.data); } catch (err) { return; }
      if (msg.type === 'ready') {
        if (msg.mode === 'desktop' || msg.mode === 'game') state.currentMode = msg.mode;
        if (msg.mode === 'desktop' && (msg.desktopTarget === 'virtual' || msg.desktopTarget === 'physical')) {
          state.desktopTarget = msg.desktopTarget;
          try { localStorage.setItem('cp_desktop_target', msg.desktopTarget); } catch (err) { /* ignore */ }
        }
        if (msg.displays) {
          state.displays = msg.displays;
          state.virtualAvailable = !!(msg.displays.virtual && msg.displays.virtual.available);
        }
        renderTargetOptions();
        state.streamInfo = normalizeStream(msg.stream) || msg.stream || null;
        applyCaptureRect(msg.capture);
        applyRemoteCursorMode();
        applyPlayerModeChrome();
        // 主机声音：ready 里 stream.audio=false 表示主机未开启声音转发；具体 Opus 配置随后的 audio 消息下发
        if (msg.stream && msg.stream.audio === false) teardownAudio();
        if (msg.uac) setUacState(msg.uac.active, msg.uac.secureDesktop, msg.uac.remote, false);
        if (msg.active) state.active = msg.active;
        updateHudStats();
        // 已连上主机（ready 到达）：把 14 秒「连接超时」换成等待首帧的宽松时限。
        // 游戏经启动器启动可能要十几秒才出窗口，不能以此误判成连接超时。
        clearTimeout(state.watchdog);
        state.watchdog = setTimeout(() => {
          if (state.view === 'player' && !state.videoStarted && !state.exitIntent) {
            setOverlay('尚未收到主机画面', '已连上主机，但还没有画面：游戏可能仍在启动，请稍候或点击重试。', false, true);
          }
        }, 45000);
        if (!state.videoStarted) setOverlay('已连接主机', '正在等待主机画面（游戏启动可能需要十几秒）…', true, false);
        if (!state.decoder) createDecoder(false);
      } else if (msg.t === 'pong') {
        const rtt = Math.max(0, Math.round(performance.now() - msg.ts));
        state.rttRaw = rtt;
        if (msg.now) {
          // 估计主机时钟 - 本机时钟（微秒）：主机发出 pong 的时刻 ≈ 本机收到时刻 - rtt/2
          const est = Math.round(msg.now * 1000 - (nowEpochUs() - rtt * 500));
          state.pongEst = est; // 诊断：最近一次时钟偏移估计(微秒)
          if (state.clockOffsetUs == null) state.clockOffsetUs = est;
          else {
            // 刚连上时首包 rtt 偏大（握手/排队）或偏移估计跳变时用更快权重收敛；稳定后平滑跟随
            const w = (rtt > 50 || Math.abs(est - state.clockOffsetUs) > 5000) ? 0.5 : 0.15;
            state.clockOffsetUs = Math.round(state.clockOffsetUs * (1 - w) + est * w);
          }
        }
        // 上升时平滑（避免单次抖动），回落时快速跟随（卡顿恢复后 HUD 不会长时间停在很高的数字）
        state.rtt = state.rtt == null ? rtt
          : (rtt < state.rtt ? Math.round(state.rtt * 0.25 + rtt * 0.75) : Math.round(state.rtt * 0.6 + rtt * 0.4));
        updateHudStats();
      } else if (msg.type === 'uac') {
        setUacState(msg.active, msg.secureDesktop, msg.remote, true);
      } else if (msg.type === 'error') {
        if (msg.code === 'auth') showKeyModal();
        else if (msg.code === 'desktop_auth') state.desktopTicket = ''; // 凭证失效，重试时重新验证
        state.kicked = true;
        setOverlay('连接被拒绝', msg.message || '未知错误', false, true);
      } else if (msg.type === 'kicked') {
        state.kicked = true;
        setOverlay('已在其他设备接管', '当前页面已停止串流，点击重试可重新接管', false, true);
      } else if (msg.type === 'game') {
        if (msg.running === false && state.view === 'player' && state.currentMode !== 'desktop') {
          showToast('主机上的游戏已退出');
          setTimeout(() => { if (state.view === 'player' && state.currentMode !== 'desktop') goHome(true); }, 900);
        }
      } else if (msg.type === 'transport') {
        // 主机发现 WebTransport 流控卡死（发送缓冲长时间排不空）：立即切回 WebSocket
        if (msg.hint === 'ws' && !state.latencyFallbackDone) {
          state.latencyFallbackDone = true;
          state.wtFallbackUntil = Date.now() + 5 * 60 * 1000;
          showToast('检测到网络拥塞，正在切换到更稳定的连接…', 3000);
          scheduleReconnect('网络拥塞，正在切换连接');
        }
      } else if (msg.type === 'capture') {
        // 主机采集源矩形变化（窗口移动/缩放、启动器→游戏本体、模式切换）：更新触控换算并重新排版画面
        applyCaptureRect(msg.capture);
      } else if (msg.type === 'config') {
        reconnectForStreamChange(msg.stream || null);
      } else if (msg.type === 'audio') {
        // 主机声音配置（Opus 解码参数）或开关
        if (msg.enabled === false) teardownAudio();
        else setupAudio(msg);
      }
    };

    ws.onclose = () => {
      if (ws !== state.ws) return;
      state.wsOpen = false;
      if (state.kicked) return;
      if (state.configReload) {
        cleanupStream();
        state.reconnectScheduled = true;
        state.reconnectTimer = setTimeout(() => {
          state.reconnectScheduled = false;
          if (state.view === 'player' && !state.exitIntent) {
            state.reconnectAttempts = 0;
            connectStream();
          }
        }, 700);
        return;
      }
      scheduleReconnect('与主机的连接已断开');
    };
    ws.onerror = () => { /* onclose 会处理 */ };
    // WebTransport 在握手期间收到的消息/事件先入队，挂好处理器后按顺序补发（含 open）
    if (ws.kind === 'wt' && typeof ws.flush === 'function') ws.flush();

    clearTimeout(state.watchdog);
    state.watchdog = setTimeout(() => {
      if (state.view === 'player' && !state.videoStarted && !state.exitIntent) {
        setOverlay('连接超时', isDirectHost() ? '请确认主机端服务正在运行、主机地址正确，然后点击重试。' : '请确认主机端服务正在运行、设备都在 Tailscale 在线，然后点击重试。', false, true);
      }
    }, 14000);

    startStatsTimer();
  }

  // ============================================================ 输入发送
  // 鼠标移动合并 + 不可靠数据报（低延迟输入通道）：
  //   1) 一帧内多个 pointermove 只发送最新位置（旧坐标对用户无意义）；
  //   2) WebTransport 下用 QUIC datagram（不重传、不排队，带递增序号，服务端丢弃过期/乱序包）；
  //   3) datagram 不可用或 WebSocket 回退模式 → 走可靠控制流 JSON（原有路径）。
  const MOVE_MIN_GAP_MS = 8; // 高频移动合并的最小间隔（约 125Hz）：既不刷爆链路，也不额外增加等待
  const moveState = { kind: '', x: 0, y: 0, dx: 0, dy: 0, timer: 0, seq: 0, lastFlushAt: 0 };
  function encodeMoveAbs(seq, x, y) {
    const b = new ArrayBuffer(13);
    const v = new DataView(b);
    v.setUint8(0, 1);
    v.setUint32(1, seq >>> 0, true);
    v.setFloat32(5, x, true);
    v.setFloat32(9, y, true);
    return new Uint8Array(b);
  }
  function encodeMoveRel(seq, dx, dy) {
    const b = new ArrayBuffer(9);
    const v = new DataView(b);
    v.setUint8(0, 2);
    v.setUint32(1, seq >>> 0, true);
    v.setInt16(5, Math.max(-32768, Math.min(32767, Math.round(dx))), true);
    v.setInt16(7, Math.max(-32768, Math.min(32767, Math.round(dy))), true);
    return new Uint8Array(b);
  }
  function sendControl(obj) {
    const ws = state.ws;
    if (!ws || ws.readyState !== 1) return;
    // WebSocket 模式视频和输入共用一条连接：页面加载/动画等画面突发时发送缓冲会暂时变大，
    // 此时只丢弃可合并的鼠标移动，点击/按键/文本/滚轮/关键帧请求必须送达，否则会「点了没反应」
    const droppable = obj && obj.t === 'm' && obj.a === 'move';
    if (droppable && ws.bufferedAmount >= 131072) return;
    try { ws.send(JSON.stringify(obj)); } catch (err) { /* ignore */ }
  }
  function sendMoveNow(kind, x, y, dx, dy) {
    const ws = state.ws;
    if (!ws || ws.readyState !== 1) return;
    state.movesSent += 1;
    state.inputSentAt = nowEpochUs();
    if (state.inputFlags.datagram && typeof ws.sendDatagram === 'function') {
      const seq = (moveState.seq = (moveState.seq + 1) >>> 0);
      const buf = kind === 'rel' ? encodeMoveRel(seq, dx, dy) : encodeMoveAbs(seq, x, y);
      if (ws.sendDatagram(buf)) { state.movesDatagram += 1; return; }
    }
    if (kind === 'rel') sendControl({ t: 'mr', dx: Math.round(dx), dy: Math.round(dy) });
    else sendControl({ t: 'm', a: 'move', x, y });
  }
  function flushMove() {
    if (moveState.timer) { clearTimeout(moveState.timer); moveState.timer = 0; }
    if (!moveState.kind) return;
    const kind = moveState.kind;
    const x = moveState.x, y = moveState.y, dx = moveState.dx, dy = moveState.dy;
    moveState.kind = ''; moveState.dx = 0; moveState.dy = 0;
    moveState.lastFlushAt = performance.now();
    sendMoveNow(kind, x, y, dx, dy);
  }
  function resetMoveQueue() {
    if (moveState.timer) { clearTimeout(moveState.timer); moveState.timer = 0; }
    moveState.kind = ''; moveState.dx = 0; moveState.dy = 0;
  }
  function scheduleMove() {
    if (!state.inputFlags.coalesce) { flushMove(); return; }
    // 前沿触发：距离上次发送已经超过 MOVE_MIN_GAP_MS 就立即发送，不再固定等下一帧 rAF/12ms 兜底
    // （以前每次移动都会白白多等 8~16ms；持续拖动时现在每个事件都能即时发出）
    const now = performance.now();
    const wait = MOVE_MIN_GAP_MS - (now - (moveState.lastFlushAt || 0));
    if (wait <= 0) { flushMove(); return; }
    if (moveState.timer) return;
    moveState.timer = setTimeout(() => { moveState.timer = 0; flushMove(); }, Math.ceil(wait));
  }
  function queueMoveAbs(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    moveState.kind = 'abs'; moveState.x = x; moveState.y = y; moveState.dx = 0; moveState.dy = 0;
    scheduleMove();
  }
  function queueMoveRel(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (moveState.kind === 'abs') return; // 同帧绝对移动优先（两种模式不会同时产生）
    moveState.kind = 'rel';
    moveState.dx = Math.max(-30000, Math.min(30000, moveState.dx + dx));
    moveState.dy = Math.max(-30000, Math.min(30000, moveState.dy + dy));
    scheduleMove();
  }
  function sendInput(obj) {
    if (!obj) return;
    if (obj.t === 'm' && obj.a === 'move') { queueMoveAbs(obj.x, obj.y); return; }
    if (obj.t === 'mr') { queueMoveRel(obj.dx, obj.dy); return; }
    // 点击/按键/滚轮/文本等必须按顺序到达：先把挂起的移动发出去
    flushMove();
    if (state.ws && state.ws.readyState === 1) state.inputSentAt = nowEpochUs();
    sendControl(obj);
  }
  function sendKey(code, down) {
    if (!code) return;
    sendInput({ t: 'k', c: code, d: !!down });
  }
  function releaseAllKeys() {
    if (state.keysDown.size) {
      for (const code of Array.from(state.keysDown)) sendKey(code, false);
      state.keysDown.clear();
    }
    releaseGamepad();
    vkReleaseToggles();
  }

  // ---------------- 画面缩放 / 移动（仅本地显示层：缩放 + 平移画布，不改变主机分辨率与编码）
  const ZOOM_MIN = 50;
  const ZOOM_MAX = 400;
  const ZOOM_TAP_STEP = 10;
  function clampZoom(v) {
    const n = Math.round(Number(v));
    if (!isFinite(n)) return state.zoom;
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, n));
  }
  function syncZoomUI() {
    const z = state.zoom;
    const pct = z + '%';
    if (els.zoomInput && document.activeElement !== els.zoomInput) els.zoomInput.value = String(z);
    if (els.zoomHint) {
      els.zoomHint.textContent = z > 100
        ? `当前 ${pct} · 可用方向键移动画面`
        : `${pct} · 范围 ${ZOOM_MIN}%~${ZOOM_MAX}%，放大后可用方向键移动画面`;
    }
    if (els.zpCenter) els.zpCenter.textContent = pct;
    const panOff = z <= 100;
    if (els.btnPanCenter) els.btnPanCenter.classList.toggle('is-disabled', panOff);
    for (const root of [els.panPad, els.zoomPad]) {
      if (!root) continue;
      root.querySelectorAll('[data-pan]').forEach((b) => b.classList.toggle('is-disabled', panOff));
    }
    const atMin = z <= ZOOM_MIN;
    const atMax = z >= ZOOM_MAX;
    if (els.btnZoomOut) els.btnZoomOut.classList.toggle('is-disabled', atMin);
    if (els.btnZoomIn) els.btnZoomIn.classList.toggle('is-disabled', atMax);
    if (els.zpZoomOut) els.zpZoomOut.classList.toggle('is-disabled', atMin);
    if (els.zpZoomIn) els.zpZoomIn.classList.toggle('is-disabled', atMax);
  }
  function applyVideoTransform() {
    const canvas = els.video;
    if (!canvas) return;
    const s = state.zoom / 100;
    // offsetWidth/offsetHeight 不受 transform 影响，是 layoutVideo 设置的未缩放显示尺寸
    const baseW = canvas.offsetWidth || parseFloat(canvas.style.width) || 0;
    const baseH = canvas.offsetHeight || parseFloat(canvas.style.height) || 0;
    if (s <= 1) { state.panX = 0; state.panY = 0; }
    const maxX = Math.max(0, (baseW * (s - 1)) / 2);
    const maxY = Math.max(0, (baseH * (s - 1)) / 2);
    state.panX = Math.max(-maxX, Math.min(maxX, state.panX));
    state.panY = Math.max(-maxY, Math.min(maxY, state.panY));
    canvas.style.transformOrigin = '50% 50%';
    canvas.style.transform = (s === 1 && !state.panX && !state.panY)
      ? ''
      : `translate3d(${Math.round(state.panX)}px, ${Math.round(state.panY)}px, 0) scale(${s})`;
    // 放大时在玩家视图显示浮动缩放/移动盘
    if (els.zoomPad) els.zoomPad.hidden = !(state.view === 'player' && s > 1);
    syncZoomUI();
  }
  function setZoom(next) {
    const z = clampZoom(next);
    if (z !== state.zoom) {
      state.zoom = z;
      try { localStorage.setItem('cp_video_zoom', String(z)); } catch (err) { /* ignore */ }
      applyVideoTransform();
    } else {
      syncZoomUI();
    }
  }
  function zoomBy(delta) { setZoom(state.zoom + delta); }
  // 长按缩放：按住越久步进越大，避免从 50% 到 400% 等太久
  function zoomHoldTick(dir, elapsed) {
    const step = elapsed > 1600 ? 18 : elapsed > 700 ? 10 : 5;
    zoomBy(dir * step);
  }
  function panBy(dx, dy) {
    if (state.zoom <= 100) return;
    state.panX += dx;
    state.panY += dy;
    applyVideoTransform();
  }
  function panReset() {
    if (!state.panX && !state.panY) return;
    state.panX = 0; state.panY = 0;
    applyVideoTransform();
  }
  // 方向键语义：按「右」表示看画面右侧 → 画布向左移（panX 减小）；上下同理
  function panDirection(dir, factor) {
    if (state.zoom <= 100) return;
    const pw = (els.player && els.player.clientWidth) || window.innerWidth || 360;
    const ph = (els.player && els.player.clientHeight) || window.innerHeight || 640;
    if (dir === 'left') panBy(pw * factor, 0);
    else if (dir === 'right') panBy(-pw * factor, 0);
    else if (dir === 'up') panBy(0, ph * factor);
    else if (dir === 'down') panBy(0, -ph * factor);
  }
  // 点按触发一次 onTap；按住超过 tapDelay 后每 tickMs 持续触发 onTick(elapsed)
  function bindHoldButton(el, opts) {
    if (!el) return;
    const tapDelay = opts.tapDelay || 280;
    const tickMs = opts.tickMs || 70;
    let holdTimer = null, tickTimer = null, active = false;
    const stop = () => {
      if (!active) return;
      active = false;
      clearTimeout(holdTimer); holdTimer = null;
      clearInterval(tickTimer); tickTimer = null;
      el.classList.remove('holding');
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      if (active) return;
      active = true;
      const startAt = performance.now();
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      el.classList.add('holding');
      try { if (opts.onTap) opts.onTap(); } catch (err) { /* ignore */ }
      if (opts.onTick) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          if (!active) return;
          tickTimer = setInterval(() => {
            if (!active) return;
            try { opts.onTick(performance.now() - startAt); } catch (err) { /* ignore */ }
          }, tickMs);
        }, tapDelay);
      }
    });
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('lostpointercapture', stop);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
  }
  function initZoomControls() {
    const saved = parseInt(localStorage.getItem('cp_video_zoom'), 10);
    state.zoom = clampZoom(isFinite(saved) ? saved : 100);
    if (els.zoomInput) {
      const commit = () => {
        const raw = String(els.zoomInput.value || '').replace(/[^\d.]/g, '');
        const n = raw === '' ? NaN : Number(raw);
        if (isFinite(n)) setZoom(n);
        els.zoomInput.value = String(state.zoom);
      };
      els.zoomInput.addEventListener('change', commit);
      els.zoomInput.addEventListener('blur', commit);
      els.zoomInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); commit(); els.zoomInput.blur(); }
        else if (e.key === 'Escape') { els.zoomInput.value = String(state.zoom); els.zoomInput.blur(); }
      });
      els.zoomInput.addEventListener('focus', () => { try { els.zoomInput.select(); } catch (err) { /* ignore */ } });
      els.zoomInput.addEventListener('pointerdown', (e) => e.stopPropagation());
    }
    const zoomIn = () => zoomBy(ZOOM_TAP_STEP);
    const zoomOut = () => zoomBy(-ZOOM_TAP_STEP);
    for (const el of [els.btnZoomIn, els.zpZoomIn]) {
      bindHoldButton(el, { onTap: zoomIn, onTick: (elapsed) => zoomHoldTick(1, elapsed) });
    }
    for (const el of [els.btnZoomOut, els.zpZoomOut]) {
      bindHoldButton(el, { onTap: zoomOut, onTick: (elapsed) => zoomHoldTick(-1, elapsed) });
    }
    for (const root of [els.panPad, els.zoomPad]) {
      if (!root) continue;
      root.querySelectorAll('[data-pan]').forEach((btn) => {
        const dir = btn.dataset.pan;
        bindHoldButton(btn, {
          tapDelay: 260,
          tickMs: 50,
          onTap: () => panDirection(dir, 0.06),
          onTick: () => panDirection(dir, 0.02),
        });
      });
    }
    bindHoldButton(els.btnPanCenter, { onTap: panReset });
    // 浮动盘中间的百分比：点按居中，长按恢复 100%
    bindHoldButton(els.zpCenter, {
      onTap: panReset,
      onTick: () => { if (state.zoom > 100) setZoom(100); },
      tapDelay: 420,
      tickMs: 80,
    });
    syncZoomUI();
    applyVideoTransform();
  }

  // 主机下发的采集源矩形（屏幕像素）：只用来算画面内容的宽高比，坐标换算仍交给主机按同一矩形做
  function applyCaptureRect(cap) {
    const ok = cap && Number(cap.width) > 0 && Number(cap.height) > 0;
    const next = ok ? { width: Number(cap.width), height: Number(cap.height) } : null;
    const prev = state.captureRect;
    if (prev === next || (prev && next && prev.width === next.width && prev.height === next.height)) return;
    state.captureRect = next;
    layoutVideo();
  }

  // 画面内容（采集矩形）的宽高比；没有拿到主机信息时退回 canvas 位图比例（与旧行为一致）
  function sourceAspect() {
    const cr = state.captureRect;
    if (cr && cr.width > 0 && cr.height > 0) return cr.width / cr.height;
    const vw = els.video ? (els.video.width || 16) : 16;
    const vh = els.video ? (els.video.height || 9) : 9;
    return vw / vh;
  }

  // 画布按「画面内容」的真实宽高比等比缩放（contain），不依赖 object-fit，避免不同屏幕比例下被拉伸变形。
  // 主机把采集矩形等比缩放 + 居中补黑边写进固定 16:9 的帧里：画布盒要按同样比例放大，
  // 让真正的内容铺满屏幕（补出的黑边落在屏幕外被裁掉），源不是 16:9 时画面也不会被黑边挤小。
  function layoutVideo() {
    const canvas = els.video;
    if (!canvas) return;
    const host = canvas.parentElement || els.player;
    if (!host) return;
    const r = host.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const vw = canvas.width || 16;
    const vh = canvas.height || 9;
    const outAr = vw / vh;
    const srcAr = sourceAspect();
    // 画面内容适配 host 的显示尺寸
    let cw = r.width, ch = r.width / srcAr;
    if (ch > r.height) { ch = r.height; cw = r.height * srcAr; }
    // 内容在输出帧位图里占的尺寸（像素）
    let bw, bh;
    if (srcAr >= outAr) { bw = vw; bh = bw / srcAr; } else { bh = vh; bw = bh * srcAr; }
    const w = Math.max(1, Math.round(cw * (vw / bw)));
    const h = Math.max(1, Math.round(ch * (vh / bh)));
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.style.left = Math.round((r.width - w) / 2) + 'px';
    canvas.style.top = Math.round((r.height - h) / 2) + 'px';
    canvas.style.right = 'auto';
    canvas.style.bottom = 'auto';
    applyVideoTransform(); // 显示尺寸变化后重新约束平移范围并保持当前缩放
  }
  window.addEventListener('resize', layoutVideo);
  window.addEventListener('orientationchange', () => { setTimeout(layoutVideo, 120); });

  function contentRect() {
    const r = els.video.getBoundingClientRect();
    // 用画面内容的宽高比（而非 canvas 位图比例）：帧里补了黑边时内容只占中间一块，
    // 触控必须按内容区域换算，否则源不是 16:9 时越靠画面边缘点偏得越多。
    const ar = sourceAspect();
    let w = r.width, h = r.width / ar;
    if (h > r.height) { h = r.height; w = r.height * ar; }
    return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h };
  }
  function normFromEvent(e) {
    const c = contentRect();
    let nx = (e.clientX - c.x) / c.w;
    let ny = (e.clientY - c.y) / c.h;
    nx = Math.min(1, Math.max(0, nx));
    ny = Math.min(1, Math.max(0, ny));
    return [Math.round(nx * 10000) / 10000, Math.round(ny * 10000) / 10000];
  }
  function moveTo(x, y) {
    lastPointer.x = x; lastPointer.y = y;
    sendInput({ t: 'm', a: 'move', x, y });
  }
  function hideVirtualCursor() {
    clearTimeout(hideVirtualCursor._t);
    els.virtualCursor.hidden = true;
  }
  function showVirtualCursor(x, y) {
    // 主机开启画面叠加指针时由视频里的主机指针显示；关闭时给触屏用户绘制本地虚拟指针
    if (state.streamInfo && state.streamInfo.cursor) { hideVirtualCursor(); return; }
    const c = contentRect();
    const px = Math.round(c.x + x * c.w);
    const py = Math.round(c.y + y * c.h);
    // 指针图标的尖端在 24x24 图里的 (4,2) 位置：把图标左上角往左上挪，让尖端正好落在实际落点上
    els.virtualCursor.style.transform = `translate(${px - 4}px, ${py - 2}px)`;
    els.virtualCursor.hidden = false;
    clearTimeout(hideVirtualCursor._t);
    hideVirtualCursor._t = setTimeout(() => { els.virtualCursor.hidden = true; }, 1800);
  }

  // ---------------- 触控层（鼠标 + 触屏统一用 Pointer Events）
  const layer = els.touchLayer;
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  layer.addEventListener('pointerdown', (e) => {
    if (state.view !== 'player') return;
    try { layer.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
    if (e.pointerType === 'mouse') {
      hideVirtualCursor();
      if (document.pointerLockElement === layer) {
        sendInput({ t: 'm', a: 'down', x: lastPointer.x, y: lastPointer.y, b: e.button });
      } else {
        const [x, y] = normFromEvent(e);
        lastPointer.x = x; lastPointer.y = y;
        sendInput({ t: 'm', a: 'move', x, y });
        sendInput({ t: 'm', a: 'down', x, y, b: e.button });
        try { layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      e.preventDefault();
      return;
    }

    // 触屏 / 手写笔
    if (state.rightMode) {
      const [x, y] = normFromEvent(e);
      moveTo(x, y);
      showVirtualCursor(x, y);
      sendInput({ t: 'm', a: 'down', x, y, b: 2 });
      setTimeout(() => sendInput({ t: 'm', a: 'up', x, y, b: 2 }), 45);
      state.rightMode = false;
      els.btnRightMode.classList.remove('active');
      e.preventDefault();
      return;
    }
    // 游戏模式：滑动屏幕 = 移动鼠标（相对移动，不按住左键），用来转动游戏视角；
    // 轻点屏幕 = 鼠标左键点击。这样手机玩 3D 游戏时滑动不会变成「按住左键拖拽」。
    if (state.keyMode === 'game') {
      if (state.gpLook) {
        // 第二根手指轻触 = 右键（保留原有习惯）
        if (state.secondTouchId == null && !state.twoFingerHandled) {
          state.secondTouchId = e.pointerId;
          state.twoFingerHandled = true;
          sendInput({ t: 'm', a: 'down', x: lastPointer.x, y: lastPointer.y, b: 2 });
          setTimeout(() => sendInput({ t: 'm', a: 'up', x: lastPointer.x, y: lastPointer.y, b: 2 }), 45);
        }
        e.preventDefault();
        return;
      }
      state.gpLook = {
        pointerId: e.pointerId,
        lastX: e.clientX, lastY: e.clientY,
        startX: e.clientX, startY: e.clientY,
        startAt: performance.now(),
        moved: false,
      };
      hideVirtualCursor();
      try { layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
      return;
    }

    // 拖拽锁定中：不发送新的按下，手指滑动只移动光标（左键保持按下）；轻点一次松开左键
    if (state.dragLock) {
      if (state.touchId == null) {
        state.touchId = e.pointerId;
        state.touchMoved = false;
        state.touchDownAt = performance.now();
        state.touchStartX = e.clientX;
        state.touchStartY = e.clientY;
        const [x, y] = normFromEvent(e);
        moveTo(x, y);
        showVirtualCursor(x, y);
        try { layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      e.preventDefault();
      return;
    }

    if (state.touchId == null) {
      const now = performance.now();
      const [x, y] = normFromEvent(e);
      state.touchId = e.pointerId;
      state.twoFingerHandled = false;
      state.touchMoved = false;
      state.touchDownAt = now;
      state.touchStartX = e.clientX;
      state.touchStartY = e.clientY;
      const lt = state.lastTap;
      if (lt && now - lt.downAt < 430 && Math.hypot(e.clientX - lt.cx, e.clientY - lt.cy) < 30) {
        // 双击的第二下：先不发第二下的落点，直接在第一下的精确坐标补发一次点击，
        // 让电脑把两次点击识别为双击（Windows 双击要求两次位置几乎完全重合）。
        sendInput({ t: 'm', a: 'down', x: lt.nx, y: lt.ny, b: 0 });
        const dbl = { pointerId: e.pointerId, nx: lt.nx, ny: lt.ny, upFired: false, upTimer: 0 };
        dbl.upTimer = setTimeout(() => {
          if (state.dblPending === dbl) dbl.upFired = true;
          sendInput({ t: 'm', a: 'up', x: lt.nx, y: lt.ny, b: 0 });
        }, 40);
        state.lastTap = null;
        state.dblPending = dbl;
        try { layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        e.preventDefault();
        return;
      }
      moveTo(x, y);
      showVirtualCursor(x, y);
      sendInput({ t: 'm', a: 'down', x, y, b: 0 });
      // 常规模式长按 500ms 且手指未移动 → 进入「拖拽锁定」：左键保持按下，
      // 手指可以抬起来重新落点继续拖（解决手机手指挡住目标、标题栏太窄抓不准的问题），轻点屏幕松开
      clearTimeout(state.dragTimer);
      state.dragTimer = setTimeout(() => {
        state.dragTimer = null;
        if (state.view !== 'player' || state.keyMode === 'game') return;
        if (state.touchId !== e.pointerId || state.touchMoved || state.dragLock) return;
        state.dragLock = true;
        try { if (navigator.vibrate) navigator.vibrate(30); } catch (err) { /* ignore */ }
        showToast('拖拽锁定：已按住鼠标左键，滑动移动，轻点屏幕松开', 3200);
      }, 500);
      try { layer.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    } else if (state.secondTouchId == null && !state.twoFingerHandled) {
      // 双指轻触 = 右键
      state.secondTouchId = e.pointerId;
      state.twoFingerHandled = true;
      sendInput({ t: 'm', a: 'down', x: lastPointer.x, y: lastPointer.y, b: 2 });
      setTimeout(() => sendInput({ t: 'm', a: 'up', x: lastPointer.x, y: lastPointer.y, b: 2 }), 45);
    }
    e.preventDefault();
  });

  layer.addEventListener('pointermove', (e) => {
    if (state.view !== 'player') return;
    if (e.pointerType === 'mouse') {
      hideVirtualCursor();
      if (document.pointerLockElement === layer) return;
      const [x, y] = normFromEvent(e);
      moveTo(x, y);
      return;
    }
    if (state.dblPending && e.pointerId === state.dblPending.pointerId) {
      // 双击的第二下按住并拖动：当作普通拖拽。按下点必须是第一次轻点的位置（用户瞄准的标题栏/文字起点），
      // 不能等手指移动 12px 再按——高分辨率桌面缩到手机上后，移动 12px 光标早已离开标题栏，窗口就拖不动了。
      if (Math.hypot(e.clientX - state.touchStartX, e.clientY - state.touchStartY) > 12) {
        const [x, y] = normFromEvent(e);
        const d = state.dblPending;
        state.dblPending = null;
        // 取消 40ms 后自动抬起的定时器，否则会把刚开始的拖拽又松开
        clearTimeout(d.upTimer);
        state.touchMoved = true;
        state.touchDownAt = performance.now();
        if (d.upFired) {
          // 第二下点击已经完整发出（按下+抬起）：重新在第一次落点按下，抓住用户瞄准的标题栏/文字起点
          moveTo(d.nx, d.ny);
          sendInput({ t: 'm', a: 'down', x: d.nx, y: d.ny, b: 0 });
        }
        // 若第二下点击还没抬起：左键仍按在第一次落点上，直接沿用这次按下作为拖拽起点
        moveTo(x, y);
        showVirtualCursor(x, y);
      }
      return;
    }
    if (state.keyMode === 'game' && state.gpLook && e.pointerId === state.gpLook.pointerId) {
      const g = state.gpLook;
      const dx = e.clientX - g.lastX;
      const dy = e.clientY - g.lastY;
      g.lastX = e.clientX;
      g.lastY = e.clientY;
      if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 7) {
        g.moved = true;
        state.lastTap = null; // 开始滑动，不再算轻点/双击
      }
      if (g.moved && (dx || dy)) {
        // 触屏位移 → 相对鼠标移动（灵敏度系数 2.0）
        const k = 2.0;
        sendInput({ t: 'mr', dx: Math.round(dx * k), dy: Math.round(dy * k) });
      }
      return;
    }
    if (e.pointerId === state.touchId) {
      if (Math.hypot(e.clientX - state.touchStartX, e.clientY - state.touchStartY) > 10) {
        state.touchMoved = true;
        if (state.dragTimer) { clearTimeout(state.dragTimer); state.dragTimer = null; }
      }
      const [x, y] = normFromEvent(e);
      moveTo(x, y);
      showVirtualCursor(x, y);
    }
  });

  function endTouchPointer(e) {
    if (state.view !== 'player') return;
    if (e.pointerType === 'mouse') {
      if (document.pointerLockElement === layer) {
        sendInput({ t: 'm', a: 'up', x: lastPointer.x, y: lastPointer.y, b: e.button });
      } else {
        const [x, y] = normFromEvent(e);
        lastPointer.x = x; lastPointer.y = y;
        sendInput({ t: 'm', a: 'up', x, y, b: e.button });
      }
      return;
    }
    if (state.dragTimer) { clearTimeout(state.dragTimer); state.dragTimer = null; }
    // 拖拽锁定中抬手：不自动松开左键（可以把手指抬起来重新落点继续拖），轻点一次才松开左键
    if (state.dragLock) {
      if (e.pointerId === state.touchId) {
        const [x, y] = normFromEvent(e);
        lastPointer.x = x; lastPointer.y = y;
        const wasTap = e.type === 'pointerup' && !state.touchMoved && performance.now() - state.touchDownAt < 400;
        state.touchId = null;
        if (wasTap) {
          moveTo(x, y);
          sendInput({ t: 'm', a: 'up', x, y, b: 0 });
          state.dragLock = false;
          showToast('已松开鼠标左键', 1600);
        }
      } else if (e.pointerId === state.secondTouchId) {
        state.secondTouchId = null;
      }
      if (state.touchId == null && state.secondTouchId == null) state.twoFingerHandled = false;
      return;
    }
    if (state.keyMode === 'game' && state.gpLook && e.pointerId === state.gpLook.pointerId) {
      const g = state.gpLook;
      state.gpLook = null;
      if (e.pointerId === state.secondTouchId) state.secondTouchId = null;
      // 没有明显滑动且很快抬起 → 视为轻点：在触点位置发一次鼠标左键点击
      if (e.type === 'pointerup' && !g.moved && performance.now() - g.startAt < 450) {
        const [x, y] = normFromEvent(e);
        const now = performance.now();
        const lt = state.lastTap;
        if (lt && now - lt.downAt < 430 && Math.hypot(e.clientX - lt.cx, e.clientY - lt.cy) < 30) {
          // 双击：在第一次点击的精确坐标补发第二下
          lastPointer.x = lt.nx; lastPointer.y = lt.ny;
          sendInput({ t: 'm', a: 'down', x: lt.nx, y: lt.ny, b: 0 });
          setTimeout(() => sendInput({ t: 'm', a: 'up', x: lt.nx, y: lt.ny, b: 0 }), 40);
          state.lastTap = null;
        } else {
          lastPointer.x = x; lastPointer.y = y;
          sendInput({ t: 'm', a: 'down', x, y, b: 0 });
          setTimeout(() => sendInput({ t: 'm', a: 'up', x, y, b: 0 }), 45);
          state.lastTap = { nx: x, ny: y, cx: e.clientX, cy: e.clientY, downAt: g.startAt };
        }
      } else {
        state.lastTap = null;
      }
      if (state.secondTouchId == null) state.twoFingerHandled = false;
      return;
    }
    if (state.dblPending && e.pointerId === state.dblPending.pointerId) {
      // 双击第二下抬手：第二下点击已在按下时补发，这里只清理状态
      clearTimeout(state.dblPending.upTimer);
      state.dblPending = null;
      state.touchId = null;
      if (state.secondTouchId == null) state.twoFingerHandled = false;
      return;
    }
    if (e.pointerId === state.touchId) {
      const [x, y] = normFromEvent(e);
      lastPointer.x = x; lastPointer.y = y;
      sendInput({ t: 'm', a: 'up', x, y, b: 0 });
      state.touchId = null;
      // 记录本次轻点，供 430ms 内的下一次轻点判定为双击
      if (e.type === 'pointerup' && !state.touchMoved && performance.now() - state.touchDownAt < 350) {
        state.lastTap = { nx: x, ny: y, cx: state.touchStartX, cy: state.touchStartY, downAt: state.touchDownAt };
      } else {
        state.lastTap = null;
      }
    } else if (e.pointerId === state.secondTouchId) {
      state.secondTouchId = null;
    }
    if (state.touchId == null && state.secondTouchId == null) state.twoFingerHandled = false;
  }
  layer.addEventListener('pointerup', endTouchPointer);
  layer.addEventListener('pointercancel', endTouchPointer);
  layer.addEventListener('pointerleave', (e) => {
    if (state.view === 'player' && e.pointerType === 'mouse' && e.buttons && document.pointerLockElement !== layer) {
      const [x, y] = normFromEvent(e);
      moveTo(x, y);
    }
  });
  layer.addEventListener('wheel', (e) => {
    if (state.view !== 'player') return;
    e.preventDefault();
    sendInput({ t: 'w', dy: e.deltaY });
  }, { passive: false });

  // ---------------- 鼠标锁定（指针锁定 → 相对移动）
  els.btnLockMouse.addEventListener('click', async () => {
    if (document.pointerLockElement === layer) {
      document.exitPointerLock();
      return;
    }
    try {
      await layer.requestPointerLock();
    } catch (err) {
      showToast('当前浏览器不支持鼠标锁定');
    }
  });
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === layer;
    els.btnLockMouse.classList.toggle('active', locked);
    els.lockHint.hidden = !locked;
    els.player.classList.toggle('locked', locked);
    if (locked) hideVirtualCursor();
  });
  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== layer) return;
    const dx = e.movementX || 0;
    const dy = e.movementY || 0;
    if (dx || dy) sendInput({ t: 'mr', dx, dy });
  });

  // ---------------- 物理键盘
  function isTypingTarget(t) {
    return t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT');
  }
  window.addEventListener('keydown', (e) => {
    if (state.term.open) return; // 终端页面按键由 #termKbd 自行处理
    if (state.view !== 'player') return;
    if (isTypingTarget(e.target)) return;
    if (state.keyModalOpen || state.textModalOpen || state.desktopAuthOpen || state.settingsOpen) return;
    // 游戏模式把浏览器功能键留给浏览器；控制电脑模式下这些键属于远程电脑，必须转发给主机
    // （否则远程里刷不了页面、开不了开发者工具）
    if (state.currentMode !== 'desktop' && /^F(5|11|12)$/.test(e.code)) return;
    const code = e.code;
    if (!code) return;
    e.preventDefault();
    if (e.repeat) return;
    state.keysDown.add(code);
    sendKey(code, true);
  }, { passive: false });
  window.addEventListener('keyup', (e) => {
    if (state.view !== 'player') return;
    if (isTypingTarget(e.target)) return;
    if (!state.keysDown.has(e.code)) return;
    state.keysDown.delete(e.code);
    sendKey(e.code, false);
  });
  window.addEventListener('blur', releaseAllKeys);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllKeys(); });

  // ============================================================ 手机端右侧虚拟键盘
  // 只在触屏设备显示；两页：basic(数字/字母/空格/常用标点) + control(F键/控制键/方向键/特殊字符)
  const VK_PAGES = {
    basic: [
      { label: '数字', rows: [
        ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((n) => ({ label: n, code: 'Digit' + (n === '0' ? '0' : n) })),
      ] },
      { label: '字母', rows: [
        'QWERTYUIOP'.split('').map((c) => ({ label: c, code: 'Key' + c })),
        'ASDFGHJKL'.split('').map((c) => ({ label: c, code: 'Key' + c })),
        [{ label: 'Shift', toggle: 'ShiftLeft' }, ...'ZXCVBNM'.split('').map((c) => ({ label: c, code: 'Key' + c })), { label: '⌫', code: 'Backspace' }],
      ] },
      { label: '标点 / 空格', rows: [
        [{ label: ',', code: 'Comma' }, { label: '.', code: 'Period' }, { label: '?', codes: ['ShiftLeft', 'Slash'] },
         { label: '!', codes: ['ShiftLeft', 'Digit1'] }, { label: "'", code: 'Quote' }, { label: ';', code: 'Semicolon' },
         { label: ':', codes: ['ShiftLeft', 'Semicolon'] }],
        [{ label: '空格', code: 'Space', cls: 'space' }, { label: '↵ 回车', code: 'Enter', cls: 'wide' }, { label: 'Esc', code: 'Escape' }],
      ] },
    ],
    control: [
      { label: '功能键 F1 - F12', rows: [
        Array.from({ length: 6 }, (_, i) => ({ label: 'F' + (i + 1), code: 'F' + (i + 1) })),
        Array.from({ length: 6 }, (_, i) => ({ label: 'F' + (i + 7), code: 'F' + (i + 7) })),
      ] },
      { label: '常用控制键', rows: [
        [{ label: 'Esc', code: 'Escape' }, { label: 'Tab', code: 'Tab' }, { label: 'Caps', code: 'CapsLock' },
         { label: 'Shift', toggle: 'ShiftLeft' }, { label: 'Ctrl', toggle: 'ControlLeft' }, { label: 'Alt', toggle: 'AltLeft' }],
        [{ label: 'Win', code: 'MetaLeft' }, { label: 'Enter', code: 'Enter' }, { label: '⌫', code: 'Backspace' },
         { label: '空格', code: 'Space', cls: 'wide' }],
      ] },
      { label: '导航 / 方向 / 滚轮', rows: [
        [{ label: 'Home', code: 'Home' }, { label: 'End', code: 'End' }, { label: 'PgUp', code: 'PageUp' },
         { label: 'PgDn', code: 'PageDown' }, { label: 'Ins', code: 'Insert' }, { label: 'Del', code: 'Delete' }],
        [{ label: '↑', code: 'ArrowUp' }, { label: '↓', code: 'ArrowDown' }, { label: '←', code: 'ArrowLeft' }, { label: '→', code: 'ArrowRight' }],
        [{ label: '滚轮上', wheel: -120, cls: 'wide' }, { label: '滚轮下', wheel: 120, cls: 'wide' }],
      ] },
      { label: '特殊符号（Shift 组合）', rows: [
        [{ label: '!', codes: ['ShiftLeft', 'Digit1'] }, { label: '@', codes: ['ShiftLeft', 'Digit2'] },
         { label: '#', codes: ['ShiftLeft', 'Digit3'] }, { label: '$', codes: ['ShiftLeft', 'Digit4'] },
         { label: '%', codes: ['ShiftLeft', 'Digit5'] }, { label: '^', codes: ['ShiftLeft', 'Digit6'] },
         { label: '&', codes: ['ShiftLeft', 'Digit7'] }, { label: '*', codes: ['ShiftLeft', 'Digit8'] },
         { label: '(', codes: ['ShiftLeft', 'Digit9'] }, { label: ')', codes: ['ShiftLeft', 'Digit0'] }],
        [{ label: '_', codes: ['ShiftLeft', 'Minus'] }, { label: '+', codes: ['ShiftLeft', 'Equal'] },
         { label: '{', codes: ['ShiftLeft', 'BracketLeft'] }, { label: '}', codes: ['ShiftLeft', 'BracketRight'] },
         { label: '|', codes: ['ShiftLeft', 'Backslash'] }, { label: ':', codes: ['ShiftLeft', 'Semicolon'] },
         { label: '"', codes: ['ShiftLeft', 'Quote'] }, { label: '<', codes: ['ShiftLeft', 'Comma'] },
         { label: '>', codes: ['ShiftLeft', 'Period'] }, { label: '?', codes: ['ShiftLeft', 'Slash'] }],
        [{ label: '-', code: 'Minus' }, { label: '=', code: 'Equal' }, { label: '[', code: 'BracketLeft' },
         { label: ']', code: 'BracketRight' }, { label: '\\', code: 'Backslash' }, { label: ';', code: 'Semicolon' },
         { label: "'", code: 'Quote' }, { label: ',', code: 'Comma' }, { label: '.', code: 'Period' }, { label: '/', code: 'Slash' }],
      ] },
    ],
  };

  function vkIsTouchDevice() {
    try {
      const ua = navigator.userAgent || '';
      const mobileUA = /Android|iPhone|iPad|iPod|Mobile|Windows Phone/i.test(ua);
      const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      const touchPoints = navigator.maxTouchPoints || 0;
      // 电脑端（含 Electron 桌面壳）不显示；只在手机/平板等触屏主设备上显示
      return mobileUA || (coarse && touchPoints > 0);
    } catch (err) { return false; }
  }

  function vkReleaseToggles() {
    if (!state.vkToggled.size) return;
    for (const code of Array.from(state.vkToggled)) sendKey(code, false);
    state.vkToggled.clear();
    els.vkBody.querySelectorAll('button.toggled').forEach((b) => b.classList.remove('toggled'));
  }

  function vkTap(item, button) {
    if (item.wheel) {
      // 鼠标滚轮：服务端 t:'w' + dy，负值向上、正值向下
      sendInput({ t: 'w', dy: item.wheel });
      button.classList.add('pressed');
      setTimeout(() => button.classList.remove('pressed'), 90);
      return;
    }
    if (item.toggle) {
      if (state.vkToggled.has(item.toggle)) {
        state.vkToggled.delete(item.toggle);
        sendKey(item.toggle, false);
        button.classList.remove('toggled');
      } else {
        state.vkToggled.add(item.toggle);
        sendKey(item.toggle, true);
        button.classList.add('toggled');
      }
      return;
    }
    // 组合键（Shift + 主键），已手动保持的修饰键不重复按下/松开
    const mods = item.codes ? item.codes.slice(0, -1) : [];
    const main = item.codes ? item.codes[item.codes.length - 1] : item.code;
    if (!main) return;
    const owned = mods.filter((m) => !state.vkToggled.has(m));
    for (const m of owned) sendKey(m, true);
    sendKey(main, true);
    button.classList.add('pressed');
    setTimeout(() => {
      sendKey(main, false);
      for (const m of owned) sendKey(m, false);
      button.classList.remove('pressed');
    }, 55);
  }

  function renderVirtualKeyboard() {
    els.vkBody.innerHTML = '';
    const page = VK_PAGES[state.vkPage] || VK_PAGES.basic;
    for (const section of page) {
      const label = document.createElement('div');
      label.className = 'vk-section-label';
      label.textContent = section.label;
      els.vkBody.appendChild(label);
      for (const row of section.rows) {
        const rowEl = document.createElement('div');
        rowEl.className = 'vk-row';
        for (const item of row) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'vk-key' + (item.cls ? ' ' + item.cls : '') + (item.toggle && state.vkToggled.has(item.toggle) ? ' toggled' : '');
          b.textContent = item.label;
          b.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            vkTap(item, b);
          });
          b.addEventListener('contextmenu', (e) => e.preventDefault());
          rowEl.appendChild(b);
        }
        els.vkBody.appendChild(rowEl);
      }
    }
  }

  function openVirtualKeyboard(open) {
    state.vkOpen = !!open;
    if (!state.vkOpen) vkReleaseToggles();
    els.virtualKeypad.classList.toggle('open', state.vkOpen);
    els.virtualKeypad.setAttribute('aria-hidden', String(!state.vkOpen));
    els.btnVkToggle.classList.toggle('open', state.vkOpen);
    els.btnVkToggle.title = state.vkOpen ? '收起键盘' : '呼出键盘';
  }

  function initVirtualKeyboard() {
    state.isTouch = vkIsTouchDevice();
    els.btnVkToggle.hidden = !state.isTouch; // 电脑端保持隐藏
    renderVirtualKeyboard();
  }

  els.btnVkToggle.addEventListener('click', (e) => { e.stopPropagation(); openVirtualKeyboard(!state.vkOpen); });
  els.btnVkClose.addEventListener('click', (e) => { e.stopPropagation(); openVirtualKeyboard(false); });
  els.vkTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.vk-tab');
    if (!tab) return;
    state.vkPage = tab.dataset.page === 'control' ? 'control' : 'basic';
    els.vkTabs.querySelectorAll('.vk-tab').forEach((t) => t.classList.toggle('active', t === tab));
    renderVirtualKeyboard();
  });

  // ============================================================ HUD 按钮
  // 手机 WebView 中点击/聚焦输入框时主动唤起原生软键盘（令牌、密码、访问口令、文本发送）
  [els.desktopToken, els.desktopPassword, els.keyInput, els.textInput].forEach((input) => {
    if (!input) return;
    input.addEventListener('focus', () => nativeShowKeyboard());
    input.addEventListener('click', () => nativeShowKeyboard());
  });
  els.btnControlDesktop.addEventListener('click', () => enterDesktopView());
  // 主机声音开关（HUD 与设置面板各一个按钮）
  [els.btnSound, els.btnSound2].forEach((el) => {
    if (!el) return;
    el.addEventListener('click', (e) => { e.stopPropagation(); toggleAudioMuted(); });
  });
  if (els.btnAudioCompat) {
    els.btnAudioCompat.addEventListener('click', (e) => { e.stopPropagation(); toggleAudioCompat(); });
  }
  // 播放页内任意点击/触摸都尝试恢复被浏览器挂起的 AudioContext，并唤醒兜底 <audio>
  bindAudioUnlock();
  els.desktopAuthCancel.addEventListener('click', closeDesktopAuth);
  els.desktopAuthSubmit.addEventListener('click', submitDesktopAuth);
  els.desktopToken.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      if (state.desktopAuthNeedPassword) els.desktopPassword.focus();
      else submitDesktopAuth();
    } else if (e.key === 'Escape') { e.preventDefault(); closeDesktopAuth(); }
  });
  els.desktopPassword.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); submitDesktopAuth(); }
    else if (e.key === 'Escape') { e.preventDefault(); closeDesktopAuth(); }
  });
  els.desktopAuthModal.addEventListener('pointerdown', (e) => {
    if (e.target === els.desktopAuthModal) closeDesktopAuth();
  });
  els.btnBack.addEventListener('click', () => goHome(true));

  els.btnEndGame.addEventListener('click', async () => {
    const ok = window.confirm('结束主机上的游戏？未保存的进度可能丢失。');
    if (!ok) return;
    try { await api('/api/session/stop', { method: 'POST', body: '{}' }); } catch (err) { /* ignore */ }
    goHome(true);
  });

  els.btnRightMode.addEventListener('click', () => {
    state.rightMode = !state.rightMode;
    els.btnRightMode.classList.toggle('active', state.rightMode);
    showToast(state.rightMode ? '右键模式：下一次轻点会发送右键' : '已取消右键模式');
  });

  els.btnFullscreen.addEventListener('click', async () => {
    if (nativeBridge()) {
      // Android 壳：全屏按钮始终确保「横屏 + 沉浸式」（返回首页时自动退出全屏）
      await tryEnterFullscreen();
      return;
    }
    if (!document.fullscreenElement) await tryEnterFullscreen();
    else await leaveFullscreen();
  });

  // ---------------- 右上角设置面板（快捷操作 + 按键模式）
  function openSettings() {
    if (state.settingsOpen) return;
    state.settingsOpen = true;
    updateConnModeUI();
    syncZoomUI();
    els.settingsModal.hidden = false;
  }
  function closeSettings() {
    state.settingsOpen = false;
    els.settingsModal.hidden = true;
  }
  els.btnSettings.addEventListener('click', (e) => { e.stopPropagation(); openSettings(); });
  els.btnSettingsClose.addEventListener('click', (e) => { e.stopPropagation(); closeSettings(); });
  els.settingsModal.addEventListener('pointerdown', (e) => {
    if (e.target === els.settingsModal) closeSettings();
  });
  // ---------------- 按键模式：常规模式 = 右侧可弹出虚拟键盘；游戏模式 = 屏幕摇杆 + 按键
  const gp = { stickId: null, held: new Set(), mouseDown: false };

  function gpSetHeld(code, down) {
    if (!code) return;
    if (down) {
      if (!gp.held.has(code)) {
        gp.held.add(code);
        sendKey(code, true);
      }
    } else if (gp.held.has(code)) {
      gp.held.delete(code);
      sendKey(code, false);
    }
  }

  function gpSetMouse(down) {
    if (down === gp.mouseDown) return;
    gp.mouseDown = down;
    sendInput({ t: 'm', a: down ? 'down' : 'up', x: lastPointer.x, y: lastPointer.y, b: 0 });
  }

  function gpHighlightDirs(active) {
    els.gamepad.querySelectorAll('.gp-dir').forEach((el) => {
      el.classList.toggle('active', active.has(el.dataset.dir));
    });
  }

  function gpResetStick() {
    gp.stickId = null;
    els.gpStick.classList.remove('active');
    els.gpKnob.style.transform = 'translate(0px, 0px)';
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) gpSetHeld(code, false);
    gpHighlightDirs(new Set());
  }

  function releaseGamepad() {
    gpResetStick();
    for (const code of Array.from(gp.held)) gpSetHeld(code, false);
    gpSetMouse(false);
    els.gamepad.querySelectorAll('.gp-btn.pressed').forEach((b) => b.classList.remove('pressed'));
  }

  function updateGamepadVisibility() {
    const show = state.keyMode === 'game' && state.view === 'player' && !state.uacActive;
    els.gamepad.hidden = !show;
    els.player.classList.toggle('pad-mode', show);
    if (!show) releaseGamepad();
  }

  function applyKeyModeUI() {
    els.keyModeOpts.querySelectorAll('.keymode-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.mode === state.keyMode);
    });
    updateGamepadVisibility();
  }

  function gpStickMove(e) {
    if (gp.stickId !== e.pointerId) return;
    const rect = els.gpStick.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    const maxR = rect.width * 0.3;
    const dist = Math.hypot(dx, dy);
    const dead = rect.width * 0.1;
    if (dist > maxR) {
      dx = (dx / dist) * maxR;
      dy = (dy / dist) * maxR;
    }
    els.gpKnob.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
    const active = new Set();
    if (dist >= dead) {
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      const ratio = 0.42;
      if (dy < 0 && ay >= ax * ratio) active.add('KeyW');
      if (dy > 0 && ay >= ax * ratio) active.add('KeyS');
      if (dx < 0 && ax >= ay * ratio) active.add('KeyA');
      if (dx > 0 && ax >= ay * ratio) active.add('KeyD');
    }
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) gpSetHeld(code, active.has(code));
    gpHighlightDirs(active);
  }

  els.gpStick.addEventListener('pointerdown', (e) => {
    if (gp.stickId !== null) return;
    e.preventDefault();
    e.stopPropagation();
    gp.stickId = e.pointerId;
    try { els.gpStick.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    els.gpStick.classList.add('active');
    gpStickMove(e);
  });
  els.gpStick.addEventListener('pointermove', (e) => {
    if (gp.stickId !== e.pointerId) return;
    e.preventDefault();
    gpStickMove(e);
  });
  const gpStickEnd = (e) => {
    if (gp.stickId !== e.pointerId) return;
    e.preventDefault();
    gpResetStick();
  };
  els.gpStick.addEventListener('pointerup', gpStickEnd);
  els.gpStick.addEventListener('pointercancel', gpStickEnd);
  els.gpStick.addEventListener('lostpointercapture', gpStickEnd);
  els.gpStick.addEventListener('contextmenu', (e) => e.preventDefault());

  els.gamepad.querySelectorAll('.gp-btn').forEach((btn) => {
    const kind = btn.dataset.gp;
    const isWheel = kind === 'wheelUp' || kind === 'wheelDown';
    const press = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (btn.classList.contains('pressed')) return;
      btn.classList.add('pressed');
      try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (kind === 'mouse') gpSetMouse(true);
      else if (isWheel) {
        const dy = kind === 'wheelUp' ? -120 : 120;
        sendInput({ t: 'w', dy });
        clearInterval(btn._wheelTimer);
        btn._wheelTimer = setInterval(() => {
          if (btn.classList.contains('pressed')) sendInput({ t: 'w', dy });
          else clearInterval(btn._wheelTimer);
        }, 150);
      } else gpSetHeld(kind, true);
    };
    const release = (e) => {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      if (!btn.classList.contains('pressed')) return;
      btn.classList.remove('pressed');
      if (kind === 'mouse') gpSetMouse(false);
      else if (isWheel) clearInterval(btn._wheelTimer);
      else gpSetHeld(kind, false);
    };
    btn.addEventListener('pointerdown', press);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  });

  // ---------------- 连接方式：自动 / 内网连接 / Tailscale 连接 / 公网连接（串流设置弹窗 + 首页设置 tab 共用）
  function notifyHome(msg) {
    if (state.view === 'home') showHomeToast(msg);
    else showToast(msg);
  }
  function switchConnMode(mode) {
    if (mode !== 'auto' && mode !== 'lan' && mode !== 'ts' && mode !== 'pub') return;
    state.connMode = mode;
    try { localStorage.setItem('cp_conn_mode', mode); } catch (err) { /* ignore */ }
    for (const box of [els.connModeOpts, els.homeConnModeOpts]) {
      const detail = connDetailEl(box);
      if (detail) {
        detail.querySelectorAll('[data-conn-msg]').forEach((el) => { el.textContent = ''; el.hidden = true; });
      }
    }
    updateConnModeUI();
    // 内网连接 / Tailscale / 公网：先切换到对应面板，由用户查找或填写地址后再连接
    if (mode !== 'auto') return;
    if (state.settingsOpen) closeSettings();
    clearLanCooldown();
    state.lanSwitchTried = false;
    updateConnModeUI();
    if (isDirectHost()) {
      const ts = tsHomeUrl(null);
      if (ts) { saveTsUrl(ts); location.replace(withConnParam(ts, 'auto')); return; }
    }
    notifyHome('已切换为自动选择线路');
  }
  function bindConnOptsBox(box) {
    if (!box) return;
    box.addEventListener('click', (e) => {
      const card = e.target.closest('.keymode-card');
      if (!card || card.disabled) return;
      switchConnMode(card.dataset.cmode);
    });
    bindConnDetail(connDetailEl(box));
  }
  bindConnOptsBox(els.connModeOpts);
  bindConnOptsBox(els.homeConnModeOpts);

  els.keyModeOpts.addEventListener('click', (e) => {
    const card = e.target.closest('.keymode-card');
    if (!card || card.disabled) return;
    const mode = card.dataset.mode === 'game' ? 'game' : 'normal';
    if (mode === state.keyMode) return;
    // 切到游戏模式前，若正处于拖拽锁定先松开左键，避免按键卡住
    if (state.dragLock) {
      state.dragLock = false;
      clearTimeout(state.dragTimer); state.dragTimer = null;
      sendInput({ t: 'm', a: 'up', x: lastPointer.x, y: lastPointer.y, b: 0 });
    }
    state.keyMode = mode;
    try { localStorage.setItem('cp_key_mode', mode); } catch (err) { /* ignore */ }
    applyKeyModeUI();
    if (state.view === 'player') {
      showToast(mode === 'game' ? '已切换到游戏模式：左侧摇杆 + 右侧按键' : '已切换到常规模式', 2400);
    }
  });

  // ---------------- 画质 / 帧率设置（首页「设置」tab 内联；原弹窗已迁移）
  if (els.streamApply) els.streamApply.addEventListener('click', applyStreamSettings);
  if (els.streamRefresh) els.streamRefresh.addEventListener('click', () => { refreshStreamSettings(true); });
  if (els.audioForwardGame) els.audioForwardGame.addEventListener('change', saveAudioSettingsFromPanel);
  if (els.audioForwardDesktop) els.audioForwardDesktop.addEventListener('change', saveAudioSettingsFromPanel);
  if (els.audioRefresh) els.audioRefresh.addEventListener('click', () => { state.audioSavedNote = ''; refreshAudioSettings(true); });
  if (els.desktopIconsToVirtual) els.desktopIconsToVirtual.addEventListener('change', saveDesktopSettingsFromPanel);
  if (els.desktopRefresh) els.desktopRefresh.addEventListener('click', () => { refreshDesktopSettings(true); });
  if (els.streamBr) {
    els.streamBr.addEventListener('input', () => {
      if (!state.streamDraft) return;
      const v = parseInt(els.streamBr.value, 10);
      if (Number.isFinite(v)) state.streamDraft.bitrate = v;
      state.streamDraftDirty = true;
      renderStreamSummary();
    });
  }

  els.btnSecure.addEventListener('click', () => {
    const url = els.btnSecure.dataset.url || securePlayerUrl();
    if (url) location.href = url;
  });

  els.btnRetry.addEventListener('click', () => {
    state.reconnectAttempts = 0;
    state.reconnectScheduled = false;
    state.kicked = false;
    state.decoderFailCount = 0;
    clearTimeout(state.reconnectTimer);
    if (state.currentMode === 'desktop' && !state.desktopTicket && state.desktopAuthRequired) {
      openDesktopAuth(); // 凭证过期/被拒 → 重新输入令牌密码
      return;
    }
    connectStream();
  });

  // ---------------- 文本发送弹窗
  function openTextModal() {
    if (state.settingsOpen) closeSettings(); // 从设置面板进入时先收起，避免弹窗叠加
    state.textModalOpen = true;
    els.textModal.hidden = false;
    setTimeout(() => els.textInput.focus(), 60);
  }
  function closeTextModal() {
    if (!state.textModalOpen && els.textModal.hidden) return;
    state.textModalOpen = false;
    els.textModal.hidden = true;
    els.textInput.blur();
    nativeHideKeyboard();
  }
  function submitText(withEnter) {
    const text = els.textInput.value;
    if (!text) { els.textInput.focus(); return; }
    sendInput({ t: 'text', s: text });
    if (withEnter) {
      setTimeout(() => {
        sendKey('Enter', true);
        setTimeout(() => sendKey('Enter', false), 50);
      }, 220);
    }
    els.textInput.value = '';
    closeTextModal();
    showToast('已发送到主机');
  }
  els.btnKeyboard.addEventListener('click', openTextModal);
  els.textCancel.addEventListener('click', closeTextModal);
  els.textSend.addEventListener('click', () => submitText(false));
  els.textSendEnter.addEventListener('click', () => submitText(true));
  els.textInput.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeTextModal(); }
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitText(true); }
  });
  els.textModal.addEventListener('pointerdown', (e) => {
    if (e.target === els.textModal) closeTextModal();
  });
  els.keyModal.addEventListener('pointerdown', (e) => {
    if (e.target === els.keyModal && state.key) hideKeyModal();
  });

  // ============================================================ 文件传输（电脑 ⇄ 手机）
  function fmtBytes(n) {
    if (!Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
    return `${(n / 1073741824).toFixed(2)} GB`;
  }
  function fmtFileTime(sec) {
    if (!sec) return '';
    const d = new Date(sec * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fileExtTag(name) {
    const m = /\.([A-Za-z0-9]{1,6})$/.exec(name || '');
    return m ? m[1].toUpperCase() : '文件';
  }
  function setUploadStatus(text, bad) {
    if (!text) {
      els.uploadStatus.hidden = true;
      els.uploadStatus.textContent = '';
      return;
    }
    els.uploadStatus.hidden = false;
    els.uploadStatus.classList.toggle('bad', !!bad);
    els.uploadStatus.textContent = text;
  }

  // ---------------- 下载电脑文件（浏览主机目录）
  function openFileModal() {
    if (state.fileModalOpen) return;
    if (state.settingsOpen) closeSettings();
    state.fileModalOpen = true;
    els.fileModal.hidden = false;
    loadFileDir('');
  }
  function closeFileModal() {
    state.fileModalOpen = false;
    state.fileReqSeq += 1;
    els.fileModal.hidden = true;
    state.fileSelectedEntry = null;
    state.fileLastTap = null;
  }
  function updateFileFooter() {
    const f = state.fileSelectedEntry;
    els.fileSelected.textContent = f ? `已选择：${f.name}（${fmtBytes(f.size)}）` : '未选择文件';
    els.fileSelected.classList.toggle('picked', !!f);
    els.fileDownloadBtn.disabled = !f;
  }
  async function loadFileDir(dirPath) {
    const seq = ++state.fileReqSeq;
    state.fileSelectedEntry = null;
    state.fileLastTap = null;
    updateFileFooter();
    els.fileUp.disabled = true;
    els.fileList.innerHTML = '';
    const loading = document.createElement('div');
    loading.className = 'file-empty';
    loading.textContent = '正在读取目录…';
    els.fileList.appendChild(loading);
    try {
      const q = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
      const data = await api('/api/fs/list' + q);
      if (seq !== state.fileReqSeq || !state.fileModalOpen) return;
      state.fileDir = data.path || '';
      state.fileParent = data.parent;
      state.fileEntries = Array.isArray(data.entries) ? data.entries : [];
      els.filePath.textContent = state.fileDir || '此电脑';
      els.filePath.title = state.fileDir || '';
      els.fileUp.disabled = !state.fileParent;
      renderFileList();
    } catch (err) {
      if (seq !== state.fileReqSeq || !state.fileModalOpen) return;
      els.filePath.textContent = dirPath || '此电脑';
      els.fileUp.disabled = !dirPath;
      const box = document.createElement('div');
      box.className = 'file-empty bad';
      box.textContent = err.message || '读取目录失败';
      els.fileList.appendChild(box);
    }
  }
  function renderFileList() {
    els.fileList.innerHTML = '';
    const entries = state.fileEntries;
    if (!entries.length) {
      const empty = document.createElement('div');
      empty.className = 'file-empty';
      empty.textContent = state.fileDir ? '这个文件夹是空的' : '没有检测到磁盘';
      els.fileList.appendChild(empty);
      return;
    }
    for (const entry of entries) {
      const isDir = entry.type === 'dir' || entry.type === 'drive';
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'file-row ' + (isDir ? 'is-dir' : 'is-file');
      const tag = document.createElement('span');
      tag.className = 'file-tag';
      tag.textContent = entry.type === 'drive' ? '盘' : (isDir ? '夹' : fileExtTag(entry.name));
      const info = document.createElement('span');
      info.className = 'file-info';
      const nameEl = document.createElement('span');
      nameEl.className = 'file-name';
      nameEl.textContent = entry.name;
      const meta = document.createElement('span');
      meta.className = 'file-meta';
      meta.textContent = isDir
        ? (entry.type === 'drive' ? '磁盘' : '文件夹')
        : [fmtBytes(entry.size), fmtFileTime(entry.mtime)].filter(Boolean).join(' · ');
      info.appendChild(nameEl);
      info.appendChild(meta);
      row.appendChild(tag);
      row.appendChild(info);
      if (isDir) {
        const arrow = document.createElement('span');
        arrow.className = 'file-arrow';
        arrow.textContent = '›';
        row.appendChild(arrow);
        row.addEventListener('click', () => loadFileDir(entry.path));
      } else {
        const picked = !!(state.fileSelectedEntry && state.fileSelectedEntry.path === entry.path);
        const mark = document.createElement('span');
        mark.className = 'file-check';
        mark.textContent = picked ? '✓' : '';
        row.appendChild(mark);
        if (picked) row.classList.add('selected');
        row.addEventListener('click', () => {
          const now = performance.now();
          const last = state.fileLastTap;
          if (last && last.path === entry.path && now - last.at < 500) {
            // 双击 / 连续轻点两下：直接下载该文件
            state.fileLastTap = null;
            state.fileSelectedEntry = entry;
            renderFileList();
            updateFileFooter();
            downloadHostFile();
            return;
          }
          state.fileLastTap = { path: entry.path, at: now };
          state.fileSelectedEntry = picked ? null : entry;
          renderFileList();
          updateFileFooter();
        });
      }
      els.fileList.appendChild(row);
    }
  }
  function downloadHostFile() {
    const f = state.fileSelectedEntry;
    if (!f) return;
    const q = new URLSearchParams({ path: f.path });
    if (state.key) q.set('key', state.key);
    const a = document.createElement('a');
    a.href = '/api/fs/download?' + q.toString();
    a.download = f.name;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { a.remove(); } catch (err) { /* ignore */ } }, 1000);
    showToast(`已开始下载：${f.name}（保存到手机「下载 / Download」目录）`, 3200);
  }

  els.btnFileDownload.addEventListener('click', openFileModal);
  els.fileClose.addEventListener('click', closeFileModal);
  els.fileUp.addEventListener('click', () => {
    if (state.fileParent !== null && state.fileParent !== undefined) loadFileDir(state.fileParent || '');
  });
  els.fileRefresh.addEventListener('click', () => loadFileDir(state.fileDir));
  els.fileDownloadBtn.addEventListener('click', downloadHostFile);
  els.fileModal.addEventListener('pointerdown', (e) => { if (e.target === els.fileModal) closeFileModal(); });

  // ---------------- 上传手机文件 → 电脑 uploadDir（默认 用户目录\Downloads\CloudPlayUploads）
  function uploadOneFile(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const q = new URLSearchParams({ name: file.name });
      if (state.key) q.set('key', state.key);
      xhr.open('POST', '/api/fs/upload?' + q.toString());
      if (state.key) xhr.setRequestHeader('X-Access-Key', state.key);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
      };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch (err) { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300 && data.ok) { resolve(data); return; }
        if (xhr.status === 401) { showKeyModal(); reject(new Error('需要访问口令')); return; }
        reject(new Error(data.error || `请求失败（${xhr.status}）`));
      };
      xhr.onerror = () => reject(new Error('网络错误，请确认主机在线'));
      xhr.onabort = () => reject(new Error('上传已取消'));
      xhr.send(file);
    });
  }
  async function uploadPhoneFiles(files) {
    if (state.uploading || !files.length) return;
    state.uploading = true;
    els.btnFileUpload.classList.add('busy');
    const total = files.length;
    let okCount = 0;
    let lastError = '';
    try {
      for (let i = 0; i < total; i++) {
        const f = files[i];
        const prefix = total > 1 ? `${i + 1}/${total} · ` : '';
        setUploadStatus(`正在上传 ${prefix}${f.name}（${fmtBytes(f.size)}）0%`, false);
        try {
          const res = await uploadOneFile(f, (pct) => {
            setUploadStatus(`正在上传 ${prefix}${f.name}（${fmtBytes(f.size)}）${pct}%`, false);
          });
          okCount += 1;
          setUploadStatus(`已上传 ${prefix}${f.name} → 电脑 ${res.path}`, false);
        } catch (err) {
          lastError = `${f.name}：${err.message || err}`;
          setUploadStatus(`上传失败 ${prefix}${f.name}：${err.message || err}`, true);
        }
      }
      if (okCount === total) {
        setUploadStatus(`上传完成：${okCount} 个文件已保存到电脑 ${state.uploadDir}`, false);
        showToast(`上传完成：${okCount} 个文件已保存到电脑 ${state.uploadDir}`, 3400);
      } else if (okCount > 0) {
        setUploadStatus(`已上传 ${okCount}/${total} 个文件，部分失败：${lastError}`, true);
        showToast(`已上传 ${okCount}/${total} 个文件，部分失败：${lastError}`, 3600);
      } else {
        setUploadStatus(`上传失败：${lastError || '未知错误'}`, true);
        showToast(`上传失败：${lastError || '未知错误'}`, 3400);
      }
    } finally {
      state.uploading = false;
      els.btnFileUpload.classList.remove('busy');
      els.phoneFileInput.value = '';
    }
  }
  els.btnFileUpload.addEventListener('click', () => {
    if (state.uploading) { showToast('正在上传中，请稍候…'); return; }
    els.phoneFileInput.value = '';
    els.phoneFileInput.click();
  });
  els.phoneFileInput.addEventListener('change', () => {
    const files = Array.from(els.phoneFileInput.files || []);
    if (files.length) uploadPhoneFiles(files);
  });

  // ============================================================ 首页「设置」tab：进入时刷新画质 / 终端 / 远程开机状态
  function onHomeSettingsShown() {
    updateConnModeUI();
    updateTerminalHomeUI();
    renderWolPanel();
    refreshStreamSettings(false);
    refreshAudioSettings(false);
    refreshDesktopSettings(false);
    state.wolFetchedAt = Date.now();
    refreshWolInfo();
    refreshWindows(false);
    startWindowPoll();
  }

  // ============================================================ 桌面窗口（主屏 / 虚拟屏：查看、移动、结束）
  function escWinHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function stopWindowPoll() {
    if (state.windowTimer) { clearInterval(state.windowTimer); state.windowTimer = null; }
  }
  function startWindowPoll() {
    stopWindowPoll();
    state.windowTimer = setInterval(() => {
      if (state.view !== 'home' || state.homeTab !== 'settings' || document.hidden) return;
      if (state.windowBusy) return;
      refreshWindows(false);
    }, 4000);
  }
  async function refreshWindows(showErr) {
    if (state.hostOnline === false) {
      state.windowInfo = null;
      state.windowError = '主机当前离线';
      renderWindowsPanel();
      return;
    }
    try {
      const data = await api('/api/windows');
      state.windowInfo = (data && Array.isArray(data.windows)) ? data : null;
      state.windowError = state.windowInfo ? '' : '主机返回的数据异常';
    } catch (err) {
      state.windowError = err.message || '读取窗口列表失败';
      if (showErr) showHomeToast(state.windowError);
    }
    renderWindowsPanel();
  }
  function windowItemHtml(w, target, targetDisabled) {
    const moveLabel = target === 'virtual' ? '移到虚拟屏' : '移到主屏';
    const dis = targetDisabled ? ' disabled' : '';
    const name = escWinHtml(w.process || '未知进程');
    const title = escWinHtml(w.title || '');
    return `<div class="win-item" data-hwnd="${Number(w.hwnd) || 0}" data-name="${name}">`
      + `<div class="win-item-main"><b class="win-item-name">${name}</b><span class="win-item-title">${title || '（无标题）'}</span></div>`
      + `<div class="win-item-actions">`
      + `<button class="win-act move" type="button" data-act="move" data-target="${target}"${dis}>${moveLabel}</button>`
      + `<button class="win-act kill" type="button" data-act="kill">结束</button>`
      + `</div></div>`;
  }
  function renderWindowsPanel() {
    if (!els.winListPhysical && !els.winListVirtual) return;
    const info = state.windowInfo;
    const online = state.hostOnline !== false;
    const vAvail = !!(info && info.virtual && info.virtual.available);
    if (els.winStatePill) {
      els.winStatePill.className = 'set-pill';
      if (!online) {
        els.winStatePill.textContent = '主机离线';
        els.winStatePill.classList.add('bad');
      } else if (!info) {
        els.winStatePill.textContent = state.windowError ? '读取失败' : '读取中…';
        if (state.windowError) els.winStatePill.classList.add('bad');
      } else {
        const n = info.windows.length;
        els.winStatePill.textContent = n ? `${n} 个窗口` : '暂无窗口';
        els.winStatePill.classList.add('ok');
      }
    }
    const resText = (m) => (m && m.available ? `${m.width}×${m.height}` : '');
    if (els.winPhysicalMeta) {
      const p = info && info.physical;
      els.winPhysicalMeta.textContent = (p && p.available) ? `${p.name || '主显示器'} · ${resText(p)}` : '';
    }
    if (els.winVirtualMeta) {
      els.winVirtualMeta.textContent = vAvail ? `${info.virtual.name || '虚拟显示器'} · ${resText(info.virtual)}` : (info ? '未检测到虚拟屏' : '');
    }
    const fill = (box, monitor, emptyText) => {
      if (!box) return;
      if (!info) {
        box.innerHTML = `<div class="win-empty">${escWinHtml(state.windowError || (online ? '正在读取窗口列表…' : '主机当前离线'))}</div>`;
        return;
      }
      const list = info.windows.filter((w) => w.monitor === monitor);
      if (!list.length) {
        box.innerHTML = `<div class="win-empty">${escWinHtml(emptyText)}</div>`;
        return;
      }
      box.innerHTML = list.map((w) => windowItemHtml(w, monitor === 'physical' ? 'virtual' : 'physical', monitor === 'physical' && !vAvail)).join('');
    };
    fill(els.winListPhysical, 'physical', '主屏上没有打开的窗口');
    fill(els.winListVirtual, 'virtual', vAvail ? '虚拟屏上没有打开的窗口' : '主机未检测到虚拟显示器');
  }
  async function onWindowAction(e) {
    const btn = e.target && e.target.closest ? e.target.closest('.win-act') : null;
    if (!btn || btn.disabled) return;
    const item = btn.closest('.win-item');
    if (!item || state.windowBusy) return;
    const hwnd = Number(item.dataset.hwnd) || 0;
    const name = item.dataset.name || '该软件';
    if (!hwnd) return;
    const act = btn.dataset.act;
    if (act === 'kill') {
      const ok = window.confirm(`结束「${name}」？\n未保存的内容可能丢失。`);
      if (!ok) return;
    }
    state.windowBusy = true;
    item.classList.add('busy');
    try {
      if (act === 'kill') {
        await api('/api/windows/kill', { method: 'POST', body: JSON.stringify({ hwnd }) });
        showHomeToast(`已结束「${name}」`);
      } else {
        const target = btn.dataset.target === 'virtual' ? 'virtual' : 'physical';
        const r = await api('/api/windows/move', { method: 'POST', body: JSON.stringify({ hwnd, target }) });
        if (r && r.already) showHomeToast('窗口已在目标屏幕');
        else if (r && r.moved) showHomeToast(target === 'virtual' ? '已移到虚拟屏' : '已移到主屏');
        else showHomeToast('窗口位置未变化');
      }
    } catch (err) {
      showHomeToast(err.message || '操作失败');
    } finally {
      state.windowBusy = false;
      await refreshWindows(false);
    }
  }
  if (els.winRefresh) els.winRefresh.addEventListener('click', () => refreshWindows(true));
  [els.winListPhysical, els.winListVirtual].forEach((box) => {
    if (box) box.addEventListener('click', onWindowAction);
  });

  // ============================================================ 远程开机（Wake-on-LAN）
  const WOL_LS_KEY = 'cp_wol_info';

  function readCachedWol() {
    try {
      const raw = localStorage.getItem(WOL_LS_KEY);
      if (!raw) return null;
      const o = JSON.parse(raw);
      return (o && typeof o === 'object') ? o : null;
    } catch (_) { return null; }
  }

  function saveWolCache(info) {
    if (!info || typeof info !== 'object') return;
    const lanIps = Array.isArray(info.lanIps) ? info.lanIps.filter((x) => typeof x === 'string' && x) : [];
    const peers = Array.isArray(info.peers) ? info.peers.filter((p) => p && p.ip).map((p) => ({ ip: p.ip, name: p.name || '' })) : [];
    const cache = {
      enabled: info.enabled !== false,
      mac: info.mac || '',
      broadcast: info.broadcast || '',
      port: Number(info.port) || 9,
      macSource: info.macSource || '',
      broadcastSource: info.broadcastSource || '',
      lanIps,
      peers,
      savedAt: Date.now(),
    };
    try { localStorage.setItem(WOL_LS_KEY, JSON.stringify(cache)); } catch (_) { /* ignore */ }
    // 同步给 Android 原生壳：主机离线时错误页 / 下次打开 App 也能直接发唤醒包，或找同一局域网的 Tailscale 设备转发
    const b = nativeBridge();
    if (b && typeof b.saveWolConfig === 'function') {
      try { b.saveWolConfig(cache.mac, cache.broadcast, String(cache.port)); } catch (_) { /* ignore */ }
    }
    if (b && typeof b.saveWolExtra === 'function') {
      try { b.saveWolExtra(JSON.stringify({ lanIps, peers })); } catch (_) { /* ignore */ }
    }
    // 同步给 PC 客户端壳（Electron preload）：主机离线时连接设置页的「开启主机」可直接发唤醒包或经其他设备转发
    const pc = pcClientBridge();
    if (pc && typeof pc.saveWolConfig === 'function') {
      try { pc.saveWolConfig(cache.mac, cache.broadcast, String(cache.port), { lanIps, peers }); } catch (_) { /* ignore */ }
    }
  }

  function renderWolPanel() {
    if (!els.wolStatePill && !els.wolHint) return;
    const info = state.wolInfo || readCachedWol();
    const online = state.hostOnline !== false;
    if (els.wolStatePill) {
      els.wolStatePill.className = 'set-pill';
      if (!info) {
        els.wolStatePill.textContent = online ? '检测中…' : '主机离线';
        if (!online) els.wolStatePill.classList.add('bad');
      } else if (info.enabled === false) {
        els.wolStatePill.textContent = '已关闭';
        els.wolStatePill.classList.add('bad');
      } else if (info.mac) {
        els.wolStatePill.textContent = online ? '已就绪' : '离线缓存';
        els.wolStatePill.classList.add('ok');
      } else {
        els.wolStatePill.textContent = '未配置 MAC';
        els.wolStatePill.classList.add('bad');
      }
    }
    if (els.wolHint) {
      els.wolHint.className = 'set-inline-note';
      if (!info) {
        els.wolHint.textContent = online ? '正在读取主机远程开机配置…' : '主机当前离线，且本机还没有缓存过远程开机配置。';
        if (!online) els.wolHint.classList.add('bad');
      } else {
        const parts = [];
        if (info.mac) {
          const auto = !info.macSource || info.macSource === 'auto';
          parts.push(`${auto ? '自动探测 MAC' : '目标 MAC'}：${info.mac}`);
        } else {
          parts.push('目标 MAC：未配置（留空时自动探测主机主网卡）');
        }
        const port = Number(info.port) || 9;
        if (info.broadcast) {
          const autoB = !info.broadcastSource || info.broadcastSource === 'auto';
          parts.push(`${autoB ? '自动广播' : '广播地址'}：${info.broadcast}:${port}`);
        } else {
          parts.push(`端口 ${port}（未识别网段广播，将发往 255.255.255.255）`);
        }
        let text = parts.join(' · ');
        if (info.enabled === false) {
          text = '主机管理台已关闭远程开机功能。' + text;
          els.wolHint.classList.add('warn');
        } else if (!online) {
          text = '当前显示的是本机缓存配置（主机离线）。' + text;
          els.wolHint.classList.add('warn');
        } else if (!info.mac) {
          text += '。保存配置后即可唤醒';
          els.wolHint.classList.add('warn');
        } else {
          els.wolHint.classList.add('ok');
        }
        els.wolHint.textContent = text;
      }
    }
    const off = !!(info && info.enabled === false);
    if (els.wolWake) els.wolWake.disabled = off;
    if (els.wolSave) els.wolSave.disabled = false;
  }

  function applyWolInfo(info) {
    state.wolInfo = info || null;
    if (!info || !els.wolMac) { renderWolPanel(); return; }
    // 不覆盖用户正在编辑的输入框
    if (document.activeElement !== els.wolMac) els.wolMac.value = info.mac || '';
    if (document.activeElement !== els.wolBroadcast) els.wolBroadcast.value = info.broadcast || '';
    if (document.activeElement !== els.wolPort) els.wolPort.value = String(Number(info.port) || 9);
    renderWolPanel();
  }

  async function refreshWolInfo() {
    state.wolFetchedAt = Date.now();
    try {
      const res = await api('/api/wol');
      if (res && res.wol) {
        saveWolCache(res.wol);
        applyWolInfo(res.wol);
        return true;
      }
    } catch (err) {
      if (!state.wolInfo) {
        const cached = readCachedWol();
        if (cached) applyWolInfo(cached);
      }
    }
    renderWolPanel();
    return false;
  }

  function normalizeWolMacInput(raw) {
    const rawStr = String(raw == null ? '' : raw).trim();
    if (!rawStr) return '';
    const s = rawStr.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
    if (s.length !== 12 || /^0{12}$/.test(s) || s === 'ffffffffffff') return null;
    return s.match(/../g).join(':');
  }
  function isValidIpv4Input(raw) {
    const s = String(raw == null ? '' : raw).trim();
    if (!s) return true;
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
    if (!m) return false;
    return m.slice(1).every((x) => Number(x) >= 0 && Number(x) <= 255);
  }

  async function saveWolConfigFromPanel(showDone) {
    if (!els.wolMac) return;
    const mac = normalizeWolMacInput(els.wolMac.value);
    if (mac === null) { showHomeToast('MAC 地址格式不正确，应为 AA:BB:CC:DD:EE:FF'); return; }
    const broadcast = els.wolBroadcast.value.trim();
    if (!isValidIpv4Input(broadcast)) { showHomeToast('广播地址格式不正确，例如 192.168.1.255'); return; }
    const port = parseInt(els.wolPort.value, 10);
    if (!Number.isFinite(port) || port < 1 || port > 65535) { showHomeToast('UDP 端口必须在 1~65535 之间'); return; }
    const payload = { mac, broadcast, port };
    const cur = state.wolInfo || readCachedWol() || {};
    const localInfo = Object.assign({}, cur, payload, {
      enabled: cur.enabled !== false,
      macSource: 'config',
      broadcastSource: broadcast ? 'config' : 'auto',
    });
    if (els.wolSave) { els.wolSave.disabled = true; els.wolSave.textContent = '正在保存…'; }
    try {
      const res = await api('/api/wol/config', { method: 'POST', body: JSON.stringify(payload) });
      const info = (res && res.wol) || localInfo;
      saveWolCache(info);
      applyWolInfo(info);
      if (showDone) showHomeToast('远程开机配置已保存');
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (msg.includes('无法连接')) {
        // 主机暂时不可达：先保存到本机缓存与 Android 原生壳
        saveWolCache(localInfo);
        applyWolInfo(localInfo);
        showHomeToast('主机当前不可达，配置已保存到本机缓存；主机恢复后可再点保存同步到主机', 3600);
      } else {
        showHomeToast(`保存失败：${msg}`, 3200);
      }
    } finally {
      if (els.wolSave) { els.wolSave.disabled = false; els.wolSave.textContent = '保存配置'; }
      renderWolPanel();
    }
  }

  // PC 客户端（Electron）原生桥：远程开机
  function pcClientBridge() {
    const b = window.cloudplay;
    return (b && typeof b.wakeHost === 'function') ? b : null;
  }

  // 调用 Android 原生桥发送 Magic Packet（返回解析后的对象；无原生桥时返回 null）
  function nativeWakeOnLan(mac, broadcast, port) {
    const b = nativeBridge();
    if (!b || typeof b.wakeOnLan !== 'function') return null;
    try {
      const raw = b.wakeOnLan(String(mac || ''), String(broadcast || ''), String(port || 9));
      if (typeof raw !== 'string' || !raw) return null;
      const obj = JSON.parse(raw);
      return (obj && typeof obj === 'object') ? obj : null;
    } catch (_) { return null; }
  }

  async function wakeHostFromPanel() {
    if (state.wolBusy) return;
    const info = state.wolInfo || readCachedWol() || {};
    let mac = normalizeWolMacInput(els.wolMac ? els.wolMac.value : (info.mac || ''));
    if (mac === null) { showHomeToast('MAC 地址格式不正确，应为 AA:BB:CC:DD:EE:FF'); return; }
    if (!mac) mac = info.mac || '';
    if (!mac) { showHomeToast('未配置目标网卡 MAC 地址，请先填写或保存配置'); return; }
    const broadcast = els.wolBroadcast ? els.wolBroadcast.value.trim() : (info.broadcast || '');
    if (!isValidIpv4Input(broadcast)) { showHomeToast('广播地址格式不正确，例如 192.168.1.255'); return; }
    const port = els.wolPort ? (parseInt(els.wolPort.value, 10) || 9) : (Number(info.port) || 9);
    if (info.enabled === false && state.hostOnline !== false) { showHomeToast('主机管理台已关闭远程开机'); return; }
    state.wolBusy = true;
    if (els.wolWake) { els.wolWake.disabled = true; els.wolWake.textContent = '正在发送…'; }
    try {
      // 优先用 Android 原生桥（同局域网直接广播；不同局域网则找同一局域网的 Tailscale 设备转发）
      const native = nativeWakeOnLan(mac, broadcast, port);
      if (native && native.ok) {
        const targets = Array.isArray(native.targets) && native.targets.length ? native.targets.join('、') : '局域网广播';
        if (native.mode === 'relay') showHomeToast(`已通过设备「${native.relay || '局域网中继'}」转发唤醒数据包`, 3800);
        else showHomeToast(`已从手机发送唤醒数据包（${targets}，共 ${native.packets || 1} 个）`, 3600);
        return;
      }
      if (native && native.code === 'no-lan-peer') {
        showHomeToast('无设备和电脑在同一局域网', 4200);
        return;
      }
      if (native && native.error && state.hostOnline === false) {
        showHomeToast('开启主机失败：' + native.error, 4000);
        return;
      }
      // PC 客户端壳（Electron）：同局域网由本机发广播；不同局域网则经同一局域网的其他 Tailscale 设备转发
      const pc = pcClientBridge();
      if (pc) {
        try {
          const r = await pc.wakeHost();
          if (r && r.ok) {
            const targets = Array.isArray(r.targets) && r.targets.length ? r.targets.join('、') : '局域网广播';
            if (r.mode === 'relay') showHomeToast(`已通过设备「${r.relay || '局域网中继'}」转发唤醒数据包`, 3800);
            else showHomeToast(`已从电脑发送唤醒数据包（${targets}，共 ${r.packets || 1} 个）`, 3600);
            return;
          }
          if (state.hostOnline === false) {
            showHomeToast((r && r.error) || '开启主机失败', 4200);
            return;
          }
        } catch (_) { /* ignore */ }
      }
      if (state.hostOnline === false) {
        showHomeToast('主机当前离线，且当前环境无法从手机直接发送唤醒包；请使用 FIREFLY App 打开本页后重试', 4200);
        return;
      }
      try {
        const res = await api('/api/wol', { method: 'POST', body: JSON.stringify({ mac, broadcast, port }) });
        if (res && res.ok) {
          const targets = Array.isArray(res.targets) && res.targets.length ? res.targets.join('、') : '局域网广播';
          showHomeToast(`已由主机发送唤醒数据包（${targets}，共 ${res.packets || 1} 个）`, 3600);
        }
      } catch (err) {
        const msg = String((err && err.message) || err);
        if (msg.includes('无法连接')) {
          showHomeToast('主机当前可能已关机，浏览器无法直接发送唤醒包；请使用 FIREFLY App 唤醒', 4200);
        } else {
          showHomeToast(`唤醒失败：${msg}`, 3600);
        }
      }
    } finally {
      state.wolBusy = false;
      if (els.wolWake) els.wolWake.textContent = '唤醒主机';
      renderWolPanel();
    }
  }

  if (els.wolSave) els.wolSave.addEventListener('click', () => saveWolConfigFromPanel(true));
  if (els.wolWake) els.wolWake.addEventListener('click', wakeHostFromPanel);
  [els.wolMac, els.wolBroadcast, els.wolPort].forEach((inp) => {
    if (!inp) return;
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); saveWolConfigFromPanel(true); } });
  });

  // ============================================================ 命令指示符（独立终端页面）
  const TERM_HISTORY_KEY = 'cp_term_history';
  const TERM_MAX_OUTPUT = 120000;
  const TERM_SHELL_LABEL = { powershell: 'PowerShell', cmd: 'CMD' };

  function termShellAllowed(shell) {
    const t = state.terminalInfo || {};
    if (t.enabled === false) return false;
    return shell === 'cmd' ? t.cmd !== false : t.powershell !== false;
  }

  function updateTerminalHomeUI() {
    if (!els.btnTermCmd && !els.termHomeHint) return;
    const t = state.terminalInfo || { enabled: true, cmd: true, powershell: true };
    const offline = state.hostOnline === false;
    const cmdOk = !offline && t.enabled !== false && t.cmd !== false;
    const psOk = !offline && t.enabled !== false && t.powershell !== false;
    if (els.btnTermCmd) els.btnTermCmd.disabled = !cmdOk;
    if (els.btnTermPowerShell) els.btnTermPowerShell.disabled = !psOk;
    if (els.termHomeHint) {
      els.termHomeHint.className = 'set-inline-note';
      els.termHomeHint.hidden = false;
      if (offline) {
        els.termHomeHint.textContent = '主机当前离线，无法打开命令指示符。';
        els.termHomeHint.classList.add('bad');
      } else if (t.enabled === false) {
        els.termHomeHint.textContent = '主机管理台已关闭命令指示符功能。';
        els.termHomeHint.classList.add('bad');
      } else if (!cmdOk && !psOk) {
        els.termHomeHint.textContent = '主机已禁用 CMD 与 PowerShell。';
        els.termHomeHint.classList.add('warn');
      } else if (!psOk) {
        els.termHomeHint.textContent = '主机已禁用 PowerShell，当前仅可使用 CMD。';
        els.termHomeHint.classList.add('warn');
      } else if (!cmdOk) {
        els.termHomeHint.textContent = '主机已禁用 CMD，当前仅可使用 PowerShell。';
        els.termHomeHint.classList.add('warn');
      } else {
        els.termHomeHint.textContent = '';
        els.termHomeHint.hidden = true;
      }
    }
  }

  // ---------- 历史命令（按 shell 分开保存到 localStorage）
  function termLoadHistoryFor(shell) {
    const t = state.term;
    try {
      const raw = JSON.parse(localStorage.getItem(TERM_HISTORY_KEY) || '{}');
      if (raw && typeof raw === 'object') {
        for (const k of ['cmd', 'powershell']) {
          t.historyByShell[k] = Array.isArray(raw[k])
            ? raw[k].filter((x) => typeof x === 'string').slice(0, 100)
            : [];
        }
      }
    } catch (_) { /* ignore */ }
    t.history = t.historyByShell[shell] || [];
    t.historyByShell[shell] = t.history;
  }
  function termSaveHistory() {
    const t = state.term;
    t.historyByShell[t.shell] = t.history.slice(0, 100);
    try {
      localStorage.setItem(TERM_HISTORY_KEY, JSON.stringify({
        cmd: t.historyByShell.cmd || [],
        powershell: t.historyByShell.powershell || [],
      }));
    } catch (_) { /* ignore */ }
  }

  // ---------- 输出渲染
  function termResolveLine(line) {
    let s = String(line);
    // 行尾的 \r 来自 \r\n 换行（或尚未写完的回车覆盖），先去掉；行内的 \r 表示回到行首覆盖旧内容
    while (s.endsWith('\r')) s = s.slice(0, -1);
    const i = s.lastIndexOf('\r');
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function termStripAnsi(s) {
    return String(s)
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
      .replace(/\x1b[()][A-Za-z0-9]/g, '')
      .replace(/\x1b[@-_]/g, '')
      .replace(/\x00/g, '');
  }
  function termRenderOutput(scroll) {
    if (!els.termOutput) return;
    const t = state.term;
    const partial = t.lineBuf ? termResolveLine(t.lineBuf) : '';
    const text = t.out + partial;
    if (els.termOutput.textContent !== text) els.termOutput.textContent = text;
    if (scroll !== false) {
      const sc = els.termScreen;
      if (sc) sc.scrollTop = sc.scrollHeight;
    }
  }
  let termOutRaf = 0;
  function termScheduleRender() {
    if (termOutRaf) return;
    termOutRaf = requestAnimationFrame(() => {
      termOutRaf = 0;
      if (state.term.open) termRenderOutput(true);
    });
  }
  function termPushOut(text) {
    if (!text) return;
    const t = state.term;
    const clean = termStripAnsi(text);
    t.lineBuf += clean;
    let idx;
    while ((idx = t.lineBuf.indexOf('\n')) >= 0) {
      const line = t.lineBuf.slice(0, idx);
      t.lineBuf = t.lineBuf.slice(idx + 1);
      t.out += termResolveLine(line) + '\n';
    }
    // 极长且没有换行的输出（例如大文件单行内容）：截断保留末尾，避免内存无限增长
    if (t.lineBuf.length > 8192) {
      t.out += termResolveLine(t.lineBuf).slice(-4096) + '\n';
      t.lineBuf = '';
    }
    if (t.out.length > TERM_MAX_OUTPUT) t.out = t.out.slice(t.out.length - TERM_MAX_OUTPUT);
    termScheduleRender();
  }
  function termEnsureNewline() {
    const t = state.term;
    if (t.lineBuf) {
      t.out += termResolveLine(t.lineBuf);
      t.lineBuf = '';
    }
    if (t.out && !t.out.endsWith('\n')) t.out += '\n';
    if (t.out.length > TERM_MAX_OUTPUT) t.out = t.out.slice(t.out.length - TERM_MAX_OUTPUT);
  }
  function termScrollBottom() {
    const sc = els.termScreen;
    if (sc) sc.scrollTop = sc.scrollHeight;
  }

  // ---------- 提示符 / 输入行
  function termPromptFor(shell, cwd) {
    const dir = String(cwd || '').trim() || 'C:\\';
    return shell === 'cmd' ? `${dir}>` : `PS ${dir}>`;
  }
  function termRenderInput() {
    const t = state.term;
    const kbd = els.termKbd;
    const v = kbd ? kbd.value : t.input;
    let pos = v.length;
    if (kbd && typeof kbd.selectionStart === 'number') pos = Math.max(0, Math.min(v.length, kbd.selectionStart));
    if (els.termPrompt) els.termPrompt.textContent = t.prompt || '';
    if (els.termInputBefore) els.termInputBefore.textContent = v.slice(0, pos);
    if (els.termInputAfter) els.termInputAfter.textContent = v.slice(pos);
    if (els.termInputLine) els.termInputLine.classList.toggle('no-caret', !t.connected);
  }
  function termArmCaret() {
    if (!els.termCaret) return;
    els.termCaret.style.animation = 'none';
    void els.termCaret.offsetWidth;
    els.termCaret.style.animation = '';
  }
  function termSetInput(value) {
    const t = state.term;
    const kbd = els.termKbd;
    const v = String(value == null ? '' : value);
    t.input = v;
    t.histIdx = -1;
    if (kbd) {
      kbd.value = v;
      try { kbd.setSelectionRange(v.length, v.length); } catch (_) { /* ignore */ }
    }
    termRenderInput();
    termArmCaret();
  }
  function termHistoryStep(dir) {
    const t = state.term;
    const kbd = els.termKbd;
    if (!t.history.length) { focusTermInput(false); return; }
    if (dir < 0) {
      if (t.histIdx === -1) {
        t.draft = kbd ? kbd.value : t.input;
        t.histIdx = 0;
      } else if (t.histIdx < t.history.length - 1) {
        t.histIdx += 1;
      }
    } else {
      if (t.histIdx === -1) { focusTermInput(false); return; }
      if (t.histIdx > 0) {
        t.histIdx -= 1;
      } else {
        t.histIdx = -1;
        const d = t.draft || '';
        t.draft = '';
        const cur = t.histIdx;
        termSetInput(d);
        t.histIdx = cur;
        focusTermInput(false);
        return;
      }
    }
    const idx = t.histIdx;
    termSetInput(t.history[idx] || '');
    t.histIdx = idx;
    focusTermInput(false);
  }
  function termMoveCaret(delta) {
    const kbd = els.termKbd;
    if (!kbd) return;
    const v = kbd.value;
    const cur = typeof kbd.selectionStart === 'number' ? kbd.selectionStart : v.length;
    const next = Math.max(0, Math.min(v.length, cur + delta));
    try { kbd.setSelectionRange(next, next); } catch (_) { /* ignore */ }
    state.term.input = v;
    termRenderInput();
    termArmCaret();
  }
  function focusTermInput(showKeyboard) {
    const kbd = els.termKbd;
    if (!kbd) return;
    try { kbd.focus({ preventScroll: true }); } catch (_) { try { kbd.focus(); } catch (__) { /* ignore */ } }
    if (showKeyboard) nativeShowKeyboard();
    termArmCaret();
  }
  function updateTermToolbarCtrl() {
    const btn = els.termToolbar ? els.termToolbar.querySelector('[data-termkey="ctrl"]') : null;
    if (btn) btn.classList.toggle('ctrl-armed', !!state.term.ctrlArmed);
  }

  // ---------- 状态条 / 连接
  function setTermStatus(text, kind, showReconnect) {
    if (!els.termStatus) return;
    if (!text) {
      els.termStatus.hidden = true;
      els.termStatus.className = 'term-status';
      if (els.termReconnect) els.termReconnect.hidden = true;
      return;
    }
    els.termStatus.hidden = false;
    els.termStatus.className = 'term-status' + (kind === 'info' ? ' info' : '');
    if (els.termStatusText) els.termStatusText.textContent = text;
    if (els.termReconnect) els.termReconnect.hidden = !showReconnect;
  }
  function termWsUrl(shell) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const q = new URLSearchParams();
    q.set('shell', shell);
    if (state.key) q.set('key', state.key);
    return `${proto}//${location.host}/ws/terminal?${q.toString()}`;
  }
  function termDisposeSocket() {
    const t = state.term;
    const ws = t.ws;
    t.ws = null;
    if (!ws) return;
    try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; } catch (_) { /* ignore */ }
    try { if (ws.readyState === 0 || ws.readyState === 1) ws.close(1000, 'client close'); } catch (_) { /* ignore */ }
  }
  function termConnect(shell, reset) {
    const t = state.term;
    clearTimeout(t.reconnectTimer); t.reconnectTimer = null;
    termDisposeSocket();
    termLoadHistoryFor(shell);
    t.shell = shell;
    t.connected = false; t.busy = false; t.closing = false;
    t.lastError = ''; t.lastErrorCode = '';
    if (reset) {
      t.out = ''; t.lineBuf = ''; t.cwd = ''; t.home = ''; t.input = '';
      t.histIdx = -1; t.draft = ''; t.ctrlArmed = false; t.sheetOpen = false;
    }
    t.prompt = termPromptFor(shell, t.cwd);
    if (els.termKbd) els.termKbd.value = t.input || '';
    if (els.termSheet) els.termSheet.hidden = true;
    els.termView.hidden = false;
    els.termView.classList.remove('term-busy', 'term-offline');
    document.body.style.overflow = 'hidden';
    if (els.termTitle) els.termTitle.textContent = `命令指示符 · ${TERM_SHELL_LABEL[shell] || shell}`;
    if (els.termShellSwitch) {
      els.termShellSwitch.textContent = TERM_SHELL_LABEL[shell] || shell;
      els.termShellSwitch.disabled = !(termShellAllowed('cmd') && termShellAllowed('powershell'));
    }
    updateTermToolbarCtrl();
    setTermStatus('正在连接主机终端…', 'info', false);
    renderTermSheet();
    termRenderOutput(true);
    termRenderInput();
    if (!t.open) {
      t.open = true;
      try { history.pushState({ cpTerm: shell }, ''); } catch (_) { /* ignore */ }
    }
    requestTermViewport();
    let ws;
    try {
      ws = new WebSocket(termWsUrl(shell));
    } catch (err) {
      setTermStatus(`无法连接终端：${err.message || err}`, 'error', true);
      els.termView.classList.add('term-offline');
      termRenderInput();
      return;
    }
    t.ws = ws;
    ws.onopen = () => { if (t.ws !== ws) return; };
    ws.onmessage = (ev) => { if (t.ws !== ws) return; termHandleMessage(ev.data); };
    ws.onerror = () => { if (t.ws !== ws) return; /* 随后的 onclose 统一处理 */ };
    ws.onclose = (ev) => {
      if (t.ws !== ws) return;
      t.ws = null;
      t.connected = false;
      t.busy = false;
      els.termView.classList.remove('term-busy');
      els.termView.classList.add('term-offline');
      termRenderInput();
      if (t.closing || !t.open) return;
      if (t.lastError) {
        setTermStatus(t.lastError, 'error', t.lastErrorCode === 'busy');
        return;
      }
      const reason = ev && ev.code === 1000 ? '终端会话已结束' : '与主机的终端连接已断开';
      setTermStatus(reason, 'error', true);
      termEnsureNewline();
      termPushOut(`\n[${reason}]\n`);
      termRenderOutput(true);
    };
    focusTermInput(true);
  }

  function termHandleMessage(raw) {
    const t = state.term;
    let msg;
    try { msg = JSON.parse(String(raw)); } catch (_) { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'ready') {
      t.connected = true;
      t.lastError = ''; t.lastErrorCode = '';
      t.home = msg.home || '';
      t.cwd = msg.cwd || t.home || '';
      t.prompt = termPromptFor(t.shell, t.cwd);
      t.busy = false;
      els.termView.classList.remove('term-offline', 'term-busy');
      setTermStatus('', 'info', false);
      termRenderInput();
      termRenderOutput(true);
      focusTermInput(false);
    } else if (msg.t === 'out') {
      if (msg.s) termPushOut(String(msg.s));
    } else if (msg.t === 'prompt') {
      t.busy = false;
      els.termView.classList.remove('term-busy');
      if (msg.cwd) t.cwd = msg.cwd;
      t.prompt = termPromptFor(t.shell, t.cwd);
      termRenderInput();
      termScheduleRender();
    } else if (msg.t === 'error') {
      const text = String(msg.message || '终端出错');
      if (msg.soft) {
        termEnsureNewline();
        termPushOut(`[提示] ${text}\n`);
        termRenderOutput(true);
      } else {
        t.lastError = text;
        t.lastErrorCode = String(msg.code || '');
        setTermStatus(text, 'error', t.lastErrorCode === 'busy' || t.lastErrorCode === 'init');
        termEnsureNewline();
        termPushOut(`[错误] ${text}\n`);
        termRenderOutput(true);
      }
    } else if (msg.t === 'exit') {
      t.connected = false;
      t.busy = false;
      els.termView.classList.remove('term-busy');
      els.termView.classList.add('term-offline');
      termRenderInput();
    }
  }

  function openTerminal(shell) {
    const want = shell === 'cmd' ? 'cmd' : 'powershell';
    if (!termShellAllowed(want)) {
      const t = state.terminalInfo || {};
      if (state.hostOnline === false) showHomeToast('主机当前离线，无法打开命令指示符');
      else if (t.enabled === false) showHomeToast('主机已关闭命令指示符');
      else showHomeToast(want === 'cmd' ? '主机已禁用 CMD' : '主机已禁用 PowerShell');
      return;
    }
    termConnect(want, true);
  }

  function closeTerminal(fromPop) {
    const t = state.term;
    if (!t.open) return;
    t.open = false;
    t.closing = true;
    clearTimeout(t.reconnectTimer); t.reconnectTimer = null;
    termDisposeSocket();
    t.sheetOpen = false;
    if (els.termSheet) els.termSheet.hidden = true;
    if (els.termKbd) { try { els.termKbd.blur(); } catch (_) { /* ignore */ } }
    nativeHideKeyboard();
    els.termView.hidden = true;
    els.termView.style.height = '';
    els.termView.style.transform = '';
    els.termKbd && (els.termKbd.value = '');
    if (state.view === 'home') document.body.style.overflow = '';
    setTermStatus('', 'info', false);
    if (!fromPop && history.state && history.state.cpTerm) {
      try { history.back(); } catch (_) { /* ignore */ }
    }
  }

  function termSwitchShell() {
    const t = state.term;
    const other = t.shell === 'cmd' ? 'powershell' : 'cmd';
    if (!termShellAllowed(other)) {
      showHomeToast(other === 'cmd' ? '主机已禁用 CMD' : '主机已禁用 PowerShell');
      return;
    }
    termConnect(other, true);
  }

  // ---------- 发送命令 / Ctrl+C / Ctrl 组合键
  function termSubmit() {
    const t = state.term;
    const kbd = els.termKbd;
    const raw = kbd ? kbd.value : t.input;
    const line = String(raw == null ? '' : raw).replace(/[\r\n]+/g, ' ').trim();
    if (!t.connected || !t.ws) return;
    if (!line) return;
    if (t.busy) {
      termEnsureNewline();
      termPushOut('[提示] 上一条命令仍在运行，可先点 Ctrl+C 中断\n');
      termRenderOutput(true);
      return;
    }
    // 记录历史（与上一条相同则不重复记录）
    if (t.history[0] !== line) {
      t.history.unshift(line);
      if (t.history.length > 100) t.history.length = 100;
      termSaveHistory();
    }
    t.histIdx = -1; t.draft = '';
    // 回显命令到输出区
    termEnsureNewline();
    termPushOut(`${t.prompt}${line}\n`);
    try {
      t.ws.send(JSON.stringify({ t: 'cmd', s: line }));
    } catch (err) {
      setTermStatus('发送失败：终端连接已断开', 'error', true);
      return;
    }
    t.busy = true;
    els.termView.classList.add('term-busy');
    if (kbd) kbd.value = '';
    t.input = '';
    if (els.termKbd) {
      try { els.termKbd.setSelectionRange(0, 0); } catch (_) { /* ignore */ }
    }
    termRenderInput();
    termRenderOutput(true);
    termArmCaret();
  }

  function termCtrlC() {
    const t = state.term;
    if (!t.ws || !t.connected) return;
    if (!t.busy) {
      if (els.termKbd) els.termKbd.value = '';
      t.input = '';
      t.histIdx = -1;
      termRenderInput();
      return;
    }
    try { t.ws.send(JSON.stringify({ t: 'key', k: 'ctrl+c' })); } catch (_) { /* ignore */ }
    // 服务端会输出 ^C 并重启 shell，随后发送 prompt 解除 busy 状态
  }

  function termHandleCtrlKey(ch) {
    const t = state.term;
    const c = String(ch || '').toLowerCase();
    t.ctrlArmed = false;
    updateTermToolbarCtrl();
    if (c === 'c') { termCtrlC(); return; }
    if (c === 'l') {
      t.out = ''; t.lineBuf = '';
      termRenderOutput(true);
      return;
    }
    if (c === 'u') {
      if (els.termKbd) els.termKbd.value = '';
      t.input = ''; t.histIdx = -1;
      termRenderInput();
    }
  }

  // ---------- 历史面板 / 工具栏
  function renderTermSheet() {
    const t = state.term;
    if (!els.termSheet || !els.termHistoryList) return;
    els.termSheet.hidden = !t.sheetOpen;
    if (!t.sheetOpen) return;
    const list = els.termHistoryList;
    list.innerHTML = '';
    const hist = t.history || [];
    if (!hist.length) {
      const d = document.createElement('div');
      d.className = 'term-sheet-empty';
      d.textContent = '还没有历史命令';
      list.appendChild(d);
      return;
    }
    for (const cmd of hist) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'term-sheet-item';
      b.textContent = cmd;
      b.title = cmd;
      b.addEventListener('click', () => {
        const idx = t.history.indexOf(cmd);
        termSetInput(cmd);
        t.histIdx = idx;
        termToggleSheet(false);
        focusTermInput(true);
      });
      list.appendChild(b);
    }
  }
  function termToggleSheet(on) {
    const t = state.term;
    t.sheetOpen = typeof on === 'boolean' ? on : !t.sheetOpen;
    renderTermSheet();
  }
  function termScrollBottomDeferred() {
    setTimeout(() => { if (state.term.open) termScrollBottom(); }, 60);
  }
  function requestTermViewport() {
    if (!els.termView) return;
    const vv = window.visualViewport;
    if (vv && state.term.open) {
      els.termView.style.height = Math.round(vv.height) + 'px';
      els.termView.style.transform = `translateY(${Math.round(vv.offsetTop || 0)}px)`;
    }
    termScrollBottom();
    termScrollBottomDeferred();
  }
  function initTerminalViewport() {
    const vv = window.visualViewport;
    if (!vv) return;
    const onVV = () => {
      if (!state.term.open) return;
      requestTermViewport();
    };
    vv.addEventListener('resize', onVV);
    vv.addEventListener('scroll', onVV);
  }

  if (els.btnTermPowerShell) els.btnTermPowerShell.addEventListener('click', () => openTerminal('powershell'));
  if (els.btnTermCmd) els.btnTermCmd.addEventListener('click', () => openTerminal('cmd'));
  if (els.termBack) els.termBack.addEventListener('click', () => closeTerminal(false));
  if (els.termShellSwitch) els.termShellSwitch.addEventListener('click', termSwitchShell);
  if (els.termReconnect) els.termReconnect.addEventListener('click', () => {
    if (state.term.open) termConnect(state.term.shell, true);
  });
  if (els.termHideBar) els.termHideBar.addEventListener('click', () => {
    const t = state.term;
    t.toolbarHidden = !t.toolbarHidden;
    els.termView.classList.toggle('toolbar-hidden', t.toolbarHidden);
    els.termHideBar.title = t.toolbarHidden ? '显示工具栏' : '收起工具栏';
    if (t.toolbarHidden && t.sheetOpen) termToggleSheet(false);
    requestTermViewport();
  });
  if (els.termCollapseBtn) els.termCollapseBtn.addEventListener('click', () => {
    const t = state.term;
    t.toolbarHidden = true;
    t.sheetOpen = false;
    els.termView.classList.add('toolbar-hidden');
    if (els.termHideBar) els.termHideBar.title = '显示工具栏';
    renderTermSheet();
    requestTermViewport();
  });
  if (els.termHistoryBtn) els.termHistoryBtn.addEventListener('click', () => {
    termToggleSheet();
    focusTermInput(false);
  });
  if (els.termKeyboardBtn) els.termKeyboardBtn.addEventListener('click', () => {
    if (state.term.sheetOpen) termToggleSheet(false);
    // 已聚焦时再点一次：部分 Android 机型会把隐藏键盘再次拉起
    const kbd = els.termKbd;
    if (kbd) { try { kbd.blur(); } catch (_) { /* ignore */ } }
    setTimeout(() => { focusTermInput(true); termScrollBottomDeferred(); }, 30);
  });
  if (els.termSheetClose) els.termSheetClose.addEventListener('click', () => {
    termToggleSheet(false);
    focusTermInput(false);
  });
  if (els.termHistoryClear) els.termHistoryClear.addEventListener('click', () => {
    const t = state.term;
    t.history = [];
    t.historyByShell[t.shell] = [];
    t.histIdx = -1; t.draft = '';
    termSaveHistory();
    renderTermSheet();
  });

  if (els.termToolbar) {
    // 防止点按工具栏按钮时让隐藏输入框失焦（软键盘收起/页面跳动）
    els.termToolbar.addEventListener('mousedown', (e) => e.preventDefault());
    els.termToolbar.addEventListener('click', (e) => {
      const keyBtn = e.target.closest('[data-termkey]');
      if (!keyBtn) return;
      const t = state.term;
      if (t.sheetOpen) termToggleSheet(false);
      const k = keyBtn.dataset.termkey;
      if (k === 'up') termHistoryStep(-1);
      else if (k === 'down') termHistoryStep(1);
      else if (k === 'left') termMoveCaret(-1);
      else if (k === 'right') termMoveCaret(1);
      else if (k === 'ctrlc') {
        t.ctrlArmed = false;
        updateTermToolbarCtrl();
        termCtrlC();
      } else if (k === 'ctrl') {
        t.ctrlArmed = !t.ctrlArmed;
        updateTermToolbarCtrl();
      }
      if (k === 'up' || k === 'down') { /* 历史步骤内部已聚焦 */ }
      focusTermInput(false);
    });
  }
  if (els.termScreen) {
    els.termScreen.addEventListener('click', () => {
      // 选中文本准备复制时不抢焦点/不收起面板
      try {
        const sel = window.getSelection && window.getSelection();
        if (sel && String(sel).length > 0) return;
      } catch (_) { /* ignore */ }
      if (state.term.sheetOpen) termToggleSheet(false);
      focusTermInput(true);
    });
  }
  if (els.termKbd) {
    els.termKbd.addEventListener('input', () => {
      const t = state.term;
      const kbd = els.termKbd;
      if (t.ctrlArmed && kbd.value.length > (t.input || '').length) {
        const ch = kbd.value.slice(-1);
        kbd.value = t.input || '';
        termHandleCtrlKey(ch);
        termRenderInput();
        return;
      }
      t.input = kbd.value;
      if (t.histIdx !== -1) t.histIdx = -1;
      termRenderInput();
      termArmCaret();
    });
    els.termKbd.addEventListener('keydown', (e) => {
      const t = state.term;
      if (e.isComposing || e.keyCode === 229) return; // 输入法组字中
      if (t.ctrlArmed && e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        termHandleCtrlKey(e.key);
        termRenderInput();
        return;
      }
      if (e.ctrlKey && !e.altKey && !e.metaKey && e.key && e.key.length === 1) {
        const ch = e.key.toLowerCase();
        if (ch === 'c') { e.preventDefault(); termCtrlC(); return; }
        if (ch === 'l') { e.preventDefault(); termHandleCtrlKey('l'); return; }
        if (ch === 'u') { e.preventDefault(); termHandleCtrlKey('u'); return; }
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (t.ctrlArmed) { t.ctrlArmed = false; updateTermToolbarCtrl(); return; }
        termSubmit();
        return;
      }
      if (e.key === 'ArrowUp') { e.preventDefault(); termHistoryStep(-1); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); termHistoryStep(1); return; }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (t.sheetOpen) termToggleSheet(false);
        else closeTerminal(false);
        return;
      }
      if (e.key === 'Tab') { e.preventDefault(); return; }
      if (e.key === 'Backspace' || e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
        // 让浏览器先处理默认编辑行为，再同步输入行（含块光标位置）
        setTimeout(() => {
          if (!state.term.open) return;
          t.input = els.termKbd.value;
          if (t.histIdx !== -1) t.histIdx = -1;
          termRenderInput();
          termArmCaret();
        }, 0);
      }
    });
    ['keyup', 'click', 'select'].forEach((ev) => {
      els.termKbd.addEventListener(ev, () => {
        if (!state.term.open) return;
        const t = state.term;
        t.input = els.termKbd.value;
        termRenderInput();
      });
    });
    els.termKbd.addEventListener('compositionend', () => {
      if (!state.term.open) return;
      const t = state.term;
      t.input = els.termKbd.value;
      termRenderInput();
    });
  }
  window.addEventListener('popstate', () => {
    if (state.term.open) closeTerminal(true);
  });

  // ============================================================ 启动
  initVirtualKeyboard();
  applyKeyModeUI();
  updateConnModeUI();
  updateSoundButton();
  initZoomControls();
  initTerminalViewport();
  initStreamDraft(DEFAULT_STREAM);
  renderStreamModal();
  renderWolPanel();
  updateTerminalHomeUI();
  window.addEventListener('pagehide', () => {
    try {
      if (state.ws && state.ws.readyState === 1) state.ws.close();
    } catch (err) { /* ignore */ }
    try { termDisposeSocket(); } catch (err) { /* ignore */ }
  });

  // 首页每 4 秒只同步「主机是否在线 / 当前运行的游戏（运行中角标、恢复条）」，游戏卡片图片与标题不重建
  setInterval(() => {
    if (state.view === 'home' && !document.hidden && !state.keyModalOpen && !state.busy) refreshHome(false);
  }, 4000);

  refreshHome(true);
})();
