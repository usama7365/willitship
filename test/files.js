// Builds small but valid app files, so that every rule is tested on the real formats.
import { crc32, deflateRawSync } from 'node:zlib';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const join = (...parts) => Buffer.concat(parts);

/** `files` maps a name to its contents; `stored` names are not compressed, `block` goes before the directory. */
export function zip(files, { stored = [], block = Buffer.alloc(0), align = 1 } = {}) {
  let at = 0;
  const body = [];
  const directory = [];
  for (const [name, contents] of Object.entries(files)) {
    const data = Buffer.from(contents);
    const plain = stored.includes(name);
    const packed = plain ? data : deflateRawSync(data);
    const start = at + 30 + Buffer.byteLength(name);
    const extra = Buffer.alloc(plain ? (align - (start % align)) % align : 0);
    const shared = join(u16(plain ? 0 : 8), u32(0), u32(crc32(data)), u32(packed.length), u32(data.length),
      u16(Buffer.byteLength(name)));
    const local = join(u32(0x04034b50), u16(20), u16(0), shared, u16(extra.length), Buffer.from(name), extra, packed);
    directory.push(join(u32(0x02014b50), u16(20), u16(20), u16(0), shared, u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(at), Buffer.from(name)));
    body.push(local);
    at += local.length;
  }
  const list = join(...directory);
  return join(...body, block, list, u32(0x06054b50), u16(0), u16(0), u16(directory.length), u16(directory.length),
    u32(list.length), u32(at + block.length), u16(0));
}

export function signingBlock(certificate) {
  const content = Buffer.from(certificate);
  const size = u64(content.length + 24);
  return join(size, content, size, Buffer.from('APK Sig Block 42'));
}

const IDS = { name: 0x01010003, permission: 0x01010006, debuggable: 0x0101000f, exported: 0x01010010,
  minSdkVersion: 0x0101020c, versionCode: 0x0101021b, versionName: 0x0101021c, targetSdkVersion: 0x01010270,
  testOnly: 0x01010272, required: 0x0101028e, foregroundServiceType: 0x01010599 };

/** An element is [name, attributes, ...children]. `names: false` drops attribute names, as shrinkers do. */
export function axml(root, { names = true, utf8 = true } = {}) {
  const ids = Object.keys(IDS);
  const strings = ids.map((id) => (names ? id : ''));
  const index = (text) => {
    if (ids.includes(text) && names) return ids.indexOf(text);
    const found = strings.indexOf(text, ids.length);
    return found < 0 ? strings.push(text) - 1 : found;
  };
  const chunk = (type, header, content) => join(u16(type), u16(8 + header.length),
    u32(8 + header.length + content.length), header, content);
  const nodes = [];
  const write = ([name, attributes, ...children]) => {
    const list = Object.entries(attributes).map(([key, value]) => {
      const typed = typeof value === 'string' ? [0x03, index(value)]
        : typeof value === 'boolean' ? [0x12, value ? 0xffffffff : 0] : [0x10, value];
      return join(u32(0xffffffff), u32(ids.includes(key) ? ids.indexOf(key) : index(key)),
        u32(typed[0] === 3 ? typed[1] : 0xffffffff), u16(8), Buffer.from([0, typed[0]]), u32(typed[1]));
    });
    const line = join(u32(1), u32(0xffffffff));
    const tag = join(u32(0xffffffff), u32(index(name)));
    nodes.push(chunk(0x0102, line, join(tag, u16(20), u16(20), u16(list.length), u16(0), u16(0), u16(0), ...list)));
    children.forEach(write);
    nodes.push(chunk(0x0103, line, tag));
  };
  write(root);
  let at = 0;
  const encoded = strings.map((text) => (utf8
    ? join(Buffer.from([text.length, Buffer.byteLength(text)]), Buffer.from(text), Buffer.from([0]))
    : join(u16(text.length), Buffer.from(text, 'utf16le'), u16(0))));
  const offsets = encoded.map((item) => { const from = at; at += item.length; return u32(from); });
  const pad = Buffer.alloc((4 - (at % 4)) % 4);
  const pool = chunk(0x0001, join(u32(strings.length), u32(0), u32(utf8 ? 0x100 : 0), u32(28 + strings.length * 4), u32(0)),
    join(...offsets, ...encoded, pad));
  return chunk(0x0003, Buffer.alloc(0), join(pool, chunk(0x0180, Buffer.alloc(0), join(...ids.map((id) => u32(IDS[id])))), ...nodes));
}

