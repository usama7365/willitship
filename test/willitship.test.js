import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readMacho } from '../lib/macho.js';
import { readPlist } from '../lib/plist.js';
import { check } from '../lib/willitship.js';
import { axml, bundleConfig, elf, fat, macho, plist, protoXml, signingBlock, zip } from './files.js';

const TODAY = '2026-12-27';
const NAME = (name) => `android.permission.${name}`;
const ids = (result, level) => result.findings.filter((f) => f.level === level).map((f) => f.id);

/** An app that Google Play takes, unless the options break it. */
function manifest({ id = 'com.acme.app', code = 7, target = 36, permissions = [], features = [], app = {}, parts = [] } = {}) {
  return ['manifest', { package: id, versionCode: code, versionName: '1.2.0' },
    ['uses-sdk', { minSdkVersion: 24, targetSdkVersion: target }],
    ...permissions.map((name) => ['uses-permission', { name: name.includes('.') ? name : NAME(name) }]),
    ...features.map(([name, required]) => ['uses-feature', { name, required }]),
    ['application', app, ...parts]];
}
const signed = { 'META-INF/UPLOAD.RSA': 'CN=Acme' };
const aab = (options, files = {}) => check(zip({
  'base/manifest/AndroidManifest.xml': protoXml(manifest(options)), ...signed, ...files }), TODAY);
const apk = (options, files = {}, settings = {}, xml = {}) => check(zip(
  { 'AndroidManifest.xml': axml(manifest(options), xml), ...files },
  { block: signingBlock('CN=Acme'), ...settings }), TODAY);

test('a good bundle and a good APK are not refused', () => {
  const lib = { 'base/lib/arm64-v8a/libapp.so': elf(16384), 'base/lib/armeabi-v7a/libapp.so': elf(4096, { is64: false }) };
  const result = aab({}, lib);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.app, { id: 'com.acme.app', version: '1.2.0', build: '7', store: 'Google Play', detail: 'targets API 36',
    permissions: [] });
  assert.deepEqual(apk().findings.map((f) => [f.id, f.level]), [['app-bundle', 'warn']]);
});

test('APK manifests are read with UTF-8 or UTF-16 text, and without attribute names', () => {
  for (const xml of [{}, { utf8: false }, { names: false }]) {
    const result = apk({ target: 33, app: { debuggable: true } }, {}, {}, xml);
    assert.equal(result.app.id, 'com.acme.app');
    assert.deepEqual(ids(result, 'refused').sort(), ['debuggable', 'target-sdk']);
  }
});

test('target SDK depends on the kind of device', () => {
  assert.deepEqual(ids(aab({ target: 35 }), 'refused'), ['target-sdk']);
  assert.deepEqual(ids(aab({ target: 35, features: [['android.hardware.type.watch', true]] }), 'refused'), []);
  assert.deepEqual(ids(aab({ target: 34, features: [['android.hardware.type.watch', true]] }), 'refused'), ['target-sdk']);
  assert.deepEqual(ids(aab({ target: 34, features: [['android.software.leanback', true]] }), 'refused'), []);
  // A phone app that also runs on TV is a phone app.
  assert.deepEqual(ids(aab({ target: 34, features: [['android.software.leanback', false]] }), 'refused'), ['target-sdk']);
  assert.deepEqual(ids(aab({ target: 'Baklava' }), 'refused'), ['target-sdk']);
});

test('version code, package name, testOnly', () => {
  for (const code of [0, 2100000001]) assert.deepEqual(ids(aab({ code }), 'refused'), ['version-code']);
  assert.deepEqual(ids(aab({ code: 2100000000 }), 'refused'), []);
  assert.deepEqual(ids(aab({ id: 'com.example.myapp' }), 'refused'), ['package-name']);
  assert.deepEqual(ids(aab({ id: 'com.examples.myapp' }), 'refused'), []);
  assert.deepEqual(ids(aab({ app: { testOnly: true } }), 'refused'), ['test-only']);
});

