'use strict';

const $ = (id) => document.getElementById(id);
const EPS = 0.01;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = (v) => Math.round(v * 10) / 10;
const cm = (mm) => (Math.round(mm) / 10).toLocaleString('nb-NO', { maximumFractionDigits: 2 });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const isMobile = () => matchMedia('(max-width: 760px)').matches;

const PAPERS = [
  ['A4', 210, 297], ['A3', 297, 420], ['A5', 148, 210], ['A6', 105, 148], ['Letter', 215.9, 279.4],
  ['Fotopapir 10×15', 102, 152], ['Fotopapir 13×18', 127, 178], ['Fotopapir 20×30', 203, 305],
  ['Egendefinert', 0, 0],
];
const SIZES = [
  ['10×15 cm', 100, 150], ['9×13 cm', 90, 130], ['13×18 cm', 130, 180], ['15×20 cm', 150, 200],
  ['20×30 cm', 200, 300], ['A6', 105, 148], ['A5', 148, 210], ['Kvadrat 5×5 cm', 50, 50],
  ['Kvadrat 10×10 cm', 100, 100], ['Passbilde 35×45 mm', 35, 45], ['Egendefinert', 0, 0],
];

const state = {
  sheet: { w: 210, h: 297, margin: 5, gap: 2, cutLines: false }, // default for every sheet
  pages: [],     // per sheet: null = default and removed when empty, {} = kept, {w, h} = own size
  media: [],     // image library, in import order
  allowRotate: true,
  defaultSize: { w: 100, h: 150 },
  matDefault: 5, // passepartout extra per axis (mm)
  dpi: 300,
  // placed photos, mm. w/h are the printed size including the passepartout extra `mat`.
  items: [],     // { id, src, x, y, w, h, page, rot, zoom, cx, cy, mat }
  selected: null,
  cropMode: false,
  zoom: 2,       // px per mm
  tab: 'media',
};
const images = new Map(); // src -> { img, url, preview, thumb, name, w, h }
let nextId = 1;
let drag = null;   // moving / cropping a placed photo
let mdrag = null;  // dragging a photo out of the media library
let tap = null;    // touch on an unselected photo: select on release unless the finger pans
let pinch = null;

/* ---------------- Settings ---------------- */

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('print-manager') || 'null');
    if (!s) return;
    Object.assign(state.sheet, s.sheet);
    if (typeof s.allowRotate === 'boolean') state.allowRotate = s.allowRotate;
    if (s.defaultSize) state.defaultSize = s.defaultSize;
    if (s.dpi) state.dpi = s.dpi;
    if (Number.isFinite(s.matDefault)) state.matDefault = s.matDefault;
  } catch { /* ignore */ }
}
function saveSettings() {
  try {
    localStorage.setItem('print-manager', JSON.stringify({
      sheet: state.sheet, allowRotate: state.allowRotate, defaultSize: state.defaultSize,
      dpi: state.dpi, matDefault: state.matDefault,
    }));
  } catch { /* ignore */ }
}

/* ---------------- History ---------------- */

const undoStack = [], redoStack = [];
const snapshot = () => JSON.stringify({ items: state.items, sheet: state.sheet, pages: state.pages, media: state.media });
function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
}
function restore(s) {
  const d = JSON.parse(s);
  state.items = d.items;
  state.sheet = d.sheet;
  state.pages = d.pages || [];
  state.media = d.media || [];
  if (!sel()) { state.selected = null; state.cropMode = false; }
  syncSheetInputs();
  render();
}
function undo() { if (undoStack.length) { redoStack.push(snapshot()); restore(undoStack.pop()); } }
function redo() { if (redoStack.length) { undoStack.push(snapshot()); restore(redoStack.pop()); } }

/* ---------------- Sheets ---------------- */

const sel = () => state.items.find((i) => i.id === state.selected);
const pageHasItems = (page) => state.items.some((i) => i.page === page);
const pageItemCount = (page) => state.items.filter((i) => i.page === page).length;
const usedPages = () => state.items.reduce((n, i) => Math.max(n, i.page + 1), 1);
const pageCount = () => Math.max(usedPages(), state.pages.length);

function sheetOf(page) {
  const o = state.pages[page];
  return { ...state.sheet, w: o?.w ?? state.sheet.w, h: o?.h ?? state.sheet.h };
}
function printable(page) {
  const { w, h, margin: m } = sheetOf(page);
  return { x0: m, y0: m, x1: w - m, y1: h - m };
}

// Drops empty sheets that are not kept, and renumbers the rest.
function compactPages() {
  const map = [], pages = [];
  for (let i = 0; i < pageCount(); i++) {
    if (pageHasItems(i) || state.pages[i]) {
      map[i] = pages.length;
      pages.push(state.pages[i] || null);
    }
  }
  state.items.forEach((it) => { it.page = map[it.page]; });
  state.pages = pages;
}

function matchPreset(list, w, h) {
  const hit = list.find(([, a, b]) => a && ((Math.abs(a - w) < 0.05 && Math.abs(b - h) < 0.05) || (Math.abs(a - h) < 0.05 && Math.abs(b - w) < 0.05)));
  return hit ? hit[0] : 'Egendefinert';
}
function sizeName(w, h) {
  const name = matchPreset(PAPERS, w, h);
  return name === 'Egendefinert' ? `${fmt(w)}×${fmt(h)} mm` : name;
}
function orient(presetW, presetH, landscape) {
  const long = Math.max(presetW, presetH), short = Math.min(presetW, presetH);
  return landscape ? [long, short] : [short, long];
}
function paperIcon(w, h, box = 26) {
  const k = box / Math.max(w, h);
  return `<span class="paper-ico"><i style="width:${Math.round(w * k)}px;height:${Math.round(h * k)}px"></i></span>`;
}

/* ---------------- Geometry ---------------- */

const matOf = (it) => it.mat || 0;
const nominal = (it) => ({ w: it.w - matOf(it), h: it.h - matOf(it) });

function collides(a, b, g) {
  return a.x < b.x + b.w + g - EPS && b.x < a.x + a.w + g - EPS &&
         a.y < b.y + b.h + g - EPS && b.y < a.y + a.h + g - EPS;
}
function inPrintable(it) {
  const p = printable(it.page);
  return it.x >= p.x0 - EPS && it.y >= p.y0 - EPS && it.x + it.w <= p.x1 + EPS && it.y + it.h <= p.y1 + EPS;
}
function hasProblem(it) {
  return !inPrintable(it) || state.items.some((o) => o !== it && o.page === it.page && collides(it, o, 0));
}

// Image is scaled to cover the frame (times zoom); cx/cy in [-1, 1] pan across the overflow.
function cropGeom(it) {
  const im = images.get(it.src);
  const rot = ((it.rot % 360) + 360) % 360;
  const sw = rot % 180 ? im.h : im.w;
  const sh = rot % 180 ? im.w : im.h;
  const s = Math.max(it.w / sw, it.h / sh) * it.zoom; // mm per source pixel
  const rx = Math.max(0, (sw * s - it.w) / 2);
  const ry = Math.max(0, (sh * s - it.h) / 2);
  return { s, sw, sh, rx, ry, rot, dw: im.w * s, dh: im.h * s, tx: -it.cx * rx, ty: -it.cy * ry, dpi: 25.4 / s };
}

// Rotate the whole photo 90° (clockwise by default): frame swaps and the crop follows.
function rotateFrame(it, ccw = false) {
  [it.w, it.h] = [it.h, it.w];
  it.rot = (it.rot + (ccw ? 270 : 90)) % 360;
  [it.cx, it.cy] = ccw ? [it.cy, -it.cx] : [-it.cy, it.cx];
}

// Rotation chosen by the layout engine: never turns an upright photo upside down.
function autoRotate(it) {
  rotateFrame(it, it.rot === 90 || it.rot === 180);
}

function isLandscape(it) {
  const n = nominal(it);
  if (Math.abs(n.w - n.h) > EPS) return n.w > n.h;
  const im = images.get(it.src);
  return it.rot % 180 ? im.h > im.w : im.w > im.h;
}

function findSpot(w, h, page, exclude) {
  const p = printable(page), g = state.sheet.gap;
  if (w > p.x1 - p.x0 + EPS || h > p.y1 - p.y0 + EPS) return null;
  const others = state.items.filter((o) => o.page === page && o !== exclude);
  const xs = [p.x0, ...others.map((o) => o.x + o.w + g)].sort((a, b) => a - b);
  const ys = [p.y0, ...others.map((o) => o.y + o.h + g)].sort((a, b) => a - b);
  for (const y of ys) {
    for (const x of xs) {
      if (x + w > p.x1 + EPS || y + h > p.y1 + EPS) continue;
      const r = { x, y, w, h };
      if (!others.some((o) => collides(r, o, g))) return { x, y };
    }
  }
  return null;
}

