#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { check, checkFile } from '../lib/willitship.js';

const HELP = `Usage: willitship <file...> [options]

Read a built app and say why Google Play or the App Store would refuse it.

  file          .aab, .apk or .ipa
  --on DATE     use the rules in force on that day, such as 2027-02-01
  --permissions list every permission in the file
  --compare OLD warn about permissions that this older build did not have
  --strict      fail on warnings and coming rules too
  --json        print machine-readable output
  --version     print the version
  --help        print this help

Nothing is uploaded: the file is read on this computer.
Exit codes: 0 nothing blocks the upload, 1 it would be refused, 2 could not check.`;

const HEADINGS = {
  refused: 'WILL BE REFUSED',
  soon: 'REFUSED SOON',
  warn: 'WARNINGS',
  declare: 'THE STORE WILL ASK ABOUT',
};
const COLORS = { refused: 31, soon: 33, warn: 33, declare: 36, ship: 32 };

function main() {
  const { values: options, positionals: files } = parseArgs({
    allowPositionals: true,
    options: {
      on: { type: 'string' },
      permissions: { type: 'boolean' },
      compare: { type: 'string' },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (options.version) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
    console.log(`willitship ${version}`);
    return 0;
  }
  if (options.help || !files.length) {
    console.log(HELP);
    return options.help ? 0 : 2;
  }
  if (options.on && (!/^\d{4}-\d\d-\d\d$/.test(options.on) || Number.isNaN(Date.parse(options.on)))) {
    console.error(`willitship: not a date like 2027-02-01: ${options.on}`);
    return 2;
  }
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = (text, name) => (color ? `\x1b[${COLORS[name]}m${text}\x1b[0m` : text);
  const results = [];
  let code = 0;
  const attempt = (file, work) => {
    try {
      return work();
    } catch (error) {
      const reason = error.code === 'ENOENT' ? 'no such file'
        : error instanceof RangeError || error instanceof TypeError ? 'the file is damaged' : error.message;
      console.error(`willitship: cannot check ${file}: ${reason}`);
      code = 2;
      return null;
    }
  };
  let older;
  if (options.compare !== undefined) {
    older = attempt(options.compare, () => {
      const data = readFileSync(options.compare);
      check(data);
      return data;
    });
    if (!older) return code;
  }
  for (const file of files) {
    const result = attempt(file, () => checkFile(file, options.on, older));
    if (!result) continue;
    results.push({ file, ...result });
    const blocking = options.strict ? ['refused', 'soon', 'warn'] : ['refused'];
    const count = result.findings.filter(({ level }) => blocking.includes(level)).length;
    if (count && code === 0) code = 1;
    if (options.json) continue;
    const { app, findings } = result;
    console.log(`${app.id} ${app.version} (${app.build}) for ${app.store}, ${app.detail}`);
    for (const [level, heading] of Object.entries(HEADINGS)) {
      const group = findings.filter((finding) => finding.level === level);
      if (!group.length) continue;
      console.log(`\n${paint(heading, level)}`);
      for (const { title, detail, fix, url, from } of group) {
        console.log(`  ${paint('*', level)} ${title}${level === 'soon' ? ` (from ${from})` : ''}`);
        if (detail) console.log(`      ${detail}`);
        console.log(`      Fix: ${fix}\n      ${url}`);
      }
    }
    if (options.permissions) console.log(['\nPERMISSIONS', ...app.permissions.length ? app.permissions : ['none']].join('\n  '));
    const refused = findings.filter(({ level }) => level === 'refused').length;
    console.log(refused ? `\n${paint(`Will not ship: ${refused} problem${refused === 1 ? '' : 's'} to fix.`, 'refused')}\n`
      : `\n${paint('Nothing found that blocks the upload.', 'ship')} Reviewers still look at content and behaviour.\n`);
  }
  if (options.json) console.log(JSON.stringify(results, null, 2));
  return code;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error.code?.startsWith?.('ERR_PARSE_ARGS') ? `willitship: ${error.message}` : error);
  process.exitCode = 2;
}
