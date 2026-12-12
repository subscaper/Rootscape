// Gramps XML importer (.gramps = gzipped XML, .gpkg = tar.gz package containing data.gramps).
// Produces the same model shape as parseGedcom so the rest of the app is format-agnostic.
import { parseDate } from './gedcom.js';

// ---------------- minimal XML parser (works in browser and Node) ----------------
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decodeEntities = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
  }
  return ENT[e] ?? m;
});
const local = (name) => name.slice(name.indexOf(':') + 1);

export function parseXml(text) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  const attrRe = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) {
      const name = local(m[2]);
      // pop to the matching element (tolerates minor malformation)
      for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
    } else if (m[3]) {
      const el = { name: local(m[3]), attrs: {}, children: [], text: '' };
      let a;
      attrRe.lastIndex = 0;
      while ((a = attrRe.exec(m[4] || ''))) el.attrs[local(a[1])] = decodeEntities(a[2] ?? a[3] ?? '');
      top.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] !== undefined) {
      top.text += decodeEntities(m[6]);
    }
  }
  return root;
}

const kids = (el, name) => (el ? el.children.filter((c) => c.name === name) : []);
const kid = (el, name) => el?.children.find((c) => c.name === name);
const txt = (el) => (el?.text || '').trim();

export function looksLikeGrampsXml(text) {
  return /<database[\s>]/.test(text.slice(0, 4000)) && /gramps/i.test(text.slice(0, 4000));
}

// ---------------- dates ----------------
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// Approximate conversion of other calendars' years to Gregorian years.
const TO_GREGORIAN = {
  Islamic: (y) => Math.round(622 + y * 0.970229),
  Hebrew: (y) => y - 3760,
  Persian: (y) => y + 621,
  French: (y) => y + 1792,
};

