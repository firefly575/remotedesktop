#!/usr/bin/env bash
# FIREFLY 手机端 APK 构建脚本（不依赖 Gradle，直接用 Android SDK build-tools 打包）
# 一次构建两个变体：
#   dist/FIREFLY-带转发.apk    含「局域网远程开机中继转发」：手机在主机局域网且 Tailscale 在线时可替外网设备转发唤醒包（常驻前台服务监听 8765）
#   dist/FIREFLY-不带转发.apk  不含中继转发（仍支持同局域网直发 + 经其他中继设备转发）
#   dist/FIREFLY.apk           兼容旧链接，内容与「不带转发」版相同
# 用法: bash build_apk.sh            # 构建两个变体
#       bash build_apk.sh --install  # 构建后通过 adb 安装「不带转发」版到已连接手机
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

# 本地环境路径（不提交到仓库）：在 android/build.local.env 中写入自己的
#   ANDROID_SDK=...   JAVA_HOME=...   FIREFLY_KS_PASS=...
if [ -f "$ROOT/build.local.env" ]; then
  . "$ROOT/build.local.env"
fi

# 未配置时使用占位/默认路径，请按本机实际位置修改（或写进 build.local.env）
SDK="${ANDROID_SDK:-C:/Android/Sdk}"
BT="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-35/android.jar"
JDK="${JAVA_HOME:-C:/Program Files/Java/jdk-17}"
JAVA_BIN="$JDK/bin"
ADB="$SDK/platform-tools/adb.exe"
KS="$ROOT/firefly.keystore"
KS_PASS="${FIREFLY_KS_PASS:-change-this-signing-password}"

cd "$ROOT"
mkdir -p build/gen build/classes build/dex dist

echo "[1/7] aapt2 compile resources"
"$BT/aapt2.exe" compile --dir res -o build/res.zip

echo "[2/7] aapt2 link (generate R.java)"
"$BT/aapt2.exe" link -o build/base.apk -I "$PLATFORM" \
  --manifest AndroidManifest.xml -R build/res.zip \
  --java build/gen --auto-add-overlay \
  --min-sdk-version 24 --target-sdk-version 34

echo "[3/7] javac"
find java build/gen -name "*.java" > build/sources.txt
"$JAVA_BIN/javac.exe" -encoding UTF-8 --release 11 \
  -classpath "$PLATFORM" \
  -d build/classes @build/sources.txt

echo "[4/7] d8 -> classes.dex"
rm -rf build/dex
mkdir -p build/dex
CLASSES=$(find build/classes -name "*.class" | tr '\n' ' ')
"$JAVA_BIN/java.exe" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
  --release --lib "$PLATFORM" --min-api 24 --output build/dex $CLASSES

echo "[5/7] sign keystore"
if [ ! -f "$KS" ]; then
  "$JAVA_BIN/keytool.exe" -genkeypair -keystore "$KS" -alias firefly -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -dname "CN=FIREFLY, OU=CloudPlay, O=Firefly, L=Local, ST=Local, C=CN"
fi

# 构建单个变体：$1 = relay 值(true/false)，$2 = 输出文件名
build_variant() {
  local relay="$1"
  local out="$2"
  echo "[6/7] package variant relay=$relay -> $out"
  sed -e 's/android:name="firefly\.relay" android:value="[^"]*"/android:name="firefly.relay" android:value="'"$relay"'"/' \
    AndroidManifest.xml > build/AndroidManifest.xml
  "$BT/aapt2.exe" link -o build/base.apk -I "$PLATFORM" \
    --manifest build/AndroidManifest.xml -R build/res.zip \
    --auto-add-overlay --min-sdk-version 24 --target-sdk-version 34
  python -c "import shutil,zipfile; shutil.copyfile('build/base.apk','build/unaligned.apk'); z=zipfile.ZipFile('build/unaligned.apk','a',zipfile.ZIP_DEFLATED); z.write('build/dex/classes.dex','classes.dex'); z.close()"
  "$BT/zipalign.exe" -f -p 4 build/unaligned.apk build/aligned.apk
  "$JAVA_BIN/java.exe" -jar "$BT/lib/apksigner.jar" sign --ks "$KS" --ks-key-alias firefly \
    --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
    --out "dist/$out" build/aligned.apk
  "$JAVA_BIN/java.exe" -jar "$BT/lib/apksigner.jar" verify --print-certs "dist/$out" | head -2
  echo "APK: $ROOT/dist/$out"
}

echo "[7/7] build variants"
build_variant true  "FIREFLY-带转发.apk"
build_variant false "FIREFLY-不带转发.apk"
cp -f "dist/FIREFLY-不带转发.apk" "dist/FIREFLY.apk"
echo "done:"
echo "  带转发   -> $ROOT/dist/FIREFLY-带转发.apk"
echo "  不带转发 -> $ROOT/dist/FIREFLY-不带转发.apk"
echo "  兼容旧名 -> $ROOT/dist/FIREFLY.apk (同不带转发)"

if [ "${1:-}" = "--install" ]; then
  echo "[adb] install (不带转发)"
  "$ADB" install -r "dist/FIREFLY-不带转发.apk"
  echo "[adb] launch"
  "$ADB" shell am start -n com.firefly.cloudplay/.MainActivity
fi
