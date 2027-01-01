import { readAxml } from './axml.js';
import { PAGE, readElf } from './elf.js';
import { fields, readProtoXml } from './proto.js';

const PLAY = 'https://support.google.com/googleplay/android-developer/answer/';
const DOCS = 'https://developer.android.com/';
const PERMISSION = 'android.permission.';

const TARGET = [
  [/^android\.hardware\.type\.watch$/, 35, 'Wear OS'],
  [/^android\.hardware\.type\.automotive$/, 35, 'Android Automotive'],
  [/^android\.software\.leanback$/, 34, 'Android TV'],
  [/^android\.software\.xr\./, 34, 'Android XR'],
];

// Permissions Google Play asks about: what for, since which target SDK, and the page that says so.
const SENSITIVE = [
  [['READ_SMS', 'RECEIVE_SMS', 'SEND_SMS', 'WRITE_SMS', 'RECEIVE_MMS', 'RECEIVE_WAP_PUSH'], 0,
    'only for the default SMS, phone or assistant app, with few exceptions', '10208820'],
  [['READ_CALL_LOG', 'WRITE_CALL_LOG', 'PROCESS_OUTGOING_CALLS'], 0,
    'only for the default SMS, phone or assistant app, with few exceptions', '10208820'],
  [['QUERY_ALL_PACKAGES'], 30, 'only when seeing every installed app is a core feature', '10158779'],
  [['MANAGE_EXTERNAL_STORAGE'], 30, 'only when access to all files is a core feature', '10467955'],
  [['READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO'], 33, 'only when the photo picker is not enough', '14115180'],
  [['READ_CONTACTS'], 37, 'only when the contact picker is not enough', '14115180'],
  [['ACCESS_BACKGROUND_LOCATION'], 0, 'only when a core feature needs location in the background', '9888170'],
  [['USE_EXACT_ALARM'], 33, 'only for alarm clocks, timers and calendars', '9888170'],
  [['USE_FULL_SCREEN_INTENT'], 34, 'granted by default only to alarm and calling apps', '13392821'],
  [['REQUEST_INSTALL_PACKAGES'], 26, 'only when installing packages is a core feature', '12085295'],
];

// android:foregroundServiceType, as text in a bundle and as bits in an APK.
const SERVICE_TYPES = {
  dataSync: [1, 'DATA_SYNC'],
  mediaPlayback: [2, 'MEDIA_PLAYBACK'],
  phoneCall: [4, 'PHONE_CALL'],
  location: [8, 'LOCATION'],
  connectedDevice: [16, 'CONNECTED_DEVICE'],
  mediaProjection: [32, 'MEDIA_PROJECTION'],
  camera: [64, 'CAMERA'],
  microphone: [128, 'MICROPHONE'],
  health: [256, 'HEALTH'],
  remoteMessaging: [512, 'REMOTE_MESSAGING'],
  systemExempted: [1024, 'SYSTEM_EXEMPTED'],
  mediaProcessing: [8192, 'MEDIA_PROCESSING'],
  specialUse: [1073741824, 'SPECIAL_USE'],
};

const serviceTypes = (value) => Object.entries(SERVICE_TYPES).filter(([name, [bit]]) => (
  /^(0x[\da-f]+|\d+)$/i.test(value) ? Number(value) & bit : String(value).split('|').includes(name)));

const list = (items, most = 4) => (items.length > most
  ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : items.join(', '));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function checkLibraries(libraries, bundle, add) {
  const abis = new Set(libraries.map(({ abi }) => abi));
  for (const [abi, wide] of [['armeabi-v7a', 'arm64-v8a'], ['x86', 'x86_64']]) {
    if (!abis.has(abi) || abis.has(wide)) continue;
    // One APK per processor type is allowed, so an APK alone does not prove that 64-bit is missing.
    add('64-bit', bundle ? 'refused' : 'warn', `Native code for ${abi} but not for ${wide}`,
      bundle ? '' : `Fine only if you also upload an APK with ${wide}.`,
      `Build your native libraries for ${wide} too.`, `${DOCS}google/play/requirements/64-bit`);
  }
  if (abis.has('arm64-v8a') && abis.has('armeabi-v7a')) {
    const names = (abi) => libraries.filter((l) => l.abi === abi).map((l) => l.file);
    const wide = new Set(names('arm64-v8a'));
    const absent = names('armeabi-v7a').filter((file) => !wide.has(file));
    if (absent.length) {
      add('64-bit', 'warn', `${plural(absent.length, 'library')} only in the 32-bit version`.replace('librarys', 'libraries'),
        list(absent), 'If the app loads it, 64-bit phones will crash. Update the package that ships it.',
        `${DOCS}google/play/requirements/64-bit`);
    }
  }
}

