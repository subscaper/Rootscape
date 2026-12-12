import * as THREE from 'three';
import './style.css';
import { parseGedcom, decodeGedcom, lifespanText, NOW_YEAR } from './gedcom.js';
import { buildLayout, modeCoords, yearCursor, CFG } from './layout.js';
import { makeWrap } from './wrap.js';
import { Viewer } from './viewer.js';
import { icon, hydrateIcons } from './icons.js';
import * as E from './edit.js';
import * as api from './api.js';
import { openWizard } from './wizard.js';
import { attachDatePicker, closeDatePicker } from './datepicker.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const SEX_RGB = { M: lin('#4da3ff'), F: lin('#ff6fb7'), U: lin('#9aa4b2') };
const SPOUSE_RGB = lin('#ffcf70');
const UNION_RGB = lin('#b6a8ff');
const SEX_LABEL = { M: 'Male', F: 'Female', U: 'Unknown' };
const MODES = ['generations', 'years', 'timeline'];

// ---------------- state ----------------
const prefs = loadPrefs();
const S = {
  model: null,
  L: null,
  mode: prefs.mode || 'generations',
  shape: prefs.shape || 'flat',
  laneSort: prefs.laneSort || 'family',
  file: null, // { name, source: 'server'|'local'|'sample'|'new', etag }
  dirty: false,
  selected: -1,
  highlight: null,
  highlightKind: null,
  alive: { on: false, year: 1900, playing: false },
  offsets: emptyOffsets(),
  editMode: false,
  wrap: null,
  coords: null,
  server: false,
  showGrid: prefs.grid ?? true,
  detangle: false,
  shift: false,
  idIndex: new Map(),
};
const history = new E.History();

function emptyOffsets() { return { generations: new Map(), years: new Map(), timeline: new Map() }; }
function cloneOffsets(o = S.offsets) {
  return { ...Object.fromEntries(MODES.map((m) => [m, new Map([...o[m]].map(([k, v]) => [k, [...v]]))])), detangle: S.detangle };
}
function loadPrefs() { try { return JSON.parse(localStorage.getItem('rootscape:prefs') || '{}'); } catch { return {}; } }
function savePrefs() {
  try {
    localStorage.setItem('rootscape:prefs', JSON.stringify({
      mode: S.mode, shape: S.shape, laneSort: S.laneSort, grid: S.showGrid,
      labels: viewer.showLabels, links: viewer.showLinks, bars: viewer.showBars, bloom: viewer.bloomOn,
      leftCollapsed: $('#leftPanel').classList.contains('collapsed'),
    }));
  } catch { /* storage unavailable */ }
}

// ---------------- viewer ----------------
hydrateIcons();
const viewer = new Viewer($('#stage'), $('#labels'), {
  onSelect: (i) => select(i),
  onFocus: (i) => { select(i); viewer.flyToPerson(i, 120); },
  onHover: (i, px) => showTooltip(i, px),
  surfaceHit: (ray) => (S.wrap ? S.wrap.intersect(ray) : null),
  onDragStart: (i) => dragStart(i),
  onDragMove: (i, p) => dragMove(i, p),
  onDragEnd: (i, t, scr) => dragEnd(i, t, scr),
});
viewer.showLabels = prefs.labels ?? true;
viewer.showLinks = prefs.links ?? true;
viewer.showBars = prefs.bars ?? true;
viewer.bloomOn = prefs.bloom ?? true;

// ---------------- loading ----------------
function setLoading(on, text = 'Loading…') {
  $('#loading').classList.toggle('done', !on);
  $('#loadingText').textContent = text;
}

function loadModel(model, file, { mode, shape } = {}) {
  S.model = model;
  S.file = file;
  S.selected = -1;
  S.highlight = null; S.highlightKind = null;
  S.dirty = file.source === 'new';
  if (mode) S.mode = mode;
  if (shape) S.shape = shape;
  history.clear();
  S.offsets = emptyOffsets();
  S.detangle = false;
  $('#emptyState')?.remove();
  loadLayoutOffsets().then(() => relayout({ fit: true, animate: false }));
  relayout({ fit: true, animate: false });
  closeDetails();
  updateFileUi();
  syncSegs();
  const n = model.people.length;
  if (file.source !== 'new') toast(`Loaded ${n.toLocaleString()} ${n === 1 ? 'person' : 'people'} from ${file.name}`, 'ok');
}

function loadText(text, file, opts) {
  let model;
  try {
    model = parseGedcom(text);
  } catch (e) {
    toast(`Could not read GEDCOM: ${e.message}`, 'err');
    return;
  }
  if (!model.people.length) toast('No individuals found in that file', 'err');
  loadModel(model, file, opts);
}

async function loadServerFile(name) {
  setLoading(true, `Loading ${name}…`);
  try {
    const { text, etag } = await api.getFile(name);
    loadText(text, { name, source: 'server', etag });
  } catch (e) {
    toast(`Could not load ${name}: ${e.message}`, 'err');
  } finally {
    setLoading(false);
  }
}

async function loadSample(path) {
  setLoading(true, 'Loading sample…');
  try {
    const res = await fetch(path);
    const text = decodeGedcom(await res.arrayBuffer());
    loadText(text, { name: path.split('/').pop(), source: 'sample' });
  } catch (e) {
    toast(`Could not load sample: ${e.message}`, 'err');
  } finally {
    setLoading(false);
  }
}

function newTree() {
  const model = { people: [], families: [], extra: [], headerInfo: {}, brokenRefs: 0 };
  E.addPerson(model, { given: 'First', surname: 'Person', sex: 'U' });
  loadModel(model, { name: 'new-tree.ged', source: 'new' });
  setEditMode(true);
  select(0);
  openEditor(0, { isNew: true });
}

// ---------------- layout pipeline ----------------
function buildIdIndex() {
  S.idIndex = new Map(S.model.people.map((p) => [p.id, p.idx]));
}

function offsetsForMode() {
  const m = new Map();
  for (const [id, off] of S.offsets[S.mode]) {
    const i = S.idIndex.get(id);
    if (i !== undefined) m.set(i, off);
  }
  return m;
}

function computeTargets({ keepWrap = false } = {}) {
  const { model, L } = S;
  const c = modeCoords(model, L, S.mode, S.laneSort, offsetsForMode());
  const wrap = keepWrap && S.wrap ? S.wrap : makeWrap(S.shape, S.mode, c.baseBounds);
  const n = model.people.length;
  const node = new Float32Array(n * 3), be = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    wrap.fwd(c.start[2 * i], c.start[2 * i + 1], node, 3 * i);
    wrap.fwd(c.end[2 * i], c.end[2 * i + 1], be, 3 * i);
  }
  const pts = c.linkPts.length / 2;
  const link = new Float32Array(pts * 3);
  for (let k = 0; k < pts; k++) wrap.fwd(c.linkPts[2 * k], c.linkPts[2 * k + 1], link, 3 * k);
  return { t: { node, bs: node.slice(), be, link, scale: c.nodeScale, barW: 1.05 }, c, wrap };
}

