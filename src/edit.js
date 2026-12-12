// Model editing operations, undo/redo history and GEDCOM serialisation.
import { parseDate } from './gedcom.js';

// ---------- snapshots ----------
const cloneEvent = (e) => (e ? { ...e, date: e.date ? { ...e.date } : null } : null);
export function snapshot(model) {
  return {
    people: model.people.map((p) => ({ ...p, birth: cloneEvent(p.birth), death: cloneEvent(p.death), famc: [...p.famc], fams: [...p.fams] })),
    families: model.families.map((f) => ({ ...f, children: [...f.children], marriage: cloneEvent(f.marriage) })),
    extra: model.extra,
  };
}

export class History {
  constructor(limit = 100) { this.undoStack = []; this.redoStack = []; this.limit = limit; }
  push(model, label, extra) {
    this.undoStack.push({ snap: snapshot(model), label, extra });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0;
  }
  undo(model, extraNow) {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.redoStack.push({ snap: snapshot(model), label: e.label, extra: extraNow });
    return e;
  }
  redo(model, extraNow) {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.undoStack.push({ snap: snapshot(model), label: e.label, extra: extraNow });
    return e;
  }
  clear() { this.undoStack.length = 0; this.redoStack.length = 0; }
}

// ---------- helpers ----------
const addUnique = (arr, v) => { if (!arr.includes(v)) arr.push(v); };
const remove = (arr, v) => { const i = arr.indexOf(v); if (i >= 0) arr.splice(i, 1); };

function nextId(list, prefix) {
  let max = 0;
  for (const x of list) {
    const m = /(\d+)/.exec(x.id);
    if (m) max = Math.max(max, +m[1]);
  }
  return `@${prefix}${max + 1}@`;
}

export function parentsOf(model, i) {
  const out = [];
  for (const fi of model.people[i].famc) {
    const f = model.families[fi];
    if (f.husb >= 0) out.push(f.husb);
    if (f.wife >= 0) out.push(f.wife);
  }
  return out;
}

export function spousesOf(model, i) {
  const out = [];
  for (const fi of model.people[i].fams) {
    const f = model.families[fi];
    const s = f.husb === i ? f.wife : f.husb;
    if (s >= 0) out.push(s);
  }
  return out;
}

export function childrenOf(model, i) {
  const out = [];
  for (const fi of model.people[i].fams) for (const c of model.families[fi].children) addUnique(out, c);
  return out;
}

export function siblingsOf(model, i) {
  const out = [];
  for (const fi of model.people[i].famc) for (const c of model.families[fi].children) if (c !== i) addUnique(out, c);
  return out;
}

export function ancestorsOf(model, i) {
  const seen = new Set();
  const stack = [i];
  while (stack.length) {
    const p = stack.pop();
    for (const q of parentsOf(model, p)) if (!seen.has(q)) { seen.add(q); stack.push(q); }
  }
  return seen;
}

export function descendantsOf(model, i) {
  const seen = new Set();
  const stack = [i];
  while (stack.length) {
    const p = stack.pop();
    for (const q of childrenOf(model, p)) if (!seen.has(q)) { seen.add(q); stack.push(q); }
  }
  return seen;
}

function newFamily(model) {
  const f = { idx: model.families.length, id: nextId(model.families, 'F'), husb: -1, wife: -1, children: [], marriage: null, raw: null };
  model.families.push(f);
  return f;
}

/** Drop families that no longer join anybody, then reindex. */
function cleanup(model) {
  const keep = model.families.filter((f) => {
    const nPar = (f.husb >= 0) + (f.wife >= 0);
    return f.children.length > 0 ? nPar + f.children.length > 1 : nPar === 2;
  });
  if (keep.length === model.families.length) return;
  const map = new Map(keep.map((f, k) => [f.idx, k]));
  keep.forEach((f, k) => { f.idx = k; });
  model.families = keep;
  for (const p of model.people) {
    p.famc = p.famc.filter((fi) => map.has(fi)).map((fi) => map.get(fi));
    p.fams = p.fams.filter((fi) => map.has(fi)).map((fi) => map.get(fi));
  }
}