function tryPlaceOnPage(it, page) {
  let s = findSpot(it.w, it.h, page, it);
  if (s) { Object.assign(it, s, { page }); return true; }
  if (state.allowRotate && Math.abs(it.w - it.h) > EPS) {
    s = findSpot(it.h, it.w, page, it);
    if (s) { autoRotate(it); Object.assign(it, s, { page }); return true; }
  }
  return false;
}

// Places an item that is not yet in state.items into the first free spot.
function placeItem(it) {
  const n = pageCount();
  for (let page = 0; page <= n; page++) if (tryPlaceOnPage(it, page)) return;
  const page = state.items.length ? n : 0;
  const p = printable(page);
  Object.assign(it, { x: p.x0, y: p.y0, page });
}

function makeItem(src) {
  const im = images.get(src);
  const d = state.defaultSize;
  const [w, h] = orient(d.w, d.h, im.w > im.h);
  return { id: nextId++, src, x: 0, y: 0, page: 0, rot: 0, zoom: 1, cx: 0, cy: 0, mat: 0, w, h };
}

/* ---------------- Auto arrange (MaxRects) ---------------- */

function score(heur, f, w, h) {
  const dw = f.w - w, dh = f.h - h;
  switch (heur) {
    case 'bssf': return [Math.min(dw, dh), Math.max(dw, dh)];
    case 'blsf': return [Math.max(dw, dh), Math.min(dw, dh)];
    case 'baf': return [f.w * f.h - w * h, Math.min(dw, dh)];
    default: return [f.y + h, f.x];
  }
}

function contains(b, a) {
  return a.x >= b.x - EPS && a.y >= b.y - EPS && a.x + a.w <= b.x + b.w + EPS && a.y + a.h <= b.y + b.h + EPS;
}

function splitFree(free, u) {
  const out = [];
  for (const f of free) {
    if (u.x >= f.x + f.w - EPS || u.x + u.w <= f.x + EPS || u.y >= f.y + f.h - EPS || u.y + u.h <= f.y + EPS) {
      out.push(f);
      continue;
    }
    if (u.x > f.x + EPS) out.push({ x: f.x, y: f.y, w: u.x - f.x, h: f.h });
    if (u.x + u.w < f.x + f.w - EPS) out.push({ x: u.x + u.w, y: f.y, w: f.x + f.w - u.x - u.w, h: f.h });
    if (u.y > f.y + EPS) out.push({ x: f.x, y: f.y, w: f.w, h: u.y - f.y });
    if (u.y + u.h < f.y + f.h - EPS) out.push({ x: f.x, y: u.y + u.h, w: f.w, h: f.y + f.h - u.y - u.h });
  }
  return out.filter((a, i) => !out.some((b, j) => j !== i && contains(b, a) && (j < i || !contains(a, b))));
}

function packPage(rects, W, H, heur, allowRot) {
  let free = [{ x: 0, y: 0, w: W, h: H }];
  const placed = [], rest = [];
  for (const r of rects) {
    let best = null;
    for (const f of free) {
      for (const rotd of allowRot && Math.abs(r.w - r.h) > EPS ? [false, true] : [false]) {
        const w = rotd ? r.h : r.w, h = rotd ? r.w : r.h;
        if (w > f.w + EPS || h > f.h + EPS) continue;
        const s = score(heur, f, w, h);
        if (rotd) s[1] += 0.001;
        if (!best || s[0] < best.s[0] - EPS || (Math.abs(s[0] - best.s[0]) <= EPS && s[1] < best.s[1])) {
          best = { x: f.x, y: f.y, w, h, rotd, s };
        }
      }
    }
    if (!best) { rest.push(r); continue; }
    placed.push({ r, x: best.x, y: best.y, rotd: best.rotd, w: best.w, h: best.h });
    free = splitFree(free, best);
  }
  return { placed, rest };
}

function lexLess(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0, y = b[i] ?? 0;
    if (Math.abs(x - y) > EPS) return x < y;
  }
  return false;
}

// scopePage = null arranges everything across all sheets; a number arranges only that sheet
// (whatever does not fit goes onto new sheets at the end).
function autoArrange(scopePage = null, withHistory = true) {
  const items = scopePage === null ? state.items : state.items.filter((i) => i.page === scopePage);
  if (!items.length) return;
  if (withHistory) pushHistory();
  const n = pageCount();
  const given = scopePage === null ? [...Array(n).keys()] : [scopePage];
  const pageAt = (k) => (k < given.length ? given[k] : n + k - given.length);
  const g = state.sheet.gap;
  const sorts = [
    (a, b) => b.w * b.h - a.w * a.h,
    (a, b) => Math.max(b.w, b.h) - Math.max(a.w, a.h),
    (a, b) => b.h - a.h || b.w - a.w,
    (a, b) => b.w - a.w || b.h - a.h,
  ];
  const variants = [];
  for (const sort of sorts) {
    for (const heur of ['bssf', 'baf', 'blsf', 'bl']) {
      for (const rot of state.allowRotate ? [false, true] : [false]) variants.push([sort, heur, rot]);
    }
  }
  let best = null;
  for (const [sort, heur, rot] of variants) {
    let rest = items.map((it) => ({ it, w: it.w + g, h: it.h + g })).sort(sort);
    const pages = [];
    while (rest.length) {
      const k = pages.length;
      const p = printable(pageAt(k));
      const res = packPage(rest, p.x1 - p.x0 + g, p.y1 - p.y0 + g, heur, rot);
      if (!res.placed.length && k >= given.length) { // bigger than a new sheet: give it its own
        res.placed.push({ r: rest[0], x: 0, y: 0, rotd: false, w: rest[0].w, h: rest[0].h });
        res.rest = rest.slice(1);
      }
      pages.push(res.placed);
      rest = res.rest;
    }
    const last = pages[pages.length - 1];
    // Fewest sheets, fullest early sheets, fewest rotated photos, then most compact last sheet.
    const key = [
      pages.length,
      ...pages.map((pl) => -pl.reduce((s, q) => s + q.w * q.h, 0)),
      pages.flat().filter((q) => q.rotd).length,
      last.length ? Math.max(...last.map((q) => q.y + q.h)) : 0,
    ];
    if (!best || lexLess(key, best.key)) best = { key, pages };
  }
  best.pages.forEach((pl, k) => {
    const page = pageAt(k);
    const p = printable(page);
    pl.forEach((q) => {
      const it = q.r.it;
      if (q.rotd) autoRotate(it);
      it.x = p.x0 + q.x;
      it.y = p.y0 + q.y;
      it.page = page;
    });
  });
  compactPages();
  render();
}

/* ---------------- Tabs & drawer ---------------- */

function setTab(tab, openDrawer = false) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
  if (openDrawer) setDrawer(true);
  updatePanel();
  if (tab === 'print') window.onPrintTab?.();
}
function setDrawer(open) {
  $('panel').classList.toggle('open', open);
  if (open) requestAnimationFrame(updatePanel);
}

/* ---------------- Rendering ---------------- */

const pagesEl = $('pages');
const addPageEl = $('addPage');
const itemEls = new Map();
const pageEls = [];

function pageHeadHtml(i) {
  const o = state.pages[i];
  const sh = sheetOf(i);
  const own = o?.w != null;
  const preset = matchPreset(PAPERS, sh.w, sh.h);
  let opts = `<option value="">Standard (${sizeName(state.sheet.w, state.sheet.h)})</option>`;
  for (const [name, w] of PAPERS) {
    if (w) opts += `<option${own && preset === name ? ' selected' : ''}>${name}</option>`;
  }
  if (own && preset === 'Egendefinert') opts += `<option value="custom" selected>${fmt(sh.w)} × ${fmt(sh.h)} mm</option>`;
  opts += '<option value="ask">Egendefinert…</option>';
  const empty = !pageHasItems(i);
  const d = `data-page="${i}"`;
  const dis = empty ? ' disabled' : '';
  return `<span class="pill lilac">Ark ${i + 1}</span>
    <select data-act="size" ${d} title="Arkstørrelse for dette arket">${opts}</select>
    <button class="icon-btn" data-act="rotate" ${d} title="Stående / liggende">${icon('swap')}</button>
    <span class="dims">${fmt(sh.w)} × ${fmt(sh.h)} mm</span>
    <span class="sep"></span>
    <button class="icon-btn" data-act="arrange" ${d} title="Auto-arranger dette arket"${dis}>${icon('grid')}</button>
    <button class="icon-btn" data-act="print" ${d} title="Skriv ut dette arket"${dis}>${icon('printer')}</button>
    <button class="icon-btn" data-act="pdf" ${d} title="PDF av dette arket"${dis}>${icon('download')}</button>
    ${empty ? `<button class="icon-btn danger" data-act="remove" ${d} title="Fjern arket">${icon('x')}</button>` : ''}`;
}

