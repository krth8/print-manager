'use strict';

// Direct printing through the Print Manager server (Docker version). The server speaks IPP to the
// printer, so paper type, tray, quality and borderless are set here instead of in the print dialog.
// Without the server (e.g. GitHub Pages) the card stays hidden and printing uses the browser dialog.

const TYPE_LABEL = {
  auto: 'Som i skuffen',
  stationery: 'Vanlig papir',
  'stationery-coated': 'Matt papir (bestrøket)',
  photographic: 'Fotopapir',
  'photographic-glossy': 'Foto blank',
  'photographic-high-gloss': 'Foto høyglans',
  'photographic-semi-gloss': 'Foto halvblank',
  'photographic-matte': 'Foto matt',
  labels: 'Etiketter',
  envelope: 'Konvolutt',
  disc: 'CD/DVD',
};
const SOURCE_LABEL = { auto: 'Automatisk', main: 'Hovedskuff', photo: 'Fotoskuff', rear: 'Bakre mating', disc: 'CD-skuff' };
const QUALITY_LABEL = { 3: 'Utkast', 4: 'Normal', 5: 'Høy' };
const COLOR_LABEL = { color: 'Farge', monochrome: 'Svart-hvitt' };
const INK_LABEL = { black: 'BK', cyan: 'C', magenta: 'M', yellow: 'Y', 'light cyan': 'LC', 'light magenta': 'LM' };
const JOB_DONE = new Set(['completed', 'canceled', 'aborted']);
const MAX_JPEG = 16 * 1024 * 1024 - 64 * 1024; // the printer's limit, with a little room
const MAX_PX = 15000;
// Direct prints always go at the printer's native 360 DPI, with the DPI written into the file. With a
// border the printer places the image at its own resolution, so the size is exact whether it reads the
// file's DPI or assumes 360. The DPI choice in the app then only applies to PDF and the browser dialog.
const PRINTER_DPI = 360;

const DEFAULT_PRESETS = [
  { name: 'Automatisk', type: 'auto', source: 'auto', quality: 5, color: 'color', borderless: false },
  { name: 'Foto uten kant', type: 'auto', source: 'auto', quality: 5, color: 'color', borderless: true },
  { name: 'Vanlig papir', type: 'stationery', source: 'auto', quality: 4, color: 'color', borderless: false },
  { name: 'Svart-hvitt', type: 'stationery', source: 'auto', quality: 4, color: 'monochrome', borderless: false },
];
const SETTING_KEYS = ['type', 'source', 'quality', 'color', 'borderless'];

const printer = {
  present: false,   // the server answered /api/printer
  info: null,       // last /api/printer answer
  presets: DEFAULT_PRESETS,
  // bleed: mm per side the sheet is shrunk on borderless prints, since the printer stretches them past the paper edge.
  settings: { ...DEFAULT_PRESETS[0], copies: 1, bleed: 3 },
  busy: false,
  timer: 0,
};

const api = async (path, opts = {}, ms = 10000) => {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(`api/${path}`, { cache: 'no-store', ...opts, signal: ctl.signal });
    const ct = res.headers.get('Content-Type') || '';
    const body = ct.includes('json') ? await res.json() : null;
    if (!res.ok) throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status });
    if (!body) throw Object.assign(new Error('Ikke et Print Manager-API'), { status: 404 });
    return body;
  } finally {
    clearTimeout(t);
  }
};

window.printerReady = () => printer.present && printer.info?.online;

/* ---------------- Settings ---------------- */

function loadPrinterSettings() {
  try {
    const s = JSON.parse(localStorage.getItem('print-manager-printer') || 'null');
    if (s) Object.assign(printer.settings, s);
  } catch { /* ignore */ }
}
function savePrinterSettings() {
  try { localStorage.setItem('print-manager-printer', JSON.stringify(printer.settings)); } catch { /* ignore */ }
}

async function loadPresets() {
  try {
    const { presets } = await api('presets');
    if (Array.isArray(presets) && presets.length) printer.presets = presets;
  } catch { /* keep defaults */ }
}
async function storePresets() {
  try {
    await api('presets', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(printer.presets) });
  } catch (e) {
    toast(`Kunne ikke lagre: ${e.message}`, 4000);
  }
}
const presetMatches = (p) => SETTING_KEYS.every((k) => p[k] === printer.settings[k]);

