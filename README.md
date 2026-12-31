# remote-desktop

## 远程桌面和远程游戏软件

一个面向 Windows 主机的**低延迟云游戏 / 远程桌面**项目：主机采集屏幕或游戏窗口，用 H.264 编码后通过 WebSocket / WebTransport 推给浏览器、Android 或 Electron 客户端，同时把键鼠、触屏、手柄输入回传到主机。

项目包含：

- **游戏模式**：只允许启动白名单里的游戏，采集游戏窗口客户区，支持物理屏 / 虚拟屏。
- **远程控制**：整屏采集主机桌面，直接操作鼠标键盘，不会启动或结束任何程序。
- **玩家端**：浏览器直接打开，另有 Android WebView 壳和 Electron 桌面客户端。
- **管理台**：白名单、画质、访问口令、桌面令牌、运行日志、二维码，仅本机可访问。
- **附加能力**：系统声音转发、文件上传/下载、文本发送、虚拟键盘、手柄、UAC 远程协助。

> 默认配置仅用于演示。部署后请立刻修改访问口令和桌面令牌，不要直接把 8765 端口暴露到公网。

---

## ⚠️ 本地部署必读（无法开箱即用）

**本仓库已经做了脱敏处理：所有真实的主机 IP（局域网 IP、Tailscale IP、公网 IPv6）、Tailscale 域名、游戏安装目录、本机 SDK / JDK / 上传目录等文件路径、签名密码，都已替换成占位符或通用默认值。**

因此：`git clone` 之后**不能直接启动使用**，必须按自己的环境重新填写以下内容：

| 需要填写的位置 | 占位符 / 默认值 | 改成什么 |
| --- | --- | --- |
| 客户端首次启动（APK / EXE / 浏览器） | 不内置任何主机地址，默认 `http://127.0.0.1:8765/`（见 `client/main.js` 的 `DEFAULT_URL`、`client/setup.html` 的输入框提示） | 实际的主机地址，例如 `http://192.168.x.x:8765/`、`http://100.x.y.z:8765/` 或 `https://xxx.ts.net/`；客户端首次打开时在界面填写即可，不必改代码 |
| `host/config.json` | 不提交到仓库，首次启动自动生成通用默认值 | `accessKey`（访问口令）、`desktopAuth.token/password`（控制电脑令牌/密码）、`uploadDir`（上传保存目录，示例 `D:/download` 为占位路径）、`wt.cert/key`（证书路径）；`wol.mac` / `wol.broadcast` 留空时自动探测本机主网卡，也可手动填写，`wol.port` 默认 9，`wol.relay` 默认 `true`（允许本机作为远程开机中继） |
| `host/data/games.json` | 不提交到仓库（`.gitignore`） | 自己的游戏白名单：`exe` / `cwd` / `preExe` / `prePorts` 必须填**本机真实的绝对路径**（示例里的 `D:\Games\...` 均为占位符） |
| `host/bin/ffmpeg.exe` | 不提交到仓库 | 自行放入支持 `gdigrab` + `libx264` 的 ffmpeg |
| `host/certs/ts.crt` / `ts.key` | 不提交到仓库 | 用 `tailscale cert <你的设备名>.<tailnet>.ts.net` 生成后放入（不启用 WebTransport 可跳过） |
| `host/certs/direct.crt` / `direct.key` | 不提交到仓库，首次启动用 openssl 自签生成 | 无需手动填；如需自定义证书路径改 `config.json` |
| `host/autostart_server.vbs` | 默认写死 `C:\Program Files\nodejs\node.exe`（找不到时退回 `node.exe`） | 如果 Node 装在其它位置，改成自己的 `node.exe` 绝对路径，或把 Node 目录加入系统 `PATH` |
| `android/build.local.env` | 不提交到仓库（脚本会读取） | 自己的 `ANDROID_SDK`、`JAVA_HOME`、`FIREFLY_KS_PASS`（签名密码）；不填则使用 `android/build_apk.sh` 里的占位路径 `C:/Android/Sdk`、`C:/Program Files/Java/jdk-17` 和占位密码 `change-this-signing-password` |
| `android/java/.../MainActivity.java` | `DEFAULT_URL` 为 `http://127.0.0.1:8765/`，设置弹窗提示里的 `https://192.168.x.x:9443/`、`https://xxx.ts.net/` 只是占位示例 | 运行后 App 首次打开会弹出设置框填写主机地址；如需改默认地址可改 `DEFAULT_URL` |
| `README.md` 中的示例 | `192.168.x.x`、`100.x.y.z`、`192.168.1.255`、`C:\Users\你的用户名`、`<设备名>.<tailnet>.ts.net` 等均为占位符 | 照抄会连不上主机，请全部换成自己的真实地址/路径后再执行 |
| Tailscale / 路由器 | 不含任何真实 tailnet、IP、ACL | 自己 `tailscale up`、`tailscale serve` 并放行防火墙端口 |

> 预构建的 `FIREFLY.apk` 与 `FIREFLY-PC-Player-1.0.0.exe` 同样**不含任何主机 IP、域名或本机目录**：它们只是客户端壳，安装后第一次打开会让你填写主机地址。

---

## 客户端下载（预构建）

不想自己打包的话，可以直接从 GitHub Release 下载现成的客户端：