// ---------- operations (each returns an error string or null) ----------
export function canLink(model, kind, a, b) {
  if (a === b) return 'A person cannot be related to themselves.';
  if (kind === 'parent') { // a becomes parent of b
    if (parentsOf(model, b).includes(a)) return 'Already a parent.';
    if (ancestorsOf(model, a).has(b)) return 'That would make someone their own ancestor.';
    if (parentsOf(model, b).length >= 2) return 'This person already has two parents.';
  } else if (kind === 'child') {
    return canLink(model, 'parent', b, a);
  } else if (kind === 'spouse') {
    if (spousesOf(model, a).includes(b)) return 'Already partners.';
    if (ancestorsOf(model, a).has(b) || descendantsOf(model, a).has(b)) return 'Cannot partner with a direct ancestor or descendant.';
  } else if (kind === 'sibling') {
    if (siblingsOf(model, a).includes(b)) return 'Already siblings.';
    if (ancestorsOf(model, a).has(b) || descendantsOf(model, a).has(b)) return 'Cannot be siblings with a direct ancestor or descendant.';
  }
  return null;
}

export function linkParent(model, parent, child) {
  const P = model.people[parent], C = model.people[child];
  const role = P.sex === 'F' ? 'wife' : 'husb';
  const other = role === 'wife' ? 'husb' : 'wife';
  // fill an empty slot in an existing parent family
  let f = C.famc.map((fi) => model.families[fi]).find((fam) => fam[role] < 0) ||
          C.famc.map((fi) => model.families[fi]).find((fam) => fam[other] < 0);
  if (f) {
    const slot = f[role] < 0 ? role : other;
    f[slot] = parent;
    addUnique(P.fams, f.idx);
    return;
  }
  // reuse the parent's single-parent family if there is one
  f = P.fams.map((fi) => model.families[fi]).find((fam) => fam[other] < 0);
  if (!f) {
    f = newFamily(model);
    f[role] = parent;
    addUnique(P.fams, f.idx);
  }
  addUnique(f.children, child);
  addUnique(C.famc, f.idx);
}

export function linkSpouse(model, a, b) {
  const A = model.people[a], B = model.people[b];
  let [h, w] = A.sex === 'F' && B.sex !== 'F' ? [b, a] : [a, b];
  // join a single-parent family of either partner if one exists
  let f = A.fams.map((fi) => model.families[fi]).find((fam) => (fam.husb === a && fam.wife < 0) || (fam.wife === a && fam.husb < 0));
  if (f) {
    if (f.husb < 0) f.husb = b; else f.wife = b;
  } else {
    f = newFamily(model);
    f.husb = h; f.wife = w;
  }
  addUnique(A.fams, f.idx);
  addUnique(B.fams, f.idx);
}

export function linkSibling(model, a, b) {
  const A = model.people[a], B = model.people[b];
  let f = A.famc[0] !== undefined ? model.families[A.famc[0]] : B.famc[0] !== undefined ? model.families[B.famc[0]] : null;
  if (!f) {
    f = newFamily(model);
  }
  addUnique(f.children, a); addUnique(A.famc, f.idx);
  addUnique(f.children, b); addUnique(B.famc, f.idx);
}

export function unlink(model, a, b) {
  for (const f of model.families) {
    const pars = [f.husb, f.wife];
    if (pars.includes(a) && f.children.includes(b)) { remove(f.children, b); remove(model.people[b].famc, f.idx); }
    if (pars.includes(b) && f.children.includes(a)) { remove(f.children, a); remove(model.people[a].famc, f.idx); }
    if (pars.includes(a) && pars.includes(b)) {
      // split partners: b leaves this family
      if (f.husb === b) f.husb = -1; else f.wife = -1;
      remove(model.people[b].fams, f.idx);
    }
    if (f.children.includes(a) && f.children.includes(b) && f.husb < 0 && f.wife < 0) {
      remove(f.children, b); remove(model.people[b].famc, f.idx);
    }
  }
  cleanup(model);
}

export function addPerson(model, { given = 'New', surname = '', sex = 'U' } = {}) {
  const p = {
    idx: model.people.length, id: nextId(model.people, 'I'),
    name: [given, surname].filter(Boolean).join(' '), given, surname, sex,
    birth: null, death: null, occupation: '', raw: null, famc: [], fams: [],
  };
  model.people.push(p);
  return p.idx;
}

export function deletePerson(model, i) {
  for (const f of model.families) {
    if (f.husb === i) f.husb = -1;
    if (f.wife === i) f.wife = -1;
    remove(f.children, i);
  }
  model.people.splice(i, 1);
  model.people.forEach((p, k) => { p.idx = k; });
  const fix = (v) => (v > i ? v - 1 : v);
  for (const f of model.families) {
    f.husb = fix(f.husb); f.wife = fix(f.wife);
    f.children = f.children.map(fix);
  }
  cleanup(model);
}

function makeEvent(prev, tag, dateText, place) {
  dateText = (dateText || '').trim();
  place = (place || '').trim();
  if (!dateText && !place) return prev && prev.raw && !prev.rawDate && !prev.place ? prev : null;
  const rawDate = dateText.toUpperCase();
  return { ...(prev || {}), tag: prev?.tag || tag, rawDate, date: parseDate(rawDate), place };
}