function polyline(a, b, wrap, out, steps = 48) {
  const p = [0, 0, 0], q = [0, 0, 0];
  for (let s = 0; s < steps; s++) {
    const t0 = s / steps, t1 = (s + 1) / steps;
    wrap.fwd(a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0, p, 0);
    wrap.fwd(a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1, q, 0);
    out.push(...p, ...q);
  }
}

function updateGrid() {
  if (!S.coords) return;
  const minor = [], major = [], labels = [];
  if (S.showGrid && S.model.people.length) {
    for (const l of S.coords.grid.lines) polyline(l.a, l.b, S.wrap, l.major ? major : minor);
    for (const l of S.coords.grid.labels) {
      const p = [0, 0, 0];
      S.wrap.fwd(l.u, l.v, p, 0);
      labels.push({ ...l, p });
    }
  }
  viewer.setGrid(new Float32Array(minor), new Float32Array(major), labels);
  updateCursor();
}

function updateCursor() {
  if (!S.coords || !S.alive.on) { viewer.setCursor(null); return; }
  const line = yearCursor(S.L, S.mode, S.alive.year, S.coords.bounds);
  if (!line) { viewer.setCursor(null); return; }
  const out = [];
  polyline(line.a, line.b, S.wrap, out, 64);
  viewer.setCursor(new Float32Array(out));
}

/** Recompute everything from the model (after load or an edit). */
function relayout({ animate = true, fit = false } = {}) {
  const { model } = S;
  if (!model) return;
  buildIdIndex();
  const prevIds = viewer.cur ? viewer._ids : null;
  const prevNode = viewer.cur ? viewer.cur.node : null;
  S.L = buildLayout(model, { detangle: S.detangle });
  const { t, c, wrap } = computeTargets();
  S.coords = c; S.wrap = wrap;
  const n = model.people.length;
  const segCount = c.linkPts.length / 4;
  if (!viewer.cur || viewer.n !== n || viewer.segCount !== segCount) {
    viewer.setData(n, segCount);
    if (animate && prevIds && prevNode) {
      // glide nodes from their old positions (matched by id)
      const prevPos = new Map(prevIds.map((id, k) => [id, k]));
      const from = { ...t, node: t.node.slice(), bs: t.bs.slice(), be: t.be.slice() };
      model.people.forEach((p, i) => {
        const k = prevPos.get(p.id);
        if (k === undefined) return;
        for (let d = 0; d < 3; d++) from.node[3 * i + d] = from.bs[3 * i + d] = from.be[3 * i + d] = prevNode[3 * k + d];
      });
      viewer.setTargets(from, false);
      viewer.setTargets(t, true, 700);
    } else viewer.setTargets(t, false);
  } else {
    viewer.setTargets(t, animate);
  }
  viewer._ids = model.people.map((p) => p.id);
  viewer.links.visible = viewer.showLinks;
  updateLabels();
  updateColors();
  updateGrid();
  updateStats();
  updateAliveRange();
  updateDetangleUi();
  if (fit) fitAll(!animate ? false : true, t);
  if (S.selected >= n) S.selected = -1;
  viewer.setSelected(S.selected);
  renderDetails();
}

/** Mode/shape change: same data, new coordinates with animated transition. */
function reproject({ fit = true } = {}) {
  if (!S.model) return;
  const { t, c, wrap } = computeTargets();
  S.coords = c; S.wrap = wrap;
  viewer.setTargets(t, true, 1300);
  updateGrid();
  if (fit) fitAll(true, t);
  $('#laneRow').style.display = S.mode === 'timeline' ? '' : 'none';
}

function fitAll(animate = true, t = viewer.cur) {
  if (!t || !S.model?.people.length) return;
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (let i = 0; i < S.model.people.length; i++) {
    box.expandByPoint(v.fromArray(t.node, 3 * i));
    box.expandByPoint(v.fromArray(t.be, 3 * i));
  }
  box.expandByScalar(CFG.SP);
  const dir = S.shape === 'flat' ? new THREE.Vector3(0, 0.1, 1) : S.shape === 'arc' ? new THREE.Vector3(0, 0.3, 1) : new THREE.Vector3(0.15, 0.45, 1);
  viewer.fitTo(box, { animate, dir });
}

// ---------------- colours & labels ----------------
function isAlive(p, y) { return p.by <= y && y <= p.dy; }

function updateColors() {
  const { model } = S;
  const n = model.people.length;
  const rgb = new Float32Array(n * 3);
  const dim = new Uint8Array(n);
  const est = new Uint8Array(n);
  let alive = 0;
  for (let i = 0; i < n; i++) {
    const p = model.people[i];
    const a = S.alive.on ? isAlive(p, S.alive.year) : true;
    if (S.alive.on && a) alive++;
    const d = (S.highlight && !S.highlight.has(i)) || !a;
    dim[i] = d ? 1 : 0;
    const base = SEX_RGB[p.sex];
    const k = d ? 0.1 : 1;
    rgb[3 * i] = base[0] * k; rgb[3 * i + 1] = base[1] * k; rgb[3 * i + 2] = base[2] * k;
    est[i] = p.byEst || p.dyEst ? 1 : 0;
  }
  viewer.dimmed = dim;
  viewer.setPersonColors(rgb, est);
  viewer.labelDirty = true;

  // links: same order as layout.modeCoords
  const N = CFG.N_SEG;
  const cols = new Float32Array(viewer.segCount * 6);
  let o = 0;
  const put = (c, k) => { cols[o++] = c[0] * k; cols[o++] = c[1] * k; cols[o++] = c[2] * k; };
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  for (const f of model.families) {
    const pars = [f.husb, f.wife].filter((x) => x >= 0);
    const parsDim = pars.length ? pars.every((x) => dim[x]) : true;
    const spouseDim = pars.some((x) => dim[x]) || pars.length < 2;
    const ks = spouseDim ? 0.06 : 0.75;
    for (let s = 0; s < N; s++) { put(SPOUSE_RGB, ks); put(SPOUSE_RGB, ks); }
    for (const c of f.children) {
      const kc = parsDim || dim[c] ? 0.05 : 0.7;
      const cc = SEX_RGB[model.people[c].sex];
      for (let s = 0; s < N; s++) { put(mix(UNION_RGB, cc, s / N), kc); put(mix(UNION_RGB, cc, (s + 1) / N), kc); }
    }
  }
  viewer.setLinkColors(cols);
  $('#aliveCount').textContent = S.alive.on ? `${alive.toLocaleString()} ${alive === 1 ? 'person' : 'people'} alive in ${S.alive.year}` : '';
}

function updateLabels() {
  const ps = S.model.people;
  viewer.setLabels(
    ps.map((p) => `<b>${esc(p.name)}</b><span>${esc(lifespanText(p) || ' ')}</span>`),
    ps.map((p) => p.sex),
    ps.map((p) => Math.max(p.name.length, 11)),
  );
}

