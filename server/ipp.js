'use strict';

// Minimal IPP/1.1 + 2.0 client (RFC 8010/8011) with no dependencies.
// Enough for Get-Printer-Attributes, Print-Job and Get-Job-Attributes, including collections (media-col).

const http = require('node:http');
const https = require('node:https');

const OP = {
  'Print-Job': 0x0002,
  'Validate-Job': 0x0004,
  'Cancel-Job': 0x0008,
  'Get-Job-Attributes': 0x0009,
  'Get-Jobs': 0x000a,
  'Get-Printer-Attributes': 0x000b,
};

const GROUP = { operation: 0x01, job: 0x02, end: 0x03, printer: 0x04, unsupported: 0x05 };
const GROUP_NAME = { 1: 'operation', 2: 'job', 4: 'printer', 5: 'unsupported' };

const T = {
  unsupported: 0x10, unknown: 0x12, noValue: 0x13,
  integer: 0x21, boolean: 0x22, enum: 0x23,
  octetString: 0x30, dateTime: 0x31, resolution: 0x32, rangeOfInteger: 0x33,
  begCollection: 0x34, textWithLanguage: 0x35, nameWithLanguage: 0x36, endCollection: 0x37,
  text: 0x41, name: 0x42, keyword: 0x44, uri: 0x45, uriScheme: 0x46,
  charset: 0x47, naturalLanguage: 0x48, mimeMediaType: 0x49, memberAttrName: 0x4a,
};

const STATUS = {
  0x0000: 'successful-ok',
  0x0001: 'successful-ok-ignored-or-substituted-attributes',
  0x0002: 'successful-ok-conflicting-attributes',
  0x0400: 'client-error-bad-request',
  0x0401: 'client-error-forbidden',
  0x0404: 'client-error-not-found',
  0x040a: 'client-error-document-format-not-supported',
  0x040b: 'client-error-attributes-or-values-not-supported',
  0x0500: 'server-error-internal-error',
  0x0503: 'server-error-service-unavailable',
  0x0507: 'server-error-busy',
};

/* ---------------- Encoding ---------------- */

// An attribute is [tag, name, value]. value may be an array (several values).
// A collection value is an array of member attributes: [tag, memberName, value].
class Writer {
  constructor() { this.parts = []; }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v); this.parts.push(b); }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16BE(v); this.parts.push(b); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32BE(v); this.parts.push(b); }
  bytes(buf) { this.parts.push(buf); }
  str(s) { const b = Buffer.from(String(s), 'utf8'); this.u16(b.length); this.bytes(b); }
  buffer() { return Buffer.concat(this.parts); }
}

function writeValue(w, tag, name, value) {
  w.u8(tag);
  w.str(name);
  switch (tag) {
    case T.integer: case T.enum: w.u16(4); w.i32(value); break;
    case T.boolean: w.u16(1); w.u8(value ? 1 : 0); break;
    case T.rangeOfInteger: w.u16(8); w.i32(value[0]); w.i32(value[1]); break;
    case T.resolution: w.u16(9); w.i32(value[0]); w.i32(value[1]); w.u8(3); break;
    case T.noValue: case T.unknown: case T.unsupported: w.u16(0); break;
    case T.begCollection:
      w.u16(0);
      for (const [mt, mn, mv] of value) {
        w.u8(T.memberAttrName); w.u16(0); w.str(mn);
        for (const v of [].concat(mt === T.begCollection ? [mv] : mv)) writeValue(w, mt, '', v);
      }
      w.u8(T.endCollection); w.u16(0); w.u16(0);
      break;
    default: w.str(value);
  }
}

function writeAttr(w, [tag, name, value]) {
  // Collections are single values unless wrapped in an outer array of arrays.
  const values = tag === T.begCollection ? (Array.isArray(value[0]?.[0]) ? value : [value]) : [].concat(value);
  values.forEach((v, i) => writeValue(w, tag, i === 0 ? name : '', v));
}

function encodeRequest(operation, requestId, groups, data) {
  const w = new Writer();
  w.u8(2); w.u8(0); // IPP/2.0
  w.u16(OP[operation]);
  w.i32(requestId);
  for (const [group, attrs] of groups) {
    w.u8(GROUP[group]);
    for (const a of attrs) writeAttr(w, a);
  }
  w.u8(GROUP.end);
  const head = w.buffer();
  return data ? Buffer.concat([head, data]) : head;
}

/* ---------------- Decoding ---------------- */

