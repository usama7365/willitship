import { readMacho } from './macho.js';
import { readPlist } from './plist.js';

const APPLE = 'https://developer.apple.com/';
const REQUIREMENTS = `${APPLE}news/upcoming-requirements/`;
const REASONS_PAGE = `${APPLE}documentation/bundleresources/describing-use-of-required-reason-api`;
const PURPOSE_PAGE = `${APPLE}documentation/uikit/requesting-access-to-protected-resources`;
const KEYS_PAGE = `${APPLE}documentation/bundleresources/information-property-list/`;

// APIs that need a reason in the privacy manifest: symbols, selectors, and the reasons Apple takes.
const CATEGORY = 'NSPrivacyAccessedAPICategory';
const REASONS = {
  FileTimestamp: [['_NSFileCreationDate', '_NSFileModificationDate', '_NSURLContentModificationDateKey',
    '_NSURLCreationDateKey', '_getattrlist', '_getattrlistbulk', '_fgetattrlist', '_stat', '_fstat',
    '_fstatat', '_lstat', '_getattrlistat'], ['fileModificationDate'], ['DDA9.1', 'C617.1', '3B52.1', '0A2A.1']],
  SystemBootTime: [['_mach_absolute_time'], ['systemUptime'], ['35F9.1', '8FFB.1', '3D61.1']],
  DiskSpace: [['_NSURLVolumeAvailableCapacityKey', '_NSURLVolumeAvailableCapacityForImportantUsageKey',
    '_NSURLVolumeAvailableCapacityForOpportunisticUsageKey', '_NSURLVolumeTotalCapacityKey',
    '_NSFileSystemFreeSize', '_NSFileSystemSize', '_statfs', '_statvfs', '_fstatfs', '_fstatvfs'], [],
  ['85F4.1', 'E174.1', '7D9E.1', 'B728.1']],
  ActiveKeyboards: [[], ['activeInputModes'], ['3EC4.1', '54BD.1']],
  UserDefaults: [['_OBJC_CLASS_$_NSUserDefaults'], [], ['CA92.1', '1C8F.1', 'C56D.1', 'AC6B.1']],
};

// Classes that open protected data, and the Info.plist keys of which one must be there.
const PURPOSES = [
  ['PHPhotoLibrary', ['NSPhotoLibraryUsageDescription', 'NSPhotoLibraryAddUsageDescription']],
  ['CLLocationManager', ['NSLocationWhenInUseUsageDescription']],
  ['CNContactStore', ['NSContactsUsageDescription']],
  ['EKEventStore', ['NSCalendarsUsageDescription', 'NSCalendarsFullAccessUsageDescription',
    'NSCalendarsWriteOnlyAccessUsageDescription', 'NSRemindersUsageDescription',
    'NSRemindersFullAccessUsageDescription']],
  ['AVCaptureDevice', ['NSCameraUsageDescription', 'NSMicrophoneUsageDescription']],
  ['AVAudioRecorder', ['NSMicrophoneUsageDescription']],
  ['SFSpeechRecognizer', ['NSSpeechRecognitionUsageDescription']],
  ['CBCentralManager', ['NSBluetoothAlwaysUsageDescription']],
  ['CBPeripheralManager', ['NSBluetoothAlwaysUsageDescription']],
  ['CMMotionActivityManager', ['NSMotionUsageDescription']],
  ['CMPedometer', ['NSMotionUsageDescription']],
  ['HKHealthStore', ['NSHealthShareUsageDescription', 'NSHealthUpdateUsageDescription']],
  ['HMHomeManager', ['NSHomeKitUsageDescription']],
  ['ATTrackingManager', ['NSUserTrackingUsageDescription']],
  ['MPMediaLibrary', ['NSAppleMusicUsageDescription']],
  ['MPMediaQuery', ['NSAppleMusicUsageDescription']],
  ['INPreferences', ['NSSiriUsageDescription']],
  ['NFCNDEFReaderSession', ['NFCReaderUsageDescription']],
  ['NFCTagReaderSession', ['NFCReaderUsageDescription']],
  ['NISession', ['NSNearbyInteractionUsageDescription', 'NSNearbyInteractionAllowOnceUsageDescription']],
];

