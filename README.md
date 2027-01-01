# willitship

[![CI](https://github.com/usama7365/willitship/actions/workflows/ci.yml/badge.svg)](https://github.com/usama7365/willitship/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/willitship)](https://www.npmjs.com/package/willitship)
![No dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
[![MIT](https://img.shields.io/badge/license-MIT-lightgrey)](https://github.com/usama7365/willitship/blob/main/LICENSE)

**Will Google Play or the App Store refuse your app? Find out before you upload it.**

```sh
npx willitship app-release.aab
npx willitship MyApp.ipa
```

![Terminal: willitship says an .aab will be refused for its target SDK and debug key, and an .ipa for its iOS SDK and UIWebView](https://raw.githubusercontent.com/usama7365/willitship/main/docs/demo.gif)

(Made-up apps. The output is real.)

It reads the file you are about to upload: `.aab`, `.apk` or `.ipa`. So it works the same for React
Native, Expo, Flutter, Unity, Kotlin and Swift, and it sees what your SDKs added, not only your code.

- **Checks iPhone apps on Windows and Linux too.** No Mac, Xcode, Android SDK or store account.
- **Nothing is uploaded.** The file is read on your computer, and the tool makes no network requests.
- **Every finding has a fix and a link** to the page the rule comes from.

It needs Node.js 20 or newer and has no dependencies.

## What it finds

### Google Play

| Result | Check |
| --- | --- |
| Refused | Target API level too low for the kind of device (36 for phones) |
| Refused | Not signed, or signed with the debug key |
| Refused | Debuggable or `testOnly` build, `com.example` package name, invalid `versionCode` |
| Refused | An app bundle with 32-bit native code only |
| Refused | A component with an intent filter but no `android:exported` |
| Refused from February 1, 2027 | Native files that cannot run on 16 KB pages, or that are not aligned to 16 KB inside the APK |
| Warning | A foreground service type without its permission |
| Play will ask | SMS, call log, all files, all apps, photos, background location, exact alarms, installing apps, health, accessibility, VPN, foreground services |

### App Store

| Result | Check |
| --- | --- |
| Refused | Built with an SDK older than iOS 26, or for iOS versions before 13 |
| Refused | Simulator build, or simulator code left inside a framework |
| Refused | Development, ad hoc or enterprise profile, not signed, no `Payload` folder |
| Refused | `UIWebView` anywhere, and which framework uses it |
| Refused | Invalid version numbers, empty permission texts, placeholder bundle ID |
| Refused | Privacy manifest with a reason Apple does not accept |
| Warning | Code that uses contacts, location, photos and so on without a permission text |
| Warning | Required-reason APIs or listed SDKs without a privacy manifest entry |
| Warning | No launch screen, no `UIScene` life cycle |
| Apple will ask | `ITSAppUsesNonExemptEncryption` is not set |

The rules were read from Google's and Apple's pages in December 2026.

## Use

| Option | Meaning |
| --- | --- |
| `--on DATE` | use the rules in force on that day: `--on 2027-02-01` |
| `--permissions` | list every permission in the file |
| `--compare OLD` | warn about permissions that an older build did not have |
| `--strict` | fail on warnings and coming rules too |
| `--json` | machine-readable output |

Exit codes: `0` nothing blocks the upload, `1` it would be refused, `2` could not check.

### Permissions you did not add

A plugin or SDK can add permissions that are in none of your own files. Keep the file of your last
release and compare:

```sh
npx willitship app-release.aab --compare last-release.aab
```

```
WARNINGS
  * New permission android.permission.READ_MEDIA_IMAGES
      com.acme.app 1.1.0 (11) did not have it.
```

With `--strict`, a new permission makes the command fail, so CI can stop it. For an .ipa, the
permission texts in `Info.plist`, such as `NSCameraUsageDescription`, are compared.

### Fixing 16 KB pages

- **A file from a dependency:** update the package. `npx so16k <file> --blame node_modules` names it.
- **Your own native code:** build with NDK r28 or newer, or pass `-Wl,-z,max-page-size=16384` to the
  linker.
- **Not aligned inside the APK:** build with Android Gradle Plugin 8.5.1 or newer. To check an APK with
  Google's own tool, run `zipalign -c -P 16 -v 4 app-release.apk`.

### In CI

Add a step between the build and the upload:

```yaml
- run: npx -y willitship android/app/build/outputs/bundle/release/app-release.aab
```

In Fastlane, a refused build stops the lane before the upload:

```ruby
lane :android_release do
  gradle(task: "bundle", build_type: "Release", project_dir: "android")
  sh("npx", "-y", "willitship", lane_context[SharedValues::GRADLE_AAB_OUTPUT_PATH])
  upload_to_play_store
end
```

For iOS, put the same line after `build_app`, with `SharedValues::IPA_OUTPUT_PATH`.

With EAS, build on your own computer or CI runner (macOS or Linux), and submit the file that was checked:

```sh
eas build --platform android --local --output app.aab
npx -y willitship app.aab && eas submit --platform android --path app.aab
```

## Limits

- **It cannot promise approval.** Reviewers also judge content, design, payments, login and your store
  listing. None of that is in the file.
- It does not read your source code or your answers in Play Console and App Store Connect.
- App extensions and Watch apps inside an .ipa are not checked yet.
- It cannot see the alpha channel of an app icon inside `Assets.car`.
- "Used" means that the code links to an API. It may never call it. That is why a missing permission
  text is a warning.
- Google's pages do not mention the refusal of debuggable apps and `com.example` names. Play Console
  itself says so when you upload one.

### Why a missing privacy reason is only a warning

[Apple's page](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)
says apps without these reasons are not accepted. But the public release files of Saber 1.38.0 and
Hiddify 5.9.15 lack some of them, and the App Store has both versions. A red "refused" would have been
wrong for them.

If willitship says "refused" and the store took your app, that is a bug:
[please report it](https://github.com/usama7365/willitship/issues).

## How it is tested

- On the public release files of 14 open source apps, among them Expensify (456 MB, about one second),
  Thunderbird, Standard Notes and Organic Maps.
- In CI on files made by Google's `aapt2`, `zipalign` and `apksigner`, and by Apple's `clang`, `plutil`
  and `codesign`.
- With millions of damaged files, to be sure that a broken one gives an error and not a hang.

## See also

- [so16k](https://github.com/usama7365/so16k) names the npm package or Gradle module behind each
  native library that fails the 16 KB check.

## Development

```sh
npm test
```

The rules are in `lib/android.js` and `lib/ios.js`. A new one needs a link to the store's own page.

## License

[MIT](https://github.com/usama7365/willitship/blob/main/LICENSE)
