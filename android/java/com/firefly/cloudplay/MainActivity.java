package com.firefly.cloudplay;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.text.InputType;
import android.text.TextUtils;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.SslErrorHandler;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.Toast;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Enumeration;
import java.util.List;

/**
 * FIREFLY 云游戏 · 手机端（Android WebView 壳）
 * 加载主机端玩家轻端页面；支持视频解码（WebCodecs）、触控键鼠、文件上传（选择器）与文件下载（系统下载管理器）。
 */
public class MainActivity extends Activity {
    // 默认占位地址：首次使用请在 App 内填写自己的主机地址（HTTPS 安全上下文才启用 WebCodecs）
    private static final String DEFAULT_URL = "https://127.0.0.1:9443/";
    private static final String PREFS = "firefly";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_WOL_MAC = "wol_mac";
    private static final String KEY_WOL_BROADCAST = "wol_broadcast";
    private static final String KEY_WOL_PORT = "wol_port";
    private static final String KEY_WOL_LAN = "wol_lan_ips";
    private static final String KEY_WOL_PEERS = "wol_peers";
    private static final int REQ_FILE = 1001;
    private static final int BG_COLOR = 0xFF070B16;

    private SharedPreferences prefs;
    private String currentUrl = "";

    private WebView webView;
    private FrameLayout root;
    private View customView;
    private FrameLayout customWrapper;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private ValueCallback<Uri[]> filePathCallback;
    private boolean nativeFullscreen = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setStatusBarColor(BG_COLOR);
        getWindow().setNavigationBarColor(BG_COLOR);

        root = new FrameLayout(this);
        root.setBackgroundColor(BG_COLOR);
        WebView.setWebContentsDebuggingEnabled(true);

        webView = new WebView(this);
        webView.setBackgroundColor(BG_COLOR);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        // 注入原生桥：网页通过 window.FireflyNative 控制横屏/全屏与软键盘
        webView.addJavascriptInterface(new NativeBridge(), "FireflyNative");
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        if (Build.VERSION.SDK_INT >= 26) {
            try { s.setSafeBrowsingEnabled(false); } catch (Throwable ignored) { }
        }
        String ua = s.getUserAgentString();
        if (ua != null && !ua.contains("Mobile")) {
            s.setUserAgentString(ua + " Mobile");
        }