// https://developer.apple.com/support/third-party-SDK-requirements/
const LISTED_SDKS = new Set(`Abseil AFNetworking Alamofire AppAuth BoringSSL openssl_grpc Capacitor Charts
connectivity_plus Cordova device_info_plus DKImagePickerController DKPhotoGallery FBAEMKit FBLPromises
FBSDKCoreKit FBSDKCoreKit_Basics FBSDKLoginKit FBSDKShareKit file_picker FirebaseABTesting FirebaseAuth
FirebaseCore FirebaseCoreDiagnostics FirebaseCoreExtension FirebaseCoreInternal FirebaseCrashlytics
FirebaseDynamicLinks FirebaseFirestore FirebaseInstallations FirebaseMessaging FirebaseRemoteConfig Flutter
flutter_inappwebview flutter_local_notifications fluttertoast FMDB geolocator_apple GoogleDataTransport
GoogleSignIn GoogleToolboxForMac GoogleUtilities grpcpp GTMAppAuth GTMSessionFetcher hermes image_picker_ios
IQKeyboardManager IQKeyboardManagerSwift Kingfisher leveldb Lottie MBProgressHUD nanopb OneSignal
OneSignalCore OneSignalExtension OneSignalOutcomes OpenSSL OrderedSet package_info package_info_plus
path_provider path_provider_ios Promises Protobuf Reachability RealmSwift RxCocoa RxRelay RxSwift SDWebImage
share_plus shared_preferences_ios SnapKit sqflite Starscream SVProgressHUD SwiftyGif SwiftyJSON Toast
UnityFramework url_launcher url_launcher_ios video_player_avfoundation wakelock webview_flutter_wkwebview`.split(/\s+/));

const list = (items, most = 4) => (items.length > most
  ? `${items.slice(0, most).join(', ')} and ${items.length - most} more` : items.join(', '));
const major = (version) => parseInt(/\d+/.exec(version ?? '')?.[0] ?? '', 10);

/** The privacy categories a piece of code uses, each with one API as an example. */
function usedCategories(slices) {
  const used = new Map();
  for (const [category, [symbols, selectors]] of Object.entries(REASONS)) {
    for (const slice of slices) {
      const symbol = symbols.find((name) => slice.imports.has(name))
        ?? selectors.find((name) => slice.selectors.has(name));
      if (symbol) used.set(category, symbol.replace(/^_(OBJC_CLASS_\$_)?/, ''));
    }
  }
  return used;
}

function checkBuild(info, main, add) {
  const sdk = major(info.DTSDKName ?? info.DTPlatformVersion ?? main.sdk);
  const simulator = /simulator/i.test(info.DTPlatformName ?? main.platform);
  if (simulator) {
    add('simulator', 'refused', 'Built for the simulator', '',
      'Archive the app for "Any iOS Device".', REQUIREMENTS);
  } else if (sdk < 26) {
    add('ios-sdk', 'refused', `Built with the iOS ${sdk} SDK, Apple needs 26`,
      'Applies to every upload since April 28, 2026.', 'Build with Xcode 26 or later.', REQUIREMENTS);
  }
  if (major(info.MinimumOSVersion) < 13 && /iphoneos|^$/i.test(info.DTPlatformName ?? '')) {
    add('minimum-ios', 'refused', `Supports iOS ${info.MinimumOSVersion}, Apple needs 13 or later`,
      'Applies to every upload since September 9, 2026.', 'Set the deployment target to 13.0 or later.', REQUIREMENTS);
  }
  if (!info.UIApplicationSceneManifest && !simulator && sdk >= 26) {
    // The scene can also come from the app delegate, which a built file does not show for certain.
    const inCode = main.selectors.has('application:configurationForConnectingSceneSession:options:');
    if (!inCode) {
      add('scenes', 'warn', 'No UIScene life cycle',
        sdk >= 27 ? 'Apps built with this SDK do not start without it.' : 'The next SDK makes it required: without it the app does not start.',
        'Move the app to the scene-based life cycle.',
        `${APPLE}documentation/technotes/tn3187-migrating-to-the-uikit-scene-based-life-cycle`);
    }
  }
}

function checkInfo(info, add) {
  for (const key of ['CFBundleVersion', 'CFBundleShortVersionString']) {
    const value = String(info[key] ?? '');
    if (!/^\d+(\.\d+)*$/.test(value)) {
      add('version', 'refused', `${key} is ${value ? `"${value}"` : 'missing'}`, 'Only digits and dots are allowed.',
        'Use one to three numbers, such as 1.4.0.', KEYS_PAGE + key.toLowerCase());
    }
  }
  const id = String(info.CFBundleIdentifier ?? '');
  if (/^(com\.example|org\.reactjs\.native\.example)(\.|$)/.test(id)) {
    add('bundle-id', 'refused', `Bundle ID ${id} is a placeholder`, '',
      'Set the bundle ID you registered in your developer account.', `${KEYS_PAGE}cfbundleidentifier`);
  }
  if (!info.UILaunchStoryboardName && !info.UILaunchScreen && !info.UILaunchScreens && !info.UILaunchStoryboards) {
    add('launch-screen', 'warn', 'No launch screen', 'Without one the app does not fill the screen of current iPhones.',
      'Add UILaunchScreen or UILaunchStoryboardName to Info.plist.', `${KEYS_PAGE}uilaunchscreen`);
  }
  if (info.ITSAppUsesNonExemptEncryption === undefined) {
    add('encryption', 'declare', 'ITSAppUsesNonExemptEncryption is not set',
      'App Store Connect will ask about encryption at every upload.',
      'Add the key to Info.plist: false if you only use HTTPS or other exempt encryption.',
      `${KEYS_PAGE}itsappusesnonexemptencryption`);
  }
}