function render() {
  const z = state.zoom;
  const real = pageCount();
  const ghostPage = (drag && drag.mode === 'move' && drag.moved) || (mdrag && mdrag.started);
  const n = real + (ghostPage ? 1 : 0);

  while (pageEls.length < n) {
    const el = document.createElement('div');
    el.className = 'page';
    el.innerHTML = '<div class="margin"></div><div class="page-head"></div>';
    pagesEl.insertBefore(el, addPageEl);
    pageEls.push(el);
  }
  while (pageEls.length > n) pageEls.pop().remove();

  pageEls.forEach((el, i) => {
    const sh = sheetOf(i);
    const m = sh.margin;
    el.style.width = sh.w * z + 'px';
    el.style.height = sh.h * z + 'px';
    Object.assign(el.firstChild.style, { left: m * z + 'px', top: m * z + 'px', right: m * z + 'px', bottom: m * z + 'px' });
    const ghost = i >= real;
    const head = ghost ? '' : pageHeadHtml(i);
    const headEl = el.children[1];
    if (headEl._html !== head) {
      headEl.innerHTML = head;
      headEl._html = head;
    }
    headEl.hidden = ghost;
    el.classList.toggle('empty', !ghost && !pageHasItems(i));
    el.classList.toggle('ghost', ghost);
  });

  const alive = new Set();
  for (const it of state.items) {
    alive.add(it.id);
    let el = itemEls.get(it.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'item';
      el.dataset.id = it.id;
      el.innerHTML = '<img alt="" draggable="false"><div class="mat"></div><div class="warn"></div><span class="pill tag"></span>';
      [el._img, el._mat, el._warn, el._tag] = el.children;
      el._img.src = images.get(it.src).preview;
      itemEls.set(it.id, el);
    }
    if (el.parentNode !== pageEls[it.page]) pageEls[it.page].appendChild(el);
    Object.assign(el.style, { left: it.x * z + 'px', top: it.y * z + 'px', width: it.w * z + 'px', height: it.h * z + 'px' });
    const g = cropGeom(it);
    Object.assign(el._img.style, {
      width: g.dw * z + 'px',
      height: g.dh * z + 'px',
      transform: `translate(-50%,-50%) translate(${g.tx * z}px,${g.ty * z}px) rotate(${g.rot}deg)`,
    });
    const mat = matOf(it);
    el._mat.hidden = !mat;
    if (mat) Object.assign(el._mat.style, { inset: (mat / 2) * z + 'px' });
    const nm = nominal(it);
    el._tag.textContent = `${cm(nm.w)} × ${cm(nm.h)} cm${mat ? ' + pp' : ''}`;

    const problem = hasProblem(it);
    const lowres = g.dpi < 150;
    el.classList.toggle('selected', it.id === state.selected);
    el.classList.toggle('crop', it.id === state.selected && state.cropMode);
    el.classList.toggle('problem', problem);
    const warn = problem
      ? `<span class="pill rose">${icon('alert')}${inPrintable(it) ? 'Overlapper' : 'Utenfor marg'}</span>`
      : lowres ? `<span class="pill lemon">${icon('alert')}${Math.round(g.dpi)} DPI</span>` : '';
    if (el._warn._html !== warn) { el._warn.innerHTML = warn; el._warn._html = warn; }
  }
  for (const [id, el] of itemEls) {
    if (!alive.has(id)) { el.remove(); itemEls.delete(id); }
  }

  renderMedia();
  renderSheetLists();
  updatePanel();
  updateStatus();
  saveSettings();
  window.afterRender?.();
}

function placementCounts() {
  const counts = new Map();
  for (const it of state.items) counts.set(it.src, (counts.get(it.src) || 0) + 1);
  return counts;
}

let mediaKey = '';
function renderMedia() {
  const counts = placementCounts();
  const current = sel()?.src;
  const key = state.media.map((s) => `${s}:${counts.get(s) || 0}`).join('|') + '#' + current;
  if (key === mediaKey) return;
  mediaKey = key;
  $('mediaGrid').innerHTML = state.media.map((src) => {
    const im = images.get(src);
    const c = counts.get(src) || 0;
    const badge = c === 1
      ? `<span class="pill mint count" title="Plassert 1 gang">${icon('check')}</span>`
      : c > 1 ? `<span class="pill lilac count" title="Plassert ${c} ganger">×${c}</span>` : '';
    return `<div class="thumb${src === current ? ' current' : ''}" data-src="${src}" title="${esc(im.name)}">
      <img src="${im.thumb}" alt="" draggable="false">${badge}
      <button class="t-btn t-del" data-media="remove" title="Fjern fra Media">${icon('x')}</button>
      <button class="t-btn t-place" data-media="place" title="Plasser automatisk">${icon('plus')}</button>
    </div>`;
  }).join('');
  $('mediaEmpty').hidden = state.media.length > 0;
  $('mediaCount').textContent = state.media.length || '';
  $('placeUnusedBtn').disabled = !state.media.some((s) => !counts.has(s));
}

function sheetRowHtml(i, actions) {
  const n = pageItemCount(i);
  const sh = sheetOf(i);
  return `<div class="sheet-row">
    ${paperIcon(sh.w, sh.h)}
    <div class="sr-main">
      <div class="sr-title">Ark ${i + 1}</div>
      <div class="pills"><span class="pill sky">${sizeName(sh.w, sh.h)}</span><span class="pill ${n ? 'mint' : ''}">${plural(n, 'bilde', 'bilder')}</span></div>
    </div>
    ${actions(i, n)}
  </div>`;
}

let sheetListKey = '', printListKey = '';
function renderSheetLists() {
  const rows = (actions) => [...Array(pageCount()).keys()].map((i) => sheetRowHtml(i, actions)).join('');
  const sheets = rows((i, n) =>
    `<button class="icon-btn" data-act="goto" data-page="${i}" title="Vis arket">${icon('eye')}</button>` +
    (n ? '' : `<button class="icon-btn danger" data-act="remove" data-page="${i}" title="Fjern arket">${icon('x')}</button>`));
  if (sheets !== sheetListKey) { $('sheetList').innerHTML = sheets; sheetListKey = sheets; }
  const prints = rows((i, n) =>
    `<button class="icon-btn" data-act="print" data-page="${i}" title="Skriv ut dette arket"${n ? '' : ' disabled'}>${icon('printer')}</button>
     <button class="icon-btn" data-act="pdf" data-page="${i}" title="PDF av dette arket"${n ? '' : ' disabled'}>${icon('download')}</button>`);
  if (prints !== printListKey) { $('printList').innerHTML = prints; printListKey = prints; }
}

let statusKey = '';
function updateStatus() {
  const n = state.items.length;
  const problems = state.items.filter(hasProblem).length;
  const html = n
    ? `<span class="pill sky">${plural(n, 'bilde', 'bilder')}</span><span class="pill lilac">${pageCount()} ark</span>` +
      (problems ? `<span class="pill rose">${icon('alert')}${problems}</span>` : '')
    : '<span class="pill">Tomt prosjekt</span>';
  if (html !== statusKey) { $('status').innerHTML = html; statusKey = html; }
  $('zoomLabel').textContent = Math.round((state.zoom / (96 / 25.4)) * 100) + ' %';
  $('undoBtn').disabled = !undoStack.length;
  $('redoBtn').disabled = !redoStack.length;
}

function setValue(id, v) {
  const el = $(id);
  if (document.activeElement !== el) el.value = v;
}

