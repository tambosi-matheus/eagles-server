#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SDK="${ANDROID_HOME:-/Users/matheus.tambosi/Library/Android/sdk}"
BUILD_TOOLS="$SDK/build-tools/36.0.0"
PLATFORM_JAR="$SDK/platforms/android-37.0/android.jar"
JBR_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export JAVA_HOME="$JBR_HOME"
export PATH="$JBR_HOME/bin:$BUILD_TOOLS:$PATH"

OUT_DIR="${1:-/Users/matheus.tambosi/Boomhut/eagles-builds}"
BUILD_DIR="$SCRIPT_DIR/build"
KEYSTORE="$SCRIPT_DIR/debug.keystore"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/res_compiled" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$OUT_DIR"

# Copy launcher icon from public/eagles-icon.png
mkdir -p "$SCRIPT_DIR/res/mipmap-xxxhdpi"
cp "$SCRIPT_DIR/../public/eagles-icon.png" "$SCRIPT_DIR/res/mipmap-xxxhdpi/ic_launcher.png"

# 1. Compile Android resources
"$BUILD_TOOLS/aapt2" compile --dir "$SCRIPT_DIR/res" -o "$BUILD_DIR/res_compiled/resources.zip"

# 2. Link resources & AndroidManifest.xml into base unsigned APK + R.java
"$BUILD_TOOLS/aapt2" link \
  -I "$PLATFORM_JAR" \
  --manifest "$SCRIPT_DIR/AndroidManifest.xml" \
  --java "$BUILD_DIR/gen" \
  -o "$BUILD_DIR/unaligned.apk" \
  "$BUILD_DIR/res_compiled/resources.zip"

# 3. Compile Java sources
"$JBR_HOME/bin/javac" \
  --release 11 \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD_DIR/classes" \
  "$BUILD_DIR/gen/com/boomhut/eaglesrunclub/R.java" \
  "$SCRIPT_DIR/src/com/boomhut/eaglesrunclub/MainActivity.java"

# 4. Dex classes with d8
CLASS_FILES=()
while IFS= read -r -d '' f; do
  CLASS_FILES+=("$f")
done < <(find "$BUILD_DIR/classes" -name '*.class' -print0)

"$BUILD_TOOLS/d8" \
  --min-api 24 \
  --lib "$PLATFORM_JAR" \
  --output "$BUILD_DIR/dex" \
  "${CLASS_FILES[@]}"

# 5. Add classes.dex to the APK
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/unaligned.apk" classes.dex)

# 6. Zipalign
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

# 7. Generate debug keystore if missing & sign APK
if [ ! -f "$KEYSTORE" ]; then
  "$JBR_HOME/bin/keytool" -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass android \
    -alias androiddebugkey \
    -keypass android \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=Eagles Run Club,O=Boomhut,C=BR" >/dev/null 2>&1
fi

FINAL_APK="$OUT_DIR/eagles-run-club.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias androiddebugkey \
  --ks-pass pass:android \
  --key-pass pass:android \
  --out "$FINAL_APK" \
  "$BUILD_DIR/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --verbose "$FINAL_APK"
ls -lh "$FINAL_APK"