function checkPages(libraries, target, bundleConfig, add) {
  if (target < 35) return;
  const bad = [];
  const shifted = [];
  for (const { entry, abi, file } of libraries) {
    if (abi !== 'arm64-v8a' && abi !== 'x86_64') continue;
    let elf;
    try {
      elf = readElf(entry.read());
    } catch {
      continue;
    }
    if (!elf.is64) continue;
    if (elf.align < PAGE) bad.push(`${abi}/${file}`);
    else if (!bundleConfig && entry.stored && entry.offset % PAGE) shifted.push(`${abi}/${file}`);
  }
  const url = `${DOCS}guide/practices/page-sizes`;
  if (bad.length) {
    add('16kb-pages', { from: '2027-02-01' }, `${plural(bad.length, 'native file')} cannot run on 16 KB pages`,
      list(bad), 'Update the packages that ship them. `npx so16k <file> --blame node_modules` names each one.', url);
  }
  if (shifted.length) {
    add('16kb-zip', { from: '2027-02-01' }, `${plural(shifted.length, 'native file')} not aligned to 16 KB inside the APK`,
      list(shifted), 'Build with Android Gradle Plugin 8.5.1 or later, or run `zipalign -P 16 4`.', url);
  }
  if (bundleConfig && libraries.length) {
    // BundleConfig.optimizations.uncompress_native_libraries: 1 is "enabled", 2 is "alignment".
    const optimizations = fields(bundleConfig).get(2)?.[0];
    const native = optimizations && fields(optimizations).get(2)?.[0];
    const settings = native && fields(native);
    if (settings?.get(1)?.[0] === 1 && (settings.get(2)?.[0] ?? 1) < 2) {
      add('16kb-zip', { from: '2027-02-01' }, 'The bundle asks for APKs aligned to 4 KB', '',
        'Build with Android Gradle Plugin 8.5.1 or later.', url);
    }
  }
}

function checkPermissions(names, target, add) {
  for (const [group, since, rule, page] of SENSITIVE) {
    const used = group.filter((name) => names.has(PERMISSION + name));
    if (!used.length || target < since) continue;
    add('sensitive-permission', 'declare', used.join(', '), `Allowed ${rule}.`.replace('Allowed granted', 'Granted'),
      'Fill in the declaration in Play Console, or remove the permission.', PLAY + page);
  }
  const health = [...names].filter((name) => name.startsWith(`${PERMISSION}health.`));
  if (health.length) {
    add('sensitive-permission', 'declare', 'Health permissions',
      list(health.map((name) => name.split('.').pop())),
      'Fill in the health declaration in Play Console, or remove them.', `${PLAY}9888170`);
  }
}

function checkComponents(application, permissions, target, add) {
  const open = [];
  const types = new Map();
  for (const part of application.children) {
    if (!/^(activity|activity-alias|service|receiver)$/.test(part.name)) continue;
    const { name = '?', exported, permission, foregroundServiceType: type } = part.attributes;
    if (exported === undefined && part.children.some((child) => child.name === 'intent-filter')) open.push(name);
    // The system starts job services as jobs, without the foreground service permission.
    if (part.name !== 'service' || permission === `${PERMISSION}BIND_JOB_SERVICE`) continue;
    for (const [, [, suffix]] of type === undefined ? [] : serviceTypes(type)) {
      types.set(suffix, [...(types.get(suffix) ?? []), name]);
    }
    if (permission === `${PERMISSION}BIND_ACCESSIBILITY_SERVICE`) {
      add('accessibility', 'declare', 'Accessibility service', name,
        'Fill in the accessibility declaration in Play Console.', `${PLAY}10964491`);
    } else if (permission === `${PERMISSION}BIND_VPN_SERVICE`) {
      add('vpn', 'declare', 'VPN service', name,
        'Say in the store listing that the app uses VpnService, and what for.', `${PLAY}9888170`);
    }
  }
  if (target >= 31 && open.length) {
    add('exported', 'refused', `${plural(open.length, 'component')} without android:exported`,
      `${list(open)}. Android 12 and later refuse to install the app.`,
      'Set android:exported on every component that has an intent filter.',
      `${DOCS}about/versions/12/behavior-changes-12`);
  }
  if (target < 34) return;
  const missing = [...types.keys()].filter((type) => !permissions.has(`${PERMISSION}FOREGROUND_SERVICE_${type}`));
  if (missing.length) {
    add('foreground-service', 'warn', 'Foreground service type without its permission',
      `${list(missing.map((type) => `FOREGROUND_SERVICE_${type}`))}. Starting the service crashes the app.`,
      'Add the permission to the manifest.', `${DOCS}about/versions/14/changes/fgs-types-required`);
  }
  const declared = [...types.keys()].filter((type) => type !== 'SYSTEM_EXEMPTED');
  if (declared.length) {
    add('foreground-service', 'declare', `Foreground services: ${declared.join(', ')}`,
      list([...new Set(declared.flatMap((type) => types.get(type)))]),
      'Describe each type in Play Console, with a video of the feature.', `${PLAY}13392821`);
  }
}