export function updatePerson(model, i, v) {
  const p = model.people[i];
  p.given = v.given.trim();
  p.surname = v.surname.trim();
  p.name = [p.given, p.surname].filter(Boolean).join(' ') || '(Unknown)';
  p.sex = v.sex;
  p.birth = makeEvent(p.birth, 'BIRT', v.birthDate, v.birthPlace);
  p.death = makeEvent(p.death, 'DEAT', v.deathDate, v.deathPlace);
  if (v.deceased && !p.death) p.death = { tag: 'DEAT', rawDate: '', date: null, place: '', flag: true };
  if (!v.deceased && p.death && !p.death.date && !p.death.place) p.death = null;
  p.occupation = v.occupation.trim();
}

// ---------- serialisation ----------
function writeLine(out, level, tag, value, xref) {
  const parts = String(value ?? '').split('\n');
  out.push(`${level}${xref ? ` ${xref}` : ''} ${tag}${parts[0] ? ` ${parts[0]}` : ''}`);
  for (const p of parts.slice(1)) out.push(`${level + 1} CONT${p ? ` ${p}` : ''}`);
}

function writeNode(out, node, level) {
  writeLine(out, level, node.tag, node.value, node.xref);
  for (const c of node.children) writeNode(out, c, level + 1);
}

function writeEvent(out, ev) {
  if (!ev) return;
  writeLine(out, 1, ev.tag, ev.rawDate || ev.place ? '' : 'Y');
  if (ev.rawDate) writeLine(out, 2, 'DATE', ev.rawDate);
  if (ev.place) writeLine(out, 2, 'PLAC', ev.place);
  if (ev.raw) for (const c of ev.raw.children) if (c.tag !== 'DATE' && c.tag !== 'PLAC') writeNode(out, c, 2);
}

export function toGedcom(model) {
  const out = [];
  out.push('0 HEAD', '1 SOUR ROOTSCAPE', '2 NAME Rootscape 3D Family Tree', '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8');
  const fid = (fi) => model.families[fi].id;
  for (const p of model.people) {
    writeLine(out, 0, 'INDI', '', p.id);
    const nameNode = p.raw?.children.find((c) => c.tag === 'NAME');
    writeLine(out, 1, 'NAME', `${p.given}${p.surname || nameNode ? ` /${p.surname}/` : ''}`.trim());
    if (p.given) writeLine(out, 2, 'GIVN', p.given);
    if (p.surname) writeLine(out, 2, 'SURN', p.surname);
    if (nameNode) for (const c of nameNode.children) if (c.tag !== 'GIVN' && c.tag !== 'SURN') writeNode(out, c, 2);
    writeLine(out, 1, 'SEX', p.sex);
    writeEvent(out, p.birth);
    writeEvent(out, p.death);
    if (p.occupation) writeLine(out, 1, 'OCCU', p.occupation);
    for (const fi of p.famc) writeLine(out, 1, 'FAMC', fid(fi));
    for (const fi of p.fams) writeLine(out, 1, 'FAMS', fid(fi));
    if (p.raw) {
      let skippedName = false, skippedOcc = false;
      for (const c of p.raw.children) {
        if (c.tag === 'NAME' && !skippedName) { skippedName = true; continue; }
        if (c.tag === 'OCCU' && !skippedOcc) { skippedOcc = true; continue; }
        if (['SEX', 'FAMC', 'FAMS'].includes(c.tag)) continue;
        if (c === p.birth?.raw || c === p.death?.raw) continue;
        if (!p.birth && ['BIRT'].includes(c.tag)) continue;
        if (!p.death && ['DEAT'].includes(c.tag)) continue;
        writeNode(out, c, 1);
      }
    }
  }
  for (const f of model.families) {
    writeLine(out, 0, 'FAM', '', f.id);
    if (f.husb >= 0) writeLine(out, 1, 'HUSB', model.people[f.husb].id);
    if (f.wife >= 0) writeLine(out, 1, 'WIFE', model.people[f.wife].id);
    for (const c of f.children) writeLine(out, 1, 'CHIL', model.people[c].id);
    if (f.raw) {
      for (const c of f.raw.children) if (!['HUSB', 'WIFE', 'CHIL'].includes(c.tag)) writeNode(out, c, 1);
    } else if (f.marriage) {
      writeEvent(out, f.marriage);
    }
  }
  for (const r of model.extra || []) writeNode(out, r, 0);
  out.push('0 TRLR');
  return out.join('\n') + '\n';
}