test('signing: none, debug key, old and new signatures', () => {
  const bare = zip({ 'base/manifest/AndroidManifest.xml': protoXml(manifest()) });
  assert.deepEqual(ids(check(bare, TODAY), 'refused'), ['signing']);
  assert.deepEqual(ids(aab({}, { 'META-INF/UPLOAD.RSA': 'CN=Android Debug' }), 'refused'), ['signing']);
  assert.deepEqual(ids(apk({}, {}, { block: signingBlock('CN=Android Debug') }), 'refused'), ['signing']);
  assert.deepEqual(ids(apk({}, {}, { block: Buffer.alloc(0) }), 'refused'), ['signing']);
  assert.deepEqual(ids(apk({}, signed, { block: Buffer.alloc(0) }), 'refused'), []);
});

test('16 KB pages: coming before February 2027, refused after', () => {
  const lib = { 'base/lib/arm64-v8a/libold.so': elf(4096) };
  const data = zip({ 'base/manifest/AndroidManifest.xml': protoXml(manifest()), ...signed, ...lib });
  assert.deepEqual(ids(check(data, '2027-01-31'), 'soon'), ['16kb-pages']);
  assert.deepEqual(ids(check(data, '2027-02-01'), 'refused'), ['16kb-pages']);
  assert.match(check(data, TODAY).findings[0].detail, /arm64-v8a\/libold\.so/);
  assert.deepEqual(ids(aab({ target: 34, features: [['android.software.leanback', true]] }, lib), 'soon'), []);
});

test('16 KB alignment inside an APK and in a bundle\'s settings', () => {
  const file = 'lib/arm64-v8a/libapp.so';
  assert.deepEqual(ids(apk({}, { [file]: elf(16384) }, { stored: [file], align: 4096 }), 'soon'), ['16kb-zip']);
  assert.deepEqual(ids(apk({}, { [file]: elf(16384) }, { stored: [file], align: 16384 }), 'soon'), []);
  assert.deepEqual(ids(apk({}, { [file]: elf(16384) }), 'soon'), []);
  const lib = { 'base/lib/arm64-v8a/libapp.so': elf(16384) };
  assert.deepEqual(ids(aab({}, { ...lib, 'BundleConfig.pb': bundleConfig(1) }), 'soon'), ['16kb-zip']);
  assert.deepEqual(ids(aab({}, { ...lib, 'BundleConfig.pb': bundleConfig(2) }), 'soon'), []);
});

test('64-bit code must be there', () => {
  const old = elf(4096, { is64: false });
  assert.deepEqual(ids(aab({}, { 'base/lib/armeabi-v7a/a.so': old }), 'refused'), ['64-bit']);
  assert.deepEqual(ids(apk({}, { 'lib/armeabi-v7a/a.so': old }), 'refused'), []);
  assert.deepEqual(ids(apk({}, { 'lib/armeabi-v7a/a.so': old }), 'warn').sort(), ['64-bit', 'app-bundle']);
  const partial = aab({}, { 'base/lib/armeabi-v7a/a.so': old, 'base/lib/armeabi-v7a/b.so': old, 'base/lib/arm64-v8a/a.so': elf(16384) });
  assert.deepEqual(partial.findings.map((f) => [f.level, f.detail]), [['warn', 'b.so']]);
});

test('sensitive permissions, only from the target SDK where the rule starts', () => {
  const result = aab({ permissions: ['READ_SMS', 'SEND_SMS', 'QUERY_ALL_PACKAGES', 'READ_CONTACTS', 'INTERNET', 'android.permission.health.READ_STEPS'] });
  assert.deepEqual(result.findings.map((f) => [f.level, f.title]), [
    ['declare', 'READ_SMS, SEND_SMS'], ['declare', 'QUERY_ALL_PACKAGES'], ['declare', 'Health permissions']]);
  assert.deepEqual(aab({ target: 37, permissions: ['READ_CONTACTS'] }).findings.map((f) => f.title), ['READ_CONTACTS']);
});

