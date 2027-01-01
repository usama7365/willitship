import { readFileSync } from 'node:fs';
import { checkAndroid } from './android.js';
import { checkIos } from './ios.js';
import { readZip } from './zip.js';

// Names inside the file come from its author: keep them from controlling the terminal.
const plain = (text) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
const ORIGIN = {
  'Google Play': ['If you did not add it, build/outputs/logs/manifest-merger-release-report.txt names the library that did.',
    'https://developer.android.com/build/manage-manifests'],
  'App Store': ['If you did not add it, look for the plugin or build setting that did.',
    'https://developer.apple.com/documentation/uikit/requesting-access-to-protected-resources'],
};
const ORDER = ['refused', 'soon', 'warn', 'declare'];

/** Check the contents of an .aab, .apk or .ipa file against the store rules in force on `today`.
 *  With the contents of an `older` build, permissions that it did not have are findings too. */
export function check(data, today = new Date().toISOString().slice(0, 10), older = null) {
  const entries = readZip(data);
  const findings = [];
  const add = (id, level, title, detail, fix, url) => {
    const finding = { id, level, title: plain(title), detail: plain(detail), fix, url };
    // A rule with a date is a refusal from that day on.
    if (level.from) Object.assign(finding, { level: today < level.from ? 'soon' : 'refused', from: level.from });
    findings.push(finding);
  };
  const ios = entries.some(({ name }) => /^(Payload\/)?[^/]+\.app\//.test(name));
  const app = (ios ? checkIos : checkAndroid)(data, entries, add);
  for (const [key, value] of Object.entries(app)) app[key] = Array.isArray(value) ? value.map(plain) : plain(value);
  if (older) {
    const before = check(older, today).app;
    if (before.store !== app.store) throw new Error(`it is for ${app.store}, the older build is for ${before.store}`);
    for (const name of app.permissions.filter((item) => !before.permissions.includes(item))) {
      add('new-permission', 'warn', `New permission ${name}`,
        `${before.id} ${before.version} (${before.build}) did not have it.`, ...ORIGIN[app.store]);
    }
  }
  findings.sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  return { app, findings };
}

export const checkFile = (path, today, older) => check(readFileSync(path), today, older);
