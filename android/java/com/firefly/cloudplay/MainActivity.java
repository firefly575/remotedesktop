package com.firefly.cloudplay;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.text.InputType;
import android.text.TextUtils;
import android.util.Log;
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
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * FIREFLY 云游戏 · 手机端（Android WebView 壳）
 * 加载主机端玩家轻端页面；支持视频解码（WebCodecs）、触控键鼠、文件上传（选择器）与文件下载（系统下载管理器）。
 */
public class MainActivity extends Activity {
    // 默认占位地址：首次使用请在 App 内填写自己的主机地址（HTTPS 安全上下文才启用 WebCodecs）
    private static final String DEFAULT_URL = "https://127.0.0.1:9443/";
    private static final String PREFS = "firefly";
    private static final String KEY_SERVER_URL = "server_url";
    private static final String KEY_CONN_MODE = "conn_mode";
    private static final String KEY_TS_URL = "ts_url";
    private static final String KEY_PUB_URL = "pub_url";
    private static final String KEY_WOL_MAC = "wol_mac";
    private static final String KEY_WOL_BROADCAST = "wol_broadcast";
    private static final String KEY_WOL_PORT = "wol_port";
    private static final String KEY_WOL_LAN = "wol_lan_ips";
    private static final String KEY_WOL_PEERS = "wol_peers";
    private static final int REQ_FILE = 1001;

    private SharedPreferences prefs;
    private volatile String currentUrl = "";
    private String lastErrorDesc = "";
    private boolean setupPageOpen = false;
    private volatile boolean lanScanRunning = false;
    private volatile boolean autoConnectRunning = false;
    private static volatile SSLSocketFactory tlsAllSocketFactory;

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

        root = new FrameLayout(this);
        WebView.setWebContentsDebuggingEnabled(true);

