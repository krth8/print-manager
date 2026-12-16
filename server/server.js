'use strict';

// Print Manager server: serves the web app and talks IPP to the printer, so the app can
// set paper type, tray, quality and borderless itself instead of the browser's print dialog.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const ipp = require('./ipp');

const { T } = ipp;
const PORT = +process.env.PORT || 8080;
const PRINTER_URI = process.env.PRINTER_URI || '';
const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || path.join(__dirname, '..'));
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const MAX_JOB_BYTES = 16384 * 1024; // the printer's jpeg-k-octets-supported limit

/* ---------------- Printer ---------------- */

const PRINTER_STATE = { 3: 'idle', 4: 'processing', 5: 'stopped' };
const JOB_STATE = { 3: 'pending', 4: 'held', 5: 'processing', 6: 'stopped', 7: 'canceled', 8: 'aborted', 9: 'completed' };

const opAttrs = (extra) => ipp.operationAttrs(PRINTER_URI, [[T.name, 'requesting-user-name', 'print-manager'], ...extra]);
const first = (a, k) => a[k]?.[0];
const mm = (hundredths) => hundredths / 100;

let caps = null, capsAt = 0;

// What the printer can do: sizes, media types, trays, and the valid combinations (media-col-database).
async function capabilities() {
  if (caps && Date.now() - capsAt < 10 * 60 * 1000) return caps;
  const r = await ipp.send(PRINTER_URI, 'Get-Printer-Attributes', [['operation', opAttrs([
    [T.keyword, 'requested-attributes', ['all', 'media-col-database']],
  ])]]);
  const a = r.attrs('printer');
  const sizes = [], custom = {};
  for (const s of a['media-size-supported'] || []) {
    const x = s['x-dimension']?.[0], y = s['y-dimension']?.[0];
    if (Array.isArray(x)) Object.assign(custom, { minW: mm(x[0]), maxW: mm(x[1]), minH: mm(y[0]), maxH: mm(y[1]) });
    else if (x && y) sizes.push({ w: mm(x), h: mm(y) });
  }
  // Collapse borderless/bordered variants: key -> [w, h, type, source, borderless?, bordered?]
  const combos = new Map();
  for (const m of a['media-col-database'] || []) {
    const s = m['media-size']?.[0];
    const x = s?.['x-dimension']?.[0], y = s?.['y-dimension']?.[0];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const type = first(m, 'media-type'), source = first(m, 'media-source');
    const key = `${x}x${y}|${type}|${source}`;
    const c = combos.get(key) || [mm(x), mm(y), type, source, false, false];
    if (first(m, 'media-top-margin') === 0) c[4] = true; else c[5] = true;
    combos.set(key, c);
  }
  caps = {
    model: first(a, 'printer-make-and-model') || first(a, 'printer-info') || 'Printer',
    formats: a['document-format-supported'] || [],
    sizes,
    custom,
    types: a['media-type-supported'] || [],
    sources: a['media-source-supported'] || [],
    qualities: a['print-quality-supported'] || [],
    colorModes: a['print-color-mode-supported'] || [],
    sides: a['sides-supported'] || [],
    maxCopies: a['copies-supported']?.[0]?.[1] || 99,
    combos: [...combos.values()],
  };
  capsAt = Date.now();
  return caps;
}