| 平台 | 文件 | 大小 | 说明 |
| --- | --- | --- | --- |
| Android | [`FIREFLY.apk`](https://github.com/firefly575/remotedesktop/releases/download/v1.0.0/FIREFLY.apk) | 约 0.4 MB | Android WebView 客户端（最低 Android 7.0），安装后填写主机地址 |
| Windows | [`FIREFLY-PC-Player-1.0.0.exe`](https://github.com/firefly575/remotedesktop/releases/download/v1.0.0/FIREFLY-PC-Player-1.0.0.exe) | 约 74 MB | Electron 桌面播放器（远程游戏·玩家端），便携版免安装 |

- 发布页：[Releases · v1.0.0](https://github.com/firefly575/remotedesktop/releases/tag/v1.0.0)
- 校验值（SHA-256）：
  - `FIREFLY.apk`：`387FAA7825BE915190709B8DE08A73715734E2D0D10B5ABBA8D500E1033946B4`
  - `FIREFLY-PC-Player-1.0.0.exe`：`6E64C5922E8DBE75122BF15B73FEC39D10CD0A29C638A423BC8947A116E4ABD2`
- 安装包未做商业代码签名，Windows SmartScreen / Android 可能提示「未知来源」，请确认来源为官方 Release 后再继续。

> 两个安装包只负责连接主机；主机端（`host/`）仍需按下面的步骤部署。源码与构建脚本在仓库中，更新后可以自行重新打包。

---

## 目录

- [客户端下载（预构建）](#客户端下载预构建)
- [功能一览](#功能一览)
- [项目结构](#项目结构)
- [环境要求](#环境要求)
- [快速开始（本地部署）](#快速开始本地部署)
- [游戏白名单设置](#游戏白名单设置)
- [屏幕采集与画质](#屏幕采集与画质)
- [配置文件说明](#配置文件说明)
- [网络访问方式](#网络访问方式)
- [管理台](#管理台)
- [客户端](#客户端)
- [开机自启](#开机自启)
- [常见问题](#常见问题)
- [安全注意事项](#安全注意事项)
- [开发与构建](#开发与构建)
- [许可证](#许可证)

---

## 功能一览

| 功能 | 说明 |
| --- | --- |
| 游戏串流 | 采集游戏窗口客户区，H.264 编码，自适应码率，关键帧约 1.2 秒 |
| 远程控制 | 采集整块物理/虚拟桌面，输入按桌面坐标映射，不调用游戏启动接口 |
| 传输 | 优先 WebTransport（QUIC/UDP），失败自动回退 WebSocket |
| 画质调节 | 玩家端/管理台可实时修改分辨率、帧率、码率、是否叠加主机光标（玩家端位于首页「设置」标签页，连接方式也在其中切换） |
| 命令指示符 | 首页「设置 → 命令指示符」在手机端打开独立终端页面（黑底等宽字体、快捷按键栏），通过 WebSocket `/ws/terminal` 直接执行主机上的 CMD / PowerShell 命令；只传输终端文本，不抓取主机画面，也不依赖串流编码器 |
| 远程开机 | 基于 Wake-on-LAN，带智能选路：发起者与主机在同一局域网时直接发送 Magic Packet；不在同一局域网时自动在 Tailscale 在线设备中寻找与主机同一局域网的设备代为转发；所有在线设备都不在主机局域网时提示「无设备和电脑在同一局域网」。Android App 与 Electron 客户端会缓存 MAC / 广播地址 / 端口 / 主机局域网 IP / Tailscale 在线设备列表，主机离线提示页均提供「开启主机」按钮（需 BIOS/网卡开启 WOL） |
| 桌面窗口 | 首页「设置 → 桌面窗口」按主屏/虚拟屏列出当前打开的软件窗口；可把窗口移到另一块屏幕（`POST /api/windows/move`），或结束对应软件（`POST /api/windows/kill`，系统关键进程受保护） |
| 画面缩放 | 串流设置页可调缩放率（50%~400%，直接输入或 ＋/－ 点按、长按连续缩放）；放大后可用上下左右键（点按/长按连续移动）平移画面，设置页与画面底部浮动盘均可操作，仅本地显示层缩放，不改变主机分辨率与编码 |
| 白名单 | 只有 `host/data/games.json` 中启用且存在的游戏才能被玩家启动 |
| 虚拟屏 | 配合 MttVDD，把游戏放到虚拟显示器，主屏仍可正常使用；远程控制选「虚拟桌面」时默认保持物理屏为主屏（物理桌面图标/窗口不动，虚拟屏通过副屏任务栏操作），可在设置页开启「把物理桌面图标移到虚拟屏显示」；服务端启动 / 进入虚拟屏前会把虚拟屏的分辨率与缩放倍率自动对齐物理屏 |
| 音频 | Electron loopback 采集系统声音，Opus 转发，主机本地可静音 |
| 文件传输 | 玩家可浏览主机盘符、下载文件、上传文件到主机的上传目录（默认用户目录 `Downloads/CloudPlayUploads`，可在 `config.json` 用 `uploadDir` 修改） |
| 输入 | 鼠标、键盘、手机虚拟键盘、文本粘贴、浏览器 Gamepad 手柄；手机常规模式按住拖动=按住左键拖拽（长按约 0.5 秒进入拖拽锁定，手指可抬起重新落点继续拖窗口/选区，轻点屏幕松开）；游戏模式下滑动屏幕=移动视角，互不冲突 |
| UAC 协助 | 需要管理员权限的游戏弹 UAC 时，手机端也能看到并点击 |
| 多端 | 浏览器、Android APK、Electron 桌面客户端 |
| 网络 | 局域网、Tailscale、IPv6 直连 HTTPS（9443） |

---

## 项目结构

```text
.
├─ host/                     Windows 主机服务端（Node.js）
│  ├─ server.js              入口：HTTP / WebSocket / WebTransport / API
│  ├─ lib/                   采集、窗口、显示器、输入、音频、UAC、虚拟 HID 等
│  ├─ audiocap/              Electron 系统声音采集（loopbackWithMute）
│  ├─ config.json            运行配置
│  ├─ data/                  运行时数据（games.json、日志、上传目录）
│  ├─ bin/ffmpeg.exe         需要自行准备（未提交到仓库）
│  └─ certs/                 HTTPS / WebTransport 证书（未提交到仓库）
├─ web/                      玩家端静态页面 + 管理台
│  ├─ index.html             玩家首页
│  ├─ admin.html             本机管理台
│  ├─ static/                app.js / admin.js / 样式 / 图标
│  └─ assets/                封面与预览图
├─ client/                   Electron 桌面播放器
├─ android/                  Android WebView 壳（Java + 资源 + 打包脚本）
└─ package.json              根依赖
```

服务端监听：

| 端口 | 协议 | 用途 |
| --- | --- | --- |
| 8765 | TCP | HTTP、WebSocket、玩家/管理台 API |
| 8766 | UDP | WebTransport（QUIC），可选 |
| 9443 | TCP | 直连 HTTPS（自签证书），可选 |

---

## 环境要求

**主机**

- Windows 10 / 11 64 位。
- Node.js **20 或更高**（推荐 22 LTS；WebTransport 依赖要求 Node ≥ 20）。
- FFmpeg（需要 `gdigrab`、`libx264`；推荐 static 单文件版）。
- 管理员权限运行服务端（输入注入、切换主屏、UAC 协助需要）。
- 可选：Tailscale（远程访问 / HTTPS 证书）。
- 可选：MttVDD 虚拟显示器驱动（虚拟屏功能）。
- 可选：OpenUUYC 兼容虚拟 HID 驱动（更接近真实设备的键鼠输入；不装则回退 `SendInput`）。

**玩家端**

- 任意现代浏览器（Chrome / Edge / Safari 较新版本）。
- 或 Android 7.0+（WebView）。
- 或 Windows（Electron 客户端）。

---

## 快速开始（本地部署）

### 1. 克隆并安装依赖

```powershell
git clone https://github.com/firefly575/remotedesktop.git
cd remotedesktop

# 服务端依赖
npm install

# Electron 依赖：audiocap 会复用这里的 electron.exe
cd client
npm install
cd ..
```

> `host/audiocap` 没有独立依赖，它直接使用 `client/node_modules/electron/dist/electron.exe`。所以 **`client` 的 `npm install` 不能省**，否则没有声音。

### 2. 准备 FFmpeg

仓库不包含 `ffmpeg.exe`（体积大）。下载 Windows static 版本，把 `ffmpeg.exe` 放到：

```text
host\bin\ffmpeg.exe
```

要求：支持 `gdigrab`、`libx264`。常见的 gyan.dev 或 BtbN 的 `ffmpeg-release-essentials` / `ffmpeg-master-latest-win64-gpl` 都可以。

### 3. 准备证书（可选）

不配置证书也能用：HTTP + WebSocket 正常工作，WebTransport 和 9443 HTTPS 会自动跳过。

要启用：

- **Tailscale HTTPS / WebTransport**：把 `tailscale cert <你的设备名>.<tailnet>.ts.net` 生成的证书放到
  `host\certs\ts.crt` 和 `host\certs\ts.key`（或在 `config.json` 的 `wt.cert` / `wt.key` 指定路径）。
- **局域网 / IPv6 直连 HTTPS（9443）**：首次启动时若 `host\certs\direct.crt` / `direct.key` 不存在，服务端会尝试调用 `openssl` 自动生成自签证书；也可以自己生成后放进去。

### 4. 启动服务端

**以管理员身份**打开 PowerShell：

```powershell
node host\server.js
```

启动成功后会打印玩家地址、管理台地址、Tailscale / 局域网 IP 和白名单路径。

- 玩家端：`http://127.0.0.1:8765/`
- 管理台：`http://127.0.0.1:8765/admin.html`（仅本机可访问）

### 5. 首次配置

1. 打开管理台，设置**访问口令**（强烈建议）。
2. 设置**控制电脑令牌**（密码可以留空，留空时玩家只需令牌）。
3. 在「游戏白名单」里添加游戏，或直接编辑 `host\data\games.json`。
4. 调整串流画质（分辨率 / 帧率 / 码率）。
5. 用手机或另一台电脑访问玩家端地址测试。

### 6. 放行防火墙（局域网/公网访问时需要）

管理员 PowerShell：

```powershell
New-NetFirewallRule -DisplayName "FIREFLY TCP 8765" -Direction Inbound -Protocol TCP -LocalPort 8765 -Action Allow
New-NetFirewallRule -DisplayName "FIREFLY UDP 8766" -Direction Inbound -Protocol UDP -LocalPort 8766 -Action Allow
New-NetFirewallRule -DisplayName "FIREFLY TCP 9443" -Direction Inbound -Protocol TCP -LocalPort 9443 -Action Allow
```

> 更推荐通过 Tailscale 访问，而不是把端口直接映射到公网。

---

## 游戏白名单设置

白名单文件：**`host/data/games.json`**。管理台保存的也是这个文件。

只有同时满足以下条件的游戏才会出现在玩家首页：

1. `enabled` 为 `true`；
2. `exe` 指向的文件真实存在；
3. 玩家请求的 `id` 在白名单中。

### 用管理台添加

打开 `http://127.0.0.1:8765/admin.html`：

- **「+ 添加游戏」**：手动填写名称、程序路径、启动参数、工作目录、描述、封面。
- **「扫描文件夹添加」**：输入一个目录（例如 `D:\Games`），最多向下扫描 3 层，勾选要加入的 `.exe`。
- **「保存白名单」**：写入 `host/data/games.json`，立即生效。

程序路径必须是**绝对路径**，例如：

```text
D:\Games\MyGame\MyGame.exe
```

### 直接编辑 games.json

适合配置管理台表单没有暴露的高级字段（`tokens`、`preExe`、`prePorts`、`preWaitMs`）。

```json
{
  "games": [
    {
      "id": "my-game",
      "name": "我的游戏",
      "exe": "D:\\Games\\MyGame\\MyGame.exe",
      "args": "-windowed -novid",
      "cwd": "D:\\Games\\MyGame",
      "desc": "示例游戏",
      "cover": "🎮",
      "tokens": "MyGame MyGame-Win64-Shipping",
      "preExe": "",
      "prePorts": [],
      "preWaitMs": 0,
      "enabled": true
    }
  ]
}
```

> JSON 里 Windows 路径的反斜杠必须写成 `\\`。改完后重启服务端，或在管理台重新保存一次白名单。

### 字段说明

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 唯一标识，只能包含字母、数字、`_`、`-`，最长 40；重复会自动重新生成 |
| `name` | 是 | 玩家端显示名称，最长 80 |
| `exe` | 是 | **绝对路径**。支持 `.exe`、`.bat`、`.cmd`、`.url`（Steam 快捷方式） |
| `args` | 否 | 启动参数，支持带空格的参数用双引号/单引号包起来 |
| `cwd` | 否 | 工作目录；留空则使用 `exe` 所在目录 |
| `desc` | 否 | 描述文字，最长 300 |
| `cover` | 否 | 封面：emoji（如 `🎮`）或图片路径（如 `/assets/my-game.webp`） |
| `tokens` | 否 | 额外的窗口/进程匹配关键词，空格或逗号分隔。用于「启动器拉起游戏本体」的情况 |
| `preExe` | 否 | 前置启动脚本/程序（如私服启动器），必须是绝对路径 |
| `prePorts` | 否 | 前置服务需要监听的端口数组，例如 `[27015, 27016]` |
| `preWaitMs` | 否 | 等待前置服务就绪的最长时间，0–180000 毫秒 |
| `enabled` | 否 | 默认 `true`；设为 `false` 后玩家看不到 |

### 路径与启动规则

- `exe` 必须是绝对路径，服务端会校验；相对路径会被拒绝。
- `.bat` / `.cmd` 会在新的控制台窗口中运行，适合带 `pause` 的私服启动脚本。
- `.url` 会交给 Windows Shell 处理，适合 Steam 游戏快捷方式；启动较慢，服务端会给更长的窗口出现宽限期。
- 如果 `exe` 是启动器（名字包含 `launcher` / `启动器`），服务端会把它当作启动器处理，等待游戏本体窗口出现。
- 启动器拉起本体、但本体进程不在启动器子进程树里时，用 `tokens` 指定本体窗口标题或 exe 名。例如：

```json
"tokens": "MyGame MyGame-Win64-Shipping"
```

- `preExe` + `prePorts` 用于私服：如果 `prePorts` 中最后一个端口已经在监听，就跳过 `preExe`；否则先启动 `preExe`，等所有端口就绪后再启动游戏本体。

### 游戏模式采集的是哪块屏幕

- **物理桌面（`target=physical`）**：游戏在物理显示器上启动，采集**游戏窗口客户区**（不含标题栏和边框）。
- **虚拟桌面（`target=virtual`）**：需要主机已安装 MttVDD 虚拟显示器。服务端先把虚拟屏设为主屏，让游戏在虚拟屏启动；窗口出现后把主屏还给物理屏，游戏继续留在虚拟屏。采集的是虚拟屏上的游戏窗口区域。
- 游戏窗口被移动/缩放时，服务端会重新获取客户区矩形。
- 采集是「按屏幕坐标抓取」：请让游戏窗口保持可见、不要最小化；服务端会尝试把游戏窗口置前。
- 玩家端首页可以选「物理桌面 / 虚拟桌面」；管理台不强制，最终以玩家选择为准。

### 启动器和本体的推荐做法

优先直接把 `exe` 指向**游戏本体**，而不是启动器：

```json
"exe": "D:\\Games\\MyGame\\Binaries\\Win64\\MyGame-Win64-Shipping.exe"
```

这样窗口匹配最稳定。只有必须经过启动器（登录、更新、反作弊）时，才使用启动器 + `tokens`。

---

## 屏幕采集与画质

### 采集引擎

`host/config.json` 的 `stream.captureEngine`：

| 值 | 行为 |
| --- | --- |
| `auto`（默认） | 优先 `gdigrab`；`ddagrab` 只在显式指定时使用。兼容性最好 |
| `gdigrab` | 强制 CPU GDI 抓屏，稳定、兼容性好，CPU 占用略高 |
| `ddagrab` | DXGI Desktop Duplication（GPU），部分机器 GPU→CPU 回读很慢；失败会自动回退 `gdigrab` |

大多数机器建议保持 `auto`。如果你的机器 `ddagrab` 回读正常、想降低 CPU 占用，可以改成 `ddagrab`。

### 输出分辨率 / 帧率 / 码率

在管理台「串流画质」或玩家端设置里修改：

- 分辨率：`960×540` / `1280×720` / `1600×900` / `1920×1080`
- 帧率：`24` / `30` / `45` / `60`
- 码率上限：`1000–15000 kbps`
- 主机光标：建议关闭。玩家端会显示本地指针，叠加主机指针容易出现双指针/闪烁。

玩家端修改会写回 `host/config.json` 并实时生效；高延迟链路下服务端会自动降低码率。

### 采集区域总结

| 模式 | 采集区域 |
| --- | --- |
| 游戏 · 物理桌面 | 游戏窗口客户区（屏幕坐标） |
| 游戏 · 虚拟桌面 | 虚拟屏上的游戏窗口客户区 |
| 远程控制 · 物理桌面 | 物理桌面整屏 |
| 远程控制 · 虚拟桌面 | 虚拟桌面整屏（默认保持物理屏为主屏、不移动物理桌面图标；设置页开启「图标移到虚拟屏」时虚拟屏临时切为主屏以显示原生桌面图标） |

> `stream.width/height` 是**编码输出**尺寸，不是采集尺寸。采集按窗口/屏幕原始大小抓取，再由 FFmpeg 缩放到输出尺寸。

---

## 配置文件说明

`host/config.json`（首次启动不存在时会用默认值生成）：

```json
{
  "port": 8765,
  "bind": "::",
  "accessKey": "",
  "stream": {
    "width": 1280,
    "height": 720,
    "fps": 30,
    "bitrate": 6000,
    "cursor": false,
    "captureEngine": "auto"
  },
  "desktopAuth": {
    "enabled": true,
    "token": "请改成只有你知道的令牌",
    "password": ""
  },
  "wt": {
    "enabled": true,
    "port": 8766,
    "cert": "",
    "key": ""
  },
  "input": {
    "coalesce": true,
    "datagram": true,
    "rectCacheMs": 1000
  },
  "desktop": {
    "iconsToVirtual": false
  },
  "audio": {
    "enabled": true,
    "bitrate": 64000,
    "muteLocal": true,
    "gameOnly": true,
    "wsPort": 0
  },
  "terminal": {
    "enabled": true,
    "allowCmd": true,
    "allowPowerShell": true,
    "cwd": "",
    "maxSessions": 4,
    "idleTimeoutMs": 900000
  },
  "wol": {
    "enabled": true,
    "mac": "",
    "broadcast": "",
    "port": 9,
    "relay": true
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `port` | HTTP/WS 端口，默认 8765 |
| `bind` | 监听地址，默认 `::`（同时支持 IPv4/IPv6）；只想 IPv4 可改 `0.0.0.0` |
| `accessKey` | 玩家访问口令；**留空 = 不校验**。本机访问（`127.0.0.1` 或主机自身网卡 IP）自动跳过，其他设备需输入口令 |
| `stream.width/height` | 输出分辨率 |
| `stream.fps` | 输出帧率 |
| `stream.bitrate` | 码率上限（kbps） |
| `stream.cursor` | 是否把主机鼠标画进画面；建议 `false` |
| `stream.captureEngine` | `auto` / `gdigrab` / `ddagrab` |
| `desktopAuth.enabled` | 是否启用「控制电脑」独立验证 |
| `desktopAuth.token` | 控制电脑令牌 |
| `desktopAuth.password` | 控制电脑密码；**留空则只校验令牌**，玩家端不显示密码框 |
| `wt.enabled` | 是否启用 WebTransport；无证书/失败会自动回退 WebSocket |
| `wt.port` | WebTransport UDP 端口，默认 8766 |
| `wt.cert` / `wt.key` | 证书路径；留空使用 `host/certs/ts.crt` / `ts.key` |
| `input.coalesce` | 鼠标移动按渲染帧合并，只发最新位置 |
| `input.datagram` | WebTransport 下鼠标移动走不可靠数据报 |
| `input.rectCacheMs` | 显示器矩形缓存时间（毫秒） |
| `desktop.iconsToVirtual` | 远程控制「虚拟桌面」期间是否把物理桌面图标移到虚拟屏显示（玩家端「设置 → 虚拟桌面」可切换，接口 `GET/POST /api/desktop`）。`false`（默认）= 物理屏保持主屏，物理桌面图标/窗口不动，虚拟屏只显示壁纸和副屏任务栏；`true` = 远程控制期间把虚拟屏临时切为主屏，由 Windows 原生在虚拟屏绘制桌面图标与任务栏，退出/断开后自动恢复物理屏为主屏 |
| `audio.enabled` | 是否转发主机声音 |
| `audio.bitrate` | Opus 码率（bps） |
| `audio.muteLocal` | `true` = 采集时静音主机输出（loopbackWithMute） |
| `audio.gameOnly` | 游戏模式下只转发游戏进程的声音 |
| `audio.wsPort` | 本机音频采集 WebSocket 端口；0 = 随机 |
| `terminal.enabled` | 是否启用「命令指示符」（关闭后玩家端入口不可用，`/ws/terminal` 拒绝连接） |
| `terminal.allowCmd` | 是否允许打开 CMD（`cmd.exe`）会话 |
| `terminal.allowPowerShell` | 是否允许打开 PowerShell（`powershell.exe`）会话 |
| `terminal.cwd` | 终端起始目录；留空 = 运行服务端进程的用户主目录。必须是已存在的目录 |
| `terminal.maxSessions` | 最大并发终端会话数（1~8，默认 4） |
| `terminal.idleTimeoutMs` | 终端空闲超时（毫秒，默认 900000 = 15 分钟；范围 1 分钟 ~ 12 小时） |
| `wol.enabled` | 是否允许玩家端发送远程开机 Magic Packet |
| `wol.mac` | 目标网卡 MAC；留空 = 自动探测主机主网卡的 MAC |
| `wol.broadcast` | 目标广播地址；留空 = 自动使用主网卡所在网段的广播地址（发送时另会补发 `255.255.255.255`） |
| `wol.port` | 唤醒包 UDP 端口，默认 9（常见还有 7） |
| `wol.relay` | 是否允许本机作为「远程开机中继」：`true`（默认）时，Tailscale 上的其他设备可请求本机代为向局域网发送 Magic Packet；`false` 时 `/api/wol/relay` 返回 403 |
| `uac.remote` | 可选，`false` 关闭自动把 UAC 弹窗切到普通桌面 |
| `httpsPort` | 可选，直连 HTTPS 端口，默认 9443 |
| `uploadDir` | 可选，玩家上传文件的保存目录，默认 `<用户目录>/Downloads/CloudPlayUploads`；可改成任意绝对路径，例如 `D:/download` |

---

## 命令指示符与远程开机

### 命令指示符（手机端独立终端）

首页第三个标签页「设置」中提供 **命令指示符** 入口（CMD / PowerShell）。打开后是一个独立的终端页面：黑色背景、等宽字体、顶部返回/切换 shell/收起工具栏，底部是快捷按键栏（`↑ ↓ ← →`、`Ctrl+C`、`Ctrl` 前缀键、历史命令面板、呼出键盘与收起按钮），输入行支持中文输入法与左右移动光标。

实现方式与串流完全独立：

- 独立 WebSocket 通道 `/ws/terminal?shell=cmd|powershell`（鉴权与玩家端一致：本机或 `accessKey`；口令通过 `?key=` 传递，因为浏览器 WebSocket 不能自定义请求头）。
- 每个连接启动一个持久 shell 进程（PowerShell 用 `-EncodedCommand` 运行一段文本 REPL 脚本，设置 UTF-8 输入输出编码并按行读取执行；CMD 使用系统控制台代码页，中文输出/输入均可正常显示）。提示符靠随机 marker 识别当前目录。
- `Ctrl+C` 通过结束并重启 shell 进程实现（保留上一次所在目录），不会影响主机上的其它进程。
- 只传终端文本，不截屏、不抓取画面，也不依赖显卡/视频编码器，适合在带宽很差时排障或执行脚本。
- 会话数上限（`terminal.maxSessions`）、空闲超时（`terminal.idleTimeoutMs`）与开关（`terminal.enabled` / `allowCmd` / `allowPowerShell` / `cwd`）可在管理台或 `config.json` 调整；服务关闭或客户端返回时 `taskkill /T /F` 清理整个进程树。

> 安全提示：终端以服务端进程的当前用户权限运行，玩家可执行该用户能执行的任意命令。
> **请务必设置不易猜的 `accessKey`，只把入口发给你信任的人**；不需要该功能时在管理台关闭即可。

### 远程开机（Wake-on-LAN）

- **智能开机逻辑**（Android App、PC 客户端、玩家端「设置 → 远程开机 → 唤醒主机」共用同一套判断）：
  1. 先判断**发起者是否与主机在同一局域网**（按本机物理网卡掩码与主机缓存的局域网 IP 比对网段）→ 是则直接发送 Magic Packet；
  2. 不在同一局域网 → 检查 **Tailscale 在线设备**（主机 `/api/wol` 返回的 `peers` 列表 + 本机 `tailscale status` 在线节点），逐个请求对端的 `GET /api/wol/relay-info`，找到**与主机在同一局域网**的设备后，调用其 `POST /api/wol/relay` 由该设备代为广播 Magic Packet；
  3. 所有在线设备都不与主机在同一局域网 → 提示 **「无设备和电脑在同一局域网」**。
- 主机侧接口：
  - `GET /api/wol` 返回当前生效的 MAC / 广播地址 / 端口（留空字段会自动探测本机主网卡），以及 `lanIps`（主机物理网卡局域网 IP 列表）、`relay`（是否允许中继）、`peers`（Tailscale 在线设备 `{ ip, name, dns, os, curAddr }`，30 秒缓存）；
  - `POST /api/wol` 由主机发送 Magic Packet；`POST /api/wol/config` 可保存玩家端在设置页填写的 MAC / 广播 / 端口 / 是否允许中继（需要口令）；
  - `GET /api/wol/relay-info` 返回 `{ ok, relay, name, lanIps, broadcast }`；`POST /api/wol/relay`（`{ mac, port }`）由本机网卡广播发送 Magic Packet。这两个中继接口**不校验访问口令**（发起者并不知道中继设备的访问口令），只能用于发送 Wake-on-LAN 广播包，不会返回或泄露其他数据；`wol.relay = false` 时拒绝中继。
- 中继设备来源：**PC 客户端（Electron）** 启动时会在本机 `8765` 端口开启一个极简中继 HTTP 服务（仅实现上面两个接口，端口被占用时自动忽略，例如本机同时运行主机服务端）；主机服务端同样实现了这两个接口。也就是说，想跨网络唤醒主机，需要主机所在局域网里至少有一台在线且运行 FIREFLY 电脑玩家端 / 主机服务端的设备。
- 玩家端「设置 → 远程开机」可填写目标 MAC、广播地址、UDP 端口并保存；该配置（含主机 `lanIps` 与 Tailscale 在线设备 `peers`）会缓存到浏览器 `localStorage`，同时通过 `FireflyNative.saveWolConfig()` / `saveWolExtra()` 写入 Android App 的 SharedPreferences，PC 客户端则通过 `window.cloudplay.saveWolConfig()` 写入客户端配置文件（`config.json` 的 `wol` 字段）。
- **物理限制**：主机完全关机后，主机上的 Node 服务并不在运行，纯浏览器页面无法在主机离线时被加载或向局域网发包。因此：
  - 网页端只能在主机在线时发送唤醒包（如远程重启后、定时关机后页面仍打开的情况）；
  - **Android App** 在主机离线错误页提供「开启主机」按钮，按上述智能逻辑发送（`FireflyNative.wakeOnLan()`），成功后会提示是从手机直发还是经哪台设备转发，约 15 秒后自动重连；
  - **PC 客户端（Electron）** 在无法连接主机时显示连接设置页，点击「开启主机」按上述智能逻辑发送（`client/main.js` 的 `wakeHostSmart()`），成功约 25 秒后自动重连；若此前从未连接成功过（尚未缓存网卡信息），页面会提示先连接一次并在「设置 → 远程开机」保存配置。
- 需要主板 BIOS 与网卡驱动开启 Wake-on-LAN（通常是有线网卡），且**实际发包的设备**（发起者本机或中继设备）必须与主机处于同一局域网/VLAN 广播域；Windows 侧建议关闭「快速启动」，并确认 `powercfg /devicequery wake_armed` 列表里有该网卡。

---

## 网络访问方式

### 局域网

玩家和主机在同一局域网时，直接访问：

```text
http://<主机局域网IP>:8765/
```

例如 `http://192.168.1.10:8765/`。页面会自动跳到该 IP 的 HTTPS 直连端口（9443，自签证书），不经过 Tailscale。

**内网优先自动切换**：通过 Tailscale 域名打开玩家端时，服务端会在 `/api/ping` 下发本机局域网地址（`lanUrls`）。玩家端探测到内网可达后会自动切到 `https://<主机局域网IP>:9443/` 直连（设置面板「连接方式」显示「当前：内网直连」），离开同一 Wi-Fi 时自动回退到 Tailscale。也可以在设置 → 连接方式里手动选择「自动 / 内网直连 / Tailscale」。Android 客户端已允许私有地址的自签证书，其它域名仍严格校验证书。

### Tailscale（推荐远程使用）

主机和玩家设备都加入同一个 Tailscale 网络后：

```powershell
tailscale up
tailscale serve --bg 8765
```

服务端会自动检测 `tailscale serve` 配置，在管理台生成 HTTPS 地址和二维码。也可以直接访问：

```text
http://<主机Tailscale IP>:8765/
```

如果要启用 WebTransport，需要 Tailscale 证书：

```powershell
tailscale cert <设备名>.<tailnet>.ts.net
# 把生成的 .crt / .key 放到 host/certs/ts.crt 和 host/certs/ts.key
```

### IPv6 / 直连 HTTPS

服务端会在 `9443` 启动一个自签 HTTPS 服务（需要 `host/certs/direct.crt|key`，首次启动可用 openssl 自动生成）。适合主机和玩家都有公网 IPv6 的场景：

```text
https://[<主机IPv6>]:9443/
```

自签证书需要玩家端手动信任；更推荐 Tailscale，避免证书和防火墙问题。

### WebTransport

- 需要 `host/certs/ts.crt|key`，且证书 DNS 名与访问域名一致。
- 需要放行 UDP 8766。
- 启动失败、证书缺失或客户端不支持时，前端会自动回退 WebSocket，不影响使用。

---

## 管理台

地址：`http://127.0.0.1:8765/admin.html`（也支持 `/admin`）。

**只能在本机 `127.0.0.1` 打开**，远程访问会被拒绝。

管理台可以：

- 查看服务运行时长、当前游戏、在线玩家、当前模式、采集源、编码帧率；
- 添加 / 编辑 / 删除 / 启用游戏白名单，扫描文件夹批量添加；
- 调整分辨率、帧率、码率、主机光标；
- 设置玩家访问口令；
- 设置「控制电脑」开关、令牌、可选密码；
- 设置「命令指示符」开关、允许的 shell（CMD / PowerShell）、起始目录、最大并发会话数、空闲超时；
- 设置「远程开机」开关、目标 MAC、广播地址、UDP 端口，一键填入检测到的主机网卡，并可发送测试唤醒包；
- 查看运行日志；
- 生成玩家入口二维码；
- 诊断开关：虚拟 HID 启停（`/api/admin/vhid`）。

---

## 客户端

### 浏览器

直接用手机/电脑浏览器打开玩家地址即可，无需安装。

### Android APK

- **直接下载**：[`FIREFLY.apk` v1.0.0](https://github.com/firefly575/remotedesktop/releases/download/v1.0.0/FIREFLY.apk)（见[客户端下载](#客户端下载预构建)）。
- **自行构建**：源码在 `android/`，构建脚本是 `android/build_apk.sh`（不依赖 Gradle，直接用 Android SDK build-tools 打包）。

需要：

- Android SDK（build-tools 36.0.0、platform android-35）
- JDK 17+
- 在 `android/build.local.env` 中填写本机路径（该文件已被 `.gitignore` 忽略，**不要提交**）：

```bash
ANDROID_SDK="D:/Android/Sdk"
JAVA_HOME="C:/Program Files/Java/jdk-17"
FIREFLY_KS_PASS="你自己的签名密码"
```

  不填时会退回脚本里的占位路径 `C:/Android/Sdk` 和 `C:/Program Files/Java/jdk-17`，需要按实际环境修改或写入上面的本地文件。

```bash
bash android/build_apk.sh            # 只生成 dist/FIREFLY.apk
bash android/build_apk.sh --install  # 构建并通过 adb 安装
```

> `android/firefly.keystore` 未提交到仓库（已列入 `.gitignore`）；首次构建时脚本会用 `FIREFLY_KS_PASS` 自动生成。请务必把它改成一个自己的密码（默认值只是占位符）。

### Electron 桌面客户端

- **直接下载**：[`FIREFLY-PC-Player-1.0.0.exe` v1.0.0](https://github.com/firefly575/remotedesktop/releases/download/v1.0.0/FIREFLY-PC-Player-1.0.0.exe)（见[客户端下载](#客户端下载预构建)）。
- **自行构建**：

```powershell
cd client
npm install
npm start          # 开发运行
npm run dist       # 打包 portable exe 到 client/dist
```

客户端启动后填写主机地址（局域网 IP / Tailscale IP / 域名）即可。主机无法连接时（服务端地址错误、Tailscale 未连通或主机已关机）会进入连接设置页：可修改地址，也可在已缓存主机网卡信息后点「开启主机」通过 Wake-on-LAN 唤醒主机（与主机同局域网时由本机直接发送；否则自动寻找与主机同一局域网的 Tailscale 在线设备代为转发，找不到则提示「无设备和电脑在同一局域网」）。

---

## 开机自启

仓库提供 `host/install_autostart.ps1`，会注册计划任务 `FIREFLY-CloudPlay-Server`：

- 当前用户登录后 5 秒启动；
- 以最高权限运行，不弹 UAC；
- 隐藏窗口运行 `host/autostart_server.vbs`；
- 日志写入 `host/logs/server.log`；
- 异常退出后最多重试 3 次。

脚本会自动使用自身所在的 `host` 目录，无需修改路径。**以管理员身份**运行：

```powershell
powershell -ExecutionPolicy Bypass -File host\install_autostart.ps1
```

卸载：

```powershell
powershell -ExecutionPolicy Bypass -File host\uninstall_autostart.ps1
```

---

## 常见问题

### 启动游戏后黑屏 / 一直“正在启动游戏”

- 检查 `exe` 是否是绝对路径、文件是否存在。
- 如果 `exe` 是启动器，游戏本体是另一个进程：把 `exe` 直接指向本体，或用 `tokens` 指定本体窗口关键词。
- 服务端是否以管理员身份运行？部分游戏/启动器需要。
- 游戏窗口是否最小化？采集按屏幕坐标抓取，最小化会黑屏。
- 虚拟屏模式是否安装了 MttVDD？未安装时 `target=virtual` 会报错。

### 鼠标/键盘没反应

- 服务端需要管理员权限才能注入输入。
- 如果安装了 OpenUUYC 虚拟 HID 驱动，确认设备 `\\.\OpenUUYCInput` 正常；也可以创建 `host/data/vhid.disabled` 文件强制回退 `SendInput` 对比。
- 远程控制模式需要先通过令牌验证；游戏模式不需要桌面令牌。

### 没有声音

- 确认执行过 `cd client && npm install`（`audiocap` 依赖这里的 `electron.exe`）。
- 检查 `host/config.json` 的 `audio.enabled` 是否为 `true`。
- 查看 `host/data/audiocap.log`。
- `audio.muteLocal=true` 时主机本地会静音，这是正常行为。

### WebTransport 不生效

- 没有 `host/certs/ts.crt|key` 时会自动回退 WebSocket，这是正常的。
- 检查 UDP 8766 是否放行。
- 证书 DNS 名必须和访问域名一致。
- 客户端不支持 WebTransport 时也会回退。

### 端口被占用

```powershell
netstat -ano | findstr :8765
```

结束占用进程，或修改 `config.json` 的 `port`。

### 虚拟屏未检测到

- 安装 MttVDD（或其他名称包含 `MttVDD` / `Virtual Display` 的虚拟显示器驱动）。
- 在 Windows 显示设置里确认虚拟显示器处于“扩展”状态。
- 服务端通过显示器名称/适配器名识别虚拟屏，名称不匹配时可能识别不到。

### 首页能打开，但进入串流很慢

- 优先确认连接路径：Tailscale 直连 > DERP 中继。
- 在主机上执行 `tailscale ping <玩家设备>`，看是 `via [IPv6]` 还是 `via DERP`。
- 降低分辨率/帧率/码率，或让主机走有线网络。
- 高 RTT 时服务端会自动降码率，但物理链路延迟无法消除。

---

## 安全注意事项

1. **务必设置 `accessKey`**。留空时，任何能访问 8765 端口的人都可以：
   - 查看游戏白名单；
   - 浏览主机所有盘符、下载任意文件（`/api/fs/*`）；
   - 上传文件到 `uploadDir`（默认 `<用户目录>/Downloads/CloudPlayUploads`）；
   - 打开「命令指示符」以服务端用户权限执行任意 CMD / PowerShell 命令（`/ws/terminal`），以及修改远程开机配置、发送唤醒包；
   - 查看主屏/虚拟屏上打开的窗口，把窗口在两块屏幕间移动，或结束这些窗口对应的软件进程（`/api/windows*`）。
2. **管理台只在本机开放**（`127.0.0.1`），不要把管理台反代到公网。
3. **控制电脑令牌独立于访问口令**。密码留空时只校验令牌；建议设置一个不易猜的令牌。
4. **不要直接把 8765 映射到公网**。优先使用 Tailscale、IPv6 防火墙白名单或反向代理 + 认证。
5. **不要提交以下内容到 Git**：
   - `host/certs/`（证书私钥）
   - `android/*.keystore`（签名私钥）
   - `host/data/`（日志、上传文件、游戏列表）
   - `host/bin/ffmpeg.exe`、`host/drivers/`（大二进制/第三方驱动）
   - 任何包含真实密码、令牌、公网 IP 的交接文档
6. 仓库的 `.gitignore` 已经排除了上述内容；新增敏感文件时请先确认不会被 `git add`。

---

## 开发与构建

### 服务端

```powershell
node host\server.js
# 指定端口
node host\server.js --port 9000
```

### 玩家端

`web/` 是纯静态页面，修改后刷新即可；`app.js` / `admin.js` 没有构建步骤。

### Android

见 [Android APK](#android-apk)。

### Electron

见 [Electron 桌面客户端](#electron-桌面客户端)。

---

## 许可证

仓库根目录的 `LICENSE` 为 **GNU Affero General Public License v3.0（AGPL-3.0）**。使用、修改和分发请遵守该许可证。