        webView = new WebView(this);
        applyThemeColors();
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        // 注入原生桥：网页通过 window.FireflyNative 控制横屏/全屏与软键盘
        webView.addJavascriptInterface(new NativeBridge(), "FireflyNative");
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        // 「带转发」版本：启动局域网远程开机中继服务（监听 8765，为 Tailscale 上其他设备转发唤醒包）
        if (RelayService.isRelayEnabled(this)) {
            try {
                if (Build.VERSION.SDK_INT >= 33) {
                    try {
                        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, 1002);
                        }
                    } catch (Throwable ignored) { }
                }
                Intent relayIntent = new Intent(this, RelayService.class);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(relayIntent);
                else startService(relayIntent);
            } catch (Throwable ignored) { }
        }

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
                    showSetupPage();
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
                // 自签证书（内网 / Tailscale / 公网 IP 直连 9443，或当前配置的主机）允许继续；
                // 其它第三方域名仍然严格校验证书。
                String url = error != null && error.getUrl() != null ? error.getUrl() : "";
                String host = "";
                try { host = Uri.parse(url).getHost(); } catch (Exception ignored) { }
                String curHost = hostOf(currentUrl);
                if (isPrivateHost(host) || isPrivateHost(curHost) || isIpLiteral(host)
                        || (!host.isEmpty() && host.equalsIgnoreCase(curHost))) {
                    handler.proceed();
                    return;
                }
                handler.cancel();
                if (url.startsWith("http")) currentUrl = url;
                showErrorPage("证书校验失败：" + url);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
                    currentUrl = url;
                    setupPageOpen = false;
                }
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
            // 首次安装（还没有保存过主机地址）：直接显示连接方式设置页让用户选择连接线路
            currentUrl = url;
            showSetupPage();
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

    /** 私有/本机/Tailscale 地址（自签 HTTPS 证书，允许 WebView 继续加载） */
    private static boolean isPrivateHost(String host) {
        if (host == null) return false;
        String h = host.toLowerCase();
        if (h.equals("localhost") || h.equals("127.0.0.1") || h.equals("::1")) return true;
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("^(\\d+)\\.(\\d+)\\.(\\d+)\\.(\\d+)$").matcher(h);
        if (!m.matches()) return false;
        int a = Integer.parseInt(m.group(1));
        int b = Integer.parseInt(m.group(2));
        if (a == 100 && b >= 64 && b <= 127) return true; // Tailscale 100.64.0.0/10
        return (a == 192 && b == 168) || a == 10 || (a == 172 && b >= 16 && b <= 31);
    }

    private static boolean isIpLiteral(String host) {
        if (host == null) return false;
        String h = host.trim();
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length() - 1);
        if (h.isEmpty()) return false;
        return isValidIpv4(h) || h.contains(":");
    }

    private boolean isNightMode() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode != Configuration.UI_MODE_NIGHT_NO;
    }

    private int bgColor() {
        return isNightMode() ? 0xFF000000 : 0xFFFFFFFF;
    }

    private void applyBarIconFlags() {
        try {
            View decor = getWindow().getDecorView();
            int flags = decor.getSystemUiVisibility();
            int lightFlags = 0;
            if (Build.VERSION.SDK_INT >= 23) lightFlags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26) lightFlags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            if (isNightMode()) flags &= ~lightFlags;
            else flags |= lightFlags;
            decor.setSystemUiVisibility(flags);
        } catch (Throwable ignored) { }
    }

    /** 应用页面底色跟随系统主题：深色 = 黑色，浅色 = 白色 */
    private void applyThemeColors() {
        int bg = bgColor();
        try {
            getWindow().setStatusBarColor(bg);
            getWindow().setNavigationBarColor(bg);
        } catch (Throwable ignored) { }
        if (root != null) root.setBackgroundColor(bg);
        if (webView != null) webView.setBackgroundColor(bg);
        applyBarIconFlags();
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyThemeColors();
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
        setupPageOpen = false;
        currentUrl = url;
        try { prefs.edit().putString(KEY_SERVER_URL, url).apply(); } catch (Exception ignored) { }
        if (webView != null) webView.loadUrl(url);
    }

    private String buildSetupPageHtml() {
        try {
            InputStream in = getResources().openRawResource(R.raw.setup_page);
            BufferedReader br = new BufferedReader(new InputStreamReader(in, "UTF-8"));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            br.close();
            return sb.toString();
        } catch (Throwable e) {
            return "<!doctype html><html><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
                    + "<meta name='color-scheme' content='dark light'></head>"
                    + "<body style='background:#000;color:#eee;font-family:sans-serif;padding:24px'>加载连接设置失败，请返回重试</body></html>";
        }
    }

    /** 「无法连接主机」页的「修改主机地址」以及首次启动：使用与设置页「连接方式」相同的卡片式界面 */
    private void showSetupPage() {
        setupPageOpen = true;
        if (webView != null) {
            webView.loadDataWithBaseURL(null, buildSetupPageHtml(), "text/html", "utf-8", null);
        }
    }

    private String persistConnState(String rawUrl, String mode, String tsAddr, String pubAddr) {
        try {
            String url = normalizeServerUrl(rawUrl);
            if (url.isEmpty()) return "";
            if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            SharedPreferences.Editor ed = prefs.edit();
            ed.putString(KEY_SERVER_URL, url);
            if (mode != null && (mode.equals("auto") || mode.equals("lan") || mode.equals("ts") || mode.equals("pub"))) {
                ed.putString(KEY_CONN_MODE, mode);
            }
            if (tsAddr != null && !tsAddr.trim().isEmpty()) {
                String ts = normalizeServerUrl(tsAddr);
                if (!ts.isEmpty()) ed.putString(KEY_TS_URL, ts);
            }
            if (pubAddr != null && !pubAddr.trim().isEmpty()) {
                String pub = normalizeServerUrl(pubAddr);
                if (!pub.isEmpty()) ed.putString(KEY_PUB_URL, pub);
            }
            ed.apply();
            return url;
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void evalSetupJs(final String script) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (webView != null && setupPageOpen) {
                    try { webView.evaluateJavascript(script, null); } catch (Throwable ignored) { }
                }
            }
        });
    }

    private static synchronized SSLSocketFactory trustAllSocketFactory() throws Exception {
        if (tlsAllSocketFactory == null) {
            SSLContext sc = SSLContext.getInstance("TLS");
            sc.init(null, new TrustManager[]{ new X509TrustManager() {
                @Override public void checkClientTrusted(X509Certificate[] chain, String authType) { }
                @Override public void checkServerTrusted(X509Certificate[] chain, String authType) { }
                @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            } }, new java.security.SecureRandom());
            tlsAllSocketFactory = sc.getSocketFactory();
        }
        return tlsAllSocketFactory;
    }

    /** 探测已保存的服务端地址（/api/ping）是否可达 */
    private static boolean probeServerUrl(String base, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL target = new URL(new URL(base), "api/ping");
            conn = (HttpURLConnection) target.openConnection();
            if (conn instanceof HttpsURLConnection) {
                HttpsURLConnection hc = (HttpsURLConnection) conn;
                hc.setSSLSocketFactory(trustAllSocketFactory());
                hc.setHostnameVerifier(new HostnameVerifier() {
                    @Override public boolean verify(String hostname, SSLSession session) { return true; }
                });
            }
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            int code = conn.getResponseCode();
            return code >= 200 && code < 400;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Throwable ignored) { } }
        }
    }

    /** 探测同一内网某 IP 的远程游戏服务端（自签 HTTPS 9443 /api/ping） */
    private static boolean probeLanHost(String ip, int timeoutMs) {
        HttpsURLConnection conn = null;
        try {
            URL target = new URL("https://" + ip + ":9443/api/ping");
            conn = (HttpsURLConnection) target.openConnection();
            conn.setSSLSocketFactory(trustAllSocketFactory());
            conn.setHostnameVerifier(new HostnameVerifier() {
                @Override public boolean verify(String hostname, SSLSession session) { return true; }
            });
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            if (conn.getResponseCode() != 200) return false;
            StringBuilder body = new StringBuilder();
            try (InputStream in = conn.getInputStream()) {
                byte[] buf = new byte[2048];
                int n;
                int total = 0;
                while (total < 4096 && (n = in.read(buf)) > 0) {
                    body.append(new String(buf, 0, n, java.nio.charset.StandardCharsets.UTF_8));
                    total += n;
                }
            }
            String s = body.toString();
            return s.contains("\"lanUrls\"") || s.contains("\"directHttpsPort\"") || s.contains("\"viaTailnet\"") || s.contains("\"httpsUrl\"");
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (conn != null) { try { conn.disconnect(); } catch (Throwable ignored) { } }
        }
    }

    private static boolean isLanPrivateIp(String ip) {
        if (!isValidIpv4(ip)) return false;
        String[] p = ip.split("\\.");
        try {
            int a = Integer.parseInt(p[0]);
            int b = Integer.parseInt(p[1]);
            if (a == 127 || a == 0 || a == 169) return false;
            if (a == 100 && b >= 64 && b <= 127) return false; // Tailscale 网段不按内网扫描
            return (a == 192 && b == 168) || a == 10 || (a == 172 && b >= 16 && b <= 31);
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 扫描本机所在局域网（常见 /24）的 9443 端口，查找正在运行的远程游戏服务端 */
    private void startLanScan() {
        if (lanScanRunning) return;
        lanScanRunning = true;
        new Thread(new Runnable() {
            @Override public void run() {
                JSONObject out = new JSONObject();
                ExecutorService pool = null;
                try {
                    LinkedHashSet<String> cands = new LinkedHashSet<String>();
                    List<String[]> locals = localIpv4List(MainActivity.this);
                    for (String[] l : locals) {
                        String ip = l[0];
                        if (!isLanPrivateIp(ip)) continue;
                        int idx = ip.lastIndexOf('.');
                        if (idx <= 0) continue;
                        String prefix = ip.substring(0, idx + 1);
                        for (int i = 1; i <= 254; i++) {
                            String cand = prefix + i;
                            if (!cand.equals(ip)) cands.add(cand);
                        }
                        if (cands.size() >= 508) break; // 最多扫描两个 /24 网段
                    }
                    JSONArray servers = new JSONArray();
                    if (!cands.isEmpty()) {
                        pool = Executors.newFixedThreadPool(32);
                        List<Future<String>> futures = new ArrayList<Future<String>>();
                        for (final String cand : cands) {
                            futures.add(pool.submit(new Callable<String>() {
                                @Override public String call() {
                                    return probeLanHost(cand, 420) ? cand : null;
                                }
                            }));
                        }
                        pool.shutdown();
                        try { pool.awaitTermination(10, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
                        if (!pool.isTerminated()) pool.shutdownNow();
                        for (Future<String> f : futures) {
                            try {
                                if (f.isDone() && !f.isCancelled()) {
                                    String ip = f.get();
                                    if (ip != null) {
                                        JSONObject sv = new JSONObject();
                                        String url = "https://" + ip + ":9443/";
                                        sv.put("url", url);
                                        sv.put("host", ip + ":9443");
                                        servers.put(sv);
                                    }
                                }
                            } catch (Throwable ignored) { }
                        }
                    }
                    out.put("ok", true);
                    out.put("servers", servers);
                } catch (Throwable e) {
                    try {
                        out.put("ok", false);
                        out.put("error", e.getMessage() == null ? "搜索失败" : e.getMessage());
                        out.put("servers", new JSONArray());
                    } catch (Throwable ignored) { }
                } finally {
                    if (pool != null) { try { pool.shutdownNow(); } catch (Throwable ignored) { } }
                    lanScanRunning = false;
                }
                evalSetupJs("window.__fireflyLanResult && window.__fireflyLanResult(" + JSONObject.quote(out.toString()) + ")");
            }
        }, "firefly-lan-scan").start();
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

        /** 网页连接方式页保存服务器地址：写入本地配置（页面随后自行跳转，无需重启） */
        @JavascriptInterface
        public void saveServerUrl(String raw) {
            try {
                final String url = persistConnState(raw, null, null, null);
                if (!url.isEmpty()) currentUrl = url;
            } catch (Throwable ignored) { }
        }

        /** 网页连接方式页保存服务器地址并记录连接方式与已填地址（供无法连接页面预填/自动连接使用） */
        @JavascriptInterface
        public void saveServerUrlWithMode(String raw, String mode, String tsAddr, String pubAddr) {
            try {
                final String url = persistConnState(raw, mode, tsAddr, pubAddr);
                if (!url.isEmpty()) currentUrl = url;
            } catch (Throwable ignored) { }
        }

        /** 无法连接主机页 / 首次启动的连接设置页：读取已保存的连接方式与地址 */
        @JavascriptInterface
        public String getSetupState() {
            try {
                if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                JSONObject o = new JSONObject();
                String cur = "";
                try { cur = prefs.getString(KEY_SERVER_URL, ""); } catch (Throwable ignored) { }
                if (isSetupPlaceholder(cur)) cur = "";
                String mode = "auto";
                try { mode = prefs.getString(KEY_CONN_MODE, "auto"); } catch (Throwable ignored) { }
                if (!mode.equals("lan") && !mode.equals("ts") && !mode.equals("pub")) mode = "auto";
                o.put("url", cur);
                o.put("mode", mode);
                o.put("ts", prefs.getString(KEY_TS_URL, ""));
                o.put("pub", prefs.getString(KEY_PUB_URL, ""));
                boolean canBack = lastErrorDesc != null && !lastErrorDesc.isEmpty();
                o.put("canBack", canBack);
                o.put("title", canBack ? "修改连接方式" : "连接主机");
                return o.toString();
            } catch (Throwable e) {
                return "{}";
            }
        }

        /** 连接设置页：保存并连接指定线路 */
        @JavascriptInterface
        public void connectServer(String rawUrl, String mode, String tsAddr, String pubAddr) {
            final String url = persistConnState(rawUrl, mode, tsAddr, pubAddr);
            if (url.isEmpty()) return;
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    lastErrorDesc = "";
                    setupPageOpen = false;
                    loadServerUrl(url);
                }
            });
        }

        /** 无法连接主机页：自动探测已保存的 Tailscale / 公网 / 当前地址，连接第一个可用的线路 */
        @JavascriptInterface
        public void autoConnect() {
            if (autoConnectRunning) return;
            autoConnectRunning = true;
            new Thread(new Runnable() {
                @Override public void run() {
                    try {
                        if (prefs == null) prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                        List<String> cands = new ArrayList<String>();
                        for (String k : new String[]{ KEY_TS_URL, KEY_PUB_URL, KEY_SERVER_URL }) {
                            String v = "";
                            try { v = prefs.getString(k, ""); } catch (Throwable ignored) { }
                            if (isSetupPlaceholder(v)) continue;
                            String n = normalizeServerUrl(v);
                            if (!n.isEmpty() && !cands.contains(n)) cands.add(n);
                        }
                        String picked = "";
                        for (String c : cands) {
                            if (probeServerUrl(c, 1300)) { picked = c; break; }
                        }
                        if (!picked.isEmpty()) {
                            final String target = picked;
                            persistConnState(target, "auto", null, null);
                            runOnUiThread(new Runnable() {
                                @Override public void run() {
                                    lastErrorDesc = "";
                                    setupPageOpen = false;
                                    loadServerUrl(target);
                                }
                            });
                        } else {
                            final String msg = cands.isEmpty()
                                    ? "没有已保存的服务器地址，请选择其他连接方式"
                                    : "未能连接到已保存的线路，请检查主机或使用其他连接方式";
                            evalSetupJs("window.__fireflyAutoResult && window.__fireflyAutoResult(" + JSONObject.quote(msg) + ")");
                        }
                    } catch (Throwable e) {
                        evalSetupJs("window.__fireflyAutoResult && window.__fireflyAutoResult(" + JSONObject.quote("自动连接失败，请选择其他连接方式") + ")");
                    } finally {
                        autoConnectRunning = false;
                    }
                }
            }, "firefly-auto-connect").start();
        }

        /** 连接设置页：搜索同一内网中的服务端（结果异步回调 window.__fireflyLanResult） */
        @JavascriptInterface
        public void requestLanScan() {
            startLanScan();
        }

        /** 连接设置页：返回无法连接主机页 / 首次启动时返回错误页 */
        @JavascriptInterface
        public void closeSetup() {
            runOnUiThread(new Runnable() {
                @Override public void run() {
                    setupPageOpen = false;
                    String d = lastErrorDesc == null || lastErrorDesc.isEmpty() ? "请选择连接方式" : lastErrorDesc;
                    showErrorPage(d);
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
    static String normalizeMac(String raw) {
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
    static String sendWol(String macRaw, String broadcastRaw, String portRaw) {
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

    /** 由本机 IP + 掩码计算所在网段的广播地址（用于中继转发时按局域网广播） */
    static String broadcastFor(String ip, String mask) {
        long a = ipv4ToLong(ip);
        long m = ipv4ToLong(mask);
        if (a == 0 || m == 0) return "";
        long bc = (a & m) | (~m & 0xFFFFFFFFL);
        return ((bc >>> 24) & 255) + "." + ((bc >>> 16) & 255) + "." + ((bc >>> 8) & 255) + "." + (bc & 255);
    }

    private static final String WOL_LOG_TAG = "FIREFLY_WOL";

    /** 网卡名是否属于 VPN / 蜂窝 / 回环等非局域网接口 */
    private static boolean isNonLanIface(String nameRaw) {
        String name = nameRaw == null ? "" : nameRaw.toLowerCase();
        if (name.isEmpty()) return true;
        if (name.matches("^(tun|tap|tailscale|rmnet|ccmni|pdp|ppp|dummy|sit|ip6tnl|lo).*")) return true;
        return name.contains("tailscale") || name.contains("vpn");
    }

    /** 把 IPv4+前缀长度加入列表（去重；前缀长度异常时按常见 /24 兜底） */
    private static void addLocalV4(List<String[]> out, String ip, int pl) {
        if (ip == null) return;
        int pct = ip.indexOf('%');
        if (pct >= 0) ip = ip.substring(0, pct);
        if (!isValidIpv4(ip) || ip.startsWith("169.254.")) return;
        if (pl < 1 || pl > 32) pl = 24;
        for (String[] x : out) if (x[0].equals(ip)) return;
        out.add(new String[]{ ip, prefixToMask(pl) });
    }

    /** 本机物理局域网网卡（排除回环 / VPN / 蜂窝）的 IPv4 与掩码 */
    static List<String[]> localIpv4List(Context ctx) {
        List<String[]> out = new ArrayList<String[]>();
        // 1) 系统 ConnectivityManager / LinkProperties（Wi-Fi、以太网最可靠，前缀长度准确）
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                List<LinkProperties> lps = new ArrayList<LinkProperties>();
                try {
                    Network active = cm.getActiveNetwork();
                    LinkProperties alp = active == null ? null : cm.getLinkProperties(active);
                    if (alp != null) lps.add(alp);
                } catch (Throwable ignored) { }
                try {
                    Network[] nets = cm.getAllNetworks();
                    if (nets != null) {
                        for (Network n : nets) {
                            try {
                                LinkProperties lp = cm.getLinkProperties(n);
                                if (lp != null && !lps.contains(lp)) lps.add(lp);
                            } catch (Throwable ignored) { }
                        }
                    }
                } catch (Throwable ignored) { }
                for (LinkProperties lp : lps) {
                    try {
                        if (lp == null) continue;
                        if (isNonLanIface(lp.getInterfaceName())) continue;
                        List<LinkAddress> addrs = lp.getLinkAddresses();
                        if (addrs == null) continue;
                        for (LinkAddress la : addrs) {
                            if (la == null || la.getAddress() == null) continue;
                            if (!(la.getAddress() instanceof Inet4Address)) continue;
                            addLocalV4(out, la.getAddress().getHostAddress(), la.getPrefixLength());
                        }
                    } catch (Throwable ignored) { }
                }
            }
        } catch (Throwable ignored) { }
        // 2) NetworkInterface 兜底（每个接口独立 try/catch，避免个别虚拟网卡异常中断整个枚举）
        try {
            Enumeration<NetworkInterface> ifs = NetworkInterface.getNetworkInterfaces();
            if (ifs != null) {
                while (ifs.hasMoreElements()) {
                    NetworkInterface nif;
                    try { nif = ifs.nextElement(); } catch (Throwable e) { continue; }
                    if (nif == null) continue;
                    try {
                        String name = nif.getName();
                        if (isNonLanIface(name)) continue;
                        if (nif.isLoopback()) continue;
                        boolean up = true;
                        try { up = nif.isUp(); } catch (Throwable e) { up = true; }
                        if (!up) continue;
                        List<InterfaceAddress> addrs = nif.getInterfaceAddresses();
                        if (addrs == null) continue;
                        for (InterfaceAddress ia : addrs) {
                            if (ia == null || ia.getAddress() == null) continue;
                            if (!(ia.getAddress() instanceof Inet4Address)) continue;
                            addLocalV4(out, ia.getAddress().getHostAddress(), ia.getNetworkPrefixLength());
                        }
                    } catch (Throwable ignored) { }
                }
            }
        } catch (Throwable ignored) { }
        return out;
    }

    /** 本机是否与主机在同一局域网（按本机网卡掩码判断主机任一局域网 IP 是否同网段） */
    private boolean isLocalOnSameLan(List<String> hostLanIps) {
        if (hostLanIps == null || hostLanIps.isEmpty()) return false;
        List<String[]> locals = localIpv4List(this);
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

            List<String[]> locals = localIpv4List(this);
            List<String> localIps = new ArrayList<String>();
            for (String[] l : locals) localIps.add(l[0]);
            boolean sameLan = isLocalOnSameLan(hostLan);
            Log.i(WOL_LOG_TAG, "wake start: mac=" + mac + " port=" + port + " hostLan=" + hostLan + " localIps=" + localIps + " sameLan=" + sameLan);

            // 1) 同局域网直接发；没有缓存主机局域网信息、或本机网卡信息获取失败时也按旧逻辑直接广播
            if (hostLan.isEmpty() || sameLan || locals.isEmpty()) {
                JSONObject r = new JSONObject(sendWol(mac, broadcastRaw, String.valueOf(port)));
                if (r.optBoolean("ok", false)) {
                    r.put("mode", "lan");
                    Log.i(WOL_LOG_TAG, "direct send ok: " + r);
                    return r.toString();
                }
                Log.w(WOL_LOG_TAG, "direct send failed: " + r);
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
                Log.i(WOL_LOG_TAG, "probe relay peer " + peer[0] + " (" + peer[1] + ")");
                JSONObject info = relayJson(peer[0], "GET", "/api/wol/relay-info", null, 1600);
                Log.i(WOL_LOG_TAG, "relay-info " + peer[0] + " -> " + (info == null ? "null" : info.toString()));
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
            try {
                out.put("localIps", new JSONArray(localIps));
                out.put("hostLan", new JSONArray(hostLan));
            } catch (Exception ignored) { }
            Log.w(WOL_LOG_TAG, "no-lan-peer: hostLan=" + hostLan + " localIps=" + localIps);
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
        applyBarIconFlags();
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
        lastErrorDesc = desc == null ? "" : desc;
        setupPageOpen = false;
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
                + "<meta name='color-scheme' content='dark light'>"
                + "<style>body{background:#000000;color:#ededf0;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center}"
                + "div{max-width:82vw;padding:24px 0}h2{font-size:20px;font-weight:600}p{color:#969aa4;font-size:14px;line-height:1.7;word-break:break-all}"
                + "a{display:inline-block;margin:18px 6px 0;padding:11px 24px;border-radius:8px;background:#4c86f0;color:#fff;text-decoration:none;font-weight:600}"
                + "a.ghost{background:#1a1c1f;color:#ededf0}a.wake{background:#2f6f57;color:#fff}"
                + ".wolhint{margin-top:10px;color:#969aa4;font-size:12px;line-height:1.5;word-break:break-all}"
                + "@media (prefers-color-scheme: light){body{background:#ffffff;color:#14161a}p,.wolhint{color:#69707b}"
                + "a{background:#2f6fe0;color:#fff}a.ghost{background:#ebeef1;color:#14161a}a.wake{background:#2f6f57;color:#fff}}</style></head><body><div>"
                + "<h2>无法连接主机</h2><p>" + TextUtils.htmlEncode(target) + "<br>"
                + TextUtils.htmlEncode(desc) + "<br>请确认手机与主机在同一 Wi-Fi（内网连接）、Tailscale 在线或公网地址可访问，且主机上的远程游戏服务端正在运行。</p>"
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
        if (setupPageOpen) {
            setupPageOpen = false;
            String d = lastErrorDesc == null || lastErrorDesc.isEmpty() ? "请选择连接方式" : lastErrorDesc;
            showErrorPage(d);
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
