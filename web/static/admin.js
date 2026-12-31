/* 远程游戏 · 服务端控制台（网页）逻辑 —— 纯原生 JS */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    pillServer: $('pillServer'), pillEncoder: $('pillEncoder'), pillPlayer: $('pillPlayer'),
    qrImg: $('qrImg'), playerUrl: $('playerUrl'), btnCopyUrl: $('btnCopyUrl'),
    addrTs: $('addrTs'), addrLan: $('addrLan'), addrPort: $('addrPort'),
    versionTag: $('versionTag'), stUptime: $('stUptime'), stGame: $('stGame'), stPlayer: $('stPlayer'),
    stMode: $('stMode'), stCapture: $('stCapture'),
    stFps: $('stFps'), runtimeRow: $('runtimeRow'), btnStopGame: $('btnStopGame'), encError: $('encError'),
    btnScan: $('btnScan'), btnAddGame: $('btnAddGame'), btnSaveGames: $('btnSaveGames'), btnSaveGames2: $('btnSaveGames2'),
    gamesList: $('gamesList'), gamesEmpty: $('gamesEmpty'), dirtyBar: $('dirtyBar'),
    cfgRes: $('cfgRes'), cfgFps: $('cfgFps'), cfgBr: $('cfgBr'), cfgBrLabel: $('cfgBrLabel'),
    cfgCursor: $('cfgCursor'), btnSaveStream: $('btnSaveStream'), streamTip: $('streamTip'),
    cfgKey: $('cfgKey'), btnSaveKey: $('btnSaveKey'), keyTip: $('keyTip'),
    cfgDesktopEnabled: $('cfgDesktopEnabled'), cfgDesktopToken: $('cfgDesktopToken'),
    cfgDesktopPassword: $('cfgDesktopPassword'), btnSaveDesktopAuth: $('btnSaveDesktopAuth'),
    desktopAuthTip: $('desktopAuthTip'),
    termStatTag: $('termStatTag'),
    cfgTermEnabled: $('cfgTermEnabled'), cfgTermCmd: $('cfgTermCmd'), cfgTermPs: $('cfgTermPs'),
    cfgTermCwd: $('cfgTermCwd'), cfgTermMax: $('cfgTermMax'), cfgTermIdle: $('cfgTermIdle'),
    btnSaveTerm: $('btnSaveTerm'), termTip: $('termTip'),
    cfgWolEnabled: $('cfgWolEnabled'), cfgWolMac: $('cfgWolMac'), cfgWolBroadcast: $('cfgWolBroadcast'),
    cfgWolPort: $('cfgWolPort'), wolCandidates: $('wolCandidates'),
    btnSaveWol: $('btnSaveWol'), btnTestWol: $('btnTestWol'), wolTip: $('wolTip'),
    logBox: $('logBox'), btnRefreshLog: $('btnRefreshLog'),
    scanModal: $('scanModal'), scanClose: $('scanClose'), scanDir: $('scanDir'), scanGo: $('scanGo'),
    scanStatus: $('scanStatus'), scanList: $('scanList'), scanCount: $('scanCount'),
    scanCancel: $('scanCancel'), scanAdd: $('scanAdd'),
    toast: $('toast'),
  };

  const S = {
    st: null,
    draft: [],
    dirty: false,
    sig: '',
    busy: false,
    scanItems: [],
    scanChecked: new Set(),
    qrSrc: '',
    pollTick: 0,
  };

  // ============================================================ 基础工具
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k in n && k !== 'list') {
          try { n[k] = v; } catch (_) { n.setAttribute(k, v); }
        } else n.setAttribute(k, v);
      }
    }
    for (const kid of kids) {
      if (kid === null || kid === undefined) continue;
      n.append(kid);
    }
    return n;
  }

  let toastTimer = null;
  function toast(msg, bad) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('bad', !!bad);
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2800);
  }

  function flashTip(node) {
    node.classList.add('show');
    clearTimeout(node._t);
    node._t = setTimeout(() => node.classList.remove('show'), 2200);
  }

  async function api(path, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    let res;
    try {
      res = await fetch(path, Object.assign({}, opts, { headers }));
    } catch (err) {
      throw new Error('无法连接到服务端（服务是否已退出？）');
    }
    let data = {};
    try { data = await res.json(); } catch (err) { /* ignore */ }
    if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
    return data;
  }

  function fmtUptime(sec) {
    let s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    s = s % 60;
    if (h > 0) return `${h} 小时 ${m} 分`;
    if (m > 0) return `${m} 分 ${s} 秒`;
    return `${s} 秒`;
  }

  function gamesSig(games) {
    return JSON.stringify((games || []).map((g) => [
      g.id, g.name, g.exe, g.args, g.cwd, g.desc, g.cover, g.enabled, g.exists, g.running,
    ]));
  }

  // ============================================================ 状态区渲染
  function renderStatuses(st) {
    const enc = st.encoder || {};
    const rt = st.runtime || {};
    const cn = st.connection || {};
    const au = st.audio || {};
    const ar = st.audioRoute || {};

    // 编码器
    els.pillEncoder.className = 'pill' + (enc.running ? ' ok' : '');
    els.pillEncoder.innerHTML = `<i></i>${enc.running ? '编码器运行中' : '编码器空闲'}`;
    // 玩家
    els.pillPlayer.className = 'pill' + (cn.connected ? ' ok' : '');
    els.pillPlayer.innerHTML = `<i></i>${cn.connected ? '玩家在线' : '暂无玩家'}`;

    els.versionTag.textContent = 'v' + (st.version || '?');
    els.stUptime.textContent = fmtUptime(st.uptime);
    els.stGame.textContent = rt.running ? `${rt.name} · ${fmtUptime(rt.uptime)}` : '未运行';
    let audioText = '';
    if (au.enabled === false) {
      audioText = ' · 声音已关闭';
    } else if (au.captureConnected) {
      const srcText = au.wantSource === 'game'
        ? (au.effectiveMode === 'vbcable' ? '游戏声音' : '整机(回退)')
        : (au.wantSource === 'desktop' ? '远程控制声音' : '');
      audioText = ` · 声音 ${au.kbps || 0}kbps${srcText ? '（' + srcText + '）' : ''}`;
      if (ar.routedOk) audioText += ` · 已路由游戏进程 ${ar.routedOk}`;
    } else {
      audioText = au.running ? ' · 声音启动中' : ' · 声音未运行';
    }
    els.stPlayer.textContent = cn.connected
      ? `${cn.clientIp || '在线'} · ${cn.transport === 'wt' ? 'WebTransport/QUIC' : 'WebSocket'}${cn.bitrateNow ? ' · ' + cn.bitrateNow + 'kbps' : ''} · ${cn.frames || 0} 帧${audioText}`
      : (cn.last ? `无（上次 ${new Date(cn.last.at).toLocaleTimeString('zh-CN', { hour12: false })}）` : '无');
    const audioModeText = au.effectiveMode === 'vbcable' ? '虚拟声卡路由' : (au.effectiveMode === 'loopback' ? '整机混音' : '');
    els.stPlayer.title = au.enabled === false ? '' : `主机声音：${au.captureConnected ? `已连接采集 ${au.packets || 0} 包 ${Math.round((au.bytes || 0) / 1024)}KB` : '采集未连接'}${audioModeText ? ` · ${audioModeText}` : ''}${au.forwardGame === false ? ' · 已关闭游戏声音转发' : ''}${au.forwardDesktop === false ? ' · 已关闭远程控制声音转发' : ''}`;
    // 当前连接模式 + 真实采集源（游戏模式=窗口客户区；控制电脑模式=整屏）
    els.stMode.textContent = !cn.connected
      ? '未连接'
      : (cn.mode === 'desktop'
        ? `控制电脑 · ${cn.desktopTarget === 'virtual' ? '虚拟桌面' : '物理桌面'}`
        : '游戏串流');
    let capText;
    if (enc.captureMode === 'window') {
      const r = enc.windowRect;
      capText = `游戏窗口${r ? ` ${r.width}×${r.height}` : ''}${enc.windowTitle ? ` · ${enc.windowTitle}` : ''}`;
    } else if (enc.captureMode === 'desktop') {
      const t = enc.desktopTarget === 'virtual' ? '虚拟桌面' : (enc.desktopTarget === 'primary' ? '主屏' : '物理桌面');
      const r = enc.desktopRect;
      capText = `整屏 · ${t}${r ? ` ${r.width}×${r.height}` : ''}`;
    } else {
      capText = enc.running ? '等待游戏窗口' : '空闲';
    }
    els.stCapture.textContent = capText;
    els.stCapture.title = capText;
    els.stFps.textContent = enc.running
      ? `${enc.fps || 0} fps · ${enc.width}×${enc.height}`
      : '空闲';
    els.runtimeRow.hidden = !rt.running;

    if (enc.error) {
      els.encError.hidden = false;
      els.encError.textContent = '编码器提示：' + enc.error;
    } else {
      els.encError.hidden = true;
    }

    // 命令指示符在线会话数
    if (els.termStatTag) {
      const tp = st.terminal || {};
      els.termStatTag.textContent = tp.enabled === false
        ? '已关闭'
        : `终端会话 ${tp.activeSessions || 0}/${tp.maxSessions || 4}`;
    }

    // 玩家入口
    if (els.playerUrl.value !== st.playerUrl) els.playerUrl.value = st.playerUrl;
    const qrSrc = '/api/admin/qr.svg?text=' + encodeURIComponent(st.playerUrl);
    if (S.qrSrc !== qrSrc) {
      S.qrSrc = qrSrc;
      els.qrImg.src = qrSrc;
    }
    els.addrTs.textContent = (st.addresses && st.addresses.tailscale) || '未检测到';
    els.addrLan.textContent = (st.addresses && st.addresses.lan) || '-';
    els.addrPort.textContent = String(st.port);
  }

  function fillConfig(st) {
    const s = (st.config && st.config.stream) || {};
    const resVal = `${s.width}x${s.height}`;
    let found = false;
    for (const opt of els.cfgRes.options) if (opt.value === resVal) found = true;
    if (!found) {
      const opt = document.createElement('option');
      opt.value = resVal;
      opt.textContent = `${s.width} × ${s.height}（当前）`;
      els.cfgRes.appendChild(opt);
    }
    els.cfgRes.value = resVal;
    els.cfgFps.value = String(s.fps || 30);
    if (els.cfgFps.value !== String(s.fps)) els.cfgFps.value = '30';
    els.cfgBr.value = String(s.bitrate || 6000);
    els.cfgBrLabel.textContent = `${s.bitrate || 6000} kbps`;
    els.cfgCursor.checked = s.cursor === true;
    els.cfgKey.value = (st.config && st.config.accessKey) || '';
    const da = (st.config && st.config.desktopAuth) || {};
    els.cfgDesktopEnabled.checked = da.enabled !== false;
    els.cfgDesktopToken.value = da.token || '';
    els.cfgDesktopPassword.value = da.password || '';

    // 命令指示符
    const tm = (st.config && st.config.terminal) || {};
    if (els.cfgTermEnabled) {
      els.cfgTermEnabled.checked = tm.enabled !== false;
      els.cfgTermCmd.checked = tm.allowCmd !== false;
      els.cfgTermPs.checked = tm.allowPowerShell !== false;
      els.cfgTermCwd.value = tm.cwd || '';
      els.cfgTermMax.value = String(tm.maxSessions || 4);
      els.cfgTermIdle.value = String(Math.max(1, Math.round((tm.idleTimeoutMs || 900000) / 60000)));
    }

    // 远程开机
    const wl = (st.config && st.config.wol) || {};
    const wi = st.wol || {};
    if (els.cfgWolEnabled) {
      els.cfgWolEnabled.checked = wl.enabled !== false;
      els.cfgWolMac.value = wl.mac || '';
      els.cfgWolBroadcast.value = wl.broadcast || '';
      els.cfgWolPort.value = String(wl.port || 9);
      renderWolCandidates(wi);
    }
  }

  function renderWolCandidates(wi) {
    const box = els.wolCandidates;
    if (!box) return;
    box.innerHTML = '';
    const list = (wi && Array.isArray(wi.interfaces)) ? wi.interfaces.filter((x) => !x.virtual && x.mac) : [];
    if (!list.length) return;
    const tip = el('div', { class: 'wol-cand' }, el('span', { text: '检测到的主机网卡（点击可填入）：' }));
    box.appendChild(tip);
    for (const it of list) {
      const row = el('div', { class: 'wol-cand' });
      const info = el('span', {});
      info.appendChild(el('b', { text: it.name || '网卡' }));
      info.appendChild(document.createTextNode(' · '));
      info.appendChild(el('code', { text: `${it.ip || '-'} · ${it.mac}${it.broadcast ? ' · ' + it.broadcast : ''}` }));
      const useBtn = el('button', { class: 'btn ghost sm', type: 'button', text: '填入' });
      useBtn.addEventListener('click', () => {
        els.cfgWolMac.value = it.mac || '';
        if (it.broadcast) els.cfgWolBroadcast.value = it.broadcast;
      });
      row.appendChild(info);
      row.appendChild(useBtn);
      box.appendChild(row);
    }
  }

  // ============================================================ 白名单
  function markDirty(d) {
    S.dirty = !!d;
    els.dirtyBar.hidden = !S.dirty;
    els.btnSaveGames.classList.toggle('dirty', S.dirty);
    els.btnSaveGames.textContent = S.dirty ? '保存白名单 ●' : '保存白名单';
  }

  function makeLine(labelText, value, placeholder, onInput, extraClass) {
    const line = el('div', { class: 'gi-line' });
    line.appendChild(el('label', {}, labelText));
    const inp = el('input', { type: 'text', value: value || '', placeholder: placeholder || '' });
    if (extraClass) inp.classList.add(extraClass);
    inp.addEventListener('input', () => onInput(inp.value));
    line.appendChild(inp);
    return line;
  }

  const COVERS = ['游', '戏', '主', '机', '新', '程', '古', '典'];

  function renderGames() {
    const list = els.gamesList;
    list.innerHTML = '';
    els.gamesEmpty.hidden = S.draft.length > 0;
    S.draft.forEach((g, idx) => {
      const srv = (S.st && S.st.games.find((x) => x.id && x.id === g.id)) || null;
      const item = el('div', { class: 'game-item' + (g.enabled ? '' : ' disabled-item') });

      // 图标
      const coverWrap = el('div', { class: 'gi-cover' });
      const coverInp = el('input', { type: 'text', value: g.cover || '', maxlength: '4', title: '图标（emoji）' });
      coverInp.addEventListener('input', () => { g.cover = coverInp.value.trim(); markDirty(true); });
      coverWrap.appendChild(coverInp);

      // 主体
      const main = el('div', { class: 'gi-main' });
      const row1 = el('div', { class: 'gi-row1' });
      const nameInp = el('input', { type: 'text', class: 'gi-name', value: g.name || '', placeholder: '游戏名称（玩家在首页看到的名字）' });
      nameInp.addEventListener('input', () => { g.name = nameInp.value; markDirty(true); });
      row1.appendChild(nameInp);

      if (srv) {
        if (srv.exists) row1.appendChild(el('span', { class: 'chip ok' }, '程序存在'));
        else row1.appendChild(el('span', { class: 'chip bad' }, '找不到程序'));
        if (srv.running) row1.appendChild(el('span', { class: 'chip run' }, '运行中'));
      } else {
        row1.appendChild(el('span', { class: 'chip mute' }, '未保存'));
      }

      const sw = el('label', { class: 'switch' });
      const swInp = el('input', { type: 'checkbox' });
      swInp.checked = !!g.enabled;
      swInp.addEventListener('change', () => {
        g.enabled = swInp.checked;
        item.classList.toggle('disabled-item', !g.enabled);
        markDirty(true);
      });
      sw.appendChild(swInp);
      sw.appendChild(el('i'));
      sw.appendChild(el('span', {}, '启用'));
      row1.appendChild(sw);
      main.appendChild(row1);

      main.appendChild(makeLine('程序路径', g.exe, '绝对路径，例如 A:\\Games\\xxx\\game.exe', (v) => { g.exe = v; markDirty(true); }, 'gi-exe'));
      main.appendChild(makeLine('启动参数', g.args, '可留空；带空格的参数用英文引号包住', (v) => { g.args = v; markDirty(true); }));
      main.appendChild(makeLine('工作目录', g.cwd, '可留空（默认程序所在目录）', (v) => { g.cwd = v; markDirty(true); }));
      main.appendChild(makeLine('描述', g.desc, '玩家在首页看到的简介（可留空）', (v) => { g.desc = v; markDirty(true); }));

      // 侧边操作
      const side = el('div', { class: 'gi-side' });
      const up = el('button', { class: 'icon-btn', title: '上移' }, '↑');
      up.addEventListener('click', () => {
        if (idx <= 0) return;
        const t = S.draft[idx - 1]; S.draft[idx - 1] = S.draft[idx]; S.draft[idx] = t;
        markDirty(true); renderGames();
      });
      const down = el('button', { class: 'icon-btn', title: '下移' }, '↓');
      down.addEventListener('click', () => {
        if (idx >= S.draft.length - 1) return;
        const t = S.draft[idx + 1]; S.draft[idx + 1] = S.draft[idx]; S.draft[idx] = t;
        markDirty(true); renderGames();
      });
      const del = el('button', { class: 'icon-btn danger', title: '从白名单删除' }, '删');
      del.addEventListener('click', () => {
        if (!window.confirm(`从白名单删除「${g.name || '未命名游戏'}」？`)) return;
        S.draft.splice(idx, 1);
        markDirty(true); renderGames();
      });
      side.appendChild(up); side.appendChild(down); side.appendChild(del);

      item.appendChild(coverWrap); item.appendChild(main); item.appendChild(side);
      list.appendChild(item);
    });
  }

  function addEmptyGame() {
    S.draft.push({ id: '', name: '', exe: '', args: '', cwd: '', desc: '', cover: COVERS[S.draft.length % COVERS.length], enabled: true });
    markDirty(true);
    renderGames();
    const inputs = els.gamesList.querySelectorAll('.gi-name');
    if (inputs.length) inputs[inputs.length - 1].focus();
  }

  async function saveGames() {
    if (S.busy) return;
    for (const g of S.draft) {
      if (!String(g.name || '').trim()) { toast('有游戏还没有填写名称', true); return; }
      if (!String(g.exe || '').trim()) { toast(`「${g.name}」还没有填写程序路径`, true); return; }
    }
    S.busy = true;
    try {
      const st = await api('/api/admin/games', { method: 'POST', body: JSON.stringify({ games: S.draft }) });
      S.st = st;
      S.sig = gamesSig(st.games);
      S.draft = st.games.map((g) => ({ ...g }));
      renderGames();
      markDirty(false);
      renderStatuses(st);
      toast('白名单已保存');
    } catch (err) {
      toast(err.message || '保存失败', true);
    } finally {
      S.busy = false;
    }
  }

  // ============================================================ 扫描文件夹
  function openScan() {
    els.scanModal.hidden = false;
    els.scanStatus.textContent = '';
    els.scanList.innerHTML = '';
    els.scanCount.textContent = '';
    els.scanAdd.disabled = true;
    S.scanItems = [];
    S.scanChecked = new Set();
    if (!els.scanDir.value) els.scanDir.value = localStorage.getItem('cp_scan_dir') || '';
    setTimeout(() => els.scanDir.focus(), 60);
  }
  function closeScan() {
    els.scanModal.hidden = true;
  }

  function updateScanCount() {
    const n = S.scanChecked.size;
    els.scanAdd.disabled = n === 0;
    els.scanCount.textContent = n ? `已选 ${n} 个` : '';
  }

  function renderScanList() {
    const list = els.scanList;
    list.innerHTML = '';
    const existing = new Set(S.draft.map((g) => String(g.exe || '').trim().toLowerCase()));
    S.scanItems.forEach((item, idx) => {
      const already = existing.has(String(item.path).toLowerCase());
      const row = el('label', { class: 'scan-item' + (already ? ' already' : '') });
      const cb = el('input', { type: 'checkbox' });
      cb.disabled = already;
      if (!already) {
        S.scanChecked.add(idx);
        cb.checked = true;
      }
      cb.addEventListener('change', () => {
        if (cb.checked) S.scanChecked.add(idx);
        else S.scanChecked.delete(idx);
        updateScanCount();
      });
      row.appendChild(cb);
      const main = el('div', { class: 'si-main' });
      main.appendChild(el('div', { class: 'si-name' }, item.name));
      main.appendChild(el('div', { class: 'si-rel' }, item.rel));
      row.appendChild(main);
      if (already) row.appendChild(el('span', { class: 'chip mute' }, '已在白名单'));
      row.appendChild(el('span', { class: 'si-size' }, `${item.sizeMB} MB`));
      list.appendChild(row);
    });
    updateScanCount();
  }

  async function doScan() {
    const dir = els.scanDir.value.trim();
    if (!dir) { els.scanDir.focus(); return; }
    localStorage.setItem('cp_scan_dir', dir);
    els.scanGo.disabled = true;
    els.scanStatus.textContent = '正在扫描…';
    els.scanList.innerHTML = '';
    S.scanItems = [];
    S.scanChecked = new Set();
    updateScanCount();
    try {
      const data = await api('/api/admin/games/scan', { method: 'POST', body: JSON.stringify({ dir }) });
      S.scanItems = data.items || [];
      renderScanList();
      els.scanStatus.textContent = S.scanItems.length
        ? `找到 ${S.scanItems.length} 个 .exe，取消勾选不想加入的，然后点「添加所选」：`
        : '这个文件夹里没有找到 .exe 文件';
    } catch (err) {
      els.scanStatus.textContent = err.message || '扫描失败';
    } finally {
      els.scanGo.disabled = false;
    }
  }

  function addScanned() {
    const picked = Array.from(S.scanChecked).sort((a, b) => a - b);
    if (!picked.length) return;
    for (const idx of picked) {
      const item = S.scanItems[idx];
      if (!item) continue;
      S.draft.push({
        id: '',
        name: item.name.replace(/\.exe$/i, ''),
        exe: item.path,
        args: '',
        cwd: '',
        desc: item.rel,
        cover: COVERS[S.draft.length % COVERS.length],
        enabled: true,
      });
    }
    markDirty(true);
    renderGames();
    closeScan();
    toast(`已添加 ${picked.length} 个游戏，别忘了点「保存白名单」`);
  }

  // ============================================================ 设置 / 日志
  async function saveStream() {
    const [w, h] = els.cfgRes.value.split('x').map((n) => parseInt(n, 10));
    const stream = {
      width: w, height: h,
      fps: parseInt(els.cfgFps.value, 10),
      bitrate: parseInt(els.cfgBr.value, 10),
      cursor: els.cfgCursor.checked,
    };
    try {
      const st = await api('/api/admin/config', { method: 'POST', body: JSON.stringify({ stream }) });
      S.st = st;
      fillConfig(st);
      renderStatuses(st);
      flashTip(els.streamTip);
      toast('串流设置已保存并应用');
    } catch (err) {
      toast(err.message || '保存失败', true);
    }
  }

  async function saveKey() {
    try {
      const st = await api('/api/admin/config', { method: 'POST', body: JSON.stringify({ accessKey: els.cfgKey.value.trim() }) });
      S.st = st;
      fillConfig(st);
      renderStatuses(st);
      flashTip(els.keyTip);
      toast(els.cfgKey.value.trim() ? '访问口令已保存' : '已取消访问口令');
    } catch (err) {
      toast(err.message || '保存失败', true);
    }
  }

  async function saveTerminal() {
    const idleMin = parseInt(els.cfgTermIdle.value, 10);
    const terminal = {
      enabled: els.cfgTermEnabled.checked,
      allowCmd: els.cfgTermCmd.checked,
      allowPowerShell: els.cfgTermPs.checked,
      cwd: els.cfgTermCwd.value.trim(),
      maxSessions: parseInt(els.cfgTermMax.value, 10),
      idleTimeoutMs: (Number.isFinite(idleMin) ? idleMin : 15) * 60000,
    };
    try {
      const st = await api('/api/admin/config', { method: 'POST', body: JSON.stringify({ terminal }) });
      S.st = st;
      fillConfig(st);
      renderStatuses(st);
      flashTip(els.termTip);
      toast(terminal.enabled ? '命令指示符设置已保存' : '已关闭命令指示符');
    } catch (err) {
      toast(err.message || '保存失败', true);
    }
  }

  async function saveWol() {
    const wol = {
      enabled: els.cfgWolEnabled.checked,
      mac: els.cfgWolMac.value.trim(),
      broadcast: els.cfgWolBroadcast.value.trim(),
      port: parseInt(els.cfgWolPort.value, 10),
    };
    try {
      const st = await api('/api/admin/config', { method: 'POST', body: JSON.stringify({ wol }) });
      S.st = st;
      fillConfig(st);
      renderStatuses(st);
      flashTip(els.wolTip);
      toast(wol.enabled ? '远程开机设置已保存' : '已关闭远程开机');
    } catch (err) {
      toast(err.message || '保存失败', true);
    }
  }

  async function testWol() {
    if (!window.confirm('向主机网卡发送一组测试唤醒数据包？当前主机不会关机，仅用于验证配置。')) return;
    const payload = {
      mac: els.cfgWolMac.value.trim(),
      broadcast: els.cfgWolBroadcast.value.trim(),
      port: parseInt(els.cfgWolPort.value, 10),
    };
    try {
      const r = await api('/api/wol', { method: 'POST', body: JSON.stringify(payload) });
      toast(`已发送 ${r.packets} 个唤醒包 → ${(r.targets || []).join('、')}:${r.port}`);
    } catch (err) {
      toast(err.message || '发送失败', true);
    }
  }

  async function loadLog() {
    try {
      const d = await api('/api/admin/log?lines=140');
      const txt = (d.lines || []).join('\n') || '(暂无日志)';
      if (els.logBox.textContent !== txt) {
        els.logBox.textContent = txt;
        els.logBox.scrollTop = els.logBox.scrollHeight;
      }
    } catch (_) { /* ignore */ }
  }

  // ============================================================ 轮询刷新
  async function loadState(initial) {
    let st;
    try {
      st = await api('/api/admin/state');
    } catch (err) {
      if (initial) toast(err.message, true);
      return;
    }
    S.st = st;
    renderStatuses(st);
    const sig = gamesSig(st.games);
    if (initial) fillConfig(st);
    if (!S.dirty && sig !== S.sig) {
      S.sig = sig;
      S.draft = st.games.map((g) => ({ ...g }));
      renderGames();
      markDirty(false);
    }
  }

  // ============================================================ 事件绑定
  els.btnCopyUrl.addEventListener('click', async () => {
    const text = els.playerUrl.value;
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制玩家入口链接');
    } catch (err) {
      els.playerUrl.select();
      try {
        document.execCommand('copy');
        toast('已复制玩家入口链接');
      } catch (e) {
        toast('复制失败，请手动选择复制', true);
      }
    }
  });

  els.btnStopGame.addEventListener('click', async () => {
    if (!window.confirm('结束主机上正在运行的游戏？未保存的进度可能丢失。')) return;
    try {
      await api('/api/session/stop', { method: 'POST', body: '{}' });
      toast('已结束游戏');
      await loadState(false);
    } catch (err) {
      toast(err.message || '操作失败', true);
    }
  });

  els.btnAddGame.addEventListener('click', addEmptyGame);
  els.btnSaveGames.addEventListener('click', saveGames);
  els.btnSaveGames2.addEventListener('click', saveGames);

  els.btnScan.addEventListener('click', openScan);
  els.scanClose.addEventListener('click', closeScan);
  els.scanCancel.addEventListener('click', closeScan);
  els.scanGo.addEventListener('click', doScan);
  els.scanAdd.addEventListener('click', addScanned);
  els.scanDir.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doScan(); } });
  els.scanModal.addEventListener('pointerdown', (e) => { if (e.target === els.scanModal) closeScan(); });

  els.cfgBr.addEventListener('input', () => { els.cfgBrLabel.textContent = `${els.cfgBr.value} kbps`; });
  els.btnSaveStream.addEventListener('click', saveStream);
  els.btnSaveKey.addEventListener('click', saveKey);
  els.cfgKey.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveKey(); } });

  els.btnSaveTerm.addEventListener('click', saveTerminal);
  els.cfgTermCwd.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveTerminal(); } });
  els.btnSaveWol.addEventListener('click', saveWol);
  els.btnTestWol.addEventListener('click', testWol);
  for (const inp of [els.cfgWolMac, els.cfgWolBroadcast, els.cfgWolPort]) {
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveWol(); } });
  }

  els.btnRefreshLog.addEventListener('click', loadLog);

  els.btnSaveDesktopAuth.addEventListener('click', async () => {
    try {
      const desktopAuth = {
        enabled: els.cfgDesktopEnabled.checked,
        token: els.cfgDesktopToken.value.trim(),
        password: els.cfgDesktopPassword.value,
      };
      if (!desktopAuth.enabled && !desktopAuth.token && !desktopAuth.password) {
        // 关闭时保留原有凭证，避免再次开启时凭证丢失
        const da = (S.st && S.st.config && S.st.config.desktopAuth) || {};
        desktopAuth.token = da.token || '';
        desktopAuth.password = da.password || '';
      }
      const st = await api('/api/admin/config', { method: 'POST', body: JSON.stringify({ desktopAuth }) });
      S.st = st;
      fillConfig(st);
      renderStatuses(st);
      flashTip(els.desktopAuthTip);
      toast(desktopAuth.enabled ? '控制电脑权限已保存' : '已关闭控制电脑模式');
    } catch (err) {
      toast(err.message || '保存失败', true);
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (S.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // ============================================================ 启动
  (async () => {
    await loadState(true);
    await loadLog();
    setInterval(async () => {
      if (document.hidden) return;
      S.pollTick += 1;
      await loadState(false);
      if (S.pollTick % 2 === 0) await loadLog();
    }, 2500);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) { loadState(false); loadLog(); }
    });
  })();
})();