/* ---------------- Status ---------------- */

async function refreshPrinter() {
  let info;
  try {
    info = await api('printer', {}, 12000);
  } catch (e) {
    if (e.status === 404 || (e.name === 'AbortError' && !printer.present)) { printer.present = false; renderPrinter(); return; }
    info = { online: false, error: e.message };
  }
  const first = !printer.present;
  printer.present = true;
  printer.info = info.online ? info : { ...(printer.info || {}), online: false, error: info.error, model: info.model || printer.info?.model };
  if (first) await loadPresets();
  renderPrinter();
}

function schedulePoll() {
  clearTimeout(printer.timer);
  if (!printer.present) return;
  const visible = state.tab === 'print' && !document.hidden;
  printer.timer = setTimeout(async () => { await refreshPrinter(); schedulePoll(); }, visible ? 15000 : 60000);
}

/* ---------------- Planning: which tray, paper and borderless each sheet gets ---------------- */

const near = (a, b) => Math.abs(a - b) <= 1.5;
const sameSize = (w1, h1, w2, h2) => near(Math.min(w1, h1), Math.min(w2, h2)) && near(Math.max(w1, h1), Math.max(w2, h2));
const sizeText = (w, h) => {
  const name = matchPreset(PAPERS, w, h);
  if (name !== 'Egendefinert') return name.replace('Fotopapir ', '');
  if (sameSize(w, h, 101.6, 152.4)) return '10×15';
  if (sameSize(w, h, 127, 177.8)) return '13×18';
  if (sameSize(w, h, 203.2, 254)) return '20×25';
  return `${fmt(Math.min(w, h))}×${fmt(Math.max(w, h))} mm`;
};

function planFor(page) {
  const info = printer.info || {};
  const set = printer.settings;
  const { w, h, margin } = sheetOf(page);
  const ready = (info.ready || []).filter((r) => r.source !== 'disc' || set.source === 'disc');
  const notes = [];
  let source = set.source, type = set.type;

  if (source === 'auto') {
    const fits = ready.filter((r) => sameSize(r.w, r.h, w, h));
    const r = fits.find((x) => type === 'auto' || x.type === type) || fits[0];
    if (r) source = r.source;
    else notes.push({ warn: true, text: `Ingen skuff har ${sizeText(w, h)} nå. Legg i papir, så velger printeren skuff.` });
  } else {
    const r = (info.ready || []).find((x) => x.source === source);
    if (r && !sameSize(r.w, r.h, w, h)) {
      notes.push({ warn: true, text: `${SOURCE_LABEL[source] || source} har ${sizeText(r.w, r.h)}, arket er ${sizeText(w, h)}.` });
    }
  }
  if (type === 'auto') {
    const r = (info.ready || []).find((x) => x.source === source && sameSize(x.w, x.h, w, h));
    type = r?.type || (Math.max(w, h) <= 182 ? 'photographic-glossy' : 'stationery');
  }

  let borderless = !!set.borderless;
  if (borderless) {
    const combos = (info.combos || []).filter((c) => sameSize(c[0], c[1], w, h) && c[2] === type && (source === 'auto' || c[3] === source));
    if (combos.length && !combos.some((c) => c[4])) {
      borderless = false;
      notes.push({ warn: true, text: `Kantløst går ikke med ${TYPE_LABEL[type] || type} i ${sizeText(w, h)}. Skrives med kant.` });
    } else {
      if (set.bleed > 0) notes.push({ warn: false, text: `Krympes ${fmt(set.bleed)} mm per side, så printeren ikke kutter innholdet i kanten.` });
      if (margin > 0) notes.push({ warn: false, text: `Margen er ${fmt(margin)} mm. Sett den til 0 under Ark for å fylle helt ut.` });
    }
  }
  const c = info.custom;
  if (c?.minW && !(info.sizes || []).some((s) => sameSize(s.w, s.h, w, h))) {
    const sw = Math.min(w, h), sh = Math.max(w, h);
    if (sw < c.minW || sw > c.maxW || sh < c.minH || sh > c.maxH) {
      notes.push({ warn: true, error: true, text: `${sizeText(w, h)} er utenfor det printeren kan (${c.minW}×${c.minH} til ${c.maxW}×${c.maxH} mm).` });
    }
  }
  return { page, w, h, source, type, borderless, bleed: borderless ? Math.max(0, +set.bleed || 0) : 0, quality: set.quality, color: set.color, notes };
}