        CookieManager.getInstance().setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) {
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        }

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri == null ? "" : String.valueOf(uri.getScheme());
                if ("firefly".equals(scheme)) {
                    if ("wake".equals(uri.getHost())) {
                        wakeHostFromErrorPage();
                        return true;
                    }
                    showSetupDialog();
                    return true;
                }
                if ("http".equals(scheme) || "https".equals(scheme)) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                // 内网直连使用主机自签 HTTPS 证书（192.168/10/172.16-31 私有地址），允许继续；
                // 其它域名仍然严格校验证书。
                String url = error != null && error.getUrl() != null ? error.getUrl() : "";
                String host = "";
                try { host = Uri.parse(url).getHost(); } catch (Exception ignored) { }
                if (isPrivateHost(host) || isPrivateHost(hostOf(currentUrl))) {
                    handler.proceed();
                    return;
                }
                handler.cancel();
                if (url.startsWith("http")) currentUrl = url;
                showErrorPage("证书校验失败：" + url);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) currentUrl = url;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    try {
                        String failUrl = request.getUrl() == null ? "" : request.getUrl().toString();
                        if (failUrl.startsWith("http")) currentUrl = failUrl;
                    } catch (Exception ignored) { }
                    CharSequence desc = error == null ? "" : error.getDescription();
                    showErrorPage(desc == null ? "" : desc.toString());
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), REQ_FILE);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                customWrapper = new FrameLayout(MainActivity.this);
                customWrapper.setBackgroundColor(Color.BLACK);
                customWrapper.addView(view, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                root.addView(customWrapper, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                applyImmersive(true);
            }

            @Override
            public void onHideCustomView() {
                hideCustomViewInternal();
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                try {
                    String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    if (mimetype != null && mimetype.length() > 0) req.setMimeType(mimetype);
                    req.addRequestHeader("User-Agent", userAgent);
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null && cookie.length() > 0) req.addRequestHeader("Cookie", cookie);
                    req.setTitle(fileName);
                    req.setDescription("FIREFLY 文件下载");
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    if (dm != null) dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "开始下载：" + fileName + "（保存到手机 Download 目录）", Toast.LENGTH_LONG).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "下载失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            }
        });

        prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String url = "";
        try {
            if (getIntent() != null && getIntent().getStringExtra("url") != null) {
                String custom = getIntent().getStringExtra("url");
                if (custom.startsWith("http://") || custom.startsWith("https://")) url = custom;
            }
        } catch (Exception ignored) { }
        if (url.isEmpty()) {
            try { url = prefs.getString(KEY_SERVER_URL, ""); } catch (Exception ignored) { url = ""; }
        }
        if (url == null || url.isEmpty()) url = DEFAULT_URL;
        if (isSetupPlaceholder(url)) {
            // 首次安装（还没有保存过主机地址）：直接弹框让用户填主机地址
            currentUrl = url;
            showSetupDialog();
        } else {
            loadServerUrl(url);
        }
    }

    private static String hostOf(String url) {
        if (url == null) return "";
        try { String h = Uri.parse(url).getHost(); return h == null ? "" : h; } catch (Exception ignored) { return ""; }
    }

    private static boolean isSetupPlaceholder(String url) {
        if (url == null) return true;
        String h = hostOf(url);
        return h.isEmpty() || h.equals("127.0.0.1") || h.equalsIgnoreCase("localhost");
    }

    /** 私有/本机地址（内网直连用自签 HTTPS 证书，允许 WebView 继续加载） */
    private static boolean isPrivateHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase();
        if (h.equals("localhost") || h.equals("127.0.0.1") || h.equals("::1")) return true;
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("^(\\d+)\\.(\\d+)\\.(\\d+)\\.(\\d+)$").matcher(h);
        if (!m.matches()) return false;
        int a = Integer.parseInt(m.group(1));
        int b = Integer.parseInt(m.group(2));
        return (a == 192 && b == 168) || a == 10 || (a == 172 && b >= 16 && b <= 31);
    }

    private static String normalizeServerUrl(String raw) {
        String u = raw == null ? "" : raw.trim();
        if (u.isEmpty()) return "";
        if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
        try {
            Uri uri = Uri.parse(u);
            String host = uri.getHost();
            if ("https".equals(uri.getScheme()) && host != null
                    && host.matches("\\d+\\.\\d+\\.\\d+\\.\\d+") && uri.getPort() < 0) {
                u = u.replaceFirst("^(https://[^/]+)", "$1:9443");
            }
        } catch (Exception ignored) { }
        if (!u.endsWith("/")) u = u + "/";
        return u;
    }

    private void loadServerUrl(String raw) {
        String url = normalizeServerUrl(raw);
        if (url.isEmpty()) return;
        currentUrl = url;
        try { prefs.edit().putString(KEY_SERVER_URL, url).apply(); } catch (Exception ignored) { }
        if (webView != null) webView.loadUrl(url);
    }

    private void showSetupDialog() {
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://192.168.x.x:9443/ 或 https://xxx.ts.net/");
        String cur = "";
        try { cur = prefs == null ? "" : prefs.getString(KEY_SERVER_URL, ""); } catch (Exception ignored) { }
        if (cur.isEmpty() && !isSetupPlaceholder(currentUrl)) cur = currentUrl;
        input.setText(cur);
        new AlertDialog.Builder(this)
                .setTitle("设置主机地址")
                .setMessage("填写主机端地址：同一 Wi-Fi 下填内网地址 https://192.168.x.x:9443/；外网用 Tailscale 的 https://xxx.ts.net/")
                .setView(input)
                .setPositiveButton("保存并连接", (d, w) -> {
                    String u = normalizeServerUrl(input.getText() == null ? "" : input.getText().toString());
                    if (u.isEmpty()) { showSetupDialog(); return; }
                    loadServerUrl(u);
                })
                .setNegativeButton("取消", null)
                .setCancelable(true)
                .show();
    }

    /**
     * JS 桥：Android WebView 里网页的 requestFullscreen / screen.orientation.lock 在部分机型（如华为 WebView）
     * 不生效，且异步 focus() 不会弹出软键盘，因此由原生侧接管。
     */
    private final class NativeBridge {
        @JavascriptInterface
        public void enterFullscreen() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    nativeFullscreen = true;
                    try {
                        // SENSOR_LANDSCAPE：横屏并允许 180° 翻转，避免手持方向相反时画面倒置
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
                    } catch (Throwable ignored) { }
                    applyImmersive(true);
                }
            });
        }

        @JavascriptInterface
        public void exitFullscreen() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    nativeFullscreen = false;
                    try {
                        // 返回游戏选择页/首页时锁定竖屏（UNSPECIFIED 会跟随手机传感器/自动旋转变成横屏）
                        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
                    } catch (Throwable ignored) { }
                    applyImmersive(false);
                }
            });
        }

        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    showSoftKeyboard();
                }
            });
        }

        @JavascriptInterface
        public void hideKeyboard() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    hideSoftKeyboard();
                }
            });
        }

        /** 缓存远程开机配置（设置页读取 /api/wol 后调用），主机离线时错误页可直接从手机发唤醒包 */
        @JavascriptInterface
        public void saveWolConfig(String mac, String broadcast, String port) {
            try {
                if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                String norm = normalizeMac(mac);
                String bc = isValidIpv4(broadcast) ? broadcast.trim() : "";
                int p = 9;
                try {
                    int v = Integer.parseInt(String.valueOf(port).trim());
                    if (v >= 1 && v <= 65535) p = v;
                } catch (Exception ignored) { }
                SharedPreferences.Editor ed = prefs.edit();
                if (!norm.isEmpty()) ed.putString(KEY_WOL_MAC, norm);
                ed.putString(KEY_WOL_BROADCAST, bc);
                ed.putInt(KEY_WOL_PORT, p);
                ed.apply();
            } catch (Throwable ignored) { }
        }

        /** 缓存主机的局域网信息与 Tailscale 在线设备列表（用于判断是否同局域网 / 寻找可转发开机的设备） */
        @JavascriptInterface
        public void saveWolExtra(String json) {
            try {
                if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                JSONObject o = new JSONObject(String.valueOf(json == null ? "{}" : json));
                JSONArray lan = o.optJSONArray("lanIps");
                List<String> lanList = new ArrayList<String>();
                if (lan != null) {
                    for (int i = 0; i < lan.length(); i++) {
                        String ip = lan.optString(i, "").trim();
                        if (isValidIpv4(ip) && !lanList.contains(ip)) lanList.add(ip);
                    }
                }
                JSONArray peers = o.optJSONArray("peers");
                JSONArray cleanPeers = new JSONArray();
                if (peers != null) {
                    for (int i = 0; i < peers.length(); i++) {
                        JSONObject p = peers.optJSONObject(i);
                        if (p == null) continue;
                        String ip = p.optString("ip", "").trim();
                        if (!isValidIpv4(ip)) continue;
                        JSONObject cp = new JSONObject();
                        cp.put("ip", ip);
                        cp.put("name", p.optString("name", ""));
                        cleanPeers.put(cp);
                    }
                }
                SharedPreferences.Editor ed = prefs.edit();
                ed.putString(KEY_WOL_LAN, new JSONArray(lanList).toString());
                ed.putString(KEY_WOL_PEERS, cleanPeers.toString());
                ed.apply();
            } catch (Throwable ignored) { }
        }

        /** 智能远程开机：同局域网直接广播；否则寻找 Tailscale 在线设备中与主机同一局域网的设备代为转发 */
        @JavascriptInterface
        public String wakeOnLan(String mac, String broadcast, String port) {
            String m = normalizeMac(mac);
            String b = broadcast == null ? "" : broadcast.trim();
            try {
                if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                if (m.isEmpty()) m = prefs.getString(KEY_WOL_MAC, "");
                if (b.isEmpty()) b = prefs.getString(KEY_WOL_BROADCAST, "");
                int p = 0;
                try {
                    p = Integer.parseInt(String.valueOf(port).trim());
                } catch (Exception ignored) { }
                if (p < 1 || p > 65535) p = prefs.getInt(KEY_WOL_PORT, 9);
                return wakeHostSmart(m, b, String.valueOf(p));
            } catch (Throwable e) {
                return "{\"ok\":false,\"error\":\"发送失败\"}";
            }
        }

        /** 读取本机缓存的远程开机配置（JSON 字符串） */
        @JavascriptInterface
        public String getWolConfig() {
            try {
                if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                JSONObject o = new JSONObject();
                o.put("mac", prefs.getString(KEY_WOL_MAC, ""));
                o.put("broadcast", prefs.getString(KEY_WOL_BROADCAST, ""));
                o.put("port", prefs.getInt(KEY_WOL_PORT, 9));
                return o.toString();
            } catch (Throwable e) {
                return "{}";
            }
        }
    }

    // ---------------------------------------------------------------- 远程开机（Wake-on-LAN）

    /** 规范化 MAC：接受 aa:bb:cc:dd:ee:ff / aa-bb-.. / aabbccddeeff；非法返回空串 */
    private static String normalizeMac(String raw) {
        if (raw == null) return "";
        String hex = raw.replaceAll("[^0-9A-Fa-f]", "").toLowerCase();
        if (hex.length() != 12 || hex.equals("000000000000") || hex.equals("ffffffffffff")) return "";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < 12; i += 2) {
            if (i > 0) sb.append(':');
            sb.append(hex, i, i + 2);
        }
        return sb.toString();
    }

    private static boolean isValidIpv4(String raw) {
        if (raw == null) return false;
        String s = raw.trim();
        if (!s.matches("^\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$")) return false;
        String[] parts = s.split("\\.");
        for (String p : parts) {
            try {
                int n = Integer.parseInt(p);
                if (n < 0 || n > 255) return false;
            } catch (Exception e) {
                return false;
            }
        }
        return true;
    }

    /** 构造 102 字节 Magic Packet：6 字节 0xFF + 16 次重复 MAC */
    private static byte[] buildMagicPacket(String mac) {
        String norm = normalizeMac(mac);
        if (norm.isEmpty()) return null;
        byte[] packet = new byte[102];
        Arrays.fill(packet, 0, 6, (byte) 0xFF);
        String[] parts = norm.split(":");
        for (int i = 0; i < 16; i++) {
            for (int j = 0; j < 6; j++) {
                packet[6 + i * 6 + j] = (byte) Integer.parseInt(parts[j], 16);
            }
        }
        return packet;
    }

    /** 发送 Magic Packet（广播地址 + 255.255.255.255 兜底，重复 3 次，间隔 90ms），返回 JSON 结果 */
    private static String sendWol(String macRaw, String broadcastRaw, String portRaw) {
        JSONObject out = new JSONObject();
        try {
            String mac = normalizeMac(macRaw);
            if (mac.isEmpty()) {
                out.put("ok", false);
                out.put("error", "MAC 地址格式不正确");
                return out.toString();
            }
            int port = 9;
            try {
                int v = Integer.parseInt(String.valueOf(portRaw).trim());
                if (v >= 1 && v <= 65535) port = v;
            } catch (Exception ignored) { }
            List<String> targets = new ArrayList<String>();
            String b = broadcastRaw == null ? "" : broadcastRaw.trim();
            if (isValidIpv4(b)) targets.add(b);
            if (!targets.contains("255.255.255.255")) targets.add("255.255.255.255");
            byte[] packet = buildMagicPacket(mac);
            if (packet == null) {
                out.put("ok", false);
                out.put("error", "无法构造唤醒包");
                return out.toString();
            }
            int packets = 0;
            String lastErr = "";
            DatagramSocket sock = new DatagramSocket();
            try {
                sock.setBroadcast(true);
                for (int r = 0; r < 3; r++) {
                    for (String t : targets) {
                        try {
                            DatagramPacket dp = new DatagramPacket(packet, packet.length, InetAddress.getByName(t), port);
                            sock.send(dp);
                            packets++;
                        } catch (Throwable e) {
                            lastErr = e.getMessage() == null ? e.toString() : e.getMessage();
                        }
                    }
                    if (r < 2) {
                        try { Thread.sleep(90); } catch (InterruptedException ignored) { }
                    }
                }
            } finally {
                try { sock.close(); } catch (Exception ignored) { }
            }
            if (packets <= 0) {
                out.put("ok", false);
                out.put("error", lastErr.isEmpty() ? "发送失败（请检查手机与主机是否在同一局域网）" : lastErr);
                return out.toString();
            }
            JSONArray arr = new JSONArray();
            for (String t : targets) arr.put(t);
            out.put("ok", true);
            out.put("mac", mac);
            out.put("targets", arr);
            out.put("port", port);
            out.put("packets", packets);
            return out.toString();
        } catch (Throwable e) {
            try {
                out.put("ok", false);
                out.put("error", e.getMessage() == null ? "发送失败" : e.getMessage());
            } catch (Exception ignored) { }
            return out.toString();
        }
    }

    // ---------------------------------------------------------------- 智能远程开机（局域网判断 + Tailscale 设备转发）

    /** 把 IPv4 字符串转成 32 位无符号数值（非法返回 0） */
    private static long ipv4ToLong(String ip) {
        try {
            String[] p = String.valueOf(ip).trim().split("\\.");
            if (p.length != 4) return 0;
            long n = 0;
            for (int i = 0; i < 4; i++) n = (n << 8) | (Integer.parseInt(p[i]) & 0xFF);
            return n & 0xFFFFFFFFL;
        } catch (Exception e) {
            return 0;
        }
    }

    /** 前缀长度 → 点分十进制掩码 */
    private static String prefixToMask(int pl) {
        long m = pl <= 0 ? 0L : (pl >= 32 ? 0xFFFFFFFFL : ((0xFFFFFFFFL << (32 - pl)) & 0xFFFFFFFFL));
        return ((m >>> 24) & 255) + "." + ((m >>> 16) & 255) + "." + ((m >>> 8) & 255) + "." + (m & 255);
    }

    /** 本机物理局域网网卡（排除回环 / VPN / 蜂窝）的 IPv4 与掩码 */
    private static List<String[]> localIpv4List() {
        List<String[]> out = new ArrayList<String[]>();
        try {
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            if (ifs == null) return out;
            while (ifs.hasMoreElements()) {
                NetworkInterface nif = ifs.nextElement();
                if (nif == null || !nif.isUp() || nif.isLoopback()) continue;
                String name = nif.getName() == null ? "" : nif.getName().toLowerCase();
                if (name.matches("^(tun|tap|tailscale|rmnet|ccmni|pdp|ppp|dummy|sit|ip6tnl).*")) continue;
                if (name.contains("tailscale") || name.contains("vpn")) continue;
                List<InterfaceAddress> addrs = nif.getInterfaceAddresses();
                if (addrs == null) continue;
                for (InterfaceAddress ia : addrs) {
                    if (ia == null || ia.getAddress() == null) continue;
                    if (!(ia.getAddress() instanceof Inet4Address)) continue;
                    String ip = ia.getAddress().getHostAddress();
                    if (ip == null) continue;
                    int pct = ip.indexOf('%');
                    if (pct >= 0) ip = ip.substring(0, pct);
                    if (!isValidIpv4(ip) || ip.startsWith("169.254.")) continue;
                    int pl = ia.getNetworkPrefixLength();
                    if (pl < 1 || pl > 32) continue;
                    out.add(new String[]{ ip, prefixToMask(pl) });
                }
            }
        } catch (Throwable ignored) { }
        return out;
    }

    /** 本机是否与主机在同一局域网（按本机网卡掩码判断主机任一局域网 IP 是否同网段） */
    private static boolean isLocalOnSameLan(List<String> hostLanIps) {
        if (hostLanIps == null || hostLanIps.isEmpty()) return false;
        List<String[]> locals = localIpv4List();
        for (String[] l : locals) {
            long lN = ipv4ToLong(l[0]);
            long mN = ipv4ToLong(l[1]);
            if (mN == 0) continue;
            for (String h : hostLanIps) {
                if (!isValidIpv4(h)) continue;
                if ((lN & mN) == (ipv4ToLong(h) & mN)) return true;
            }
        }
        return false;
    }

    /** 取 IPv4 前三段（常见家庭/办公 /24 网段） */
    private static String lan3(String ip) {
        String s = ip == null ? "" : ip.trim();
        int idx = s.lastIndexOf('.');
        return idx > 0 ? s.substring(0, idx) : s;
    }

    /** 两个局域网 IP 列表是否属于同一网段（按前三段判断） */
    private static boolean sameLan3(List<String> a, List<String> b) {
        if (a == null || b == null) return false;
        for (String x : a) {
            if (!isValidIpv4(x)) continue;
            for (String y : b) {
                if (!isValidIpv4(y)) continue;
                if (lan3(x).equals(lan3(y))) return true;
            }
        }
        return false;
    }

    /** 通过 Tailscale 访问对端 8765 端口的局域网中继接口（失败返回 null） */
    private static JSONObject relayJson(String ip, String method, String path, JSONObject body, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL u = new URL("http://" + ip + ":8765" + path);
            conn = (HttpURLConnection) u.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Accept", "application/json");
            if (body != null) {
                byte[] payload = body.toString().getBytes("UTF-8");
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(payload.length);
                OutputStream os = conn.getOutputStream();
                try { os.write(payload); os.flush(); } finally { try { os.close(); } catch (Exception ignored) { } }
            }
            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (is == null) return null;
            StringBuilder sb = new StringBuilder();
            BufferedReader br = new BufferedReader(new InputStreamReader(is, "UTF-8"));
            try {
                String line;
                while ((line = br.readLine()) != null) {
                    sb.append(line);
                    if (sb.length() > 65536) break;
                }
            } finally {
                try { br.close(); } catch (Exception ignored) { }
            }
            String raw = sb.toString();
            if (raw.isEmpty()) return null;
            return new JSONObject(raw);
        } catch (Throwable e) {
            return null;
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Exception ignored) { } }
        }
    }

    /**
     * 智能远程开机：
     *   1. 发起者与主机在同一局域网 → 直接发送 Magic Packet；
     *   2. 不在同一局域网 → 检查缓存的 Tailscale 在线设备，找一台与主机同一局域网的设备代为转发；
     *   3. 都不满足 → 返回「无设备和电脑在同一局域网」。
     */
    private String wakeHostSmart(String macRaw, String broadcastRaw, String portRaw) {
        JSONObject out = new JSONObject();
        try {
            String mac = normalizeMac(macRaw);
            if (mac.isEmpty()) {
                out.put("ok", false);
                out.put("code", "no-mac");
                out.put("error", "MAC 地址格式不正确");
                return out.toString();
            }
            int port = 9;
            try {
                int v = Integer.parseInt(String.valueOf(portRaw).trim());
                if (v >= 1 && v <= 65535) port = v;
            } catch (Exception ignored) { }
            if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            List<String> hostLan = new ArrayList<String>();
            try {
                JSONArray arr = new JSONArray(prefs.getString(KEY_WOL_LAN, "[]"));
                for (int i = 0; i < arr.length(); i++) {
                    String ip = arr.optString(i, "").trim();
                    if (isValidIpv4(ip) && !hostLan.contains(ip)) hostLan.add(ip);
                }
            } catch (Exception ignored) { }

            // 1) 同局域网直接发；没有缓存主机局域网信息时也按旧逻辑直接广播
            if (hostLan.isEmpty() || isLocalOnSameLan(hostLan)) {
                JSONObject r = new JSONObject(sendWol(mac, broadcastRaw, String.valueOf(port)));
                if (r.optBoolean("ok", false)) {
                    r.put("mode", "lan");
                    return r.toString();
                }
                if (hostLan.isEmpty()) return r.toString();
            }

            // 2) 在缓存的 Tailscale 在线设备中寻找与主机同一局域网的设备代为转发
            List<String[]> peers = new ArrayList<String[]>();
            List<String> seen = new ArrayList<String>();
            try {
                JSONArray arr = new JSONArray(prefs.getString(KEY_WOL_PEERS, "[]"));
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject p = arr.optJSONObject(i);
                    if (p == null) continue;
                    String ip = p.optString("ip", "").trim();
                    if (!isValidIpv4(ip) || seen.contains(ip)) continue;
                    seen.add(ip);
                    peers.add(new String[]{ ip, p.optString("name", "") });
                }
            } catch (Exception ignored) { }

            for (String[] peer : peers) {
                JSONObject info = relayJson(peer[0], "GET", "/api/wol/relay-info", null, 1600);
                if (info == null || !info.optBoolean("ok", false)) continue;
                if (info.has("relay") && !info.optBoolean("relay", true)) continue;
                List<String> peerLan = new ArrayList<String>();
                JSONArray pl = info.optJSONArray("lanIps");
                if (pl != null) {
                    for (int i = 0; i < pl.length(); i++) {
                        String ip = pl.optString(i, "").trim();
                        if (isValidIpv4(ip)) peerLan.add(ip);
                    }
                }
                if (!sameLan3(hostLan, peerLan)) continue;
                JSONObject body = new JSONObject();
                body.put("mac", mac);
                body.put("port", port);
                JSONObject r = relayJson(peer[0], "POST", "/api/wol/relay", body, 3500);
                if (r != null && r.optBoolean("ok", false)) {
                    String relayName = r.optString("relay", "");
                    if (relayName.isEmpty()) relayName = info.optString("name", "");
                    if (relayName.isEmpty()) relayName = peer[1];
                    if (relayName.isEmpty()) relayName = peer[0];
                    out.put("ok", true);
                    out.put("mode", "relay");
                    out.put("mac", mac);
                    out.put("relay", relayName);
                    out.put("targets", r.optJSONArray("targets") != null ? r.optJSONArray("targets") : new JSONArray());
                    out.put("port", r.optInt("port", port));
                    out.put("packets", r.optInt("packets", 0));
                    return out.toString();
                }
            }

            // 3) 所有在线设备都不与主机在同一局域网
            out.put("ok", false);
            out.put("code", "no-lan-peer");
            out.put("error", "无设备和电脑在同一局域网");
            return out.toString();
        } catch (Throwable e) {
            try {
                out.put("ok", false);
                out.put("error", e.getMessage() == null ? "发送失败" : e.getMessage());
            } catch (Exception ignored) { }
            return out.toString();
        }
    }

    /** 主机离线错误页：智能选择本机直发或经同一局域网的 Tailscale 设备转发，随后延时重连 */
    private void wakeHostFromErrorPage() {
        try {
            if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            final String mac = prefs.getString(KEY_WOL_MAC, "");
            final String bc = prefs.getString(KEY_WOL_BROADCAST, "");
            final int port = prefs.getInt(KEY_WOL_PORT, 9);
            if (normalizeMac(mac).isEmpty()) {
                Toast.makeText(this, "尚未缓存远程开机配置，请先连接主机并在「设置 → 远程开机」保存一次", Toast.LENGTH_LONG).show();
                return;
            }
            Toast.makeText(this, "正在寻找与主机同一局域网的设备发送唤醒包…", Toast.LENGTH_SHORT).show();
            final String target = currentUrl != null && !currentUrl.isEmpty() ? currentUrl : "";
            new Thread(new Runnable() {
                @Override public void run() {
                    final String res = wakeHostSmart(mac, bc, String.valueOf(port));
                    runOnUiThread(new Runnable() {
                        @Override public void run() {
                            boolean ok = false;
                            String err = "发送失败";
                            String mode = "";
                            String relay = "";
                            try {
                                JSONObject o = new JSONObject(res);
                                ok = o.optBoolean("ok", false);
                                err = o.optString("error", err);
                                mode = o.optString("mode", "");
                                relay = o.optString("relay", "");
                            } catch (Exception ignored) { }
                            if (ok) {
                                String tip = "relay".equals(mode)
                                        ? "已通过设备「" + (relay.isEmpty() ? "局域网中继" : relay) + "」转发唤醒包，等待主机开机后自动重连…"
                                        : "已从手机发送唤醒包，等待主机开机后自动重连…";
                                Toast.makeText(MainActivity.this, tip, Toast.LENGTH_LONG).show();
                                if (webView != null && !target.isEmpty()) {
                                    webView.postDelayed(new Runnable() {
                                        @Override public void run() {
                                            if (webView != null && !target.isEmpty()) webView.loadUrl(target);
                                        }
                                    }, 15000);
                                }
                            } else {
                                Toast.makeText(MainActivity.this, "开启主机失败：" + err, Toast.LENGTH_LONG).show();
                            }
                        }
                    });
                }
            }, "firefly-wol").start();
        } catch (Throwable e) {
            Toast.makeText(this, "开启主机失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void showSoftKeyboard() {
        if (webView == null) return;
        try {
            webView.setFocusable(true);
            webView.setFocusableInTouchMode(true);
            webView.requestFocus();
            final InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm == null) return;
            imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
            // 部分机型首次 showSoftInput 不生效，稍后补一次
            webView.postDelayed(new Runnable() {
                @Override public void run() {
                    if (webView == null) return;
                    try {
                        webView.requestFocus();
                        imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
                    } catch (Throwable ignored) { }
                }
            }, 180);
        } catch (Throwable ignored) { }
    }

    private void hideSoftKeyboard() {
        if (webView == null) return;
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(webView.getWindowToken(), 0);
        } catch (Throwable ignored) { }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        // 回到前台/弹窗关闭后恢复沉浸式全屏
        if (hasFocus && nativeFullscreen) applyImmersive(true);
    }

    private void applyImmersive(boolean on) {
        View decor = getWindow().getDecorView();
        if (on) {
            decor.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        } else {
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
        }
    }

    private void hideCustomViewInternal() {
        if (customView == null && customWrapper == null) return;
        if (customWrapper != null) {
            root.removeView(customWrapper);
            customWrapper = null;
        }
        customView = null;
        if (customViewCallback != null) {
            customViewCallback.onCustomViewHidden();
            customViewCallback = null;
        }
        applyImmersive(nativeFullscreen);
    }

    private void showErrorPage(String desc) {
        String target = currentUrl != null && !currentUrl.isEmpty() ? currentUrl : DEFAULT_URL;
        String wolMac = "";
        try {
            if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            wolMac = normalizeMac(prefs.getString(KEY_WOL_MAC, ""));
        } catch (Exception ignored) { }
        String wolHtml = "<a class='wake' href='firefly://wake'>开启主机</a>"
                + "<div class='wolhint'>" + (wolMac.isEmpty()
                    ? "首次使用前需先连接主机一次，并在「设置 → 远程开机」保存配置"
                    : "同局域网时直接从手机发送唤醒包；否则由与主机同一局域网的在线设备转发（目标 " + TextUtils.htmlEncode(wolMac) + "）") + "</div>";
        String html = "<!doctype html><html><head><meta charset='utf-8'>"
                + "<meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{background:#070b16;color:#e8edff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center}"
                + "div{max-width:82vw;padding:24px 0}p{color:#9aa8cc;font-size:14px;line-height:1.7;word-break:break-all}"
                + "a{display:inline-block;margin:18px 6px 0;padding:12px 26px;border-radius:12px;background:#6d8bff;color:#fff;text-decoration:none;font-weight:700}"
                + "a.ghost{background:#1a2440;color:#cbd6ff}a.wake{background:#1f9d6b;color:#fff}"
                + ".wolhint{margin-top:10px;color:#7f8fb5;font-size:12px;line-height:1.5;word-break:break-all}</style></head><body><div>"
                + "<h2>无法连接主机</h2><p>" + TextUtils.htmlEncode(target) + "<br>"
                + TextUtils.htmlEncode(desc) + "<br>请确认手机与主机在同一 Wi-Fi（内网直连）或已连接 Tailscale，且主机上的云游戏服务端正在运行。</p>"
                + "<a href='" + target + "'>重新连接</a>"
                + wolHtml
                + "<a class='ghost' href='firefly://setup'>修改主机地址</a></div></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int n = data.getClipData().getItemCount();
                        results = new Uri[n];
                        for (int i = 0; i < n; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{ data.getData() };
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (customView != null || customWrapper != null) {
            hideCustomViewInternal();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            try {
                root.removeView(webView);
                webView.destroy();
            } catch (Exception ignored) { }
            webView = null;
        }
        super.onDestroy();
    }
}