function checkPurposes(info, code, add) {
  const blank = Object.keys(info).filter((key) => /UsageDescription$/.test(key)
    && (typeof info[key] !== 'string' || !info[key].trim()));
  if (blank.length) {
    add('purpose-string', 'refused', `Empty permission text: ${list(blank)}`, '',
      'Say in one sentence what the app does with it.', PURPOSE_PAGE);
  }
  const missing = new Map();
  for (const [type, keys] of PURPOSES) {
    if (keys.some((key) => info[key] !== undefined)) continue;
    const users = code.filter(({ slices }) => slices.some((s) => s.imports.has(`_OBJC_CLASS_$_${type}`)));
    if (users.length) missing.set(keys[0], { type, users: users.map((user) => user.name) });
  }
  for (const [key, { type, users }] of missing) {
    add('purpose-string', 'warn', `${key} is missing`, `${type} is used by ${list(users)}. Apple can refuse this as ITMS-90683.`,
      'Add the text to Info.plist, or remove the code that uses it.', PURPOSE_PAGE);
  }
}

function checkPrivacy(main, frameworks, manifests, add) {
  const declared = (paths) => {
    const reasons = new Map();
    for (const { path, content } of manifests.filter((item) => paths(item.path))) {
      for (const item of Array.isArray(content.NSPrivacyAccessedAPITypes) ? content.NSPrivacyAccessedAPITypes : []) {
        const category = String(item.NSPrivacyAccessedAPIType ?? '').replace(CATEGORY, '');
        const given = [item.NSPrivacyAccessedAPITypeReasons ?? []].flat();
        const wrong = REASONS[category] ? given.filter((reason) => !REASONS[category][2].includes(reason)) : given;
        if (!REASONS[category] || wrong.length || !given.length) {
          add('privacy-reason', 'refused', `Invalid entry in ${path}`,
            REASONS[category] ? `${CATEGORY}${category}: ${list(wrong) || 'no reason given'}` : `Unknown category "${item.NSPrivacyAccessedAPIType}"`,
            'Use a reason from Apple\'s list for that category.', REASONS_PAGE);
        }
        if (given.length) reasons.set(category, given);
      }
    }
    return reasons;
  };
  // Apple's page says such apps are not accepted, yet some are live in the store: so a warning.
  const absent = (slices, reasons) => [...usedCategories(slices)].filter(([category]) => !reasons.has(category));
  const own = absent(main, declared((path) => !/^(Frameworks|PlugIns)\//.test(path)));
  if (own.length) {
    add('privacy-reason', 'warn', `No reason given for using ${own.map(([category]) => category).join(', ')}`,
      `Found ${own.map(([, api]) => api).join(', ')}. Apple can refuse this as ITMS-91053.`,
      `Add ${own.map(([category]) => CATEGORY + category).join(', ')} to PrivacyInfo.xcprivacy.`, REASONS_PAGE);
  }
  const silent = [];
  const partial = [];
  for (const { name, folder, slices } of frameworks) {
    const present = manifests.some(({ path }) => path.startsWith(folder));
    const reasons = declared((path) => path.startsWith(folder));
    if (!present && LISTED_SDKS.has(name)) silent.push(name);
    else if (absent(slices, reasons).length) partial.push(`${name} (${absent(slices, reasons).map(([category]) => category).join(', ')})`);
  }
  if (partial.length) {
    add('privacy-reason', 'warn', `${partial.length === 1 ? 'A framework gives' : `${partial.length} frameworks give`} no reason for the APIs used`,
      `${list(partial)}. The app's own manifest does not cover a framework.`,
      'Update them to versions with a complete PrivacyInfo.xcprivacy.', REASONS_PAGE);
  }
  if (silent.length) {
    add('sdk-manifest', 'warn', `No privacy manifest in ${list(silent)}`,
      'Apple needs one from this SDK in new apps, and in updates that add it.',
      'Update the SDK to a version with PrivacyInfo.xcprivacy.', `${APPLE}support/third-party-SDK-requirements/`);
  }
}

function checkSigning(profile, signed, add) {
  const url = `${APPLE}documentation/xcode/distributing-your-app-for-beta-testing-and-releases`;
  const fix = 'Export the archive with the "App Store Connect" method.';
  if (!signed) add('signing', 'refused', 'The app is not signed', '', fix, url);
  if (!profile) return;
  // The profile is a signed envelope around a plain property list.
  const text = profile.toString('latin1');
  const content = readPlist(Buffer.from(text.slice(text.indexOf('<?xml'), text.indexOf('</plist>') + 8), 'latin1'));
  const kind = content.ProvisionsAllDevices ? 'enterprise'
    : content.Entitlements?.['get-task-allow'] === true ? 'development'
      : content.ProvisionedDevices ? 'ad hoc' : '';
  if (kind) add('signing', 'refused', `Signed with an ${kind} profile, not for the App Store`.replace('an development', 'a development'), '', fix, url);
}

export function checkIos(data, entries, add) {
  const infoFile = entries.find(({ name }) => /^(Payload\/)?[^/]+\.app\/Info\.plist$/.test(name));
  if (!infoFile) throw new Error('no Payload/<app>.app/Info.plist inside');
  if (!infoFile.name.startsWith('Payload/')) {
    add('payload', 'refused', 'The app is not in a Payload folder', 'This is a zipped .app, not an .ipa made by Xcode.',
      'Export the archive from Xcode, or with `xcodebuild -exportArchive`.',
      `${APPLE}documentation/xcode/distributing-your-app-for-beta-testing-and-releases`);
  }
  const root = infoFile.name.slice(0, -'Info.plist'.length);
  const files = new Map(entries.filter(({ name }) => name.startsWith(root))
    .map((entry) => [entry.name.slice(root.length), entry]));
  const info = readPlist(infoFile.read());
  const executable = files.get(String(info.CFBundleExecutable));
  if (!executable) throw new Error('the executable named in Info.plist is missing');
  const slices = readMacho(executable.read());

  const frameworks = [];
  for (const [path, entry] of files) {
    const match = /^(Frameworks\/([^/]+)\.framework\/)([^/]+)$/.exec(path);
    if (match && match[2] === match[3]) {
      frameworks.push({ name: match[2], folder: match[1], slices: readMacho(entry.read()) });
    }
  }
  const code = [{ name: 'the app', slices }, ...frameworks];

  checkBuild(info, slices[0], add);
  checkInfo(info, add);
  checkSigning(files.get('embedded.mobileprovision')?.read(), slices.every((slice) => slice.signed), add);

  const foreign = code.filter((item) => item.slices.some((slice) => /86/.test(slice.arch) || /Simulator/.test(slice.platform)));
  if (foreign.length && !/simulator/i.test(info.DTPlatformName ?? '')) {
    add('simulator-code', 'refused', `Simulator code inside ${list(foreign.map(({ name }) => name))}`, '',
      'Ship the SDK as an .xcframework, or strip x86_64 before archiving.', REQUIREMENTS);
  }
  const old = code.filter((item) => item.slices.some((slice) => slice.imports.has('_OBJC_CLASS_$_UIWebView')));
  if (old.length) {
    add('uiwebview', 'refused', `UIWebView is used by ${list(old.map(({ name }) => name))}`,
      'Refused as ITMS-90809.', 'Update or replace the SDK. WKWebView is the replacement.',
      `${APPLE}documentation/uikit/uiwebview`);
  }
  checkPurposes(info, code, add);

  const manifests = [];
  for (const [path, entry] of files) {
    if (!/(^|\/)PrivacyInfo\.xcprivacy$/.test(path)) continue;
    try {
      manifests.push({ path, content: readPlist(entry.read()) ?? {} });
    } catch {
      add('privacy-manifest', 'refused', `${path} is not a valid property list`, '',
        'Create it again with Xcode\'s privacy manifest template.', `${APPLE}documentation/bundleresources/privacy-manifest-files`);
    }
  }
  checkPrivacy(slices, frameworks, manifests, add);

  return { id: String(info.CFBundleIdentifier ?? ''), version: String(info.CFBundleShortVersionString ?? ''),
    build: String(info.CFBundleVersion ?? ''), store: 'App Store',
    detail: `iOS ${major(info.DTSDKName ?? slices[0].sdk)} SDK`,
    permissions: Object.keys(info).filter((key) => key.endsWith('UsageDescription')).sort() };
}