// ---------------- side panels ----------------
function updateStats() {
  const { model, L } = S;
  const ps = model.people;
  const known = ps.filter((p) => p.birth?.date).map((p) => p.birth.date.year);
  const span = known.length ? `${Math.floor(Math.min(...known))} – ${Math.floor(Math.max(...known))}` : '—';
  const surnames = new Set(ps.map((p) => p.surname).filter(Boolean)).size;
  const living = ps.filter((p) => p.living).length;
  $('#stats').innerHTML = `
    <div class="stat"><b>${ps.length.toLocaleString()}</b><span>People</span></div>
    <div class="stat"><b>${model.families.length.toLocaleString()}</b><span>Families</span></div>
    <div class="stat"><b>${ps.length ? L.maxG + 1 : 0}</b><span>Generations</span></div>
    <div class="stat"><b>${surnames.toLocaleString()}</b><span>Surnames</span></div>
    <div class="stat wide"><b>${span}</b><span>Recorded births · ${living} living</span></div>`;
  const cnt = { M: 0, F: 0, U: 0 };
  for (const p of ps) cnt[p.sex]++;
  const max = Math.max(1, ps.length);
  $('#legend').innerHTML = ['M', 'F', 'U'].map((s) => `
    <div class="legend-row"><span class="dot ${s}"></span><span class="lbl">${SEX_LABEL[s]}</span>
      <span class="bar"><i style="width:${(cnt[s] / max) * 100}%;background:var(--${s === 'M' ? 'male' : s === 'F' ? 'female' : 'unknown'})"></i></span>
      <span class="n">${cnt[s].toLocaleString()}</span></div>`).join('') + `
    <div class="legend-note"><span class="swatch" style="background:linear-gradient(90deg,#ffcf70,#ffcf70)"></span>Partners</div>
    <div class="legend-note"><span class="swatch" style="background:linear-gradient(90deg,#b6a8ff,#4da3ff)"></span>Parent → child</div>
    <div class="legend-note"><span class="swatch" style="background:rgba(160,170,200,.3)"></span>Faint bar = estimated dates</div>`;
}

function updateAliveRange() {
  const s = $('#yearSlider');
  s.min = S.L.y0; s.max = Math.max(S.L.y0 + 1, Math.floor(Math.min(S.L.y1, NOW_YEAR)));
  if (S.alive.year < +s.min || S.alive.year > +s.max) S.alive.year = Math.round((+s.min + +s.max) / 2);
  s.value = S.alive.year;
  $('#yearOut').textContent = S.alive.year;
}

function updateFileUi() {
  $('#fileName').textContent = S.file ? S.file.name : 'No tree loaded';
  $('#dirtyDot').hidden = !S.dirty;
  $('#saveBtn').disabled = !S.dirty;
  $('#saveBtn').title = S.server ? 'Save to server (Ctrl+S)' : 'Download .ged (Ctrl+S)';
  $('#undoBtn').disabled = !history.undoStack.length;
  $('#redoBtn').disabled = !history.redoStack.length;
  document.title = S.file ? `${S.dirty ? '• ' : ''}${S.file.name} · Rootscape` : 'Rootscape · 3D Family Tree';
}

// ---------------- selection & details ----------------
function select(i, { fly = false } = {}) {
  if (!S.model) return;
  S.selected = i;
  viewer.setSelected(i);
  if (i < 0) { closeDetails(); return; }
  renderDetails();
  if (fly) viewer.flyToPerson(i);
}

function closeDetails() {
  $('#detailPanel').hidden = true;
  S.selected = -1;
  viewer.setSelected(-1);
}

function setHighlight(kind) {
  const i = S.selected;
  if (!kind || i < 0) { S.highlight = null; S.highlightKind = null; }
  else {
    const set = new Set([i]);
    if (kind === 'ancestors' || kind === 'lineage') for (const a of E.ancestorsOf(S.model, i)) set.add(a);
    if (kind === 'descendants' || kind === 'lineage') {
      for (const d of E.descendantsOf(S.model, i)) set.add(d);
      for (const s of E.spousesOf(S.model, i)) set.add(s);
    }
    S.highlight = set; S.highlightKind = kind;
  }
  updateColors();
  renderDetails();
}

function relRow(j, extra = '') {
  const p = S.model.people[j];
  return `<div class="rel" data-goto="${j}"><span class="dot ${p.sex}"></span>
    <span class="r-text"><b>${esc(p.name)}</b><small>${esc(lifespanText(p) || 'dates unknown')}${extra}</small></span>
    ${S.editMode ? `<button class="unlink" data-unlink="${j}" title="Remove relationship">${icon('x')}</button>` : ''}</div>`;
}

function renderDetails() {
  const i = S.selected;
  const panel = $('#detailPanel');
  if (!S.model || i < 0 || i >= S.model.people.length) { panel.hidden = true; return; }
  const m = S.model, p = m.people[i];
  const initials = (p.given[0] || p.name[0] || '?') + (p.surname[0] || '');
  const age = p.birth?.date && (p.death?.date || p.living) ? Math.floor((p.living ? NOW_YEAR : p.death.date.year) - p.birth.date.year) : null;
  const ev = (e) => e ? `${esc(e.date?.text || (e.rawDate || 'date unknown'))}${e.place ? `<small>${esc(e.place)}</small>` : ''}` : '<span class="muted">—</span>';
  const parents = E.parentsOf(m, i), spouses = E.spousesOf(m, i), kids = E.childrenOf(m, i), sibs = E.siblingsOf(m, i);
  const section = (title, list, extraFn) => `<div class="d-section"><h4>${title}<span class="count">${list.length}</span></h4>
    <div class="rel-list">${list.length ? list.map((j) => relRow(j, extraFn ? extraFn(j) : '')).join('') : '<div class="rel-empty">None recorded</div>'}</div></div>`;
  const hk = S.highlightKind;
  $('#detailBody').innerHTML = `
    <div class="d-head"><div class="avatar ${p.sex}">${esc(initials.toUpperCase())}</div>
      <div><div class="d-name">${esc(p.name)}</div><div class="d-sub">${esc(lifespanText(p) || 'Dates unknown')}${age != null ? ` · ${p.living ? 'age' : 'aged'} ${age}` : ''}</div></div></div>
    <div class="chips">
      <span class="chip"><span class="dot ${p.sex}"></span>${SEX_LABEL[p.sex]}</span>
      <span class="chip">Generation ${S.L.gen[i] + 1}</span>
      ${p.living ? '<span class="chip living">Living</span>' : ''}
      ${p.byEst || p.dyEst ? '<span class="chip est">Some dates estimated</span>' : ''}
      <span class="chip">${esc(p.id.replace(/@/g, ''))}</span>
    </div>
    <dl class="facts">
      <div class="fact"><dt>Born</dt><dd>${ev(p.birth)}</dd></div>
      <div class="fact"><dt>Died</dt><dd>${p.living ? '<span class="muted">Living</span>' : ev(p.death)}</dd></div>
      ${p.occupation ? `<div class="fact"><dt>Occupation</dt><dd>${esc(p.occupation)}</dd></div>` : ''}
    </dl>
    <div class="d-actions">
      <button class="btn sm" data-act="focus">${icon('focus')}Focus</button>
      <button class="btn sm ${hk === 'ancestors' ? 'active' : ''}" data-act="ancestors">${icon('up')}Ancestors</button>
      <button class="btn sm ${hk === 'descendants' ? 'active' : ''}" data-act="descendants">${icon('down')}Descendants</button>
      <button class="btn sm ${hk === 'lineage' ? 'active' : ''}" data-act="lineage">${icon('branch')}Lineage</button>
    </div>
    ${S.editMode ? `<div class="edit-box"><h4>Edit</h4><div class="edit-grid">
      <button class="btn sm" data-act="edit">${icon('edit')}Details</button>
      <button class="btn sm" data-act="add-parent">${icon('plus')}Parent</button>
      <button class="btn sm" data-act="add-partner">${icon('plus')}Partner</button>
      <button class="btn sm" data-act="add-child">${icon('plus')}Child</button>
      <button class="btn sm" data-act="add-sibling">${icon('plus')}Sibling</button>
      <button class="btn sm danger" data-act="delete">${icon('trash')}Delete</button>
    </div></div>` : ''}
    ${section('Parents', parents)}
    ${section('Partners', spouses)}
    ${section('Children', kids)}
    ${section('Siblings', sibs)}`;
  panel.hidden = false;
}

