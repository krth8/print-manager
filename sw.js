'use strict';

// Bump when the list of shell files changes. Content updates are picked up
// automatically because app files are served network-first.
const VERSION = 'pm-v5';
const SHARE_CACHE = 'pm-share';
const JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
const PDFJS = [
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
];

const SHELL = [
  './',
  './index.html',
  './theme.css',
  './style.css',
  './icons.js',
  './app.js',
  './printer.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    await cache.addAll(SHELL);
    // Optional libraries (PDF export and PDF import) so they work offline. Not fatal if the CDN is unreachable.
    await Promise.all([JSPDF, ...PDFJS].map(async (u) => {
      try { await cache.put(u, await fetch(new Request(u, { mode: 'no-cors' }))); } catch { /* ignore */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION && k !== SHARE_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;
  // Printer API (Docker version): always live, never cached.
  if (url.origin === self.location.origin && url.pathname.includes('/api/')) return;

  if (url.origin === self.location.origin) {
    event.respondWith(networkFirst(req));
  } else if (/^(fonts\.googleapis\.com|fonts\.gstatic\.com|cdnjs\.cloudflare\.com)$/.test(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req));
  }
});

async function networkFirst(req) {
  const cache = await caches.open(VERSION);
  try {
    // no-cache: revalidate with the server so the HTTP cache never serves a stale app.js next to a fresh index.html.
    const res = await withTimeout(fetch(req, { cache: 'no-cache' }), 4000);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch {
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    if (req.mode === 'navigate') return cache.match('./index.html');
    return Response.error();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req);
  const update = fetch(req).then((res) => {
    if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
    return res;
  }).catch(() => hit);
  return hit || update;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// Photos shared from another app (Android share sheet): park them in a cache and let the page pick them up.
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const files = form.getAll('images').filter((f) => f && typeof f !== 'string');
    const cache = await caches.open(SHARE_CACHE);
    for (const key of await cache.keys()) await cache.delete(key);
    await Promise.all(files.map((f, i) => cache.put(`./shared/${i}`, new Response(f, {
      headers: { 'Content-Type': f.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name || `bilde-${i + 1}`) },
    }))));
  } catch { /* fall through to the app */ }
  return Response.redirect('./?shared=1', 303);
}
