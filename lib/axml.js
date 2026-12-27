// Android's compiled XML, as found in an APK, read into plain { name, attributes, children }.
const START = 0x0102;
const FINISH = 0x0103;
const STRINGS = 0x0001;
const RESOURCES = 0x0180;

/** Attributes are found by these numbers, because shrinkers may drop the names. */
export const ATTRIBUTES = {
  0x01010001: 'label',
  0x01010002: 'icon',
  0x01010003: 'name',
  0x01010006: 'permission',
  0x0101000f: 'debuggable',
  0x01010010: 'exported',
  0x0101020c: 'minSdkVersion',
  0x0101021b: 'versionCode',
  0x0101021c: 'versionName',
  0x01010270: 'targetSdkVersion',
  0x01010271: 'maxSdkVersion',
  0x01010272: 'testOnly',
  0x0101028e: 'required',
  0x01010599: 'foregroundServiceType',
};

function readStrings(data, at) {
  const count = data.readUInt32LE(at + 8);
  const utf8 = data.readUInt32LE(at + 16) & 0x100;
  const start = at + data.readUInt32LE(at + 20);
  const strings = [];
  for (let i = 0; i < count; i++) {
    let from = start + data.readUInt32LE(at + data.readUInt16LE(at + 2) + i * 4);
    if (utf8) {
      from += data[from] & 0x80 ? 2 : 1;
      let length = data[from++];
      if (length & 0x80) length = ((length & 0x7f) << 8) | data[from++];
      strings.push(data.toString('utf8', from, from + length));
    } else {
      let length = data.readUInt16LE(from);
      from += 2;
      if (length & 0x8000) {
        length = ((length & 0x7fff) << 16) | data.readUInt16LE(from);
        from += 2;
      }
      strings.push(data.toString('utf16le', from, from + length * 2));
    }
  }
  return strings;
}

function value(data, at, strings) {
  const type = data[at + 15];
  const number = data.readUInt32LE(at + 16);
  if (type === 0x03) return strings[number] ?? '';
  if (type === 0x12) return number !== 0;
  if (type === 0x10 || type === 0x11) return number | 0;
  if (type === 0x01 || type === 0x07) return `@0x${number.toString(16).padStart(8, '0')}`;
  const raw = data.readUInt32LE(at + 8);
  return strings[raw] ?? number;
}

export function readAxml(data) {
  if (data.length < 8 || data.readUInt16LE(0) !== 0x0003) throw new Error('not compiled Android XML');
  let strings = [];
  let resources = [];
  const root = { children: [] };
  const open = [root];
  for (let at = data.readUInt16LE(2); at + 8 <= data.length;) {
    const type = data.readUInt16LE(at);
    const size = data.readUInt32LE(at + 4);
    if (size < 8) throw new Error('damaged Android XML');
    if (type === STRINGS) strings = readStrings(data, at);
    else if (type === RESOURCES) {
      resources = Array.from({ length: (size - 8) / 4 }, (_, i) => data.readUInt32LE(at + 8 + i * 4));
    } else if (type === START) {
      const body = at + data.readUInt16LE(at + 2);
      const element = { name: strings[data.readUInt32LE(body + 4)], attributes: {}, children: [] };
      const first = body + data.readUInt16LE(body + 8);
      const step = data.readUInt16LE(body + 10);
      for (let i = 0; i < data.readUInt16LE(body + 12); i++) {
        const attribute = first + i * step;
        const index = data.readUInt32LE(attribute + 4);
        const name = ATTRIBUTES[resources[index]] ?? strings[index];
        element.attributes[name] = value(data, attribute, strings);
      }
      open.at(-1).children.push(element);
      open.push(element);
    } else if (type === FINISH) open.pop();
    at += size;
  }
  if (!root.children.length) throw new Error('empty Android XML');
  return root.children[0];
}