let selPageKey = '';
function updatePanel() {
  const it = sel();
  $('selPanel').hidden = !it;
  $('selEmpty').hidden = !!it;
  if (!it || state.tab !== 'settings') return;
  const im = images.get(it.src);
  const g = cropGeom(it);
  const nm = nominal(it);
  $('selThumb').src = im.thumb;
  $('selName').textContent = im.name;
  $('selName').title = `${im.name} · ${im.w}×${im.h} px`;
  const dpi = Math.round(g.dpi);
  const badge = $('selDpi');
  badge.textContent = `${dpi} DPI`;
  badge.title = dpi < 150 ? 'Lav oppløsning – kan bli uskarpt' : 'Oppløsning på utskrift';
  badge.className = 'pill ' + (dpi < 150 ? 'rose' : dpi < 250 ? 'lemon' : 'mint');
  $('selPageTag').textContent = `Ark ${it.page + 1}`;

  setValue('selW', fmt(nm.w));
  setValue('selH', fmt(nm.h));
  $('selSize').value = matchPreset(SIZES, nm.w, nm.h);
  const mat = matOf(it);
  $('selMat').checked = mat > 0;
  $('matRow').hidden = !mat;
  setValue('selMatMm', fmt(mat || state.matDefault));
  $('matHint').textContent = mat
    ? `Skrives ut som ${cm(it.w)} × ${cm(it.h)} cm. Stiplet linje viser ${cm(nm.w)} × ${cm(nm.h)} cm.`
    : 'Legger til ekstra bilde rundt kanten, så det er lettere å plassere bak en passepartout.';

  setValue('selZoom', it.zoom);
  $('selZoom').style.setProperty('--p', ((it.zoom - 1) / 4) * 100 + '%');
  $('selCrop').classList.toggle('on', state.cropMode);
  $('selCrop').lastChild.textContent = state.cropMode ? 'Ferdig' : 'Beskjær';
  updateNavigator(it);

  let opts = '';
  for (let i = 0; i < pageCount(); i++) {
    const sh = sheetOf(i);
    opts += `<option value="${i}">Ark ${i + 1} (${sizeName(sh.w, sh.h)})</option>`;
  }
  opts += '<option value="new">+ Nytt ark</option>';
  if (opts !== selPageKey) {
    $('selPage').innerHTML = opts;
    selPageKey = opts;
  }
  $('selPage').value = String(it.page);
}

function syncSheetInputs() {
  const s = state.sheet;
  setValue('paperW', fmt(s.w));
  setValue('paperH', fmt(s.h));
  setValue('margin', s.margin);
  setValue('gap', s.gap);
  $('paperPreset').value = matchPreset(PAPERS, s.w, s.h);
  $('cutLines').checked = s.cutLines;
  $('allowRotate').checked = state.allowRotate;
  setValue('defW', fmt(state.defaultSize.w));
  setValue('defH', fmt(state.defaultSize.h));
  $('defaultSize').value = matchPreset(SIZES, state.defaultSize.w, state.defaultSize.h);
  document.querySelectorAll('#dpiSeg button').forEach((b) => b.classList.toggle('active', +b.dataset.dpi === state.dpi));
}

// Zoom keeping the point under (ax, ay) in place.
function setZoom(z, ax, ay) {
  const r = pagesEl.getBoundingClientRect();
  ax ??= r.left + r.width / 2;
  ay ??= r.top + r.height / 2;
  const old = state.zoom;
  state.zoom = clamp(z, 0.3, 15);
  const k = state.zoom / old;
  const px = pagesEl.scrollLeft + ax - r.left;
  const py = pagesEl.scrollTop + ay - r.top;
  render();
  pagesEl.scrollLeft = px * k - (ax - r.left);
  pagesEl.scrollTop = py * k - (ay - r.top);
}
function zoomFit() {
  const c = pagesEl.getBoundingClientRect();
  let w = 0, h = 0;
  for (let i = 0; i < pageCount(); i++) {
    const s = sheetOf(i);
    w = Math.max(w, s.w);
    h = Math.max(h, s.h);
  }
  const [padX, padY] = isMobile() ? [30, 240] : [100, 150];
  state.zoom = clamp(Math.min((c.width - padX) / w, (c.height - padY) / h), 0.3, 15);
  render();
}

let toastTimer;
function toast(msg, ms = 2500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  if (ms) toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/* ---------------- Crop navigator ---------------- */

const navEl = $('nav'), navImg = $('navImg'), navRect = $('navRect');
let navDrag = null;

function navGeom(it) {
  const g = cropGeom(it);
  const boxW = Math.max(120, navEl.parentElement.clientWidth - 20);
  const boxH = 180;
  let pw = boxW, ph = (pw * g.sh) / g.sw;
  if (ph > boxH) { ph = boxH; pw = (ph * g.sw) / g.sh; }
  return { g, pw, ph };
}

function updateNavigator(it) {
  if (!navEl.parentElement.clientWidth) return;
  const { g, pw, ph } = navGeom(it);
  const thumb = images.get(it.src).thumb;
  if (navImg.getAttribute('src') !== thumb) navImg.src = thumb;
  navEl.style.width = pw + 'px';
  navEl.style.height = ph + 'px';
  const [iw, ih] = g.rot % 180 ? [ph, pw] : [pw, ph];
  Object.assign(navImg.style, { width: iw + 'px', height: ih + 'px', transform: `translate(-50%,-50%) rotate(${g.rot}deg)` });
  const fw = it.w / (g.sw * g.s), fh = it.h / (g.sh * g.s);
  const fx = 0.5 + (it.cx * g.rx) / (g.sw * g.s), fy = 0.5 + (it.cy * g.ry) / (g.sh * g.s);
  Object.assign(navRect.style, {
    width: fw * pw + 'px', height: fh * ph + 'px', left: (fx - fw / 2) * pw + 'px', top: (fy - fh / 2) * ph + 'px',
  });
}

function navMove(e) {
  const it = sel();
  if (!it || !navDrag) return;
  const { g, pw, ph } = navGeom(it);
  const nr = navEl.getBoundingClientRect();
  const fx = (e.clientX - navDrag.offX - nr.left) / pw;
  const fy = (e.clientY - navDrag.offY - nr.top) / ph;
  it.cx = g.rx > EPS ? clamp(((fx - 0.5) * g.sw * g.s) / g.rx, -1, 1) : 0;
  it.cy = g.ry > EPS ? clamp(((fy - 0.5) * g.sh * g.s) / g.ry, -1, 1) : 0;
  render();
}

navEl.addEventListener('pointerdown', (e) => {
  if (!sel()) return;
  e.preventDefault();
  pushHistory();
  try { navEl.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  const r = navRect.getBoundingClientRect();
  const onRect = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  navDrag = {
    offX: onRect ? e.clientX - (r.left + r.width / 2) : 0,
    offY: onRect ? e.clientY - (r.top + r.height / 2) : 0,
  };
  navMove(e);
});
navEl.addEventListener('pointermove', navMove);
navEl.addEventListener('pointerup', () => { navDrag = null; });
navEl.addEventListener('pointercancel', () => { navDrag = null; });

/* ---------------- Media library ---------------- */

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

// Downscaled copy for on-screen use; printing always uses the original.
function scaledUrl(img, max) {
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  if (k === 1) return Promise.resolve(img.src);
  const c = document.createElement('canvas');
  c.width = Math.round(img.naturalWidth * k);
  c.height = Math.round(img.naturalHeight * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob((b) => r(URL.createObjectURL(b)), 'image/jpeg', 0.85));
}

async function importFile(f) {
  const url = URL.createObjectURL(f);
  let img;
  try {
    img = await loadImage(url);
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
  const [thumb, preview] = await Promise.all([scaledUrl(img, 360), scaledUrl(img, 1800)]);
  const src = 's' + nextId++;
  images.set(src, { img, url, thumb, preview, name: f.name || 'bilde', w: img.naturalWidth, h: img.naturalHeight });
  return src;
}

/* ---------------- PDF import ---------------- */

const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
const PDF_DPI = 300;
const PDF_MAX_PX = 7000;

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');

let pdfJsPromise;
function loadPdfJs() {
  pdfJsPromise ||= new Promise((resolve, reject) => {
    const load = (file) => new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = PDFJS + file;
      s.onload = ok;
      s.onerror = () => fail(new Error('Kunne ikke laste PDF-leseren'));
      document.head.appendChild(s);
    });
    // The worker script is loaded on the page too, so pdf.js runs without a
    // cross-origin Web Worker (which some browsers and the offline cache block).
    load('pdf.min.js').then(() => load('pdf.worker.min.js')).then(() => {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
      resolve(window.pdfjsLib);
    }, (e) => { pdfJsPromise = null; reject(e); });
  });
  return withTimeout(pdfJsPromise, 30000, 'PDF-leseren svarte ikke');
}

function withTimeout(promise, ms, msg) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(msg)), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

// Renders every page of a PDF to a PNG file (300 DPI, capped), one per page.
async function pdfToImages(f, onPage) {
  const lib = await loadPdfJs();
  const doc = await withTimeout(lib.getDocument({ data: await f.arrayBuffer() }).promise, 30000, 'PDF-en kunne ikke åpnes');
  const base = (f.name || 'dokument').replace(/\.pdf$/i, '');
  const out = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      onPage?.(n, doc.numPages);
      const page = await doc.getPage(n);
      const v1 = page.getViewport({ scale: 1 });
      const scale = Math.min(PDF_DPI / 72, PDF_MAX_PX / Math.max(v1.width, v1.height));
      const vp = page.getViewport({ scale });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width);
      c.height = Math.round(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await withTimeout(page.render({ canvasContext: ctx, viewport: vp }).promise, 60000, `Side ${n} tok for lang tid`);
      page.cleanup();
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      c.width = c.height = 0;
      if (blob) out.push(new File([blob], doc.numPages > 1 ? `${base} – side ${n}.png` : `${base}.png`, { type: 'image/png' }));
    }
  } finally {
    doc.destroy();
  }
  return out;
}

