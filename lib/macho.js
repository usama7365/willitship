// The parts of an iOS executable that show what it was built for and which system APIs it uses.
const CPUS = { 0x0100000c: 'arm64', 0x01000007: 'x86_64', 12: 'armv7', 7: 'i386' };
const PLATFORMS = { 1: 'macOS', 2: 'iOS', 3: 'tvOS', 4: 'watchOS', 6: 'Mac Catalyst', 7: 'iOS Simulator',
  8: 'tvOS Simulator', 9: 'watchOS Simulator', 11: 'visionOS', 12: 'visionOS Simulator' };

const version = (number) => [number >>> 16, (number >>> 8) & 255].join('.');
const name = (data, at, length) => data.toString('latin1', at, at + length).split('\0')[0];

function readSlice(data) {
  const magic = data.readUInt32LE(0);
  if (magic !== 0xfeedfacf && magic !== 0xfeedface) throw new Error('not an iOS executable');
  const is64 = magic === 0xfeedfacf;
  const slice = { arch: CPUS[data.readUInt32LE(4)] ?? 'unknown', platform: '', sdk: '', minimum: '',
    encrypted: false, signed: false, textSize: 0, imports: new Set(), selectors: new Set() };
  let at = is64 ? 32 : 28;
  let methods;
  for (let i = 0; i < data.readUInt32LE(16); i++) {
    const command = data.readUInt32LE(at) & 0x7fffffff;
    const size = data.readUInt32LE(at + 4);
    if (size < 8) throw new Error('damaged executable');
    if (command === (is64 ? 0x19 : 0x01)) {
      if (name(data, at + 8, 16) === '__TEXT') {
        slice.textSize = is64 ? Number(data.readBigUInt64LE(at + 32)) : data.readUInt32LE(at + 28);
      }
      const width = is64 ? 80 : 68;
      const count = data.readUInt32LE(at + (is64 ? 64 : 48));
      if (count * width > size) throw new Error('damaged executable');
      for (let s = 0; s < count; s++) {
        const section = at + (is64 ? 72 : 56) + s * width;
        if (name(data, section, 16) !== '__objc_methname') continue;
        const length = is64 ? Number(data.readBigUInt64LE(section + 40)) : data.readUInt32LE(section + 36);
        const offset = data.readUInt32LE(section + (is64 ? 48 : 40));
        methods = data.subarray(offset, offset + length);
      }
    } else if (command === 0x02) {
      const symbols = data.readUInt32LE(at + 8);
      const strings = data.readUInt32LE(at + 16);
      const count = data.readUInt32LE(at + 12);
      const width = is64 ? 16 : 12;
      if (symbols + count * width > data.length) throw new Error('damaged executable');
      for (let n = 0; n < count; n++) {
        const symbol = symbols + n * width;
        const type = data[symbol + 4];
        // Undefined and external: something the system or another library provides.
        if (type & 0xe0 || type & 0x0e || !(type & 1)) continue;
        const from = strings + data.readUInt32LE(symbol);
        slice.imports.add(data.toString('latin1', from, data.indexOf(0, from)));
      }
    } else if (command === 0x32) {
      slice.platform = PLATFORMS[data.readUInt32LE(at + 8)] ?? 'unknown';
      slice.minimum = version(data.readUInt32LE(at + 12));
      slice.sdk = version(data.readUInt32LE(at + 16));
    } else if (command === 0x25) {
      slice.platform = /86/.test(slice.arch) ? 'iOS Simulator' : 'iOS';
      slice.minimum = version(data.readUInt32LE(at + 8));
      slice.sdk = version(data.readUInt32LE(at + 12));
    } else if (command === 0x21 || command === 0x2c) slice.encrypted = data.readUInt32LE(at + 16) !== 0;
    else if (command === 0x1d) slice.signed = true;
    at += size;
  }
  if (methods && !slice.encrypted) slice.selectors = new Set(methods.toString('latin1').split('\0'));
  return slice;
}

/** One entry per processor type in the file. */
export function readMacho(data) {
  if (data.length < 32) throw new Error('not an iOS executable');
  if (data.readUInt32BE(0) !== 0xcafebabe) return [readSlice(data)];
  return Array.from({ length: data.readUInt32BE(4) }, (_, i) => {
    const offset = data.readUInt32BE(8 + i * 20 + 8);
    return readSlice(data.subarray(offset, offset + data.readUInt32BE(8 + i * 20 + 12)));
  });
}