$('#detailBody').addEventListener('click', (e) => {
  const un = e.target.closest('[data-unlink]');
  if (un) { e.stopPropagation(); doUnlink(S.selected, +un.dataset.unlink); return; }
  const go = e.target.closest('[data-goto]');
  if (go) { select(+go.dataset.goto, { fly: true }); return; }
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act) return;
  const i = S.selected;
  if (act === 'focus') viewer.flyToPerson(i, 120);
  else if (['ancestors', 'descendants', 'lineage'].includes(act)) setHighlight(S.highlightKind === act ? null : act);
  else if (act === 'edit') openEditor(i);
  else if (act.startsWith('add-')) addRelative(i, act.slice(4));
  else if (act === 'delete') doDelete(i);
});
$('#detailClose').addEventListener('click', () => { setHighlight(null); closeDetails(); });

// ---------------- tooltip ----------------
function showTooltip(i, px) {
  const tip = $('#tooltip');
  if (i < 0 || !S.model || viewer.drag) { tip.hidden = true; return; }
  const p = S.model.people[i];
  const place = p.birth?.place ? ` · ${p.birth.place}` : '';
  const dropHint = S.editMode ? '<div class="t-hint">Drag to move · drop on someone to connect</div>' : '';
  tip.innerHTML = `<b><span class="dot ${p.sex}"></span>${esc(p.name)}</b><div class="t-sub">${esc(lifespanText(p) || 'Dates unknown')}${esc(place)}</div>${dropHint}`;
  tip.hidden = false;
  const r = $('#stage').getBoundingClientRect();
  const x = Math.min(r.left + px.x + 16, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.min(r.top + px.y + 16, window.innerHeight - tip.offsetHeight - 8);
  tip.style.left = `${x}px`; tip.style.top = `${y}px`;
}

// ---------------- editing ----------------
function markDirty() { S.dirty = true; updateFileUi(); }

function checkpoint(label) {
  history.push(S.model, label, cloneOffsets());
  updateFileUi();
}

function restore(entry) {
  const snap = entry.snap;
  S.model.people = snap.people;
  S.model.families = snap.families;
  if (entry.extra) {
    const { detangle, ...offs } = entry.extra;
    S.offsets = offs;
    if (detangle !== undefined) S.detangle = detangle;
  }
  markDirty();
  if (S.selected >= S.model.people.length) S.selected = -1;
  relayout();
  saveLayoutOffsets();
}

function undo() {
  if (!S.model) return;
  const e = history.undo(S.model, cloneOffsets());
  if (e) { restore(e); toast(`Undid: ${e.label}`); }
}
function redo() {
  if (!S.model) return;
  const e = history.redo(S.model, cloneOffsets());
  if (e) { restore(e); toast(`Redid: ${e.label}`); }
}

function setEditMode(on) {
  S.editMode = on;
  viewer.editMode = on;
  $('#editToggle').classList.toggle('on', on);
  $('#editTools').hidden = !on;
  $('#editBanner').hidden = !on;
  document.body.classList.toggle('editing', on);
  renderDetails();
  updateFileUi();
}

function openEditor(i, { isNew = false } = {}) {
  const p = S.model.people[i];
  const f = $('#editForm');
  $('#editTitle').textContent = isNew ? 'New person' : `Edit ${p.name}`;
  f.given.value = p.given;
  f.surname.value = p.surname;
  f.sex.value = p.sex;
  f.birthDate.value = p.birth?.rawDate || '';
  f.birthPlace.value = p.birth?.place || '';
  f.deathDate.value = p.death?.rawDate || '';
  f.deathPlace.value = p.death?.place || '';
  f.occupation.value = p.occupation || '';
  f.deceased.checked = !!p.death;
  for (const el of [f.birthDate, f.deathDate]) el.dispatchEvent(new Event('input'));
  f.dataset.idx = i;
  f.dataset.isNew = isNew ? '1' : '';
  $('#editModal').hidden = false;
  setTimeout(() => (isNew ? f.given.select() : f.given.focus()), 30);
}

attachDatePicker($('#editForm').birthDate);
attachDatePicker($('#editForm').deathDate);
// tick "Deceased" automatically once a death date is entered
$('#editForm').deathDate.addEventListener('input', (e) => { if (e.target.value.trim()) $('#editForm').deceased.checked = true; });

$('#editForm').addEventListener('submit', (e) => {
  e.preventDefault();
  closeDatePicker();
  const f = e.target;
  const i = +f.dataset.idx;
  const v = Object.fromEntries(['given', 'surname', 'sex', 'birthDate', 'birthPlace', 'deathDate', 'deathPlace', 'occupation'].map((k) => [k, f[k].value]));
  v.deceased = f.deceased.checked || !!v.deathDate.trim() || !!v.deathPlace.trim();
  if (!f.dataset.isNew) checkpoint(`Edit ${S.model.people[i].name}`);
  E.updatePerson(S.model, i, v);
  $('#editModal').hidden = true;
  markDirty();
  relayout();
});

function addRelative(i, kind) {
  const m = S.model, p = m.people[i];
  checkpoint(`Add ${kind}`);
  let j;
  if (kind === 'parent') {
    const existing = E.parentsOf(m, i).map((x) => m.people[x].sex);
    if (existing.length >= 2) { history.undoStack.pop(); toast('This person already has two parents', 'err'); return; }
    const sex = existing.includes('M') ? 'F' : 'M';
    j = E.addPerson(m, { given: sex === 'M' ? 'Father' : 'Mother', surname: sex === 'M' ? p.surname : '', sex });
    E.linkParent(m, j, i);
  } else if (kind === 'partner') {
    const sex = p.sex === 'M' ? 'F' : p.sex === 'F' ? 'M' : 'U';
    j = E.addPerson(m, { given: 'Partner', surname: sex === 'F' ? '' : p.surname, sex });
    E.linkSpouse(m, i, j);
  } else if (kind === 'child') {
    const fam = p.fams.map((fi) => m.families[fi])[0];
    const father = fam ? (fam.husb >= 0 ? m.people[fam.husb] : null) : p.sex === 'M' ? p : null;
    j = E.addPerson(m, { given: 'Child', surname: father?.surname || p.surname, sex: 'U' });
    if (fam) { fam.children.push(j); m.people[j].famc.push(fam.idx); } else E.linkParent(m, i, j);
  } else if (kind === 'sibling') {
    j = E.addPerson(m, { given: 'Sibling', surname: p.surname, sex: 'U' });
    E.linkSibling(m, i, j);
  }
  markDirty();
  relayout();
  select(j);
  openEditor(j, { isNew: true });
}

async function doDelete(i) {
  const p = S.model.people[i];
  const ok = await confirmDialog(`Delete ${p.name}?`, 'Their relationships will be removed too. You can undo this.', 'Delete');
  if (!ok) return;
  checkpoint(`Delete ${p.name}`);
  for (const m of MODES) S.offsets[m].delete(p.id);
  E.deletePerson(S.model, i);
  S.selected = -1;
  S.highlight = null; S.highlightKind = null;
  markDirty();
  relayout();
  closeDetails();
}

function doUnlink(a, b) {
  const m = S.model;
  checkpoint(`Unlink ${m.people[a].name} & ${m.people[b].name}`);
  E.unlink(m, a, b);
  markDirty();
  relayout();
}

function addStandalone() {
  if (!S.model) { newTree(); return; }
  checkpoint('Add person');
  const j = E.addPerson(S.model, { given: 'New', surname: '', sex: 'U' });
  markDirty();
  relayout();
  select(j);
  openEditor(j, { isNew: true });
}

// ---------- drag & drop editing ----------
let drag = null;
function branchOf(i) {
  const m = S.model;
  const set = new Set([i]);
  for (const d of E.descendantsOf(m, i)) set.add(d);
  for (const x of [...set]) for (const s of E.spousesOf(m, x)) set.add(s);
  return set;
}

function dragStart(i) {
  $('#tooltip').hidden = true;
  const set = S.shift ? branchOf(i) : new Set([i]);
  const ids = [...set].map((k) => S.model.people[k].id);
  const off0 = new Map(ids.map((id) => [id, S.offsets[S.mode].has(id) ? [...S.offsets[S.mode].get(id)] : null]));
  drag = { i, ids, off0, hit0: null, before: cloneOffsets() };
}

function dragMove(i, hit) {
  if (!drag) return;
  const uv = S.wrap.inv(hit);
  if (!drag.hit0) drag.hit0 = uv;
  const du = uv[0] - drag.hit0[0], dv = uv[1] - drag.hit0[1];
  const map = S.offsets[S.mode];
  for (const id of drag.ids) {
    const o = drag.off0.get(id) || [0, 0];
    map.set(id, [o[0] + du, o[1] + dv]);
  }
  const { t, c } = computeTargets({ keepWrap: true });
  S.coords = c;
  viewer.setTargets(t, false);
}

function dragEnd(i, target, scr) {
  if (!drag) return;
  const d = drag;
  drag = null;
  const moved = new Map(d.ids.map((id) => [id, S.offsets[S.mode].get(id)]));
  // revert first; the menu decides what happens
  const map = S.offsets[S.mode];
  for (const id of d.ids) { const o = d.off0.get(id); if (o) map.set(id, o); else map.delete(id); }
  const applyMove = () => {
    history.push(S.model, 'Move', d.before);
    for (const [id, o] of moved) map.set(id, o);
    finishMove();
  };
  if (target >= 0 && target !== i) {
    finishMove(false);
    showLinkMenu(i, target, scr, applyMove);
  } else applyMove();
}

function finishMove(save = true) {
  const { t, c } = computeTargets({ keepWrap: true });
  S.coords = c;
  viewer.setTargets(t, false);
  updateGrid();
  updateFileUi();
  if (save) saveLayoutOffsets();
}

function showLinkMenu(a, b, scr, onMove) {
  const m = S.model;
  const A = m.people[a].name, B = m.people[b].name;
  const opts = [
    { kind: 'parent', label: `<b>${esc(A)}</b> is a parent of <b>${esc(B)}</b>`, icon: 'up' },
    { kind: 'child', label: `<b>${esc(A)}</b> is a child of <b>${esc(B)}</b>`, icon: 'down' },
    { kind: 'spouse', label: `<b>${esc(A)}</b> &amp; <b>${esc(B)}</b> are partners`, icon: 'heart' },
    { kind: 'sibling', label: `<b>${esc(A)}</b> &amp; <b>${esc(B)}</b> are siblings`, icon: 'branch' },
  ];
  const menu = $('#linkMenu');
  menu.innerHTML = `<div class="menu-title">Connect people</div>` +
    opts.map((o) => {
      const err = E.canLink(m, o.kind, a, b);
      return `<button class="menu-item" data-kind="${o.kind}" ${err ? `disabled title="${esc(err)}"` : ''}>${icon(o.icon)}<span>${o.label}</span></button>`;
    }).join('') +
    `<div class="menu-sep"></div>
     <button class="menu-item" data-kind="move">${icon('move')}<span>Just move ${esc(A)} here</span></button>
     <button class="menu-item" data-kind="cancel">${icon('x')}<span>Cancel</span></button>`;
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = `${Math.min(scr.x + 8, window.innerWidth - w - 8)}px`;
  menu.style.top = `${Math.min(scr.y + 8, window.innerHeight - h - 8)}px`;
  viewer.dropTarget = b;
  const close = () => { menu.hidden = true; menu.onclick = null; viewer.dropTarget = -1; document.removeEventListener('pointerdown', outside, true); };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  menu.onclick = (e) => {
    const btn = e.target.closest('[data-kind]');
    if (!btn || btn.disabled) return;
    const kind = btn.dataset.kind;
    close();
    if (kind === 'cancel') return;
    if (kind === 'move') { onMove(); return; }
    checkpoint(`Link ${A} & ${B}`);
    if (kind === 'parent') E.linkParent(m, a, b);
    else if (kind === 'child') E.linkParent(m, b, a);
    else if (kind === 'spouse') E.linkSpouse(m, a, b);
    else if (kind === 'sibling') E.linkSibling(m, a, b);
    markDirty();
    relayout();
    toast('Relationship added', 'ok');
  };
}

// ---------------- detangle ----------------
function updateDetangleUi() {
  const L = S.L;
  const btn = $('#detangleBtn');
  btn.classList.toggle('on', S.detangle);
  $('#detangleLabel').textContent = S.detangle ? 'Restore original order' : 'Detangle lines';
  if (!L || !S.model?.people.length) { $('#crossings').innerHTML = ''; return; }
  const c = L.crossings;
  if (S.detangle && L.crossingsBefore != null && L.crossingsBefore > 0) {
    const pct = Math.round((1 - c / L.crossingsBefore) * 100);
    $('#crossings').innerHTML = `Detangled · <b>${c.toLocaleString()}</b> crossings <span class="delta" title="Was ${L.crossingsBefore.toLocaleString()}">−${pct}%</span>`;
  } else {
    $('#crossings').innerHTML = c ? `<b>${c.toLocaleString()}</b> line crossings` : 'No crossing lines';
  }
}

async function toggleDetangle() {
  if (!S.model?.people.length) return;
  const turningOn = !S.detangle;
  const moved = S.offsets.generations.size + S.offsets.years.size;
  if (moved) {
    const ok = await confirmDialog(
      turningOn ? 'Detangle the tree?' : 'Restore the original order?',
      `This rearranges everyone, so the ${moved} custom position${moved > 1 ? 's' : ''} you dragged in the Generations and Years views will be reset. You can undo this.`,
      turningOn ? 'Detangle' : 'Restore');
    if (!ok) return;
  }
  checkpoint(turningOn ? 'Detangle lines' : 'Restore original order');
  if (moved) { S.offsets.generations.clear(); S.offsets.years.clear(); }
  const btn = $('#detangleBtn');
  btn.classList.add('busy');
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const before = S.L.crossings;
  S.detangle = turningOn;
  relayout();
  btn.classList.remove('busy');
  saveLayoutOffsets();
  const after = S.L.crossings;
  if (turningOn) {
    const where = S.mode === 'timeline' ? ' · switch to Generations or Years to see it' : '';
    toast(after < before ? `Detangled: ${before.toLocaleString()} → ${after.toLocaleString()} crossings (−${Math.round((1 - after / Math.max(1, before)) * 100)}%)${where}` : 'Already as tidy as it gets', after < before ? 'ok' : '');
  } else {
    toast('Restored the original family order');
  }
}
$('#detangleBtn').addEventListener('click', toggleDetangle);

// ---------------- persistence ----------------
function offsetsToJson() {
  return { ...Object.fromEntries(MODES.map((m) => [m, Object.fromEntries(S.offsets[m])])), detangle: S.detangle };
}
function offsetsFromJson(j) {
  const o = emptyOffsets();
  for (const m of MODES) for (const [k, v] of Object.entries(j?.[m] || {})) o[m].set(k, v);
  return o;
}
let layoutTimer = null;
function saveLayoutOffsets() {
  if (!S.file) return;
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(async () => {
    const json = offsetsToJson();
    if (S.server && S.file.source === 'server') {
      try { await api.putLayout(S.file.name, json); } catch (e) { toast(`Could not save layout: ${e.message}`, 'err'); }
    } else {
      try { localStorage.setItem(`rootscape:layout:${S.file.name}`, JSON.stringify(json)); } catch { /* ignore */ }
    }
  }, 400);
}
async function loadLayoutOffsets() {
  if (!S.file) return;
  let json = null;
  if (S.server && S.file.source === 'server') {
    try { json = await api.getLayout(S.file.name); } catch { json = null; }
  } else {
    try { json = JSON.parse(localStorage.getItem(`rootscape:layout:${S.file.name}`) || 'null'); } catch { json = null; }
  }
  if (json) { S.offsets = offsetsFromJson(json); S.detangle = !!json.detangle; }
}

async function save() {
  if (!S.model) return;
  const text = E.toGedcom(S.model);
  if (!S.server) { download(text, S.file?.name || 'family-tree.ged'); S.dirty = false; updateFileUi(); return; }
  let name = S.file.name;
  if (S.file.source !== 'server') {
    name = await promptDialog('Save to server', 'File name', name.replace(/\.(ged|gedcom)$/i, '') + '.ged');
    if (!name) return;
    if (!/\.ged$/i.test(name)) name += '.ged';
  }
  try {
    let res;
    try {
      res = await api.putFile(name, text, S.file.source === 'server' ? S.file.etag : null);
    } catch (e) {
      if (e.status !== 409 && e.status !== 412) throw e;
      const ok = await confirmDialog('File changed on the server', 'Someone (or the API) modified this file since you opened it. Overwrite their changes?', 'Overwrite');
      if (!ok) return;
      res = await api.putFile(name, text, null);
    }
    S.file = { name, source: 'server', etag: res.etag };
    S.dirty = false;
    updateFileUi();
    saveLayoutOffsets();
    refreshServerFiles();
    toast(`Saved ${name}`, 'ok');
  } catch (e) {
    toast(`Save failed: ${e.message}`, 'err');
  }
}

function download(text, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

async function refreshServerFiles() {
  const list = $('#serverFiles');
  try {
    const files = await api.listFiles();
    S.server = true;
    $('#serverFilesSection').hidden = false;
    list.innerHTML = files.length
      ? files.map((f) => `<button class="menu-item ${S.file?.source === 'server' && S.file.name === f.name ? 'current' : ''}" data-server="${esc(f.name)}">${icon('file')}${esc(f.name)}<small>${f.people.toLocaleString()} people</small></button>`).join('')
      : '<div class="menu-empty">No GEDCOM files yet — import one with the wizard.</div>';
    return files;
  } catch {
    S.server = false;
    $('#serverFilesSection').hidden = true;
    return null;
  } finally {
    updateFileUi();
  }
}

// ---------------- small dialogs & toasts ----------------
function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, 2600);
}