// place = true: also put the photos on the sheets (dropping onto the canvas / pasting).
async function addFiles(files, place) {
  const all = [...files];
  const pdfs = all.filter(isPdf);
  let list = all.filter((f) => f.type.startsWith('image/'));
  if (!list.length && !pdfs.length) return;
  let failed = 0, pdfError = '';
  for (const f of pdfs) {
    try {
      const pages = await pdfToImages(f, (n, total) => toast(`Leser PDF ${f.name ? `«${f.name}» ` : ''}side ${n} av ${total} …`, 0));
      list.push(...pages);
    } catch (e) {
      console.error(e);
      failed++;
      pdfError = e?.message || String(e);
    }
  }
  if (!list.length) return toast(failed ? `PDF-en kunne ikke leses: ${pdfError}` : 'Fant ingen sider i PDF-en', 6000);
  toast(`Leser ${plural(list.length, 'bilde', 'bilder')} …`, 0);
  pushHistory();
  let added = 0, last = null;
  for (const f of list) {
    const src = await importFile(f);
    if (!src) { failed++; continue; }
    state.media.push(src);
    added++;
    if (place) {
      const it = makeItem(src);
      placeItem(it);
      state.items.push(it);
      last = it;
    }
    render();
  }
  if (last) { state.selected = last.id; state.cropMode = false; }
  render();
  if (!place && added) setTab('media');
  const msg = added ? (place ? `${plural(added, 'bilde', 'bilder')} plassert på arkene` : `${plural(added, 'bilde', 'bilder')} lagt i Media`) : '';
  const err = failed ? `${failed} kunne ikke leses (formatet støttes ikke av nettleseren)` : '';
  toast([msg, err].filter(Boolean).join(' · '), failed ? 4500 : 2500);
}

function placeFromMedia(src) {
  pushHistory();
  const it = makeItem(src);
  placeItem(it);
  state.items.push(it);
  render();
  toast(`Plassert på ark ${it.page + 1}`);
}

function placeUnused() {
  const counts = placementCounts();
  const unused = state.media.filter((s) => !counts.has(s));
  if (!unused.length) return toast('Alle bildene er allerede plassert');
  pushHistory();
  for (const src of unused) {
    const it = makeItem(src);
    placeItem(it);
    state.items.push(it);
  }
  render();
  toast(`${plural(unused.length, 'bilde', 'bilder')} plassert`);
}

function removeFromMedia(src) {
  const n = placementCounts().get(src) || 0;
  if (n && !confirm(`Bildet er plassert ${n} ${n === 1 ? 'gang' : 'ganger'}. Fjerne det fra Media og fra arkene?`)) return;
  pushHistory();
  state.media = state.media.filter((s) => s !== src);
  state.items = state.items.filter((i) => i.src !== src);
  if (!sel()) { state.selected = null; state.cropMode = false; }
  compactPages();
  render();
}

// Photo dragged from the library onto a sheet: land where dropped, or in a free spot on that sheet.
function dropMediaOnPage(src, page, rect, clientX, clientY) {
  pushHistory();
  const it = makeItem(src);
  const z = state.zoom;
  it.page = page;
  Object.assign(it, snapPos(it, (clientX - rect.left) / z - it.w / 2, (clientY - rect.top) / z - it.h / 2, page));
  clampToSheet(it);
  if (hasProblem(it)) {
    const at = { x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot, cx: it.cx, cy: it.cy };
    if (!tryPlaceOnPage(it, page)) Object.assign(it, at);
  }
  state.items.push(it);
  state.selected = it.id;
  state.cropMode = false;
  compactPages();
  render();
}

/* ---------------- Photo actions ---------------- */

function duplicateSel() {
  const it = sel();
  if (!it) return;
  pushHistory();
  const copy = { ...it, id: nextId++ };
  placeItem(copy);
  state.items.push(copy);
  state.selected = copy.id;
  state.cropMode = false;
  render();
}

function fillSheet() {
  const it = sel();
  if (!it) return;
  pushHistory();
  let count = 0;
  for (;;) {
    const copy = { ...it, id: nextId++ };
    if (!tryPlaceOnPage(copy, it.page)) break;
    state.items.push(copy);
    count++;
  }
  render();
  toast(count ? `La til ${count} ${count === 1 ? 'kopi' : 'kopier'}` : 'Det er ikke plass til flere på dette arket');
}

function deleteSel() {
  if (!sel()) return;
  pushHistory();
  state.items = state.items.filter((i) => i.id !== state.selected);
  state.selected = null;
  state.cropMode = false;
  compactPages();
  render();
}

// Sizes in the panel are the nominal photo size; the passepartout extra comes on top.
function setSelSize(w, h) {
  const it = sel();
  if (!it) return;
  pushHistory();
  it.w = clamp(w, 5, 5000) + matOf(it);
  it.h = clamp(h, 5, 5000) + matOf(it);
  render();
}

function setSelMat(mm) {
  const it = sel();
  if (!it) return;
  pushHistory();
  const d = mm - matOf(it);
  it.w += d;
  it.h += d;
  it.x -= d / 2;
  it.y -= d / 2;
  it.mat = mm;
  if (mm) state.matDefault = mm;
  clampToSheet(it);
  render();
}