test('the permissions of an app: sorted, once each, and from feature modules too', () => {
  const permissions = ['VIBRATE', 'CAMERA', 'VIBRATE', 'com.acme.app.PRIVATE'];
  const all = [NAME('CAMERA'), NAME('VIBRATE'), 'com.acme.app.PRIVATE'];
  assert.deepEqual(apk({ permissions }).app.permissions, all);
  const maps = { 'maps/manifest/AndroidManifest.xml': protoXml(manifest({ permissions: ['ACCESS_FINE_LOCATION'] })) };
  assert.deepEqual(aab({ permissions }, maps).app.permissions, [NAME('ACCESS_FINE_LOCATION'), ...all]);
});

test('a permission that the previous build did not have is a warning', () => {
  const build = (options) => zip({ 'base/manifest/AndroidManifest.xml': protoXml(manifest(options)), ...signed });
  const old = build({ permissions: ['CAMERA', 'VIBRATE'] });
  const { findings } = check(build({ permissions: ['VIBRATE', 'RECORD_AUDIO', 'NFC'] }), TODAY, old);
  assert.deepEqual(findings.map((f) => [f.id, f.level, f.title]), [
    ['new-permission', 'warn', `New permission ${NAME('NFC')}`],
    ['new-permission', 'warn', `New permission ${NAME('RECORD_AUDIO')}`]]);
  assert.match(findings[0].detail, /1\.2\.0 \(7\)/);
  assert.deepEqual(check(old, TODAY, old).findings, []);
  assert.throws(() => check(old, TODAY, ipaFile()), /App Store/);
});

test('components with an intent filter need android:exported', () => {
  const filter = ['intent-filter', {}];
  assert.deepEqual(ids(aab({ parts: [['activity', { name: '.Main' }, filter]] }), 'refused'), ['exported']);
  assert.deepEqual(ids(aab({ parts: [['activity', { name: '.Main', exported: false }, filter], ['service', { name: '.S' }]] }), 'refused'), []);
});

test('foreground services: type names, type bits, and the permission of each', () => {
  const service = (type, more) => ({ parts: [['service', { name: '.Sync', foregroundServiceType: type, ...more }]] });
  for (const result of [aab(service('dataSync|location')), apk(service(9))]) {
    assert.match(result.findings.find((f) => f.level === 'warn' && f.id === 'foreground-service').detail,
      /FOREGROUND_SERVICE_DATA_SYNC, FOREGROUND_SERVICE_LOCATION/);
    assert.equal(result.findings.find((f) => f.level === 'declare').title, 'Foreground services: DATA_SYNC, LOCATION');
  }
  const granted = aab({ ...service('dataSync'), permissions: ['FOREGROUND_SERVICE_DATA_SYNC'] });
  assert.deepEqual(granted.findings.map((f) => f.level), ['declare']);
  assert.deepEqual(aab(service('dataSync', { permission: NAME('BIND_JOB_SERVICE') })).findings, []);
});

test('accessibility and VPN services, also from a feature module', () => {
  const feature = protoXml(manifest({ parts: [['service', { name: '.V', permission: NAME('BIND_VPN_SERVICE') }]] }));
  const result = aab({ parts: [['service', { name: '.A', permission: NAME('BIND_ACCESSIBILITY_SERVICE') }]] },
    { 'extra/manifest/AndroidManifest.xml': feature });
  assert.deepEqual(ids(result, 'declare'), ['accessibility', 'vpn']);
});

const INFO = { CFBundleIdentifier: 'com.acme.app', CFBundleExecutable: 'Acme', CFBundleVersion: '42',
  CFBundleShortVersionString: '1.2.0', DTSDKName: 'iphoneos26.2', DTPlatformName: 'iphoneos', MinimumOSVersion: '15.0',
  UILaunchScreen: {}, UIApplicationSceneManifest: {}, ITSAppUsesNonExemptEncryption: false };
const without = (...keys) => Object.fromEntries(Object.entries(INFO).filter(([key]) => !keys.includes(key)));
const reasons = (types) => plist({ NSPrivacyAccessedAPITypes: Object.entries(types).map(([type, codes]) => (
  { NSPrivacyAccessedAPIType: `NSPrivacyAccessedAPICategory${type}`, NSPrivacyAccessedAPITypeReasons: codes })) });