/** Gramps ISO-ish date ("1850-03-12", "1850-03", "1850") → GEDCOM date, honouring the calendar. */
function isoToGed(v, cal) {
  const m = /^(-?\d{1,4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/.exec(v || '');
  if (!m) return '';
  const y = +m[1], mo = +(m[2] || 0), d = +(m[3] || 0);
  if (!y) return '';
  if (cal && TO_GREGORIAN[cal]) return `${TO_GREGORIAN[cal](y)}`; // day/month don't map cleanly
  const s = [d && mo ? d : '', mo ? MON[mo - 1] : '', y].filter(Boolean).join(' ');
  return cal === 'Julian' ? `@#DJULIAN@ ${s}` : s;
}
const approxCal = (cal) => !!(cal && TO_GREGORIAN[cal]);

/** Convert a Gramps <event> date element to a GEDCOM date phrase. */
function grampsDate(ev) {
  const dv = kid(ev, 'dateval');
  const dr = kid(ev, 'daterange');
  const ds = kid(ev, 'datespan');
  const dstr = kid(ev, 'datestr');
  let out = '';
  let a;
  if (dv) {
    a = dv.attrs;
    out = isoToGed(a.val, a.cformat);
    const pre = { before: 'BEF', after: 'AFT', about: 'ABT' }[a.type];
    const q = { estimated: 'EST', calculated: 'CAL' }[a.quality];
    if (out && pre) out = `${pre} ${out}`;
    else if (out && q) out = `${q} ${out}`;
    else if (out && approxCal(a.cformat)) out = `ABT ${out}`;
  } else if (dr) {
    const s = isoToGed(dr.attrs.start, dr.attrs.cformat), e = isoToGed(dr.attrs.stop, dr.attrs.cformat);
    out = s && e ? `BET ${s} AND ${e}` : s ? `AFT ${s}` : e ? `BEF ${e}` : '';
  } else if (ds) {
    const s = isoToGed(ds.attrs.start, ds.attrs.cformat), e = isoToGed(ds.attrs.stop, ds.attrs.cformat);
    out = s && e ? `FROM ${s} TO ${e}` : s ? `FROM ${s}` : e ? `TO ${e}` : '';
  } else if (dstr) {
    out = (dstr.attrs.val || '').toUpperCase();
  }
  return out;
}

// ---------------- import ----------------
export function parseGrampsXml(text) {
  const doc = parseXml(text);
  const db = kid(doc, 'database') || doc;
  const header = kid(db, 'header');
  const created = kid(header, 'created');

  // places: build "Name, Parent, Grandparent" titles
  const placeEls = new Map(kids(kid(db, 'places'), 'placeobj').map((p) => [p.attrs.handle, p]));
  const placeCache = new Map();
  const placeTitle = (h, depth = 0) => {
    if (!h || depth > 12) return '';
    if (placeCache.has(h)) return placeCache.get(h);
    const p = placeEls.get(h);
    if (!p) return '';
    const own = kid(p, 'pname')?.attrs.value || txt(kid(p, 'ptitle')) || p.attrs.title || '';
    const ptitle = txt(kid(p, 'ptitle'));
    let title;
    if (ptitle && !kid(p, 'placeref')) title = ptitle;
    else {
      const parent = placeTitle(kid(p, 'placeref')?.attrs.hlink, depth + 1);
      title = [own, parent].filter(Boolean).join(', ');
    }
    placeCache.set(h, title);
    return title;
  };

  const events = new Map();
  for (const ev of kids(kid(db, 'events'), 'event')) {
    events.set(ev.attrs.handle, {
      type: txt(kid(ev, 'type')),
      rawDate: grampsDate(ev),
      place: placeTitle(kid(ev, 'place')?.attrs.hlink),
      description: txt(kid(ev, 'description')),
    });
  }
  const mkEvent = (e, tag) => {
    if (!e) return null;
    return { tag, rawDate: e.rawDate, date: parseDate(e.rawDate), place: e.place, raw: null, ...(e.rawDate || e.place ? {} : { flag: true }) };
  };

  const people = [];
  const pIndex = new Map();
  const usedIds = new Set();
  const uniqueId = (gid, prefix, n) => {
    let base = (gid || `${prefix}${n}`).replace(/[^\w]/g, '') || `${prefix}${n}`;
    let id = `@${base}@`, k = 1;
    while (usedIds.has(id)) id = `@${base}_${k++}@`;
    usedIds.add(id);
    return id;
  };

  for (const el of kids(kid(db, 'people'), 'person')) {
    const names = kids(el, 'name');
    const nm = names.find((n) => !n.attrs.alt || n.attrs.alt === '0') || names[0];
    const surnames = kids(nm, 'surname');
    const surname = txt(surnames.find((s) => s.attrs.prim === '1') || surnames[0]) || txt(kid(nm, 'last'));
    const given = txt(kid(nm, 'first'));
    const suffix = txt(kid(nm, 'suffix'));
    const g = txt(kid(el, 'gender')).toUpperCase();
    const evs = kids(el, 'eventref')
      .filter((r) => !r.attrs.role || r.attrs.role === 'Primary')
      .map((r) => events.get(r.attrs.hlink))
      .filter(Boolean);
    const find = (...types) => { for (const t of types) { const e = evs.find((x) => x.type === t); if (e) return [e, t]; } return [null, null]; };
    const [b, bt] = find('Birth', 'Baptism', 'Christening');
    const [d, dt] = find('Death', 'Burial', 'Cremation');
    const occ = evs.find((x) => x.type === 'Occupation');
    const TAG = { Birth: 'BIRT', Baptism: 'BAPM', Christening: 'CHR', Death: 'DEAT', Burial: 'BURI', Cremation: 'CREM' };
    const p = {
      idx: people.length,
      id: uniqueId(el.attrs.id, 'I', people.length + 1),
      name: [given, surname, suffix].filter(Boolean).join(' ') || '(Unknown)',
      given, surname,
      sex: g === 'M' ? 'M' : g === 'F' ? 'F' : 'U',
      birth: mkEvent(b, TAG[bt]),
      death: mkEvent(d, TAG[dt]),
      occupation: occ ? occ.description || '' : '',
      raw: null, famc: [], fams: [],
    };
    pIndex.set(el.attrs.handle, p.idx);
    people.push(p);
  }

  const families = [];
  let brokenRefs = 0;
  const ref = (h) => {
    if (!h) return -1;
    const i = pIndex.get(h);
    if (i === undefined) { brokenRefs++; return -1; }
    return i;
  };
  for (const el of kids(kid(db, 'families'), 'family')) {
    const f = {
      idx: families.length,
      id: uniqueId(el.attrs.id, 'F', families.length + 1),
      husb: ref(kid(el, 'father')?.attrs.hlink),
      wife: ref(kid(el, 'mother')?.attrs.hlink),
      children: [],
      marriage: null,
      raw: null,
    };
    for (const c of kids(el, 'childref')) { const ci = ref(c.attrs.hlink); if (ci >= 0 && !f.children.includes(ci)) f.children.push(ci); }
    const marr = kids(el, 'eventref').map((r) => events.get(r.attrs.hlink)).find((e) => e && e.type === 'Marriage');
    if (marr) f.marriage = mkEvent(marr, 'MARR');
    families.push(f);
  }
  for (const f of families) {
    if (f.husb >= 0) people[f.husb].fams.push(f.idx);
    if (f.wife >= 0) people[f.wife].fams.push(f.idx);
    for (const c of f.children) people[c].famc.push(f.idx);
  }

  const version = (db.attrs.xmlns || '').match(/xml\/([\d.]+)/)?.[1] || '';
  return {
    people, families, extra: [], brokenRefs,
    headerInfo: {
      source: ['Gramps', kid(header, 'created')?.attrs.version].filter(Boolean).join(' '),
      version: version ? `Gramps XML ${version}` : 'Gramps XML',
      charset: 'UTF-8',
      created: created?.attrs.date || '',
    },
  };
}

// ---------------- container formats ----------------
export const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
export const isTar = (b) => b.length > 262 && String.fromCharCode(...b.subarray(257, 262)) === 'ustar';

/** Return the bytes of the first tar entry whose name matches `test`. */
export function untarFind(b, test) {
  let off = 0;
  const dec = new TextDecoder();
  while (off + 512 <= b.length) {
    const hdr = b.subarray(off, off + 512);
    if (hdr.every((x) => x === 0)) break;
    const name = dec.decode(hdr.subarray(0, 100)).replace(/\0.*$/s, '');
    const prefix = dec.decode(hdr.subarray(345, 500)).replace(/\0.*$/s, '');
    const size = parseInt(dec.decode(hdr.subarray(124, 136)).replace(/\0.*$/s, '').trim() || '0', 8);
    const full = prefix ? `${prefix}/${name}` : name;
    const start = off + 512;
    if (test(full)) return b.subarray(start, start + size);
    off = start + Math.ceil(size / 512) * 512;
  }
  return null;
}