/* ---------------- Rendering ---------------- */

const opt = (value, label, selected) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;

function inkLabel(name) {
  const key = String(name).toLowerCase().replace(/\s*ink\s*$/, '').trim();
  return INK_LABEL[key] || key.slice(0, 2).toUpperCase();
}

function renderPrinter() {
  const card = $('printerCard');
  const info = printer.info;
  card.hidden = !printer.present;
  $('systemPrintBtn').hidden = !printer.present;
  $('printTip').hidden = !!window.printerReady();
  $('dpiHint').hidden = !window.printerReady();
  $('printBtn').title = window.printerReady() ? `Send rett til ${info.model}` : 'Åpner nettleserens utskriftsdialog';
  if (!printer.present) return;

  $('printerName').textContent = (info?.model || 'Printer').replace(/^EPSON /, 'Epson ').replace(/ Series$/, '');
  const pill = $('printerState');
  const st = !info?.online ? ['Frakoblet', 'rose']
    : printer.busy || info.state === 'processing' ? ['Skriver', 'sky']
      : info.state === 'stopped' ? ['Stoppet', 'lemon'] : ['Klar', 'mint'];
  pill.textContent = st[0];
  pill.className = `pill ${st[1]}`;
  const err = $('printerError');
  err.hidden = !!info?.online && !(info.reasons || []).length;
  err.textContent = !info?.online
    ? `Får ikke kontakt med printeren${info?.error ? ` (${info.error})` : ''}. Den kan sove: trykk på en knapp på printeren, og oppdater.`
    : (info.message || (info.reasons || []).join(', '));
  $('printerBody').hidden = !info?.online && !info?.types;
  if (!info?.types) return;

  $('printerInks').innerHTML = (info.inks || []).map((k) => {
    const low = Number.isFinite(k.low) && k.level <= k.low + 5;
    return `<div class="ink${low ? ' low' : ''}" title="${esc(k.name)}: ${k.level} %">
      <div class="ink-bar"><i style="height:${clamp(k.level, 0, 100)}%;background:${esc(k.color || '#888')}"></i></div>
      <span>${esc(inkLabel(k.name))}</span><small>${k.level}</small></div>`;
  }).join('');

  $('printerTrays').innerHTML = (info.ready || []).filter((r) => r.source !== 'disc').map((r) =>
    `<div class="tray">${paperIcon(r.w, r.h, 22)}<span><b>${esc(SOURCE_LABEL[r.source] || r.source)}</b><small>${esc(sizeText(r.w, r.h))} · ${esc(TYPE_LABEL[r.type] || r.type)}</small></span></div>`,
  ).join('') || '<p class="hint">Printeren melder ikke hva som ligger i skuffene.</p>';

  const s = printer.settings;
  const presetIdx = printer.presets.findIndex(presetMatches);
  $('pPreset').innerHTML = printer.presets.map((p, i) => opt(i, p.name, i === presetIdx)).join('')
    + (presetIdx < 0 ? opt(-1, 'Egendefinert', true) : '');
  $('pPresetDelete').disabled = presetIdx < 0 || printer.presets.length < 2;

  $('pType').innerHTML = ['auto', ...info.types].map((t) => opt(t, TYPE_LABEL[t] || t, t === s.type)).join('');
  $('pSource').innerHTML = ['auto', ...info.sources.filter((x) => x !== 'auto')].map((t) => opt(t, SOURCE_LABEL[t] || t, t === s.source)).join('');
  $('pQuality').innerHTML = (info.qualities.length ? info.qualities : [4, 5]).map((q) =>
    `<button type="button" data-q="${q}" class="${+s.quality === q ? 'active' : ''}">${QUALITY_LABEL[q] || q}</button>`).join('');
  $('pColor').innerHTML = ['color', 'monochrome'].filter((c) => info.colorModes.includes(c)).map((c) =>
    `<button type="button" data-c="${c}" class="${s.color === c ? 'active' : ''}">${COLOR_LABEL[c]}</button>`).join('');
  $('pBorderless').checked = !!s.borderless;
  $('pBleedRow').hidden = !s.borderless;
  if (document.activeElement !== $('pBleed')) $('pBleed').value = s.bleed ?? 3;
  if (document.activeElement !== $('pCopies')) $('pCopies').value = s.copies || 1;
  renderPlan();
}