function decodeValue(tag, buf) {
  switch (tag) {
    case T.integer: case T.enum: return buf.readInt32BE(0);
    case T.boolean: return buf[0] !== 0;
    case T.rangeOfInteger: return [buf.readInt32BE(0), buf.readInt32BE(4)];
    case T.resolution: return [buf.readInt32BE(0), buf.readInt32BE(4), buf[8]];
    case T.dateTime: return buf.toString('hex');
    case T.octetString: return buf.toString('utf8');
    case T.unsupported: case T.unknown: case T.noValue: return null;
    case T.textWithLanguage: case T.nameWithLanguage: {
      const l = buf.readUInt16BE(0);
      const n = buf.readUInt16BE(2 + l);
      return buf.subarray(4 + l, 4 + l + n).toString('utf8');
    }
    default: return buf.toString('utf8');
  }
}

function decodeResponse(buf) {
  let i = 0;
  const u8 = () => buf[i++];
  const u16 = () => { const v = buf.readUInt16BE(i); i += 2; return v; };
  const take = (n) => { const b = buf.subarray(i, i + n); i += n; return b; };
  const readItem = () => {
    const tag = u8();
    const name = take(u16()).toString('utf8');
    const value = take(u16());
    return { tag, name, value };
  };

  // Reads collection members after a begCollection; returns { member: [values] }.
  const readCollection = () => {
    const obj = {};
    let member = null;
    while (i < buf.length) {
      const { tag, value } = readItem();
      if (tag === T.endCollection) return obj;
      if (tag === T.memberAttrName) { member = value.toString('utf8'); obj[member] = []; continue; }
      if (member == null) continue;
      obj[member].push(tag === T.begCollection ? readCollection() : decodeValue(tag, value));
    }
    return obj;
  };

  const res = { version: `${u8()}.${u8()}`, statusCode: u16(), requestId: buf.readInt32BE(i), groups: [] };
  i += 4;
  res.status = STATUS[res.statusCode] || `0x${res.statusCode.toString(16).padStart(4, '0')}`;
  let group = null, last = null;
  while (i < buf.length) {
    const tag = buf[i];
    if (tag === GROUP.end) { i++; break; }
    if (tag < 0x10) {
      i++;
      group = { tag: GROUP_NAME[tag] || tag, attrs: {} };
      res.groups.push(group);
      continue;
    }
    const item = readItem();
    const value = item.tag === T.begCollection ? readCollection() : decodeValue(item.tag, item.value);
    if (item.name) { last = item.name; group.attrs[last] = []; }
    if (last) group.attrs[last].push(value);
  }
  res.data = buf.subarray(i);
  // Convenience: merged attribute maps per group type.
  res.attrs = (type) => Object.assign({}, ...res.groups.filter((g) => g.tag === type).map((g) => g.attrs));
  return res;
}

/* ---------------- Transport ---------------- */

let requestCounter = 1;

// Small printers (the Epson XP series among them) answer HTTP 500 to overlapping requests,
// so requests to one printer run one at a time.
const queues = new Map();
function send(uri, ...args) {
  const prev = queues.get(uri) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => sendNow(uri, ...args));
  queues.set(uri, next);
  next.finally(() => { if (queues.get(uri) === next) queues.delete(uri); }).catch(() => {});
  return next;
}

// uri: ipp://host[:port]/path or ipps://... Printers often use self-signed certificates, so they are not verified.
function sendNow(uri, operation, groups, data, { timeout = 15000 } = {}) {
  const u = new URL(uri);
  const secure = u.protocol === 'ipps:';
  const body = encodeRequest(operation, requestCounter++, groups, data);
  const lib = secure ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      host: u.hostname,
      port: u.port || 631,
      path: u.pathname || '/ipp/print',
      method: 'POST',
      headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length },
      rejectUnauthorized: false,
      timeout,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} fra printeren`));
        try { resolve(decodeResponse(Buffer.concat(chunks))); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Printeren svarer ikke (tidsavbrudd)')));
    req.on('error', reject);
    req.end(body);
  });
}

function operationAttrs(uri, extra = []) {
  return [
    [T.charset, 'attributes-charset', 'utf-8'],
    [T.naturalLanguage, 'attributes-natural-language', 'en'],
    [T.uri, 'printer-uri', uri],
    ...extra,
  ];
}

module.exports = { OP, T, STATUS, send, operationAttrs, encodeRequest, decodeResponse };
