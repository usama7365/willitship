import { readFileSync } from 'node:fs';
import { checkAndroid } from './android.js';
import { checkIos } from './ios.js';
import { readZip } from './zip.js';

// Names inside the file come from its author: keep them from controlling the terminal.
const plain = (text) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
const ORDER = ['refused', 'soon', 'warn', 'declare'];

/** Check the contents of an .aab, .apk or .ipa file against the store rules in force on `today`. */
export function check(data, today = new Date().toISOString().slice(0, 10)) {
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
  for (const key of Object.keys(app)) app[key] = plain(app[key]);
  findings.sort((a, b) => ORDER.indexOf(a.level) - ORDER.indexOf(b.level));
  return { app, findings };
}

export const checkFile = (path, today) => check(readFileSync(path), today);
