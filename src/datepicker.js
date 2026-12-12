// Genealogy-aware date picker for GEDCOM date phrases.
// Supports partial dates (year / month+year / full), qualifiers (ABT, EST, CAL, BEF, AFT) and ranges (BET … AND …).
import { parseDate } from './gedcom.js';
import { icon } from './icons.js';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const QUALS = [
  { code: '', label: 'Exact' },
  { code: 'ABT', label: 'About' },
  { code: 'BEF', label: 'Before' },
  { code: 'AFT', label: 'After' },
  { code: 'EST', label: 'Estimated' },
  { code: 'BET', label: 'Between' },
];
const THIS_YEAR = new Date().getFullYear();

const emptyPart = () => ({ y: null, m: null, d: null });

function parsePart(str) {
  const m = /(?:\b(\d{1,2})\s+)?(?:\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+)?\b(\d{3,4})\b/.exec(str || '');
  if (!m) return emptyPart();
  return { y: +m[3], m: m[2] ? MONTHS.indexOf(m[2]) : null, d: m[1] && m[2] ? +m[1] : null };
}

/** Split a GEDCOM date phrase into picker state. Returns null for phrases we can't represent. */
export function parseForPicker(text) {
  const s = (text || '').toUpperCase().trim();
  if (!s) return { q: '', a: emptyPart(), b: emptyPart() };
  if (/@#D/.test(s)) return null; // calendar escapes: leave as typed
  let m;
  if ((m = /^(?:BET|FROM)\s+(.+?)\s+(?:AND|TO)\s+(.+)$/.exec(s))) return { q: 'BET', a: parsePart(m[1]), b: parsePart(m[2]) };
  if ((m = /^(ABT|ABOUT|CIRCA|EST|CAL|BEF|BEFORE|AFT|AFTER)\s+(.+)$/.exec(s))) {
    const q = { ABOUT: 'ABT', CIRCA: 'ABT', CAL: 'EST', BEFORE: 'BEF', AFTER: 'AFT' }[m[1]] || m[1];
    return { q, a: parsePart(m[2]), b: emptyPart() };
  }
  const a = parsePart(s);
  return a.y ? { q: '', a, b: emptyPart() } : null;
}

const fmtPart = (p) => (p.y ? [p.m != null && p.d ? p.d : '', p.m != null ? MONTHS[p.m] : '', p.y].filter(Boolean).join(' ') : '');

export function formatState(st) {
  const a = fmtPart(st.a);
  if (!a) return '';
  if (st.q === 'BET') {
    const b = fmtPart(st.b);
    return b ? `BET ${a} AND ${b}` : `AFT ${a}`;
  }
  return st.q ? `${st.q} ${a}` : a;
}

function daysIn(y, m) {
  const d = new Date(Date.UTC(2000, m + 1, 0));
  d.setUTCFullYear(y, m + 1, 0);
  return d.getUTCDate();
}
function weekdayOfFirst(y, m) {
  const d = new Date(Date.UTC(2000, 0, 1));
  d.setUTCFullYear(y, m, 1);
  return (d.getUTCDay() + 6) % 7; // Monday-first
}

let openPicker = null;

/** Describe how a date string will be read, for the hint under the field. */
export function describeDate(text) {
  const t = (text || '').trim();
  if (!t) return { ok: true, text: '' };
  const d = parseDate(t);
  if (!d) return { ok: false, text: 'Not a recognised date: it will be saved as typed but won’t place this person in time.' };
  return { ok: true, text: `Read as ${d.text}${d.approx ? ' (approximate)' : ''}` };
}

/** Enhance a text input with a calendar button + popover and a live hint. */
export function attachDatePicker(input) {
  if (input.dataset.picker) return;
  input.dataset.picker = '1';
  const wrap = document.createElement('div');
  wrap.className = 'date-field';
  input.parentNode.insertBefore(wrap, input);
  wrap.appendChild(input);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'date-btn';
  btn.title = 'Pick a date';
  btn.innerHTML = icon('calendar');
  wrap.appendChild(btn);
  const hint = document.createElement('div');
  hint.className = 'date-hint';
  wrap.after(hint);

  const refreshHint = () => {
    const r = describeDate(input.value);
    hint.textContent = r.text;
    hint.classList.toggle('warn', !r.ok);
    input.classList.toggle('invalid', !r.ok);
  };
  input.addEventListener('input', refreshHint);
  input.addEventListener('change', refreshHint);
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    if (openPicker?.input === input) { openPicker.close(); return; }
    open(input, wrap, refreshHint);
  });
  refreshHint();
  return { refresh: refreshHint };
}