function dialog(html, onReady) {
  return new Promise((resolve) => {
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop';
    bd.innerHTML = `<form class="modal glass" style="width:min(440px,100%)">${html}</form>`;
    document.body.appendChild(bd);
    const form = $('form', bd);
    const done = (v) => { bd.remove(); resolve(v); };
    form.addEventListener('submit', (e) => { e.preventDefault(); done(onReady ? onReady(form) : true); });
    bd.addEventListener('click', (e) => { if (e.target === bd || e.target.closest('[data-cancel]')) done(null); });
    bd.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } });
    setTimeout(() => ($('input', form) || $('button[type=submit]', form)).focus(), 20);
  });
}
function confirmDialog(title, text, okLabel = 'OK') {
  return dialog(`<div class="modal-head"><h2>${esc(title)}</h2></div><p class="muted">${esc(text)}</p>
    <div class="modal-foot"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">${esc(okLabel)}</button></div>`).then((v) => !!v);
}
function promptDialog(title, label, value) {
  return dialog(`<div class="modal-head"><h2>${esc(title)}</h2></div>
    <div class="form-grid"><label class="span2">${esc(label)}<input name="v" value="${esc(value)}" /></label></div>
    <div class="modal-foot"><button type="button" class="btn ghost" data-cancel>Cancel</button><button class="btn primary" type="submit">Save</button></div>`,
  (f) => f.v.value.trim() || null);
}

