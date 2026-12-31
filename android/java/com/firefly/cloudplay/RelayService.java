package com.firefly.cloudplay;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 「带转发」版本专用：局域网远程开机中继服务。
 * 在手机前台服务中监听 8765 端口，提供与 PC 玩家端 / 主机服务端一致的两个接口：
 *   GET  /api/wol/relay-info  -> { ok, relay, name, lanIps, broadcast }
 *   POST /api/wol/relay       -> { mac, port } 由本机广播发送 Wake-on-LAN Magic Packet
 * 这样手机在主机所在局域网且 Tailscale 在线时，可替外网的其他设备转发开机指令。
 */
public class RelayService extends Service {
    public static final int PORT = 8765;
    private static final String TAG = "FIREFLY_RELAY";
    private static final String CHANNEL_ID = "firefly_relay";
    private static final int NOTIFY_ID = 8765;

    private volatile boolean running = false;
    private ServerSocket server;

    /** 读取清单 meta-data：当前安装包是否为「带转发」版本 */
    public static boolean isRelayEnabled(Context ctx) {
        try {
            ApplicationInfo ai = ctx.getPackageManager().getApplicationInfo(ctx.getPackageName(), PackageManager.GET_META_DATA);
            return ai != null && ai.metaData != null && ai.metaData.getBoolean("firefly.relay", false);
        } catch (Throwable e) {
            return false;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        startForegroundCompat();
        startServer();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        try { if (server != null) server.close(); } catch (Throwable ignored) { }
        try { stopForeground(true); } catch (Throwable ignored) { }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startForegroundCompat() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (Build.VERSION.SDK_INT >= 26 && nm != null) {
                NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "FIREFLY 远程开机中继", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CHANNEL_ID);
            else b = new Notification.Builder(this);
            b.setContentTitle("FIREFLY 远程开机中继运行中")
                    .setContentText("正在监听 8765 端口，可为同一局域网的主机转发唤醒包")
                    .setSmallIcon(android.R.drawable.stat_notify_sync)
                    .setOngoing(true);
            startForeground(NOTIFY_ID, b.build());
        } catch (Throwable e) {
            Log.w(TAG, "startForeground failed: " + e);
        }
    }