function moveSelToPage(value) {
  const it = sel();
  if (!it) return;
  const target = value === 'new' ? pageCount() : +value;
  if (target === it.page) return;
  pushHistory();
  if (!tryPlaceOnPage(it, target)) {
    const p = printable(target);
    Object.assign(it, { page: target, x: p.x0, y: p.y0 });
    clampToSheet(it);
  }
  compactPages();
  render();
  pageEls[it.page]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function applySizeToAll() {
  const it = sel();
  if (!it) return;
  pushHistory();
  const nm = nominal(it);
  const long = Math.max(nm.w, nm.h), short = Math.min(nm.w, nm.h);
  for (const o of state.items) {
    const landscape = isLandscape(o);
    o.w = (landscape ? long : short) + matOf(o);
    o.h = (landscape ? short : long) + matOf(o);
  }
  autoArrange(null, false);
}

function setSelZoom(z) {
  const it = sel();
  if (!it) return;
  it.zoom = clamp(z, 1, 5);
  render();
}

/* ---------------- Sheet actions ---------------- */

function setPageSize(page, value) {
  const cur = sheetOf(page);
  let w, h;
  if (value === 'custom') return;
  if (value === '') {
    pushHistory();
    state.pages[page] = pageHasItems(page) ? null : {};
    return render();
  }
  if (value === 'ask') {
    const answer = prompt('Arkstørrelse i mm (bredde x høyde):', `${fmt(cur.w)} x ${fmt(cur.h)}`);
    const m = answer && answer.replace(/,/g, '.').match(/([\d.]+)\s*[x×*]\s*([\d.]+)/i);
    if (!m) { pageEls[page].children[1]._html = null; return render(); }
    [w, h] = [+m[1], +m[2]];
  } else {
    const p = PAPERS.find((q) => q[0] === value);
    [w, h] = orient(p[1], p[2], cur.w > cur.h);
  }
  pushHistory();
  state.pages[page] = { w: clamp(w, 20, 5000), h: clamp(h, 20, 5000) };
  render();
}

function rotatePage(page) {
  const cur = sheetOf(page);
  pushHistory();
  state.pages[page] = { w: cur.h, h: cur.w };
  render();
}

function addPage() {
  pushHistory();
  const page = pageCount();
  state.pages[page] = {};
  render();
  if (isMobile()) setDrawer(false);
  pageEls[page]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function removePage(page) {
  if (pageHasItems(page)) return;
  pushHistory();
  state.pages[page] = null;
  compactPages();
  render();
}

function pageAction(act, page) {
  switch (act) {
    case 'rotate': return rotatePage(page);
    case 'arrange': return autoArrange(page);
    case 'print': return doPrint([page]);
    case 'pdf': return doPdf([page]);
    case 'remove': return removePage(page);
    case 'goto':
      if (isMobile()) setDrawer(false);
      return pageEls[page]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

/* ---------------- Printing ---------------- */

function pagesWithItems() {
  return [...new Set(state.items.map((i) => i.page))].sort((a, b) => a - b);
}

function renderPageCanvas(page, dpi) {
  const { w: W, h: H, cutLines } = sheetOf(page);
  const k = dpi / 25.4;
  const c = document.createElement('canvas');
  c.width = Math.round(W * k);
  c.height = Math.round(H * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const it of state.items.filter((i) => i.page === page)) {
    const g = cropGeom(it);
    const im = images.get(it.src);
    ctx.save();
    ctx.beginPath();
    ctx.rect(it.x * k, it.y * k, it.w * k, it.h * k);
    ctx.clip();
    ctx.translate((it.x + it.w / 2 + g.tx) * k, (it.y + it.h / 2 + g.ty) * k);
    ctx.rotate((g.rot * Math.PI) / 180);
    ctx.drawImage(im.img, (-g.dw * k) / 2, (-g.dh * k) / 2, g.dw * k, g.dh * k);
    ctx.restore();
    if (cutLines) {
      ctx.strokeStyle = '#bdbdbd';
      ctx.lineWidth = Math.max(1, 0.1 * k);
      ctx.strokeRect(it.x * k, it.y * k, it.w * k, it.h * k);
    }
  }
  return c;
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// Straight to the printer when the app runs from the Print Manager server, else the browser's print dialog.
function doPrint(pages = pagesWithItems()) {
  return window.printerReady?.() ? directPrint(pages) : systemPrint(pages);
}

// Each sheet gets its own named @page so sheets of different sizes can share one job.
async function systemPrint(pages = pagesWithItems()) {
  pages = pages.filter(pageHasItems);
  if (!pages.length) return toast('Legg bilder på arkene først');
  const root = $('print-root');
  for (const img of root.querySelectorAll('img')) URL.revokeObjectURL(img.src);
  root.innerHTML = '';
  const first = sheetOf(pages[0]);
  let css = `@page { size: ${first.w}mm ${first.h}mm; margin: 0; }\n`;
  for (const [i, p] of pages.entries()) {
    const { w, h } = sheetOf(p);
    css += `@page pm${i} { size: ${w}mm ${h}mm; margin: 0; } .pp${i} { page: pm${i}; width: ${w}mm; height: ${h}mm; }\n`;
  }
  $('pageStyle').textContent = css;
  for (const [i, p] of pages.entries()) {
    toast(`Klargjør ark ${p + 1} (${i + 1} av ${pages.length}) …`, 0);
    await nextFrame();
    const c = renderPageCanvas(p, state.dpi);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
    const img = await loadImage(URL.createObjectURL(blob));
    const d = document.createElement('div');
    d.className = `pp pp${i}`;
    d.appendChild(img);
    root.appendChild(d);
  }
  $('toast').classList.remove('show');
  window.print();
}

let jsPdfPromise;
function loadJsPdf() {
  jsPdfPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
    s.onload = resolve;
    s.onerror = () => { jsPdfPromise = null; reject(new Error('Kunne ikke laste PDF-biblioteket')); };
    document.head.appendChild(s);
  });
  return jsPdfPromise;
}

async function doPdf(pages = pagesWithItems()) {
  pages = pages.filter(pageHasItems);
  if (!pages.length) return toast('Legg bilder på arkene først');
  try {
    toast('Laster PDF-bibliotek …', 0);
    await loadJsPdf();
    const orientation = (s) => (s.w > s.h ? 'landscape' : 'portrait');
    const first = sheetOf(pages[0]);
    const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: [first.w, first.h], orientation: orientation(first), compress: true });
    for (const [i, p] of pages.entries()) {
      toast(`Lager PDF: ark ${p + 1} (${i + 1} av ${pages.length}) …`, 0);
      await nextFrame();
      const s = sheetOf(p);
      if (i > 0) pdf.addPage([s.w, s.h], orientation(s));
      const c = renderPageCanvas(p, state.dpi);
      pdf.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, s.w, s.h, undefined, 'FAST');
    }
    pdf.save(pages.length === 1 ? `ark-${pages[0] + 1}.pdf` : 'print.pdf');
    toast('PDF lastet ned');
  } catch (err) {
    toast(err.message || 'Noe gikk galt', 4000);
  }
}

/* ---------------- Start dialog ---------------- */

const start = { w: 210, h: 297 };

function openStartDialog() {
  start.w = state.sheet.w;
  start.h = state.sheet.h;
  $('startPresets').innerHTML = PAPERS.filter((p) => p[1]).map(([name, w, h]) =>
    `<button type="button" class="preset" data-name="${name}">${paperIcon(w, h, 24)}<span><b>${name}</b><small>${fmt(w)} × ${fmt(h)} mm</small></span></button>`).join('');
  syncStart();
  $('startDialog').showModal();
}

function syncStart() {
  $('startW').value = fmt(start.w);
  $('startH').value = fmt(start.h);
  const name = matchPreset(PAPERS, start.w, start.h);
  document.querySelectorAll('#startPresets .preset').forEach((b) => b.classList.toggle('active', b.dataset.name === name));
  document.querySelectorAll('#startDialog [data-orient]').forEach((b) =>
    b.classList.toggle('active', (b.dataset.orient === 'landscape') === (start.w > start.h)));
}

function bindStartDialog() {
  const dlg = $('startDialog');
  $('startPresets').onclick = (e) => {
    const b = e.target.closest('.preset');
    if (!b) return;
    const p = PAPERS.find((q) => q[0] === b.dataset.name);
    [start.w, start.h] = orient(p[1], p[2], start.w > start.h);
    syncStart();
  };
  dlg.querySelectorAll('[data-orient]').forEach((b) => {
    b.onclick = () => {
      if ((b.dataset.orient === 'landscape') !== (start.w > start.h)) [start.w, start.h] = [start.h, start.w];
      syncStart();
    };
  });
  const readInputs = () => {
    start.w = clamp(numOr('startW', start.w), 20, 5000);
    start.h = clamp(numOr('startH', start.h), 20, 5000);
  };
  $('startW').onchange = () => { readInputs(); syncStart(); };
  $('startH').onchange = () => { readInputs(); syncStart(); };
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    readInputs();
    state.sheet.w = start.w;
    state.sheet.h = start.h;
    syncSheetInputs();
    zoomFit();
    dlg.returnValue = '';
  });
}

/* ---------------- Pointer interaction ---------------- */

function pageIndexAt(clientY) {
  let best = 0, bestD = Infinity;
  pageEls.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    const d = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

function pageUnder(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el || el.closest('#panel')) return null;
  return el.closest('.page');
}

function autoScroll(clientY) {
  const r = pagesEl.getBoundingClientRect();
  const bottom = r.bottom - (isMobile() ? 86 : 0);
  if (clientY < r.top + 50) pagesEl.scrollTop -= 16;
  else if (clientY > bottom - 50) pagesEl.scrollTop += 16;
}

function snapPos(it, x, y, page) {
  const th = 8 / state.zoom;
  const p = printable(page), g = state.sheet.gap;
  const xs = [p.x0, p.x1 - it.w], ys = [p.y0, p.y1 - it.h];
  for (const o of state.items) {
    if (o === it || o.page !== page) continue;
    xs.push(o.x, o.x + o.w - it.w, o.x + o.w + g, o.x - g - it.w);
    ys.push(o.y, o.y + o.h - it.h, o.y + o.h + g, o.y - g - it.h);
  }
  const pick = (v, arr) => {
    let best = v, d = th;
    for (const a of arr) if (Math.abs(a - v) < d) { d = Math.abs(a - v); best = a; }
    return best;
  };
  return { x: pick(x, xs), y: pick(y, ys) };
}

function clampToSheet(it) {
  const s = sheetOf(it.page);
  it.x = clamp(it.x, 0, Math.max(0, s.w - it.w));
  it.y = clamp(it.y, 0, Math.max(0, s.h - it.h));
}

// --- placed photos ---
pagesEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || !e.isPrimary || e.target.closest('.page-head, #addPage')) return;
  const el = e.target.closest('.item');
  if (!el) {
    if (isMobile()) setDrawer(false);
    if (state.selected !== null) { state.selected = null; state.cropMode = false; render(); }
    return;
  }
  const it = state.items.find((i) => i.id === +el.dataset.id);
  // On touch, an unselected photo lets the finger pan the document; a tap selects it.
  if (e.pointerType === 'touch' && state.selected !== it.id) {
    tap = { id: it.id, x: e.clientX, y: e.clientY };
    return;
  }
  e.preventDefault();
  if (state.selected !== it.id) { state.selected = it.id; state.cropMode = false; }
  if (!isMobile()) setTab('settings');
  const r = el.getBoundingClientRect();
  drag = {
    it, mode: state.cropMode ? 'crop' : 'move', moved: false, snap: snapshot(),
    sx: e.clientX, sy: e.clientY, cx: it.cx, cy: it.cy,
    ox: (e.clientX - r.left) / state.zoom, oy: (e.clientY - r.top) / state.zoom,
  };
  render();
});