function open(input, anchor, onChange) {
  openPicker?.close();
  let st = parseForPicker(input.value);
  const unparsed = !st;
  if (!st) st = { q: '', a: emptyPart(), b: emptyPart() };
  let side = 'a';
  // what the calendar is showing (may differ from the chosen value until clicked)
  const view = () => {
    const p = st[side];
    return { y: p.y ?? st.a.y ?? (THIS_YEAR - 50), m: p.m ?? 0 };
  };
  let cursor = view();

  const pop = document.createElement('div');
  pop.className = 'datepop glass';
  pop.setAttribute('role', 'dialog');
  document.body.appendChild(pop);

  const commit = () => {
    input.value = formatState(st);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    onChange?.();
  };

  function render() {
    const p = st[side];
    const dim = daysIn(cursor.y, cursor.m);
    const lead = weekdayOfFirst(cursor.y, cursor.m);
    const showDays = p.y === cursor.y && p.m === cursor.m && p.m != null;
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<span></span>');
    for (let d = 1; d <= dim; d++) {
      const sel = showDays && p.d === d;
      cells.push(`<button type="button" class="dp-day ${sel ? 'sel' : ''}" data-day="${d}">${d}</button>`);
    }
    const formatted = formatState(st);
    const parsed = formatted ? parseDate(formatted) : null;
    pop.innerHTML = `
      ${unparsed && input.value ? `<div class="dp-note">“${escapeHtml(input.value)}” can’t be shown in the picker; choosing a date will replace it.</div>` : ''}
      <div class="dp-quals">${QUALS.map((q) => `<button type="button" class="${st.q === q.code ? 'active' : ''}" data-q="${q.code}">${q.label}</button>`).join('')}</div>
      ${st.q === 'BET' ? `<div class="dp-sides">
        <button type="button" class="${side === 'a' ? 'active' : ''}" data-side="a"><small>From</small>${fmtPart(st.a) || '—'}</button>
        <button type="button" class="${side === 'b' ? 'active' : ''}" data-side="b"><small>To</small>${fmtPart(st.b) || '—'}</button>
      </div>` : ''}
      <div class="dp-year">
        <button type="button" data-yr="-10" title="Back 10 years">«</button>
        <button type="button" data-yr="-1" title="Previous year">‹</button>
        <input type="number" inputmode="numeric" min="1" max="2999" value="${cursor.y}" aria-label="Year" />
        <button type="button" data-yr="1" title="Next year">›</button>
        <button type="button" data-yr="10" title="Forward 10 years">»</button>
      </div>
      <div class="dp-months">
        ${MONTHS.map((m, i) => `<button type="button" class="${p.y === cursor.y && p.m === i ? 'sel' : ''} ${cursor.m === i ? 'cur' : ''}" data-month="${i}">${MONTH_NAMES[i].slice(0, 3)}</button>`).join('')}
      </div>
      <div class="dp-cal">
        <div class="dp-cal-head"><b>${MONTH_NAMES[cursor.m]} ${cursor.y}</b><span class="muted">pick a day (optional)</span></div>
        <div class="dp-grid">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => `<i>${d}</i>`).join('')}${cells.join('')}</div>
      </div>
      <div class="dp-precision">
        <button type="button" data-prec="year" class="${p.y && p.m == null ? 'active' : ''}">Year only</button>
        <button type="button" data-prec="month" class="${p.y && p.m != null && !p.d ? 'active' : ''}">Month &amp; year</button>
      </div>
      <div class="dp-foot">
        <div class="dp-preview">${formatted ? `<code>${formatted}</code><span>${parsed ? parsed.text : ''}</span>` : '<span class="muted">Choose a year to start</span>'}</div>
        <button type="button" class="btn ghost sm" data-act="clear">Clear</button>
        <button type="button" class="btn primary sm" data-act="done">Done</button>
      </div>`;
    const yi = pop.querySelector('.dp-year input');
    yi.addEventListener('change', () => {
      const y = Math.round(+yi.value);
      if (!y || y < 1 || y > 2999) { yi.value = cursor.y; return; }
      cursor.y = y;
      st[side] = { ...st[side], y, d: st[side].m != null ? Math.min(st[side].d || 0, daysIn(y, st[side].m)) || null : null };
      commit(); render();
    });
    yi.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); yi.dispatchEvent(new Event('change')); } });
    position();
  }

  function position() {
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const W = window.innerWidth, H = window.innerHeight;
    const clampTop = (t) => Math.max(8, Math.min(t, H - h - 8));
    let top, left;
    if (r.bottom + 6 + h <= H - 8) { top = r.bottom + 6; left = r.left; }          // below
    else if (r.top - 6 - h >= 8) { top = r.top - h - 6; left = r.left; }           // above
    else if (r.right + 10 + w <= W - 8) { left = r.right + 10; top = clampTop(r.top + r.height / 2 - h / 2); } // right
    else if (r.left - 10 - w >= 8) { left = r.left - w - 10; top = clampTop(r.top + r.height / 2 - h / 2); }   // left
    else { top = clampTop(r.bottom + 6); left = r.left; }                          // tiny screens: best effort
    pop.style.top = `${top}px`;
    pop.style.left = `${Math.max(8, Math.min(left, W - w - 8))}px`;
  }

  pop.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const p = st[side];
    if (b.dataset.q !== undefined) {
      st.q = b.dataset.q;
      if (st.q !== 'BET') { side = 'a'; st.b = emptyPart(); }
      if (p.y) commit();
    } else if (b.dataset.side) {
      side = b.dataset.side; cursor = view();
    } else if (b.dataset.yr) {
      cursor.y += +b.dataset.yr;
      st[side] = { ...p, y: cursor.y, d: p.m != null && p.d ? Math.min(p.d, daysIn(cursor.y, p.m)) : null };
      commit();
    } else if (b.dataset.month !== undefined) {
      const m = +b.dataset.month;
      if (p.y === cursor.y && p.m === m) st[side] = { y: cursor.y, m: null, d: null }; // toggle off → year only
      else st[side] = { y: cursor.y, m, d: p.m === m && p.d ? Math.min(p.d, daysIn(cursor.y, m)) : null };
      cursor.m = m;
      commit();
    } else if (b.dataset.day) {
      const d = +b.dataset.day;
      st[side] = { y: cursor.y, m: cursor.m, d: p.y === cursor.y && p.m === cursor.m && p.d === d ? null : d };
      commit();
    } else if (b.dataset.prec === 'year') {
      st[side] = { y: p.y ?? cursor.y, m: null, d: null }; commit();
    } else if (b.dataset.prec === 'month') {
      st[side] = { y: p.y ?? cursor.y, m: p.m ?? cursor.m, d: null }; commit();
    } else if (b.dataset.act === 'clear') {
      st = { q: '', a: emptyPart(), b: emptyPart() }; side = 'a';
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); onChange?.();
    } else if (b.dataset.act === 'done') {
      close(); input.focus(); return;
    }
    render();
  });

  const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); input.focus(); } };
  const onScroll = () => position();
  function close() {
    pop.remove();
    document.removeEventListener('pointerdown', outside, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onScroll);
    anchor.closest('.modal')?.removeEventListener('scroll', onScroll);
    if (openPicker?.pop === pop) openPicker = null;
  }
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onScroll);
  anchor.closest('.modal')?.addEventListener('scroll', onScroll);
  openPicker = { input, pop, close };
  render();
}

export function closeDatePicker() { openPicker?.close(); }

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