function ipaFile(info = {}, executable = {}, files = {}, base = INFO) {
  const all = { 'Info.plist': plist({ ...base, ...info }), ...files };
  all.Acme = Buffer.isBuffer(executable) ? executable : macho(executable);
  return zip(Object.fromEntries(Object.entries(all).map(([name, data]) => [`Payload/Acme.app/${name}`, data])));
}
const ipa = (...args) => check(ipaFile(...args), TODAY);

test('a good iPhone app has no findings', () => {
  const result = ipa();
  assert.deepEqual(result.findings, []);
  assert.deepEqual(result.app, { id: 'com.acme.app', version: '1.2.0', build: '42', store: 'App Store', detail: 'iOS 26 SDK',
    permissions: [] });
});

test('the permission texts of an iPhone app count as its permissions', () => {
  const info = { NSCameraUsageDescription: 'Scan codes', NFCReaderUsageDescription: 'Read tags' };
  const result = check(ipaFile(info), TODAY, ipaFile({ NSCameraUsageDescription: 'Old text' }));
  assert.deepEqual(result.app.permissions, ['NFCReaderUsageDescription', 'NSCameraUsageDescription']);
  assert.deepEqual(result.findings.map((f) => f.title), ['New permission NFCReaderUsageDescription']);
});

test('iOS SDK, minimum version, simulator and scenes', () => {
  assert.deepEqual(ids(ipa({ DTSDKName: 'iphoneos18.5' }), 'refused'), ['ios-sdk']);
  assert.deepEqual(ids(ipa({ MinimumOSVersion: '12.4' }), 'refused'), ['minimum-ios']);
  assert.deepEqual(ids(ipa({ DTSDKName: 'iphonesimulator26.2', DTPlatformName: 'iphonesimulator' }), 'refused'), ['simulator']);
  assert.deepEqual(ids(ipa({}, {}, {}, without('UIApplicationSceneManifest')), 'warn'), ['scenes']);
  const inCode = { selectors: ['application:configurationForConnectingSceneSession:options:'] };
  assert.deepEqual(ids(ipa({}, inCode, {}, without('UIApplicationSceneManifest')), 'warn'), []);
});

test('Info.plist: versions, placeholder ID, launch screen, encryption, empty texts', () => {
  assert.deepEqual(ids(ipa({ CFBundleShortVersionString: '1.2.0-beta' }), 'refused'), ['version']);
  assert.deepEqual(ids(ipa({}, {}, {}, without('CFBundleVersion')), 'refused'), ['version']);
  assert.deepEqual(ids(ipa({ CFBundleIdentifier: 'org.reactjs.native.example.Acme' }), 'refused'), ['bundle-id']);
  assert.deepEqual(ids(ipa({}, {}, {}, without('UILaunchScreen')), 'warn'), ['launch-screen']);
  assert.deepEqual(ids(ipa({}, {}, {}, without('ITSAppUsesNonExemptEncryption')), 'declare'), ['encryption']);
  assert.deepEqual(ids(ipa({ NSCameraUsageDescription: ' ' }), 'refused'), ['purpose-string']);
});

test('protected data used without a permission text', () => {
  const contacts = { imports: ['_OBJC_CLASS_$_CNContactStore'] };
  assert.match(ipa({}, contacts).findings[0].title, /^NSContactsUsageDescription is missing/);
  assert.deepEqual(ipa({ NSContactsUsageDescription: 'Invite friends & family' }, contacts).findings, []);
});

