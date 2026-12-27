// Just enough protocol buffers for an app bundle: its manifests and BundleConfig.pb.
import { ATTRIBUTES } from './axml.js';

/** Fields of one message as a Map from number to a list of values (numbers or buffers). */
export function fields(data) {
  const found = new Map();
  let at = 0;
  const varint = () => {
    let result = 0n;
    for (let shift = 0n; ; shift += 7n) {
      if (at >= data.length || shift > 63n) throw new Error('damaged protocol buffer');
      const byte = data[at++];
      result |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return Number(result);
    }
  };
  while (at < data.length) {
    const tag = varint();
    const kind = tag & 7;
    let content;
    if (kind === 0) content = varint();
    else {
      const length = kind === 2 ? varint() : { 1: 8, 5: 4 }[kind];
      if (length === undefined || at + length > data.length) throw new Error('damaged protocol buffer');
      content = data.subarray(at, at + length);
      at += length;
    }
    const number = Math.floor(tag / 8);
    found.set(number, [...(found.get(number) ?? []), content]);
  }
  return found;
}

const text = (message, number) => message.get(number)?.[0]?.toString('utf8') ?? '';

function typed(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return /^-?\d{1,15}$/.test(raw) ? Number(raw) : raw;
}

function element(data) {
  const message = fields(data);
  const attributes = {};
  for (const item of message.get(4) ?? []) {
    const attribute = fields(item);
    const name = ATTRIBUTES[attribute.get(5)?.[0]] ?? text(attribute, 2);
    attributes[name] = typed(text(attribute, 3));
  }
  const children = (message.get(5) ?? []).map((node) => fields(node).get(1)?.[0]).filter(Boolean);
  return { name: text(message, 3), attributes, children: children.map(element) };
}

/** An app bundle's AndroidManifest.xml, in the same shape as `readAxml`. */
export function readProtoXml(data) {
  const root = fields(data).get(1)?.[0];
  if (!Buffer.isBuffer(root)) throw new Error('not a compiled manifest');
  return element(root);
}