    private void startServer() {
        if (running) return;
        running = true;
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    ServerSocket ss = new ServerSocket();
                    ss.setReuseAddress(true);
                    ss.bind(new InetSocketAddress("0.0.0.0", PORT));
                    server = ss;
                    Log.i(TAG, "relay listening on 0.0.0.0:" + PORT);
                    while (running) {
                        Socket s = null;
                        try {
                            s = ss.accept();
                        } catch (Throwable e) {
                            if (!running) break;
                            continue;
                        }
                        handle(s);
                    }
                } catch (Throwable e) {
                    Log.w(TAG, "relay server error: " + e);
                    running = false;
                } finally {
                    try { if (server != null) server.close(); } catch (Throwable ignored) { }
                }
            }
        }, "firefly-relay");
        t.setDaemon(true);
        t.start();
    }

    private void handle(final Socket s) {
        Thread th = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    s.setSoTimeout(5000);
                    InputStream in = s.getInputStream();
                    BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
                    String reqLine = br.readLine();
                    if (reqLine == null || reqLine.isEmpty()) { s.close(); return; }
                    String[] parts = reqLine.split(" ");
                    String method = parts.length > 0 ? parts[0] : "";
                    String path = parts.length > 1 ? parts[1] : "";
                    int qi = path.indexOf('?');
                    if (qi >= 0) path = path.substring(0, qi);
                    int contentLen = 0;
                    String line;
                    while ((line = br.readLine()) != null && !line.isEmpty()) {
                        int ci = line.indexOf(':');
                        if (ci > 0) {
                            String k = line.substring(0, ci).trim().toLowerCase();
                            if (k.equals("content-length")) {
                                try { contentLen = Integer.parseInt(line.substring(ci + 1).trim()); } catch (Exception ignored) { }
                            }
                        }
                    }
                    String body = "";
                    if (contentLen > 0) {
                        int want = Math.min(contentLen, 4096);
                        char[] buf = new char[want];
                        int read = 0;
                        while (read < want) {
                            int n = br.read(buf, read, want - read);
                            if (n < 0) break;
                            read += n;
                        }
                        body = new String(buf, 0, read);
                    }
                    String model = Build.MODEL == null || Build.MODEL.isEmpty() ? "android" : Build.MODEL;

                    if ("GET".equals(method) && "/api/wol/relay-info".equals(path)) {
                        JSONObject o = new JSONObject();
                        o.put("ok", true);
                        o.put("relay", true);
                        o.put("name", model);
                        JSONArray arr = new JSONArray();
                        List<String[]> locals = MainActivity.localIpv4List(RelayService.this);
                        for (String[] l : locals) arr.put(l[0]);
                        o.put("lanIps", arr);
                        o.put("broadcast", "");
                        respond(s, 200, o.toString());
                        return;
                    }
                    if ("POST".equals(method) && "/api/wol/relay".equals(path)) {
                        JSONObject req = new JSONObject(body.trim().isEmpty() ? "{}" : body);
                        String mac = MainActivity.normalizeMac(req.optString("mac", ""));
                        if (mac.isEmpty()) {
                            respond(s, 400, "{\"ok\":false,\"error\":\"MAC 地址格式不正确\"}");
                            return;
                        }
                        int port = req.optInt("port", 9);
                        if (port < 1 || port > 65535) port = 9;
                        String bc = "";
                        try {
                            List<String[]> locals = MainActivity.localIpv4List(RelayService.this);
                            for (String[] l : locals) {
                                String b = MainActivity.broadcastFor(l[0], l[1]);
                                if (!b.isEmpty()) { bc = b; break; }
                            }
                        } catch (Throwable ignored) { }
                        JSONObject r = new JSONObject(MainActivity.sendWol(mac, bc, String.valueOf(port)));
                        if (r.optBoolean("ok", false)) {
                            JSONObject o = new JSONObject();
                            o.put("ok", true);
                            o.put("relay", model);
                            o.put("mac", mac);
                            o.put("targets", r.optJSONArray("targets") != null ? r.optJSONArray("targets") : new JSONArray());
                            o.put("port", r.optInt("port", port));
                            o.put("packets", r.optInt("packets", 0));
                            Log.i(TAG, "forwarded magic packet mac=" + mac + " port=" + port + " packets=" + r.optInt("packets", 0));
                            respond(s, 200, o.toString());
                        } else {
                            JSONObject o = new JSONObject();
                            o.put("ok", false);
                            o.put("error", r.optString("error", "转发失败"));
                            respond(s, 500, o.toString());
                        }
                        return;
                    }
                    respond(s, 404, "{\"ok\":false,\"error\":\"not found\"}");
                } catch (Throwable e) {
                    Log.w(TAG, "handle error: " + e);
                    try { s.close(); } catch (Throwable ignored) { }
                }
            }
        }, "firefly-relay-conn");
        th.setDaemon(true);
        th.start();
    }

    private static void respond(Socket s, int code, String json) {
        try {
            byte[] data = json.getBytes(StandardCharsets.UTF_8);
            String status = code == 200 ? "OK" : (code == 400 ? "Bad Request" : (code == 404 ? "Not Found" : "Error"));
            String head = "HTTP/1.1 " + code + " " + status + "\r\n"
                    + "Content-Type: application/json; charset=utf-8\r\n"
                    + "Content-Length: " + data.length + "\r\n"
                    + "Connection: close\r\n\r\n";
            OutputStream os = s.getOutputStream();
            os.write(head.getBytes(StandardCharsets.UTF_8));
            os.write(data);
            os.flush();
        } catch (Throwable ignored) {
        } finally {
            try { s.close(); } catch (Throwable ignored) { }
        }
    }
}