test('privacy manifests: missing, partial, wrong and per framework', () => {
  const uses = { imports: ['_OBJC_CLASS_$_NSUserDefaults', '_stat'] };
  assert.match(ipa({}, uses).findings[0].title, /FileTimestamp, UserDefaults$/);
  const partial = ipa({}, uses, { 'PrivacyInfo.xcprivacy': reasons({ UserDefaults: ['CA92.1'] }) });
  assert.match(partial.findings[0].title, /using FileTimestamp$/);
  // Swift packages put their manifests in resource bundles.
  assert.deepEqual(ipa({}, uses, { 'A.bundle/PrivacyInfo.xcprivacy': reasons({ UserDefaults: ['CA92.1'], FileTimestamp: ['C617.1'] }) }).findings, []);
  assert.deepEqual(ids(ipa({}, {}, { 'PrivacyInfo.xcprivacy': reasons({ UserDefaults: ['C617.1'] }) }), 'refused'), ['privacy-reason']);
  assert.deepEqual(ids(ipa({}, {}, { 'PrivacyInfo.xcprivacy': 'oops' }), 'refused'), ['privacy-manifest']);
  const app = { 'PrivacyInfo.xcprivacy': reasons({ FileTimestamp: ['C617.1'] }) };
  const own = ipa({}, {}, { ...app, 'Frameworks/Mine.framework/Mine': macho({ imports: ['_stat'] }) });
  assert.match(own.findings[0].detail, /^Mine \(FileTimestamp\)/);
  const listed = ipa({}, {}, { 'Frameworks/Alamofire.framework/Alamofire': macho() });
  assert.deepEqual(ids(listed, 'warn'), ['sdk-manifest']);
});

test('UIWebView, simulator slices and unsigned apps', () => {
  const old = { 'Frameworks/Old.framework/Old': macho({ imports: ['_OBJC_CLASS_$_UIWebView'] }) };
  assert.match(ipa({}, {}, old).findings[0].title, /UIWebView is used by Old/);
  assert.deepEqual(ids(ipa({}, fat(macho(), macho({ cpu: 0x01000007, platform: 7 }))), 'refused'), ['simulator-code']);
  assert.deepEqual(ids(ipa({}, { signed: false }), 'refused'), ['signing']);
  const zipped = check(zip({ 'Acme.app/Info.plist': plist(INFO), 'Acme.app/Acme': macho() }), TODAY);
  assert.deepEqual(ids(zipped, 'refused'), ['payload']);
});

test('only App Store profiles are accepted', () => {
  const profile = (content) => ({ 'embedded.mobileprovision': Buffer.concat([Buffer.from([0x30, 0x82, 0xff]), Buffer.from(plist(content)), Buffer.from([0, 0xff])]) });
  assert.deepEqual(ipa({}, {}, profile({ Entitlements: { 'get-task-allow': false } })).findings, []);
  for (const [content, kind] of [[{ Entitlements: { 'get-task-allow': true }, ProvisionedDevices: ['x'] }, /a development/],
    [{ Entitlements: { 'get-task-allow': false }, ProvisionedDevices: ['x'] }, /an ad hoc/], [{ ProvisionsAllDevices: true }, /an enterprise/]]) {
    const result = ipa({}, {}, profile(content));
    assert.deepEqual(ids(result, 'refused'), ['signing']);
    assert.match(result.findings[0].title, kind);
  }
});

test('binary property lists', () => {
  // {"a": [true, 300, "é"]} as written by Apple's plutil.
  const data = Buffer.concat([Buffer.from('bplist00'), Buffer.from([0xd1, 1, 2, 0x51, 0x61, 0xa3, 3, 4, 5, 0x09, 0x11, 1, 0x2c, 0x61, 0, 0xe9]),
    Buffer.from([8, 11, 13, 17, 18, 21]), Buffer.from([0, 0, 0, 0, 0, 0, 1, 1]), Buffer.from([0, 0, 0, 0, 0, 0, 0, 6]),
    Buffer.alloc(8), Buffer.from([0, 0, 0, 0, 0, 0, 0, 24])]);
  assert.deepEqual(readPlist(data), { a: [true, 300, 'é'] });
});

test('names cannot send control codes to the terminal', () => {
  assert.equal(aab({ id: 'a\x1b[2Jb' }).app.id, 'a[2Jb');
});

