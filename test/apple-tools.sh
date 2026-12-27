#!/usr/bin/env bash
# Builds an iPhone app with Apple's clang, plutil and codesign, and checks the verdict on it.
set -euo pipefail
cli="$PWD/bin/willitship.js"
cd "$(mktemp -d)"
sdk=$(xcrun --sdk iphoneos --show-sdk-version)
app=Payload/Demo.app
mkdir -p "$app"

cat > main.m <<'OBJC'
#import <Contacts/Contacts.h>
#import <UIKit/UIKit.h>
#import <sys/stat.h>
int main(void) {
  struct stat info;
  [[NSUserDefaults standardUserDefaults] setInteger:stat("/", &info) forKey:@"a"];
  NSLog(@"%@ %f %@", [CNContactStore new], [[NSProcessInfo processInfo] systemUptime], [UITextInputMode activeInputModes]);
  return 0;
}
OBJC
xcrun --sdk iphoneos clang -arch arm64 -miphoneos-version-min=15.0 -fobjc-arc main.m \
  -framework UIKit -framework Contacts -framework Foundation -o "$app/Demo"

cat > Info.json <<JSON
{"CFBundleIdentifier": "com.acme.demo", "CFBundleExecutable": "Demo", "CFBundleVersion": "7",
 "CFBundleShortVersionString": "1.2.0-beta", "DTSDKName": "iphoneos$sdk", "DTPlatformName": "iphoneos",
 "MinimumOSVersion": "15.0", "UILaunchScreen": {}, "UIApplicationSceneManifest": {},
 "ITSAppUsesNonExemptEncryption": false, "NSCameraUsageDescription": "Größe ☕"}
JSON
cat > Privacy.json <<'JSON'
{"NSPrivacyAccessedAPITypes": [{"NSPrivacyAccessedAPIType": "NSPrivacyAccessedAPICategoryUserDefaults",
  "NSPrivacyAccessedAPITypeReasons": ["CA92.1"]}]}
JSON

for format in binary1 xml1; do
  plutil -convert "$format" Info.json -o "$app/Info.plist"
  plutil -convert "$format" Privacy.json -o "$app/PrivacyInfo.xcprivacy"
  codesign --force --sign - "$app"
  rm -f app.ipa && zip -qr app.ipa Payload
  node "$cli" app.ipa --json > result.json || true
  cat result.json
  node -e '
    const assert = require("assert");
    const [{ app, findings }] = JSON.parse(require("fs").readFileSync("result.json"));
    assert.equal(app.id, "com.acme.demo");
    assert.deepEqual(findings.map((f) => `${f.level}:${f.id}`), ["refused:version", "warn:purpose-string", "warn:privacy-reason"]);
    assert.match(findings[1].title, /NSContactsUsageDescription/);
    assert.match(findings[2].title, /FileTimestamp, SystemBootTime, ActiveKeyboards$/);
  '
done
