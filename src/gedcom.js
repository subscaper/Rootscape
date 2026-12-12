// GEDCOM 5.5 / 5.5.1 / 7 parser producing an index-based model.

const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const NOW_YEAR = new Date().getFullYear() + new Date().getMonth() / 12;

/** Decode file bytes, honouring BOMs (UTF-8 / UTF-16) and falling back to latin1. */
export function decodeGedcom(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Parse a GEDCOM date phrase into a fractional year. */
export function parseDate(raw) {
  if (!raw) return null;
  const upper = raw.toUpperCase();
  const cal = (/@#D([A-Z ]+)@/.exec(upper) || [])[1]?.trim() || '';
  // non-Gregorian calendars: shift years approximately (Julian ≈ Gregorian for our purposes)
  const shift = cal === 'HEBREW' ? -3760 : cal === 'FRENCH R' ? 1792 : 0;
  const s = upper.replace(/@#D[A-Z ]+@/g, ' ').trim();
  const re = /(?:\b(\d{1,2})\s+)?(?:\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[A-Z]*\.?\s+)?\b(\d{3,4})(?:\/\d{1,4})?\b/g;
  const vals = [];
  let m;
  while ((m = re.exec(s))) {
    const y = +m[3] + shift;
    const mo = shift ? 0 : m[2] ? MONTHS[m[2]] : 0;
    const d = m[1] ? +m[1] : 0;
    vals.push(y + (mo ? (mo - 1) / 12 + (d ? (d - 1) / 365 : 0.04) : 0.5));
  }
  if (!vals.length) return null;
  const range = vals.length > 1 && /\b(BET|FROM)\b/.test(s);
  const year = range ? (vals[0] + vals[1]) / 2 : vals[0];
  const approx = range || !!shift || /\b(ABT|ABOUT|EST|CAL|BEF|BEFORE|AFT|AFTER|INT|CIRCA)\b/.test(s);
  return { year, approx, text: prettyDate(s) };
}

function prettyDate(s) {
  return s
    .replace(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b/g, (mo) => MONTH_NAMES[MONTHS[mo] - 1])
    .replace(/\bABT\b|\bABOUT\b|\bCIRCA\b/g, 'c.')
    .replace(/\bEST\b/g, 'est.')
    .replace(/\bCAL\b/g, 'calc.')
    .replace(/\bBEF\b/g, 'before')
    .replace(/\bAFT\b/g, 'after')
    .replace(/\bBET\b/g, 'between')
    .replace(/\bAND\b/g, 'and')
    .replace(/\bFROM\b/g, 'from')
    .replace(/\bTO\b/g, 'to')
    .replace(/\bINT\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Turn raw text into a tree of {tag, xref, value, children}. */
function parseLines(text) {
  const root = { children: [] };
  const stack = [root];
  const lines = text.replace(/^﻿/, '').split(/\r\n|\r|\n/);
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(?:(@[^@]+@)\s+)?(\S+)(?: (.*))?$/.exec(line);
    if (!m) continue;
    const level = +m[1];
    const tag = m[3].toUpperCase();
    const value = m[4] ?? '';
    const parent = stack[Math.min(level, stack.length - 1)];
    if (tag === 'CONC' || tag === 'CONT') {
      parent.value = (parent.value || '') + (tag === 'CONT' ? '\n' : '') + value;
      continue;
    }
    const node = { tag, xref: m[2] || null, value, children: [] };
    parent.children.push(node);
    stack.length = Math.min(level, stack.length - 1) + 1;
    stack.push(node);
  }
  return root.children;
}

const child = (node, tag) => node.children.find((c) => c.tag === tag);
const childVal = (node, tag) => child(node, tag)?.value?.trim() || '';

function parseEvent(node, tags) {
  for (const tag of tags) {
    const ev = child(node, tag);
    if (!ev) continue;
    const date = parseDate(childVal(ev, 'DATE'));
    const place = childVal(ev, 'PLAC');
    const rawDate = childVal(ev, 'DATE');
    if (date || place || ev.value === 'Y' || tag === tags[0]) return { date, place, tag, rawDate, raw: ev };
  }
  return null;
}

function parseName(node) {
  const n = child(node, 'NAME');
  if (!n) return { given: '', surname: '', full: '' };
  const raw = n.value || '';
  const sm = /\/([^/]*)\//.exec(raw);
  let surname = childVal(n, 'SURN') || (sm ? sm[1].trim() : '');
  let given = childVal(n, 'GIVN') || raw.replace(/\/[^/]*\//, ' ').replace(/\s+/g, ' ').trim();
  if (!sm && !childVal(n, 'GIVN') && !surname) given = raw.trim();
  const suffix = sm ? raw.slice(raw.lastIndexOf('/') + 1).trim() : '';
  if (suffix && given.endsWith(suffix)) given = given.slice(0, -suffix.length).trim();
  const full = [given, surname, suffix].filter(Boolean).join(' ');
  return { given, surname, full };
}

/**
 * Parse GEDCOM text into { people, families }.
 * person: {idx, id, name, given, surname, sex, birth, death, occupation, famc:[famIdx], fams:[famIdx]}
 * family: {idx, id, husb, wife, children:[personIdx], marriage}
 */
export function parseGedcom(text) {
  const records = parseLines(text);
  const people = [];
  const families = [];
  const extra = records.filter((r) => !['INDI', 'FAM', 'HEAD', 'TRLR'].includes(r.tag));
  const header = records.find((r) => r.tag === 'HEAD') || null;
  let brokenRefs = 0;
  const pIndex = new Map();
  const fIndex = new Map();

  for (const rec of records) {
    if (rec.tag === 'INDI') {
      const name = parseName(rec);
      const sexRaw = childVal(rec, 'SEX').toUpperCase();
      const p = {
        idx: people.length,
        id: rec.xref || `I${people.length}`,
        name: name.full || '(Unknown)',
        given: name.given,
        surname: name.surname,
        sex: sexRaw === 'M' ? 'M' : sexRaw === 'F' ? 'F' : 'U',
        birth: parseEvent(rec, ['BIRT', 'CHR', 'BAPM']),
        death: parseEvent(rec, ['DEAT', 'BURI', 'CREM']),
        occupation: childVal(rec, 'OCCU'),
        raw: rec,
        _famc: rec.children.filter((c) => c.tag === 'FAMC').map((c) => c.value.trim()),
        _fams: rec.children.filter((c) => c.tag === 'FAMS').map((c) => c.value.trim()),
        famc: [],
        fams: [],
      };
      pIndex.set(p.id, p.idx);
      people.push(p);
    } else if (rec.tag === 'FAM') {
      const f = {
        idx: families.length,
        id: rec.xref || `F${families.length}`,
        _husb: childVal(rec, 'HUSB'),
        _wife: childVal(rec, 'WIFE'),
        _chil: rec.children.filter((c) => c.tag === 'CHIL').map((c) => c.value.trim()),
        marriage: parseEvent(rec, ['MARR']),
        raw: rec,
        husb: -1,
        wife: -1,
        children: [],
      };
      fIndex.set(f.id, f.idx);
      families.push(f);
    }
  }

  const addUnique = (arr, v) => { if (v >= 0 && !arr.includes(v)) arr.push(v); };
  for (const f of families) {
    f.husb = pIndex.get(f._husb) ?? -1;
    f.wife = pIndex.get(f._wife) ?? -1;
    if (f._husb && f.husb < 0) brokenRefs++;
    if (f._wife && f.wife < 0) brokenRefs++;
    for (const c of f._chil) { const ci = pIndex.get(c) ?? -1; if (ci < 0) brokenRefs++; addUnique(f.children, ci); }
  }
  // Merge links declared only on the individual side.
  for (const p of people) {
    for (const fid of p._famc) { const fi = fIndex.get(fid); if (fi !== undefined) addUnique(families[fi].children, p.idx); else brokenRefs++; }
    for (const fid of p._fams) {
      const fi = fIndex.get(fid);
      if (fi === undefined) { brokenRefs++; continue; }
      const f = families[fi];
      if (f.husb === p.idx || f.wife === p.idx) continue;
      if (p.sex === 'F' && f.wife < 0) f.wife = p.idx;
      else if (f.husb < 0) f.husb = p.idx;
      else if (f.wife < 0) f.wife = p.idx;
    }
  }
  for (const f of families) {
    if (f.husb >= 0) addUnique(people[f.husb].fams, f.idx);
    if (f.wife >= 0) addUnique(people[f.wife].fams, f.idx);
    for (const c of f.children) addUnique(people[c].famc, f.idx);
    delete f._husb; delete f._wife; delete f._chil;
  }
  for (const p of people) { delete p._famc; delete p._fams; }
  const headerInfo = {
    source: header ? [childVal(header, 'SOUR'), childVal(child(header, 'SOUR') || { children: [] }, 'NAME')].filter(Boolean).join(' · ') : '',
    version: header ? childVal(child(header, 'GEDC') || { children: [] }, 'VERS') : '',
    charset: header ? childVal(header, 'CHAR') : '',
  };
  return { people, families, extra, headerInfo, brokenRefs };
}

/**
 * Fill in birth (by) and death (dy) years for everyone, flagging estimates.
 * Uses relatives first, then the generation average.
 */
export function estimateDates(model, gen) {
  const { people, families } = model;
  for (const p of people) {
    p.by = p.birth?.date?.year ?? null;
    p.byEst = p.by == null;
    p.dy = p.death?.date?.year ?? null;
    p.dyEst = false;
    p.living = false;
  }
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const p of people) {
      if (p.by != null) continue;
      const c = [];
      for (const fi of p.fams) {
        const f = families[fi];
        const sp = f.husb === p.idx ? f.wife : f.husb;
        if (sp >= 0 && people[sp].by != null && !people[sp].byEst) c.push(people[sp].by + (p.sex === 'M' ? 2 : -2));
        if (f.marriage?.date) c.push(f.marriage.date.year - 25);
        for (const k of f.children) if (people[k].by != null) c.push(people[k].by - 30);
      }
      for (const fi of p.famc) {
        const f = families[fi];
        for (const par of [f.husb, f.wife]) if (par >= 0 && people[par].by != null) c.push(people[par].by + 30);
        for (const s of f.children) if (s !== p.idx && people[s].by != null && !people[s].byEst) c.push(people[s].by);
      }
      if (p.dy != null) c.push(p.dy - 60);
      if (c.length) { p.by = avg(c); changed = true; }
    }
    if (!changed) break;
  }
  // Generation fallback.
  const genSum = new Map();
  for (const p of people) {
    if (p.by == null) continue;
    const g = gen[p.idx];
    const e = genSum.get(g) || [0, 0];
    e[0] += p.by; e[1]++;
    genSum.set(g, e);
  }
  for (const p of people) {
    if (p.by != null) continue;
    const e = genSum.get(gen[p.idx]);
    if (e) p.by = e[0] / e[1];
    else {
      // walk generations to extrapolate
      let best = null;
      for (const [g, [s, n]] of genSum) {
        const guess = s / n + (gen[p.idx] - g) * 30;
        if (best == null || Math.abs(g - gen[p.idx]) < best.d) best = { d: Math.abs(g - gen[p.idx]), v: guess };
      }
      p.by = best ? best.v : 1900;
    }
  }
  for (const p of people) {
    if (p.dy == null) {
      const hasDeathTag = !!p.death;
      if (!hasDeathTag && p.by > NOW_YEAR - 100) {
        p.dy = NOW_YEAR; p.living = true;
      } else {
        p.dy = Math.min(p.by + 70, NOW_YEAR); p.dyEst = true;
      }
    }
    if (p.dy < p.by) p.dy = p.by + 0.5;
  }
}

export function lifespanText(p) {
  const b = p.birth?.date ? Math.floor(p.birth.date.year) : null;
  const d = p.death?.date ? Math.floor(p.death.date.year) : null;
  const bs = b != null ? `${p.birth.date.approx ? 'c.' : ''}${b}` : '?';
  if (p.living) return `b. ${bs}`;
  const ds = d != null ? `${p.death.date.approx ? 'c.' : ''}${d}` : '?';
  if (b == null && d == null) return '';
  return `${bs} – ${ds}`;
}