// ---------------- controls wiring ----------------
function glide(seg) {
  const active = $('button.active', seg);
  const g = $('.seg-glider', seg);
  if (!active || !g) return;
  g.style.left = `${active.offsetLeft}px`;
  g.style.width = `${active.offsetWidth}px`;
}
function syncSegs() {
  for (const [sel, attr, val] of [['#modeSeg', 'mode', S.mode], ['#shapeSeg', 'shape', S.shape], ['#laneSeg', 'lane', S.laneSort]]) {
    $$(`${sel} button`).forEach((b) => b.classList.toggle('active', b.dataset[attr] === val));
    glide($(sel));
  }
  $('#laneRow').style.display = S.mode === 'timeline' ? '' : 'none';
}
window.addEventListener('resize', syncSegs);

function setMode(mode) {
  if (mode === S.mode) return;
  S.mode = mode; syncSegs(); savePrefs(); reproject();
}
$('#modeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
$('#shapeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.shape === S.shape) return;
  S.shape = b.dataset.shape; syncSegs(); savePrefs(); reproject();
});
$('#laneSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.dataset.lane === S.laneSort) return;
  S.laneSort = b.dataset.lane; syncSegs(); savePrefs(); if (S.mode === 'timeline') reproject({ fit: false });
});

const bindToggle = (id, get, set) => {
  const el = $(id);
  el.checked = get();
  el.addEventListener('change', () => { set(el.checked); savePrefs(); });
};
bindToggle('#tLabels', () => viewer.showLabels, (v) => { viewer.showLabels = v; viewer.labelDirty = true; });
bindToggle('#tLinks', () => viewer.showLinks, (v) => { viewer.showLinks = v; if (viewer.links) viewer.links.visible = v; });
bindToggle('#tBars', () => viewer.showBars, (v) => { viewer.showBars = v; if (viewer.cur) viewer._apply(); });
bindToggle('#tGrid', () => S.showGrid, (v) => { S.showGrid = v; updateGrid(); });
bindToggle('#tBloom', () => viewer.bloomOn, (v) => { viewer.bloomOn = v; });
bindToggle('#tRotate', () => viewer.autoRotate, (v) => { viewer.autoRotate = v; });

