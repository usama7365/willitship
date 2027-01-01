#!/usr/bin/env bash
# Builds an app with Google's aapt2, zipalign and apksigner, and checks the verdict on it.
set -euo pipefail
cli="$PWD/bin/willitship.js"
tools=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
platform=$(ls -d "$ANDROID_HOME"/platforms/android-[0-9]* | sort -V | tail -1)
cd "$(mktemp -d)"

cat > AndroidManifest.xml <<'XML'
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="com.example.demo"
    android:versionCode="7" android:versionName="1.2.0">
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="35" />
  <uses-permission android:name="android.permission.READ_SMS" />
  <uses-permission-sdk-23 android:name="android.permission.NFC" />
  <uses-permission android:name="com.acme.demo.PRIVATE" android:maxSdkVersion="30" />
  <application android:debuggable="true" android:label="Demo">
    <activity android:name=".Main">
      <intent-filter><action android:name="android.intent.action.MAIN" /></intent-filter>
    </activity>
    <service android:name=".Sync" android:exported="false"
        android:foregroundServiceType="dataSync|location|specialUse" />
  </application>
</manifest>
XML

expect() {
  node "$cli" "$1" --json > result.json || true
  node -e '
    const [{ app, findings }] = JSON.parse(require("fs").readFileSync("result.json"));
    const found = findings.map((f) => `${f.level}:${f.id}`).sort().join(" ");
    console.log(process.argv[1], app, found);
    require("assert").equal(found, process.argv[2].split(" ").sort().join(" "));
    require("assert").match(findings.find((f) => f.id === "foreground-service" && f.level === "declare").title,
      /DATA_SYNC, LOCATION, SPECIAL_USE$/);
  ' "$1" "$2"
}
bad="refused:target-sdk refused:package-name refused:debuggable refused:exported declare:sensitive-permission declare:foreground-service warn:foreground-service"

"$tools/aapt2" link --manifest AndroidManifest.xml -I "$platform/android.jar" -o plain.apk
"$tools/zipalign" -P 16 4 plain.apk app.apk
expect app.apk "$bad refused:signing warn:app-bundle"
keytool -genkeypair -keystore key.jks -storepass secret -alias a -keyalg RSA -dname "CN=Acme" -validity 9999
"$tools/apksigner" sign --ks key.jks --ks-pass pass:secret app.apk
expect app.apk "$bad warn:app-bundle"
keytool -genkeypair -keystore debug.jks -storepass secret -alias a -keyalg RSA -dname "CN=Android Debug,O=Android,C=US" -validity 9999
"$tools/apksigner" sign --ks debug.jks --ks-pass pass:secret app.apk
expect app.apk "$bad refused:signing warn:app-bundle"

# The permissions are the ones that aapt2 reads from the same file.
"$tools/aapt2" dump permissions app.apk | tee dump.txt
grep -o "^uses-permission.*name='[^']*'" dump.txt | sed "s/.*name='//; s/'$//" | sort -u > expected.txt
node "$cli" app.apk --json > result.json || true
node -p 'JSON.parse(require("fs").readFileSync("result.json"))[0].app.permissions.join("\n")' | LC_ALL=C sort > found.txt
test "$(wc -l < expected.txt)" = 3
diff <(LC_ALL=C sort expected.txt) found.txt

"$tools/aapt2" link --proto-format --manifest AndroidManifest.xml -I "$platform/android.jar" -o proto.apk
mkdir -p base/manifest && unzip -q proto.apk AndroidManifest.xml -d base/manifest
zip -qr app.aab base
jarsigner -keystore key.jks -storepass secret app.aab a > /dev/null
expect app.aab "$bad"

# 16 KB pages: the same verdict as zipalign on a library built with the NDK. Its segments can be
# aligned while its place in the APK is not.
clang=$(ls "$ANDROID_NDK_LATEST_HOME"/toolchains/llvm/prebuilt/*/bin/aarch64-linux-android24-clang)
echo 'int demo(void) { return 1; }' > demo.c
mkdir -p lib/arm64-v8a
pages() {
  "$clang" -shared "-Wl,-z,max-page-size=$1" -o lib/arm64-v8a/libdemo.so demo.c
  cp plain.apk native.apk && zip -q0 native.apk lib/arm64-v8a/libdemo.so
  "$tools/zipalign" -f -P "$2" 4 native.apk native-aligned.apk
  aligned=yes
  "$tools/zipalign" -c -P 16 -v 4 native-aligned.apk > zipalign.txt || aligned=no
  node "$cli" native-aligned.apk --on 2027-02-01 --json > result.json || true
  found=$(node -p 'JSON.parse(require("fs").readFileSync("result.json"))[0].findings.map((f) => f.id).filter((id) => id.startsWith("16kb")).join(" ")')
  echo "linked for $1, zipped for $2 KB: zipalign says $aligned, willitship says '$found'"
  test "$aligned/$found" = "$3"
}
pages 16384 16 "yes/"
pages 16384 4 "no/16kb-zip"
pages 4096 16 "yes/16kb-pages"