const varint = (n) => {
  const bytes = [];
  for (; n > 127; n = Math.floor(n / 128)) bytes.push((n % 128) | 128);
  return Buffer.from([...bytes, n]);
};
const field = (number, value) => (typeof value === 'number' ? join(varint(number * 8), varint(value))
  : join(varint(number * 8 + 2), varint(Buffer.byteLength(value)), Buffer.from(value)));

export function protoXml([name, attributes, ...children]) {
  return field(1, join(field(3, name),
    ...Object.entries(attributes).map(([key, value]) => field(4, join(field(2, key), field(3, String(value)),
      ...(IDS[key] ? [field(5, IDS[key])] : [])))),
    ...children.map((child) => field(5, protoXml(child)))));
}

/** BundleConfig.pb with native libraries left uncompressed at an alignment: 1 is 4 KB, 2 is 16 KB. */
export const bundleConfig = (alignment) => field(2, field(2, join(field(1, 1), field(2, alignment))));

export function elf(align, { is64 = true } = {}) {
  const data = Buffer.alloc(is64 ? 120 : 84);
  data.writeUInt32BE(0x7f454c46);
  data[4] = is64 ? 2 : 1;
  data[5] = 1;
  data.writeUInt16LE(is64 ? 183 : 40, 18);
  if (is64) {
    data.writeBigUInt64LE(64n, 32);
    data.writeUInt16LE(56, 54);
    data.writeUInt16LE(1, 56);
    data.writeUInt32LE(1, 64);
    data.writeBigUInt64LE(BigInt(align), 112);
  } else {
    data.writeUInt32LE(52, 28);
    data.writeUInt16LE(32, 42);
    data.writeUInt16LE(1, 44);
    data.writeUInt32LE(1, 52);
    data.writeUInt32LE(align, 80);
  }
  return data;
}

export function macho({ cpu = 0x0100000c, platform = 2, sdk = 26, imports = [], selectors = [], signed = true, encrypted = false } = {}) {
  const methods = Buffer.from(selectors.map((name) => `${name}\0`).join(''));
  const strings = Buffer.from(`\0${imports.map((name) => `${name}\0`).join('')}defined\0`);
  const size = 32 + 152 + 24 + 24 + 24 + (signed ? 16 : 0);
  const symbols = [];
  let at = 1;
  for (const name of [...imports, 'defined']) {
    symbols.push(join(u32(at), Buffer.from([name === 'defined' ? 0x0f : 0x01, 0]), u16(0), u64(0)));
    at += name.length + 1;
  }
  const label = (text) => { const b = Buffer.alloc(16); b.write(text); return b; };
  const table = size + methods.length;
  const commands = [
    join(u32(0x19), u32(152), label('__TEXT'), u64(0), u64(4096), u64(0), u64(4096), u32(5), u32(5), u32(1), u32(0),
      label('__objc_methname'), label('__TEXT'), u64(0), u64(methods.length), u32(size), Buffer.alloc(28)),
    join(u32(0x02), u32(24), u32(table), u32(symbols.length), u32(table + symbols.length * 16), u32(strings.length)),
    join(u32(0x32), u32(24), u32(platform), u32(15 << 16), u32(sdk << 16), u32(0)),
    join(u32(0x2c), u32(24), u32(0), u32(0), u32(encrypted ? 1 : 0), u32(0)),
    ...(signed ? [join(u32(0x1d), u32(16), u32(0), u32(0))] : []),
  ];
  return join(u32(0xfeedfacf), u32(cpu), u32(0), u32(6), u32(commands.length), u32(size - 32), u32(0), u32(0),
    ...commands, methods, ...symbols, strings);
}

export function fat(...slices) {
  const be = (n) => u32(n).reverse();
  let at = 8 + slices.length * 20;
  const heads = slices.map((slice) => {
    const head = join(be(slice.readUInt32LE(4)), be(0), be(at), be(slice.length), be(0));
    at += slice.length;
    return head;
  });
  return join(be(0xcafebabe), be(slices.length), ...heads, ...slices);
}

export function plist(value) {
  const write = (item) => {
    if (typeof item === 'boolean') return `<${item}/>`;
    if (typeof item === 'number') return `<integer>${item}</integer>`;
    if (Array.isArray(item)) return `<array>${item.map(write).join('')}</array>`;
    if (typeof item === 'object') {
      return `<dict>${Object.entries(item).map(([key, inner]) => `<key>${key}</key>\n${write(inner)}`).join('\n')}</dict>`;
    }
    return `<string>${item.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</string>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${write(value)}\n</plist>\n`;
}