function renderPlan() {
  if (!printer.info?.types) return;
  const pages = pagesWithItems();
  $('pPlan').innerHTML = !pages.length ? '<p class="hint">Legg bilder på et ark for å se hvordan det skrives ut.</p>'
    : pages.map((p) => {
      const pl = planFor(p);
      return `<div class="plan-row">
        <b>Ark ${p + 1}</b>
        <span>${esc(sizeText(pl.w, pl.h))} · ${esc(SOURCE_LABEL[pl.source] || pl.source)} · ${esc(TYPE_LABEL[pl.type] || pl.type)}${pl.borderless ? ' · uten kant' : ''}</span>
        ${pl.notes.map((n) => `<small class="${n.warn ? 'warn' : ''}">${icon(n.warn ? 'alert' : 'info')}${esc(n.text)}</small>`).join('')}
      </div>`;
    }).join('');
}

/* ---------------- Printing ---------------- */

// Writes the resolution into the JPEG's JFIF header (browsers leave it as "no unit, 1:1").
async function withDpi(blob, dpi) {
  const b = new Uint8Array(await blob.arrayBuffer());
  const jfif = b[2] === 0xff && b[3] === 0xe0 && String.fromCharCode(...b.subarray(6, 10)) === 'JFIF';
  if (!jfif) return blob;
  const d = Math.round(dpi);
  b[13] = 1; // dots per inch
  b[14] = d >> 8; b[15] = d & 255;
  b[16] = d >> 8; b[17] = d & 255;
  return new Blob([b], { type: 'image/jpeg' });
}

// Shrinks the sheet by `bleed` mm per side (uniformly, centred) on top of the full-size sheet, so the
// strip the printer stretches past the paper edge holds the sheet's own edge instead of its content.
function shrinkForBleed(c, w, h, bleed) {
  const k = 1 - (2 * bleed) / Math.min(w, h);
  if (!(bleed > 0) || k <= 0.5) return c;
  const r = document.createElement('canvas');
  r.width = c.width;
  r.height = c.height;
  const ctx = r.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(c, 0, 0);
  const dw = c.width * k, dh = c.height * k;
  ctx.drawImage(c, (c.width - dw) / 2, (c.height - dh) / 2, dw, dh);
  c.width = c.height = 0;
  return r;
}

// Renders a sheet as a portrait JPEG (the printer feeds paper portrait) that fits the printer's limits.
async function sheetJpeg(page, bleed = 0) {
  const { w, h } = sheetOf(page);
  const dpi = Math.min(PRINTER_DPI, (MAX_PX / Math.max(w, h)) * 25.4);
  let c = shrinkForBleed(renderPageCanvas(page, dpi), w, h, bleed);
  if (w > h) {
    const r = document.createElement('canvas');
    r.width = c.height;
    r.height = c.width;
    const ctx = r.getContext('2d');
    ctx.translate(r.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(c, 0, 0);
    c.width = c.height = 0;
    c = r;
  }
  for (const q of [0.95, 0.9, 0.82, 0.72]) {
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
    if (blob.size <= MAX_JPEG) { c.width = c.height = 0; return withDpi(blob, dpi); }
  }
  c.width = c.height = 0;
  throw new Error('Arket ble for stort for printeren. Velg lavere DPI.');
}

async function waitForJob(id, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < 15 * 60 * 1000) {
    await new Promise((r) => setTimeout(r, 2500));
    let j;
    try { j = await api(`jobs/${id}`, {}, 8000); } catch { continue; }
    if (j.state === 'completed') return true;
    if (j.state === 'canceled' || j.state === 'aborted') throw new Error(`${label} ble ${j.state === 'canceled' ? 'avbrutt' : 'stoppet'} på printeren`);
    toast(j.state === 'stopped' || j.reasons?.some((r) => /media|jam|empty|door|cover/.test(r))
      ? `${label}: sjekk printeren (${(j.reasons || []).join(', ') || 'stoppet'})`
      : `${label}: skriver …`, 0);
  }
  return false;
}

