// Property lists, both as XML and in Apple's binary format.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const decode = (text) => text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  return String.fromCodePoint(/^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
});

function readXml(source) {
  const xml = source.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/g, '');
  const tokens = [...xml.matchAll(/<(\/?)([\w.]+)[^>]*?(\/?)>([^<]*)/g)];
  let at = 0;
  const next = () => {
    if (at >= tokens.length) throw new Error('damaged property list');
    const [, close, name, empty, text] = tokens[at++];
    return { close, name, empty, text };
  };
  const parse = (token) => {
    const { name, empty, text } = token;
    if (name === 'true' || name === 'false') {
      if (!empty) next();
      return name === 'true';
    }
    if (name === 'dict' || name === 'array') {
      const result = name === 'dict' ? {} : [];
      while (!empty) {
        const item = next();
        if (item.close) break;
        if (name === 'array') result.push(parse(item));
        else {
          const key = parse(item);
          Object.defineProperty(result, key, { value: parse(next()), enumerable: true, configurable: true });
        }
      }
      return result;
    }
    if (!empty) next();
    if (name === 'integer' || name === 'real') return Number(text);
    if (name === 'data') return Buffer.from(empty ? '' : text, 'base64');
    return empty ? '' : decode(text);
  };
  const first = next();
  return parse(first.name === 'plist' ? next() : first);
}

function readBinary(data) {
  const end = data.length - 32;
  const offsetSize = data[end + 6];
  const refSize = data[end + 7];
  const top = Number(data.readBigUInt64BE(end + 16));
  const table = Number(data.readBigUInt64BE(end + 24));
  const integer = (at, size) => {
    let result = 0n;
    for (const byte of data.subarray(at, at + size)) result = (result << 8n) | BigInt(byte);
    return Number(size === 8 ? BigInt.asIntN(64, result) : result);
  };
  let budget = 1e6;
  const read = (index, depth) => {
    // Lists may share their items, so a tiny file can describe an endless one.
    if (depth > 64 || budget-- < 0) throw new Error('property list too complex');
    let at = integer(table + index * offsetSize, offsetSize);
    const kind = data[at] >> 4;
    let size = data[at++] & 15;
    if (kind === 0) return size === 9 ? true : size === 8 ? false : null;
    if (kind === 1) return integer(at, 2 ** size);
    if (kind === 2) return size === 2 ? data.readFloatBE(at) : data.readDoubleBE(at);
    if (kind === 3) return new Date(Date.UTC(2001, 0, 1) + data.readDoubleBE(at) * 1000);
    if (size === 15) {
      const width = 2 ** (data[at++] & 15);
      size = integer(at, width);
      at += width;
    }
    const item = (i) => read(integer(at + i * refSize, refSize), depth + 1);
    if (kind === 4) return data.subarray(at, at + size);
    if (kind === 5) return data.toString('latin1', at, at + size);
    if (kind === 6) return Buffer.from(data.subarray(at, at + size * 2)).swap16().toString('utf16le');
    if (kind === 10) return Array.from({ length: size }, (_, i) => item(i));
    if (kind === 13) return Object.fromEntries(Array.from({ length: size }, (_, i) => [item(i), item(i + size)]));
    return null;
  };
  return read(top, 0);
}

export function readPlist(data) {
  if (data.toString('latin1', 0, 8) === 'bplist00') return readBinary(data);
  const text = data[0] === 0xff ? data.toString('utf16le') : data.toString('utf8');
  if (!/<(plist|dict)\b/.test(text)) throw new Error('not a property list');
  return readXml(text);
}