// --- library thumbnails: mouse drags right away, touch needs a long press so the grid still scrolls ---
const grid = $('mediaGrid');
grid.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || e.target.closest('button')) return;
  const th = e.target.closest('.thumb');
  if (!th) return;
  const touch = e.pointerType === 'touch';
  mdrag = { src: th.dataset.src, el: th, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, armed: !touch, started: false };
  if (touch) {
    mdrag.timer = setTimeout(() => {
      if (!mdrag || mdrag.started) return;
      mdrag.armed = true;
      th.classList.add('armed');
      navigator.vibrate?.(15);
      startMediaDrag();
    }, 280);
  } else {
    e.preventDefault();
  }
});
grid.addEventListener('touchmove', (e) => { if (mdrag?.armed) e.preventDefault(); }, { passive: false });
grid.addEventListener('contextmenu', (e) => { if (e.target.closest('.thumb')) e.preventDefault(); });
grid.addEventListener('click', (e) => {
  const b = e.target.closest('[data-media]');
  if (!b) return;
  const src = b.closest('.thumb').dataset.src;
  if (b.dataset.media === 'place') placeFromMedia(src);
  else removeFromMedia(src);
});

function startMediaDrag() {
  mdrag.started = true;
  const ghost = $('dragGhost');
  ghost.firstChild.src = images.get(mdrag.src).thumb;
  ghost.hidden = false;
  document.body.classList.add('media-dragging');
  if (isMobile()) setDrawer(false);
  render();
  moveMediaGhost();
}

function moveMediaGhost() {
  $('dragGhost').style.transform = `translate(${mdrag.x}px, ${mdrag.y}px)`;
  const target = pageUnder(mdrag.x, mdrag.y);
  pageEls.forEach((p) => p.classList.toggle('drop-target', p === target));
}

function endMediaDrag() {
  if (!mdrag) return;
  clearTimeout(mdrag.timer);
  mdrag.el.classList.remove('armed');
  const wasStarted = mdrag.started;
  mdrag = null;
  $('dragGhost').hidden = true;
  document.body.classList.remove('media-dragging');
  pageEls.forEach((p) => p.classList.remove('drop-target'));
  if (wasStarted) render();
}

window.addEventListener('pointermove', (e) => {
  if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10) tap = null;
  if (mdrag) {
    mdrag.x = e.clientX;
    mdrag.y = e.clientY;
    const dist = Math.hypot(e.clientX - mdrag.sx, e.clientY - mdrag.sy);
    if (!mdrag.armed) { if (dist > 8) endMediaDrag(); return; }
    if (!mdrag.started) { if (dist < 4) return; startMediaDrag(); }
    moveMediaGhost();
    autoScroll(e.clientY);
    return;
  }
  if (!drag || !e.isPrimary) return;
  const { it } = drag;
  const z = state.zoom;
  if (!drag.moved) {
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 3) return;
    drag.moved = true;
    undoStack.push(drag.snap);
    redoStack.length = 0;
    render(); // adds the ghost page for dropping onto a new sheet
  }
  if (drag.mode === 'crop') {
    const g = cropGeom(it);
    const dx = (e.clientX - drag.sx) / z, dy = (e.clientY - drag.sy) / z;
    it.cx = g.rx > EPS ? clamp(drag.cx - dx / g.rx, -1, 1) : 0;
    it.cy = g.ry > EPS ? clamp(drag.cy - dy / g.ry, -1, 1) : 0;
  } else {
    const page = pageIndexAt(e.clientY);
    const pr = pageEls[page].getBoundingClientRect();
    let x = (e.clientX - pr.left) / z - drag.ox;
    let y = (e.clientY - pr.top) / z - drag.oy;
    if (!e.altKey) ({ x, y } = snapPos(it, x, y, page));
    Object.assign(it, { x, y, page });
    clampToSheet(it);
    autoScroll(e.clientY);
  }
  render();
});

window.addEventListener('pointerup', (e) => {
  if (tap) {
    const t = tap;
    tap = null;
    if (Math.hypot(e.clientX - t.x, e.clientY - t.y) < 10 && state.items.some((i) => i.id === t.id)) {
      state.selected = t.id;
      state.cropMode = false;
      render();
      setTab('settings', true);
    }
    return;
  }
  if (mdrag) {
    const d = mdrag;
    const target = d.started ? pageUnder(e.clientX, e.clientY) : null;
    const page = target ? pageEls.indexOf(target) : -1;
    const rect = target?.getBoundingClientRect();
    endMediaDrag();
    if (page >= 0) dropMediaOnPage(d.src, page, rect, e.clientX, e.clientY);
    return;
  }
  if (!drag || !e.isPrimary) return;
  const { moved } = drag;
  drag = null;
  if (moved) { compactPages(); render(); }
  else if (isMobile()) setTab('settings', true);
});

window.addEventListener('pointercancel', () => {
  tap = null;
  if (mdrag && !mdrag.armed) { clearTimeout(mdrag.timer); mdrag = null; }
  else endMediaDrag();
  if (drag) { drag = null; compactPages(); render(); }
});

// --- two-finger pinch zoom and pan on touch screens ---
const touchInfo = (t) => ({
  d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY),
  x: (t[0].clientX + t[1].clientX) / 2,
  y: (t[0].clientY + t[1].clientY) / 2,
});
pagesEl.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 2 || mdrag) return;
  e.preventDefault();
  tap = null;
  if (drag) {
    if (drag.moved) restore(undoStack.pop());
    drag = null;
  }
  pinch = touchInfo(e.touches);
}, { passive: false });
pagesEl.addEventListener('touchmove', (e) => {
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const now = touchInfo(e.touches);
  pagesEl.scrollLeft -= now.x - pinch.x;
  pagesEl.scrollTop -= now.y - pinch.y;
  if (pinch.d > 0) setZoom((state.zoom * now.d) / pinch.d, now.x, now.y);
  pinch = now;
}, { passive: false });
pagesEl.addEventListener('touchend', (e) => { if (e.touches.length < 2) pinch = null; });
pagesEl.addEventListener('touchcancel', () => { pinch = null; });

pagesEl.addEventListener('dblclick', (e) => {
  const el = e.target.closest('.item');
  if (!el) return;
  state.selected = +el.dataset.id;
  state.cropMode = !state.cropMode;
  render();
});

pagesEl.addEventListener('change', (e) => {
  const t = e.target.closest('[data-act="size"]');
  if (t) setPageSize(+t.dataset.page, t.value);
});

pagesEl.addEventListener('click', (e) => {
  if (e.target.closest('#addPage')) return addPage();
  const b = e.target.closest('button[data-act]');
  if (b) pageAction(b.dataset.act, +b.dataset.page);
});

let lastWheel = 0;
pagesEl.addEventListener('wheel', (e) => {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    setZoom(state.zoom * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
    return;
  }
  const it = sel();
  if (!it || !state.cropMode) return;
  e.preventDefault();
  if (Date.now() - lastWheel > 600) pushHistory();
  lastWheel = Date.now();
  setSelZoom(it.zoom * Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

/* ---------------- Keyboard, file drop, paste ---------------- */

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea') || $('startDialog').open) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && key === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && key === 'y') { e.preventDefault(); redo(); return; }
  if (mod && key === 'p') { e.preventDefault(); doPrint(); return; }
  const it = sel();
  if (!it) return;
  if (key === 'delete' || key === 'backspace') { e.preventDefault(); deleteSel(); }
  else if (mod && key === 'd') { e.preventDefault(); duplicateSel(); }
  else if (key === 'r' && !mod) { pushHistory(); rotateFrame(it); render(); }
  else if (key === 'enter') { state.cropMode = !state.cropMode; render(); }
  else if (key === 'escape') { if (state.cropMode) state.cropMode = false; else state.selected = null; render(); }
  else if (key.startsWith('arrow')) {
    e.preventDefault();
    pushHistory();
    const step = e.shiftKey ? 10 : 1;
    if (key === 'arrowleft') it.x -= step;
    if (key === 'arrowright') it.x += step;
    if (key === 'arrowup') it.y -= step;
    if (key === 'arrowdown') it.y += step;
    clampToSheet(it);
    render();
  }
});

// Files dropped on the panel go to Media only; dropped on the sheets they are placed as well.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
const clearDrop = () => { dragDepth = 0; delete document.body.dataset.drop; };
window.addEventListener('dragenter', (e) => { if (hasFiles(e)) dragDepth++; });
window.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) clearDrop(); });
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.body.dataset.drop = e.target.closest?.('#panel') ? 'media' : 'place';
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  const toMedia = !!e.target.closest?.('#panel');
  clearDrop();
  addFiles(e.dataTransfer.files, !toMedia);
});
document.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); addFiles(files, state.tab !== 'media'); }
});