// Live state: idle/printing, ink levels and the paper loaded in each tray.
async function status() {
  const r = await ipp.send(PRINTER_URI, 'Get-Printer-Attributes', [['operation', opAttrs([
    [T.keyword, 'requested-attributes', ['printer-state', 'printer-state-reasons', 'printer-state-message',
      'marker-names', 'marker-levels', 'marker-colors', 'marker-low-levels', 'media-col-ready']],
  ])]], null, { timeout: 6000 });
  const a = r.attrs('printer');
  const names = a['marker-names'] || [];
  const ready = new Map();
  for (const m of a['media-col-ready'] || []) {
    const s = m['media-size']?.[0];
    const source = first(m, 'media-source');
    const c = ready.get(source) || {
      source, w: mm(s?.['x-dimension']?.[0] || 0), h: mm(s?.['y-dimension']?.[0] || 0),
      type: first(m, 'media-type'),
    };
    ready.set(source, c);
  }
  return {
    state: PRINTER_STATE[first(a, 'printer-state')] || 'unknown',
    reasons: (a['printer-state-reasons'] || []).filter((x) => x && x !== 'none'),
    message: first(a, 'printer-state-message') || '',
    inks: names.map((name, i) => ({
      name,
      level: a['marker-levels']?.[i],
      low: a['marker-low-levels']?.[i],
      color: a['marker-colors']?.[i],
    })),
    ready: [...ready.values()],
  };
}

// Snap to a size the printer knows (within 1.5 mm), else use a custom size inside the printer's range.
function mediaSize(c, w, h) {
  const [sw, sh] = [Math.min(w, h), Math.max(w, h)];
  const hit = c.sizes.find((s) => Math.abs(s.w - sw) <= 1.5 && Math.abs(s.h - sh) <= 1.5);
  if (hit) return [Math.round(hit.w * 100), Math.round(hit.h * 100)];
  const k = c.custom;
  if (k.minW && sw >= k.minW - 0.01 && sw <= k.maxW + 0.01 && sh >= k.minH - 0.01 && sh <= k.maxH + 0.01) {
    return [Math.round(sw * 100), Math.round(sh * 100)];
  }
  throw httpError(400, `Printeren kan ikke skrive ut på ${sw}×${sh} mm (fra ${k.minW}×${k.minH} til ${k.maxW}×${k.maxH} mm)`);
}

async function printJob(q, jpeg) {
  const c = await capabilities();
  const [x, y] = mediaSize(c, +q.w, +q.h);
  const margin = q.borderless === '1' ? 0 : 300;
  const mediaCol = [
    [T.begCollection, 'media-size', [[T.integer, 'x-dimension', x], [T.integer, 'y-dimension', y]]],
    [T.integer, 'media-top-margin', margin],
    [T.integer, 'media-bottom-margin', margin],
    [T.integer, 'media-left-margin', margin],
    [T.integer, 'media-right-margin', margin],
  ];
  if (q.type && c.types.includes(q.type)) mediaCol.push([T.keyword, 'media-type', q.type]);
  if (q.source && q.source !== 'auto' && c.sources.includes(q.source)) mediaCol.push([T.keyword, 'media-source', q.source]);

  const job = [
    [T.begCollection, 'media-col', mediaCol],
    // Borderless: stretch the sheet over the whole paper, whatever resolution the printer assumes.
    // With a border: place it at the JPEG's own resolution (the app sends 360 DPI with the DPI in the file).
    [T.keyword, 'print-scaling', margin === 0 ? 'fill' : 'none'],
    [T.integer, 'copies', Math.max(1, Math.min(c.maxCopies, Math.round(+q.copies || 1)))],
  ];
  if (c.qualities.includes(+q.quality)) job.push([T.enum, 'print-quality', +q.quality]);
  if (c.colorModes.includes(q.color)) job.push([T.keyword, 'print-color-mode', q.color]);

  const r = await ipp.send(PRINTER_URI, 'Print-Job', [
    ['operation', opAttrs([
      [T.name, 'job-name', String(q.name || 'Print Manager').slice(0, 100)],
      [T.mimeMediaType, 'document-format', 'image/jpeg'],
    ])],
    ['job', job],
  ], jpeg, { timeout: 120000 });
  const ja = r.attrs('job');
  if (r.statusCode >= 0x0400) {
    const bad = Object.keys(r.attrs('unsupported'));
    throw httpError(502, `Printeren avviste jobben (${r.status}${bad.length ? `: ${bad.join(', ')}` : ''})`);
  }
  return {
    jobId: first(ja, 'job-id'),
    state: JOB_STATE[first(ja, 'job-state')] || 'pending',
    substituted: Object.keys(r.attrs('unsupported')),
  };
}

