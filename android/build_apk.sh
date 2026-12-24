#!/usr/bin/env bash
# FIREFLY 手机端 APK 构建脚本（不依赖 Gradle，直接用 Android SDK build-tools 打包）
# 用法: bash build_apk.sh            # 只构建 dist/FIREFLY.apk
#       bash build_apk.sh --install  # 构建后通过 adb 安装到已连接手机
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

echo "[1/6] aapt2 compile resources"
"$BT/aapt2.exe" compile --dir res -o build/res.zip

echo "[2/6] aapt2 link"
"$BT/aapt2.exe" link -o build/base.apk -I "$PLATFORM" \
  --manifest AndroidManifest.xml -R build/res.zip \
  --java build/gen --auto-add-overlay \
  --min-sdk-version 24 --target-sdk-version 34

echo "[3/6] javac"
find java build/gen -name "*.java" > build/sources.txt
"$JAVA_BIN/javac.exe" -encoding UTF-8 --release 11 \
  -classpath "$PLATFORM" \
  -d build/classes @build/sources.txt

echo "[4/6] d8 -> classes.dex"
CLASSES=$(find build/classes -name "*.class" | tr '\n' ' ')
"$JAVA_BIN/java.exe" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 \
  --release --lib "$PLATFORM" --min-api 24 --output build/dex $CLASSES

echo "[5/6] package + zipalign"
python - <<'PY'
import os, shutil, zipfile
shutil.copyfile('build/base.apk', 'build/unaligned.apk')
with zipfile.ZipFile('build/unaligned.apk', 'a', zipfile.ZIP_DEFLATED) as z:
    z.write('build/dex/classes.dex', 'classes.dex')
PY
"$BT/zipalign.exe" -f -p 4 build/unaligned.apk build/aligned.apk

echo "[6/6] sign"
if [ ! -f "$KS" ]; then
  "$JAVA_BIN/keytool.exe" -genkeypair -keystore "$KS" -alias firefly -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass "$KS_PASS" -keypass "$KS_PASS" \
    -dname "CN=FIREFLY, OU=CloudPlay, O=Firefly, L=Local, ST=Local, C=CN"
fi
"$JAVA_BIN/java.exe" -jar "$BT/lib/apksigner.jar" sign --ks "$KS" --ks-key-alias firefly \
  --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
  --out dist/FIREFLY.apk build/aligned.apk
"$JAVA_BIN/java.exe" -jar "$BT/lib/apksigner.jar" verify --print-certs dist/FIREFLY.apk | head -5
echo "APK: $ROOT/dist/FIREFLY.apk"

if [ "${1:-}" = "--install" ]; then
  echo "[adb] install"
  "$ADB" install -r dist/FIREFLY.apk
  echo "[adb] launch"
  "$ADB" shell am start -n com.firefly.cloudplay/.MainActivity
fi