function checkSigning(data, entries, bundle, add) {
  const certificates = entries.filter(({ name }) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(name));
  // An APK keeps newer signatures between its files and its directory.
  const { directory } = entries[0];
  const block = data.toString('latin1', directory - 16, directory) === 'APK Sig Block 42'
    ? data.subarray(Math.max(0, directory - 8 - Number(data.readBigUInt64LE(directory - 24))), directory)
    : Buffer.alloc(0);
  const url = `${DOCS}studio/publish/app-signing`;
  if (!certificates.length && !block.length) {
    add('signing', 'refused', `The ${bundle ? 'bundle' : 'APK'} is not signed`, '',
      'Sign the release build with your upload key.', url);
  } else if ([block, ...certificates.map((entry) => entry.read())].some((part) => part.includes('Android Debug'))) {
    add('signing', 'refused', 'Signed with the debug key', 'Google Play does not accept the debug certificate.',
      'Sign the release build with your upload key.', url);
  }
}

export function checkAndroid(data, entries, add) {
  const find = (name) => entries.find((entry) => entry.name === name);
  const bundled = find('base/manifest/AndroidManifest.xml');
  const bundle = Boolean(bundled);
  const manifests = entries.filter(({ name }) => (
    bundle ? /^[^/]+\/manifest\/AndroidManifest\.xml$/.test(name) : name === 'AndroidManifest.xml'));
  if (!manifests.length) throw new Error('no AndroidManifest.xml inside');
  const manifest = bundle ? readProtoXml(bundled.read()) : readAxml(manifests[0].read());
  const all = bundle ? manifests.map((entry) => readProtoXml(entry.read())) : [manifest];
  const children = (name) => all.flatMap((root) => root.children.filter((child) => child.name === name));
  const application = {
    attributes: manifest.children.find((child) => child.name === 'application')?.attributes ?? {},
    // A bundle's base manifest repeats what its feature modules declare.
    children: [...new Map(children('application').flatMap((item) => item.children)
      .map((child, i) => [child.attributes.name ? `${child.name} ${child.attributes.name}` : i, child])).values()],
  };

  const id = String(manifest.attributes.package ?? '');
  const sdk = manifest.children.find((child) => child.name === 'uses-sdk')?.attributes ?? {};
  const target = sdk.targetSdkVersion ?? sdk.minSdkVersion ?? 1;
  const required = children('uses-feature').filter((feature) => feature.attributes.required !== false)
    .map((feature) => String(feature.attributes.name));
  const [, needed, device] = TARGET.find(([pattern]) => required.some((name) => pattern.test(name)))
    ?? [null, 36, 'phone and tablet'];
  const targetUrl = `${PLAY}11926878`;
  if (typeof target !== 'number') {
    add('target-sdk', 'refused', `Built for a preview of Android (${target})`, '',
      `Set targetSdk to ${needed} or higher.`, targetUrl);
  } else if (target < needed) {
    add('target-sdk', 'refused', `Targets Android API ${target}, ${device} apps need ${needed}`,
      'Applies to new apps and to updates.', `Set targetSdk to ${needed} in build.gradle.`, targetUrl);
  }
  const level = typeof target === 'number' ? target : 10000;

  const code = manifest.attributes.versionCode;
  if (!Number.isInteger(code) || code < 1 || code > 2100000000) {
    add('version-code', 'refused', `versionCode is ${code ?? 'missing'}`, '',
      'Use a whole number from 1 to 2100000000, higher than your last upload.', `${PLAY}9859152`);
  }
  if (/^com\.example(\.|$)/.test(id)) {
    add('package-name', 'refused', `Package name ${id} is a placeholder`,
      'Google Play does not take names that start with com.example.',
      'Set your own applicationId. It can never change after the first release.', `${PLAY}9859152`);
  }
  if (application.attributes.debuggable === true) {
    add('debuggable', 'refused', 'The app is debuggable', '',
      'Upload the release build, without debuggable.', `${DOCS}studio/publish/preparing`);
  }
  if (application.attributes.testOnly === true) {
    add('test-only', 'refused', 'The app is marked testOnly', 'Android Studio does this when you press Run.',
      'Upload a build made with `gradlew bundleRelease`.', `${DOCS}guide/topics/manifest/application-element`);
  }
  if (!bundle) {
    add('app-bundle', 'warn', 'This is an APK', 'New apps must be uploaded as an app bundle.',
      'Build an .aab with `gradlew bundleRelease`.', `${DOCS}guide/app-bundle`);
  }
  checkSigning(data, entries, bundle, add);

  const permissions = new Set([...children('uses-permission'), ...children('uses-permission-sdk-23')]
    .map((item) => item.attributes.name).filter(Boolean).map(String));
  checkPermissions(permissions, level, add);
  checkComponents(application, permissions, level, add);

  const pattern = bundle ? /^[^/]+\/lib\/([^/]+)\/([^/]+\.so)$/ : /^lib\/([^/]+)\/([^/]+\.so)$/;
  const libraries = entries.flatMap((entry) => {
    const match = pattern.exec(entry.name);
    return match ? [{ entry, abi: match[1], file: match[2] }] : [];
  });
  checkLibraries(libraries, bundle, add);
  // An old target has to be raised first, and then the rule applies.
  checkPages(libraries, Math.max(level, needed), bundle ? find('BundleConfig.pb')?.read() : null, add);

  return { id, version: String(manifest.attributes.versionName ?? ''), build: String(code ?? ''),
    store: 'Google Play', detail: `targets API ${target}`, permissions: [...permissions].sort() };
}
