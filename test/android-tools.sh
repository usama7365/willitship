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

"$tools/aapt2" link --proto-format --manifest AndroidManifest.xml -I "$platform/android.jar" -o proto.apk
mkdir -p base/manifest && unzip -q proto.apk AndroidManifest.xml -d base/manifest
zip -qr app.aab base
jarsigner -keystore key.jks -storepass secret app.aab a > /dev/null
expect app.aab "$bad"