/* ---------------- Panel bindings ---------------- */

function fillSelect(el, list) {
  el.innerHTML = list.map(([name]) => `<option>${name}</option>`).join('');
}
function numOr(id, fallback) {
  const v = parseFloat(String($(id).value).replace(',', '.'));
  return Number.isFinite(v) ? v : fallback;
}

function bindPanel() {
  fillSelect($('paperPreset'), PAPERS);
  fillSelect($('defaultSize'), SIZES);
  fillSelect($('selSize'), SIZES);

  document.querySelectorAll('.tab').forEach((b) => {
    b.onclick = () => {
      const open = $('panel').classList.contains('open');
      if (isMobile() && open && state.tab === b.dataset.tab) setDrawer(false);
      else setTab(b.dataset.tab, isMobile());
    };
  });
  $('drawerHandle').onclick = () => setDrawer(!$('panel').classList.contains('open'));

  const sheetChange = (fn, fit = false) => () => {
    pushHistory();
    fn(state.sheet);
    syncSheetInputs();
    fit ? zoomFit() : render();
  };

  $('paperPreset').onchange = (e) => {
    const p = PAPERS.find((q) => q[0] === e.target.value);
    if (!p[1]) return;
    sheetChange((s) => { [s.w, s.h] = orient(p[1], p[2], s.w > s.h); }, true)();
  };
  $('paperW').onchange = sheetChange((s) => { s.w = clamp(numOr('paperW', s.w), 20, 5000); }, true);
  $('paperH').onchange = sheetChange((s) => { s.h = clamp(numOr('paperH', s.h), 20, 5000); }, true);
  $('paperRotate').onclick = sheetChange((s) => { [s.w, s.h] = [s.h, s.w]; }, true);
  $('margin').onchange = sheetChange((s) => { s.margin = clamp(numOr('margin', s.margin), 0, Math.min(s.w, s.h) / 3); });
  $('gap').onchange = sheetChange((s) => { s.gap = clamp(numOr('gap', s.gap), 0, 100); });
  $('cutLines').onchange = sheetChange((s) => { s.cutLines = $('cutLines').checked; });

  $('addBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = (e) => { addFiles(e.target.files, false); e.target.value = ''; };
  $('placeUnusedBtn').onclick = placeUnused;
  $('defaultSize').onchange = (e) => {
    const p = SIZES.find((q) => q[0] === e.target.value);
    if (p[1]) state.defaultSize = { w: p[1], h: p[2] };
    syncSheetInputs();
    saveSettings();
  };
  $('defW').onchange = () => { state.defaultSize.w = clamp(numOr('defW', 100), 5, 5000); syncSheetInputs(); saveSettings(); };
  $('defH').onchange = () => { state.defaultSize.h = clamp(numOr('defH', 150), 5, 5000); syncSheetInputs(); saveSettings(); };

  const listClick = (e) => {
    const b = e.target.closest('button[data-act]');
    if (b) pageAction(b.dataset.act, +b.dataset.page);
  };
  $('sheetList').onclick = listClick;
  $('printList').onclick = listClick;
  $('addPageBtn').onclick = addPage;
  $('arrangeBtn').onclick = () => (state.items.length ? autoArrange() : toast('Legg bilder på arkene først'));
  $('allowRotate').onchange = (e) => { state.allowRotate = e.target.checked; saveSettings(); };
  $('newProjectBtn').onclick = () => {
    if ((state.items.length || state.media.length) && !confirm('Starte et nytt prosjekt? Alle bilder og ark fjernes.')) return;
    pushHistory();
    state.items = [];
    state.media = [];
    state.pages = [];
    state.selected = null;
    state.cropMode = false;
    render();
    setTab('media');
    setDrawer(false);
    openStartDialog();
  };

  $('selSize').onchange = (e) => {
    const it = sel();
    const p = SIZES.find((q) => q[0] === e.target.value);
    if (!it || !p[1]) return;
    setSelSize(...orient(p[1], p[2], isLandscape(it)));
  };
  $('selW').onchange = () => { const it = sel(); if (it) setSelSize(numOr('selW', nominal(it).w), nominal(it).h); };
  $('selH').onchange = () => { const it = sel(); if (it) setSelSize(nominal(it).w, numOr('selH', nominal(it).h)); };
  $('selSwap').onclick = () => { const it = sel(); if (it) setSelSize(nominal(it).h, nominal(it).w); };
  $('selMat').onchange = (e) => setSelMat(e.target.checked ? state.matDefault || 5 : 0);
  $('selMatMm').onchange = () => {
    const it = sel();
    if (it) setSelMat(clamp(numOr('selMatMm', matOf(it)), 0, 50));
  };
  $('selZoom').onpointerdown = () => pushHistory();
  $('selZoom').oninput = (e) => setSelZoom(+e.target.value);
  $('selZoomIn').onclick = () => { if (sel()) { pushHistory(); setSelZoom(sel().zoom + 0.25); } };
  $('selZoomOut').onclick = () => { if (sel()) { pushHistory(); setSelZoom(sel().zoom - 0.25); } };
  $('selCrop').onclick = () => {
    const it = sel();
    if (!it) return;
    state.cropMode = !state.cropMode;
    render();
    if (!state.cropMode) return;
    if (isMobile()) setDrawer(false);
    itemEls.get(it.id)?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  };
  $('selRotate').onclick = () => { const it = sel(); if (it) { pushHistory(); rotateFrame(it); render(); } };
  $('selResetCrop').onclick = () => {
    const it = sel();
    if (!it) return;
    pushHistory();
    Object.assign(it, { zoom: 1, cx: 0, cy: 0 });
    render();
  };
  $('selPage').onchange = (e) => moveSelToPage(e.target.value);
  $('selDup').onclick = duplicateSel;
  $('selFill').onclick = fillSheet;
  $('selApplyAll').onclick = applySizeToAll;
  $('selDelete').onclick = deleteSel;

  $('dpiSeg').onclick = (e) => {
    const b = e.target.closest('[data-dpi]');
    if (!b) return;
    state.dpi = +b.dataset.dpi;
    syncSheetInputs();
    saveSettings();
  };
  $('printBtn').onclick = () => doPrint();
  $('pdfBtn').onclick = () => doPdf();
  $('undoBtn').onclick = undo;
  $('redoBtn').onclick = redo;
  $('zoomIn').onclick = () => setZoom(state.zoom * 1.25);
  $('zoomOut').onclick = () => setZoom(state.zoom / 1.25);
  $('zoomFit').onclick = zoomFit;

  window.addEventListener('afterprint', () => {
    const root = $('print-root');
    for (const img of root.querySelectorAll('img')) URL.revokeObjectURL(img.src);
    root.innerHTML = '';
  });
  window.addEventListener('resize', () => { if (sel()) updatePanel(); });
}

/* ---------------- PWA: install, offline, share target, file handler ---------------- */

function setupPwa() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* app still works without it */ });
  }

  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let deferredPrompt = null;

  if (!standalone && ios) {
    $('installCard').hidden = false;
    $('installText').textContent = 'Trykk Del-knappen i Safari og velg «Legg til på Hjem-skjerm». Da åpnes appen i eget vindu og virker uten nett.';
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $('installCard').hidden = false;
    $('installBtn').hidden = false;
  });
  $('installBtn').onclick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice.catch(() => null);
    deferredPrompt = null;
    $('installBtn').hidden = true;
  };
  window.addEventListener('appinstalled', () => {
    $('installCard').hidden = true;
    toast('Print Manager er installert');
  });

  // "Open with Print Manager" from the desktop file manager.
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      if (!params.files?.length) return;
      const files = await Promise.all(params.files.map((h) => h.getFile()));
      addFiles(files, false);
    });
  }
}

// Photos shared from another app arrive via the service worker's share-target cache.
async function receiveSharedFiles() {
  if (!new URLSearchParams(location.search).has('shared') || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname);
  const cache = await caches.open('pm-share');
  const files = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    const blob = await res.blob();
    const name = decodeURIComponent(res.headers.get('X-File-Name') || 'bilde');
    files.push(new File([blob], name, { type: blob.type || res.headers.get('Content-Type') || 'image/jpeg' }));
    await cache.delete(req);
  }
  if (files.length) addFiles(files, false);
}

hydrateIcons();
loadSettings();
bindPanel();
bindStartDialog();
syncSheetInputs();
setTab('media');
render();
requestAnimationFrame(zoomFit);
window.addEventListener('load', zoomFit);
setupPwa();
openStartDialog();
receiveSharedFiles();