async function jobStatus(id) {
  const r = await ipp.send(PRINTER_URI, 'Get-Job-Attributes', [['operation', opAttrs([
    [T.integer, 'job-id', id],
    [T.keyword, 'requested-attributes', ['job-state', 'job-state-reasons', 'job-impressions-completed']],
  ])]], null, { timeout: 6000 });
  const a = r.attrs('job');
  return {
    jobId: id,
    state: JOB_STATE[first(a, 'job-state')] || 'unknown',
    reasons: (a['job-state-reasons'] || []).filter((x) => x && x !== 'none'),
    done: first(a, 'job-impressions-completed') || 0,
  };
}

/* ---------------- Presets (shared between devices) ---------------- */

const PRESETS_FILE = path.join(DATA_DIR, 'presets.json');
function readPresets() {
  try { return JSON.parse(fs.readFileSync(PRESETS_FILE, 'utf8')); } catch { return null; }
}
function writePresets(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${PRESETS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, PRESETS_FILE);
}

/* ---------------- HTTP ---------------- */

function httpError(code, message) { return Object.assign(new Error(message), { code }); }

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(httpError(413, 'Arket er for stort for printeren (maks 16 MB). Velg lavere DPI.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.woff2': 'font/woff2',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep) || rel.split('/').some((p) => p.startsWith('.')) || rel.startsWith('server/')) {
    res.writeHead(404); res.end(); return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

async function api(req, res, url) {
  const route = url.pathname.replace(/^\/api/, '');
  if (route === '/health') return sendJson(res, 200, { ok: true });

  if (route === '/printer' && req.method === 'GET') {
    if (!PRINTER_URI) return sendJson(res, 200, { configured: false, online: false, error: 'PRINTER_URI er ikke satt' });
    try {
      const [c, s] = await Promise.all([capabilities(), status()]);
      return sendJson(res, 200, { configured: true, online: true, ...c, ...s });
    } catch (e) {
      return sendJson(res, 200, { configured: true, online: false, model: caps?.model, error: e.message || String(e) });
    }
  }

  if (route === '/print' && req.method === 'POST') {
    if (!PRINTER_URI) throw httpError(503, 'PRINTER_URI er ikke satt');
    if (!/^image\/jpeg/.test(req.headers['content-type'] || '')) throw httpError(415, 'Forventer image/jpeg');
    const jpeg = await readBody(req, MAX_JOB_BYTES);
    const q = Object.fromEntries(url.searchParams);
    const out = await printJob(q, jpeg);
    console.log(`job ${out.jobId}: ${q.name} ${q.w}×${q.h} mm ${q.type}/${q.source} q${q.quality} ${q.borderless === '1' ? 'kantløs' : ''} ${Math.round(jpeg.length / 1024)} kB`);
    return sendJson(res, 200, out);
  }

  const m = route.match(/^\/jobs\/(\d+)$/);
  if (m && req.method === 'GET') return sendJson(res, 200, await jobStatus(+m[1]));

  if (route === '/presets') {
    if (req.method === 'GET') return sendJson(res, 200, { presets: readPresets() });
    if (req.method === 'PUT') {
      const list = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8'));
      if (!Array.isArray(list)) throw httpError(400, 'Forventer en liste');
      writePresets(list.slice(0, 100));
      return sendJson(res, 200, { ok: true });
    }
  }
  throw httpError(404, 'Ukjent API');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    serveStatic(req, res, url.pathname);
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : 502;
    if (code >= 500) console.error(e);
    if (!res.headersSent) sendJson(res, code, { error: e.message || String(e) });
    else res.end();
  }
});

server.requestTimeout = 5 * 60 * 1000;
server.listen(PORT, () => {
  console.log(`Print Manager på http://0.0.0.0:${PORT} · printer: ${PRINTER_URI || '(ikke satt)'}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