test('damaged files fail quickly', () => {
  const data = macho({ imports: ['_stat'] });
  data.writeUInt32LE(0xffffffff, 32 + 152 + 12);
  assert.throws(() => readMacho(data), /damaged/);
  // Forty lists, each holding the next one eight times.
  const lists = Array.from({ length: 40 }, (_, i) => Buffer.from([0xa8, ...Array(8).fill(i + 1)]));
  const table = 8 + 40 * 9 + 1;
  const offsets = Buffer.alloc(41 * 2);
  for (let i = 0; i <= 40; i++) offsets.writeUInt16BE(8 + i * 9, i * 2);
  const end = Buffer.alloc(32);
  end[6] = 2;
  end[7] = 1;
  end.writeBigUInt64BE(41n, 8);
  end.writeBigUInt64BE(BigInt(table), 24);
  assert.throws(() => readPlist(Buffer.concat([Buffer.from('bplist00'), ...lists, Buffer.from([9]), offsets, end])), /too complex/);
});

test('command line: exit codes, JSON, dates and bad files', () => {
  const folder = mkdtempSync(join(tmpdir(), 'willitship-'));
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/willitship.js', import.meta.url)), ...args],
    { cwd: folder, encoding: 'utf8' });
  try {
    const app = (options, files = {}) => zip({ 'base/manifest/AndroidManifest.xml': protoXml(manifest(options)), ...signed, ...files });
    writeFileSync(join(folder, 'good.aab'), app());
    writeFileSync(join(folder, 'bad.aab'), app({ target: 30 }));
    writeFileSync(join(folder, 'old.aab'), app({}, { 'base/lib/arm64-v8a/a.so': elf(4096) }));
    writeFileSync(join(folder, 'other.zip'), zip({ 'a.txt': 'a' }));
    writeFileSync(join(folder, 'text.aab'), 'text');
    assert.equal(run('good.aab').status, 0);
    assert.match(run('good.aab').stdout, /Nothing found that blocks the upload/);
    assert.equal(run('bad.aab').status, 1);
    assert.match(run('bad.aab').stdout, /WILL BE REFUSED[\s\S]*Targets Android API 30[\s\S]*1 problem to fix/);
    assert.equal(run('old.aab', '--on', '2026-12-27').status, 0);
    assert.equal(run('old.aab', '--on', '2026-12-27', '--strict').status, 1);
    assert.equal(run('old.aab', '--on', '2027-02-01').status, 1);
    assert.equal(run('good.aab', '--on', 'tomorrow').status, 2);
    assert.equal(JSON.parse(run('good.aab', 'bad.aab', '--json').stdout)[1].findings[0].id, 'target-sdk');
    for (const file of ['other.zip', 'text.aab', 'absent.aab']) {
      const result = run(file);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /^willitship: cannot check /);
      assert.doesNotMatch(result.stderr, /\n +at /);
    }
    writeFileSync(join(folder, 'new.aab'), app({ permissions: ['NFC'] }));
    assert.match(run('new.aab', '--permissions').stdout, /PERMISSIONS\n  android\.permission\.NFC\n/);
    assert.match(run('good.aab', '--permissions').stdout, /PERMISSIONS\n  none\n/);
    assert.doesNotMatch(run('new.aab').stdout, /NFC/);
    assert.match(run('new.aab', '--compare', 'good.aab').stdout, /WARNINGS\n  \* New permission android\.permission\.NFC/);
    assert.equal(run('new.aab', '--compare', 'good.aab').status, 0);
    assert.equal(run('new.aab', '--compare', 'good.aab', '--strict').status, 1);
    assert.equal(run('good.aab', '--compare', 'new.aab', '--strict').status, 0);
    for (const old of ['absent.aab', 'text.aab']) {
      const result = run('new.aab', '--compare', old);
      assert.equal(result.status, 2);
      assert.ok(result.stderr.startsWith(`willitship: cannot check ${old}: `), result.stderr);
    }
    assert.equal(run('--nope').status, 2);
    assert.equal(run().status, 2);
    assert.equal(run('--help').status, 0);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