function updateInsets() {
  const wide = window.innerWidth > 900;
  const left = wide && !$('#leftPanel').classList.contains('collapsed') ? $('#leftPanel').offsetWidth + 12 : 0;
  const right = 0;
  viewer.setInsets(left, right);
}
$('#leftCollapse').addEventListener('click', () => { $('#leftPanel').classList.toggle('collapsed'); savePrefs(); updateInsets(); });
if (prefs.leftCollapsed) $('#leftPanel').classList.add('collapsed');
window.addEventListener('resize', updateInsets);
updateInsets();

// alive-in-year
$('#tAlive').addEventListener('change', (e) => {
  S.alive.on = e.target.checked;
  if (!S.alive.on) stopPlay();
  if (S.model) { updateColors(); updateCursor(); }
});
$('#yearSlider').addEventListener('input', (e) => {
  S.alive.year = +e.target.value;
  $('#yearOut').textContent = S.alive.year;
  if (!S.alive.on) { S.alive.on = true; $('#tAlive').checked = true; }
  if (S.model) { updateColors(); updateCursor(); }
});
let playRaf = 0;
function stopPlay() {
  S.alive.playing = false;
  cancelAnimationFrame(playRaf);
  $('#playYear').innerHTML = icon('play');
}
$('#playYear').addEventListener('click', () => {
  if (!S.model) return;
  if (S.alive.playing) { stopPlay(); return; }
  S.alive.on = true; $('#tAlive').checked = true;
  S.alive.playing = true;
  $('#playYear').innerHTML = icon('pause');
  const s = $('#yearSlider');
  if (S.alive.year >= +s.max) S.alive.year = +s.min;
  let acc = S.alive.year, last = performance.now();
  const rate = (+s.max - +s.min) / 18; // whole span in ~18s
  const step = (now) => {
    acc += ((now - last) / 1000) * rate; last = now;
    const y = Math.min(+s.max, Math.floor(acc));
    if (y !== S.alive.year) {
      S.alive.year = y; s.value = y; $('#yearOut').textContent = y;
      updateColors(); updateCursor();
    }
    if (y >= +s.max) { stopPlay(); return; }
    playRaf = requestAnimationFrame(step);
  };
  playRaf = requestAnimationFrame(step);
});

$('#resetLayout').addEventListener('click', () => {
  if (!S.model || !S.offsets[S.mode].size) { toast('No custom positions in this view'); return; }
  checkpoint('Reset positions');
  S.offsets[S.mode].clear();
  saveLayoutOffsets();
  reproject({ fit: false });
});

// nav pad (hold to repeat)
const NAV = {
  rotL: () => viewer.nudge(-0.09, 0), rotR: () => viewer.nudge(0.09, 0),
  tiltU: () => viewer.nudge(0, -0.06), tiltD: () => viewer.nudge(0, 0.06),
  zoomIn: () => viewer.zoom(0.14), zoomOut: () => viewer.zoom(-0.14),
};
$$('[data-nav]').forEach((b) => {
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); NAV[b.dataset.nav](); timer = setInterval(NAV[b.dataset.nav], 70); });
  b.addEventListener('pointerup', stop);
  b.addEventListener('pointerleave', stop);
});
$$('[data-view]').forEach((b) => b.addEventListener('click', () => (b.dataset.view === 'fit' ? fitAll(true) : viewer.view(b.dataset.view))));

// file menu
const fileMenu = $('#fileMenu');
$('#fileChip').addEventListener('click', async (e) => {
  e.stopPropagation();
  fileMenu.hidden = !fileMenu.hidden;
  if (!fileMenu.hidden) refreshServerFiles();
});
document.addEventListener('click', (e) => { if (!fileMenu.contains(e.target)) fileMenu.hidden = true; });
fileMenu.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  fileMenu.hidden = true;
  if (!(await confirmDiscard())) return;
  if (b.dataset.server) loadServerFile(b.dataset.server);
  else if (b.dataset.sample) loadSample(b.dataset.sample);
  else if (b.id === 'openLocal') startWizard();
  else if (b.id === 'newTree') newTree();
});
$('#downloadGed').addEventListener('click', (e) => {
  e.stopPropagation();
  fileMenu.hidden = true;
  if (S.model) download(E.toGedcom(S.model), S.file?.name || 'family-tree.ged');
});
$('#saveBtn').addEventListener('click', save);

async function confirmDiscard() {
  if (!S.dirty) return true;
  return confirmDialog('Discard unsaved changes?', 'You have edits that have not been saved.', 'Discard');
}

// import wizard
async function startWizard(initialFile) {
  const files = await refreshServerFiles();
  const result = await openWizard({ server: S.server, serverFiles: files || [], initialFile, defaults: { mode: S.mode, shape: S.shape } });
  if (!result) return;
  const { model, name, saveToServer, mode, shape, text } = result;
  let file = { name, source: 'local' };
  if (saveToServer && S.server) {
    try {
      const res = await api.putFile(name, text, null);
      file = { name, source: 'server', etag: res.etag };
      refreshServerFiles();
      toast(`Saved ${name} to the server`, 'ok');
    } catch (e) {
      toast(`Could not save to server: ${e.message}`, 'err');
    }
  }
  loadModel(model, file, { mode, shape });
  savePrefs();
}