async function directPrint(pages = pagesWithItems()) {
  pages = pages.filter(pageHasItems);
  if (!pages.length) return toast('Legg bilder på arkene først');
  if (printer.busy) return toast('Printeren er opptatt med forrige jobb');
  const plans = pages.map(planFor);
  const bad = plans.find((p) => p.notes.some((n) => n.error));
  if (bad) return toast(bad.notes.find((n) => n.error).text, 6000);

  printer.busy = true;
  renderPrinter();
  try {
    for (const [i, pl] of plans.entries()) {
      const label = `Ark ${pl.page + 1}`;
      toast(`${label} (${i + 1} av ${plans.length}): klargjør …`, 0);
      await nextFrame();
      const jpeg = await sheetJpeg(pl.page, pl.bleed);
      toast(`${label} (${i + 1} av ${plans.length}): sender til printeren …`, 0);
      const q = new URLSearchParams({
        w: pl.w, h: pl.h, type: pl.type, source: pl.source, quality: pl.quality, color: pl.color,
        borderless: pl.borderless ? '1' : '0', copies: printer.settings.copies || 1, name: `Print Manager – ${label}`,
      });
      const job = await api(`print?${q}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg }, 180000);
      await waitForJob(job.jobId, label);
    }
    toast(plans.length > 1 ? `Ferdig: ${plans.length} ark skrevet ut` : 'Ferdig skrevet ut', 4000);
  } catch (e) {
    toast(e.name === 'AbortError' ? 'Printeren svarte ikke i tide' : (e.message || 'Utskriften feilet'), 7000);
  } finally {
    printer.busy = false;
    refreshPrinter();
  }
}

/* ---------------- Wiring ---------------- */

function changeSetting(patch) {
  Object.assign(printer.settings, patch);
  savePrinterSettings();
  renderPrinter();
}

function bindPrinter() {
  $('printerRefresh').onclick = async () => { $('printerState').textContent = '…'; await refreshPrinter(); };
  $('systemPrintBtn').onclick = () => systemPrint();
  $('pType').onchange = (e) => changeSetting({ type: e.target.value });
  $('pSource').onchange = (e) => changeSetting({ source: e.target.value });
  $('pQuality').onclick = (e) => { const b = e.target.closest('[data-q]'); if (b) changeSetting({ quality: +b.dataset.q }); };
  $('pColor').onclick = (e) => { const b = e.target.closest('[data-c]'); if (b) changeSetting({ color: b.dataset.c }); };
  $('pBorderless').onchange = (e) => changeSetting({ borderless: e.target.checked });
  $('pBleed').onchange = (e) => changeSetting({ bleed: clamp(Math.round((+e.target.value || 0) * 2) / 2, 0, 10) });
  $('pCopies').onchange = (e) => changeSetting({ copies: clamp(Math.round(+e.target.value || 1), 1, printer.info?.maxCopies || 99) });
  $('pPreset').onchange = (e) => {
    const p = printer.presets[+e.target.value];
    if (p) changeSetting(Object.fromEntries(SETTING_KEYS.map((k) => [k, p[k]])));
  };
  $('pPresetSave').onclick = async () => {
    const name = prompt('Navn på forhåndsinnstillingen:', '')?.trim();
    if (!name) return;
    const entry = { name, ...Object.fromEntries(SETTING_KEYS.map((k) => [k, printer.settings[k]])) };
    const i = printer.presets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
    if (i >= 0) printer.presets[i] = entry; else printer.presets.push(entry);
    renderPrinter();
    await storePresets();
    toast(`Lagret «${name}»`);
  };
  $('pPresetDelete').onclick = async () => {
    const i = printer.presets.findIndex(presetMatches);
    if (i < 0 || !confirm(`Slette «${printer.presets[i].name}»?`)) return;
    printer.presets.splice(i, 1);
    renderPrinter();
    await storePresets();
  };

  window.onPrintTab = () => { if (printer.present) { renderPlan(); refreshPrinter().then(schedulePoll); } };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && printer.present) refreshPrinter().then(schedulePoll); });
  // Sheets change all the time; keep the per-sheet plan current while the tab is open.
  window.afterRender = () => { if (state.tab === 'print' && printer.present) renderPlan(); };
}

loadPrinterSettings();
bindPrinter();
if (location.protocol !== 'file:') refreshPrinter().then(schedulePoll);