// edit toggles
$('#editToggle').addEventListener('click', () => setEditMode(!S.editMode));
$('#undoBtn').addEventListener('click', undo);
$('#redoBtn').addEventListener('click', redo);
$('#addPersonBtn').addEventListener('click', addStandalone);
$('#helpBtn').addEventListener('click', () => { $('#helpModal').hidden = false; });
$$('.modal-backdrop').forEach((bd) => bd.addEventListener('click', (e) => {
  if (e.target === bd || e.target.closest('[data-close]')) { closeDatePicker(); bd.hidden = true; }
}));

// search
const searchInput = $('#searchInput');
const results = $('#searchResults');
let resultIdx = 0;
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function runSearch() {
  const q = norm(searchInput.value.trim());
  if (!q || !S.model) { results.hidden = true; return; }
  const terms = q.split(/\s+/);
  const hits = [];
  for (const p of S.model.people) {
    const hay = norm(`${p.name} ${p.birth?.place || ''} ${p.id}`);
    if (terms.every((t) => hay.includes(t))) { hits.push(p); if (hits.length >= 14) break; }
  }
  resultIdx = 0;
  results.innerHTML = hits.length
    ? hits.map((p, k) => `<button class="result ${k === 0 ? 'active' : ''}" data-idx="${p.idx}"><span class="dot ${p.sex}"></span><span class="r-text"><span class="r-name">${esc(p.name)}</span><span class="r-sub">${esc(lifespanText(p) || 'Dates unknown')}${p.birth?.place ? ` · ${esc(p.birth.place)}` : ''}</span></span></button>`).join('')
    : '<div class="menu-empty">No matches</div>';
  results.hidden = false;
}
searchInput.addEventListener('input', runSearch);
searchInput.addEventListener('focus', runSearch);
searchInput.addEventListener('keydown', (e) => {
  const items = $$('.result', results);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    resultIdx = (resultIdx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length);
    items.forEach((it, k) => it.classList.toggle('active', k === resultIdx));
  } else if (e.key === 'Enter' && items[resultIdx]) {
    pickResult(+items[resultIdx].dataset.idx);
  } else if (e.key === 'Escape') {
    searchInput.blur(); results.hidden = true;
  }
});
results.addEventListener('mousedown', (e) => {
  const b = e.target.closest('.result');
  if (b) { e.preventDefault(); pickResult(+b.dataset.idx); }
});
searchInput.addEventListener('blur', () => setTimeout(() => { results.hidden = true; }, 120));
function pickResult(i) {
  results.hidden = true;
  searchInput.value = '';
  searchInput.blur();
  select(i);
  viewer.flyToPerson(i, 120);
}

// keyboard
const held = new Set();
window.addEventListener('keydown', (e) => {
  S.shift = e.shiftKey;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
  if (typing) return;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); setEditMode(!S.editMode); return; }
  if (mod) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') {
    closeDatePicker();
    $$('.modal-backdrop').forEach((m) => { m.hidden = true; });
    if (S.highlight) setHighlight(null); else closeDetails();
    return;
  }
  if (k === '/') { e.preventDefault(); searchInput.focus(); return; }
  if (k === '1' || k === '2' || k === '3') { setMode(MODES[+k - 1]); return; }
  if (k === '0') { fitAll(true); return; }
  if (k === 'h' || k === '?') { $('#helpModal').hidden = false; return; }
  if (k === 'l') { $('#tLabels').click(); return; }
  if (k === 't') { toggleDetangle(); return; }
  if ((k === 'delete' || k === 'backspace') && S.editMode && S.selected >= 0) { doDelete(S.selected); return; }
  if ('wasdqerf+-='.includes(k) || k.startsWith('arrow')) { held.add(k); e.preventDefault(); }
});
window.addEventListener('keyup', (e) => { S.shift = e.shiftKey; held.delete(e.key.toLowerCase()); });
window.addEventListener('blur', () => held.clear());
(function keyLoop() {
  if (held.size) {
    for (const k of held) {
      if (k === 'w' || k === 'arrowup') viewer.pan(0, 0.12);
      if (k === 's' || k === 'arrowdown') viewer.pan(0, -0.12);
      if (k === 'a' || k === 'arrowleft') viewer.pan(-0.12, 0);
      if (k === 'd' || k === 'arrowright') viewer.pan(0.12, 0);
      if (k === 'q') viewer.nudge(-0.05, 0);
      if (k === 'e') viewer.nudge(0.05, 0);
      if (k === 'r') viewer.nudge(0, -0.035);
      if (k === 'f') viewer.nudge(0, 0.035);
      if (k === '+' || k === '=') viewer.zoom(0.08);
      if (k === '-') viewer.zoom(-0.08);
    }
  }
  requestAnimationFrame(keyLoop);
})();

// drag & drop files onto the window → wizard
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e) || $('.wizard')) return; dragDepth++; $('#dropOverlay').hidden = false; });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropOverlay').hidden = true; } });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e) || $('.wizard')) return;
  e.preventDefault();
  dragDepth = 0;
  $('#dropOverlay').hidden = true;
  const f = e.dataTransfer.files[0];
  if (f && (await confirmDiscard())) startWizard(f);
});

window.addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

// ---------------- empty state & boot ----------------
function showEmptyState() {
  const el = document.createElement('div');
  el.className = 'empty-state';
  el.id = 'emptyState';
  el.innerHTML = `<div class="empty-card glass">
    <div class="brand-mark" style="margin:0 auto 14px;width:54px;height:54px">${icon('logo')}</div>
    <h2>Welcome to Rootscape</h2>
    <p>Explore your family history in three dimensions.</p>
    <div class="row">
      <button class="btn primary" data-e="wizard">${icon('upload')}Import GEDCOM / Gramps</button>
      <button class="btn" data-e="sample">${icon('sparkle')}Try the sample</button>
      <button class="btn ghost" data-e="new">${icon('plus')}New tree</button>
    </div></div>`;
  el.addEventListener('click', (e) => {
    const k = e.target.closest('[data-e]')?.dataset.e;
    if (k === 'wizard') startWizard();
    else if (k === 'sample') loadSample('samples/ashworth.ged');
    else if (k === 'new') newTree();
  });
  document.body.appendChild(el);
}

async function boot() {
  syncSegs();
  requestAnimationFrame(syncSegs);
  const files = await refreshServerFiles();
  const want = new URLSearchParams(location.search).get('file');
  if (files && files.length) {
    const pick = files.find((f) => f.name === want) || files[0];
    await loadServerFile(pick.name);
  } else if (want === 'sample' || !files) {
    await loadSample('samples/ashworth.ged');
  } else {
    setLoading(false);
    showEmptyState();
  }
  setLoading(false);
}
boot();

// handy for debugging from the devtools console
window.rootscape = { viewer, state: S };
