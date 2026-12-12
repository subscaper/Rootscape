// Rootscape server: static UI + REST API over GEDCOM files in DATA_DIR.
// Zero dependencies — Node 20+.
import http from 'node:http';
import fs from 'node:fs/promises';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseGedcom, decodeGedcom, lifespanText } from '../src/gedcom.js';
import { computeGenerations } from '../src/layout.js';
import { estimateDates } from '../src/gedcom.js';
import * as E from '../src/edit.js';
import { loadFamilyFile, gedName } from '../src/importers.js';
import zlib from 'node:zlib';

const gunzip = (u8) => new Uint8Array(zlib.gunzipSync(u8));
/** Accept GEDCOM, Gramps XML (.gramps) or Gramps package (.gpkg) bytes; always yields GEDCOM. */
async function toStoredGedcom(buf) {
  try {
    return await loadFamilyFile(buf, { gunzip });
  } catch (e) {
    throw new HttpError(422, e.message);
  }
}

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = +(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || path.join(ROOT, 'dist'));
const API_TOKEN = process.env.API_TOKEN || '';
const CORS_ORIGIN = process.env.CORS_ORIGIN || '';
const MAX_BODY = 200 * 1024 * 1024;
const LAYOUT_DIR = path.join(DATA_DIR, '.layouts');
const VERSION = '1.0.0';

mkdirSync(LAYOUT_DIR, { recursive: true });

// ---------------- helpers ----------------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.ged': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json',
};

function send(res, status, body, headers = {}) {
  const isJson = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
  const data = isJson ? JSON.stringify(body, null, 2) : body;
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    ...headers,
  });
  res.end(data);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'Body must be valid JSON'); }
}

function safeName(name) {
  const n = decodeURIComponent(name || '');
  if (!/^[\w.\- ()]+\.ged$/i.test(n) || n.startsWith('.')) throw new HttpError(400, 'File names must end in .ged and contain only letters, numbers, spaces and . - _ ( )');
  return n;
}

const etagOf = (buf) => `"${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 20)}"`;
const filePath = (name) => path.join(DATA_DIR, name);
const layoutPath = (name) => path.join(LAYOUT_DIR, `${name}.json`);
const cleanId = (id) => String(id).replace(/@/g, '');
const findPerson = (m, id) => {
  const want = cleanId(decodeURIComponent(id));
  const i = m.people.findIndex((p) => cleanId(p.id) === want);
  if (i < 0) throw new HttpError(404, `No person with id ${want}`);
  return i;
};

// Per-file write lock so concurrent API writes don't clobber each other.
const locks = new Map();
function withLock(name, fn) {
  const prev = locks.get(name) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(name, next.catch(() => {}));
  return next;
}

async function loadTree(name) {
  let buf;
  try { buf = await fs.readFile(filePath(name)); } catch { throw new HttpError(404, `No file named ${name}`); }
  const model = parseGedcom(decodeGedcom(buf));
  const gen = computeGenerations(model);
  estimateDates(model, gen);
  return { model, gen, etag: etagOf(buf) };
}

async function writeTree(name, model) {
  const text = E.toGedcom(model);
  const buf = Buffer.from(text, 'utf8');
  await writeAtomic(filePath(name), buf);
  return etagOf(buf);
}

async function writeAtomic(p, buf) {
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, buf);
  await fs.rename(tmp, p);
}

/** Wrap a mutation: lock → load → check If-Match → mutate → save. */
function mutate(req, name, fn) {
  return withLock(name, async () => {
    const tree = await loadTree(name);
    const ifMatch = req.headers['if-match'];
    if (ifMatch && ifMatch !== tree.etag) throw new HttpError(412, 'File has changed (ETag mismatch)');
    const result = await fn(tree.model);
    const etag = await writeTree(name, tree.model);
    return { result, etag, model: tree.model };
  });
}

// ---------------- JSON views ----------------
function eventJson(e) {
  if (!e) return null;
  return { date: e.rawDate || null, year: e.date ? Math.floor(e.date.year) : null, approximate: !!e.date?.approx, place: e.place || null };
}

function personSummary(m, i, gen) {
  const p = m.people[i];
  return {
    id: cleanId(p.id), name: p.name, sex: p.sex, lifespan: lifespanText(p) || null,
    birthYear: p.birth?.date ? Math.floor(p.birth.date.year) : null,
    deathYear: p.death?.date ? Math.floor(p.death.date.year) : null,
    generation: gen ? gen[i] + 1 : undefined,
  };
}

function personJson(m, i, gen) {
  const p = m.people[i];
  const ids = (list) => list.map((j) => cleanId(m.people[j].id));
  return {
    id: cleanId(p.id), name: p.name, given: p.given, surname: p.surname, sex: p.sex,
    birth: eventJson(p.birth), death: eventJson(p.death), occupation: p.occupation || null,
    living: !!p.living, generation: gen ? gen[i] + 1 : undefined,
    estimated: { birthYear: p.by != null ? Math.round(p.by) : null, deathYear: p.living ? null : p.dy != null ? Math.round(p.dy) : null, birthIsEstimate: !!p.byEst, deathIsEstimate: !!p.dyEst },
    parents: ids(E.parentsOf(m, i)), spouses: ids(E.spousesOf(m, i)), children: ids(E.childrenOf(m, i)), siblings: ids(E.siblingsOf(m, i)),
  };
}

function familyJson(m, f) {
  const id = (j) => (j >= 0 ? cleanId(m.people[j].id) : null);
  return { id: cleanId(f.id), husband: id(f.husb), wife: id(f.wife), children: f.children.map(id), marriage: eventJson(f.marriage) };
}

function stats(m, gen) {
  const sex = { M: 0, F: 0, U: 0 };
  let maxG = 0, living = 0;
  const years = [];
  for (const p of m.people) {
    sex[p.sex]++;
    if (p.living) living++;
    if (p.birth?.date) years.push(p.birth.date.year);
  }
  for (const g of gen) maxG = Math.max(maxG, g);
  const surnames = new Map();
  for (const p of m.people) if (p.surname) surnames.set(p.surname, (surnames.get(p.surname) || 0) + 1);
  return {
    people: m.people.length, families: m.families.length, generations: m.people.length ? maxG + 1 : 0,
    sex: { male: sex.M, female: sex.F, unknown: sex.U }, living,
    birthYears: years.length ? { earliest: Math.floor(Math.min(...years)), latest: Math.floor(Math.max(...years)) } : null,
    topSurnames: [...surnames].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([surname, count]) => ({ surname, count })),
    header: m.headerInfo, brokenReferences: m.brokenRefs,
  };
}

const PERSON_FIELDS = ['given', 'surname', 'sex', 'birthDate', 'birthPlace', 'deathDate', 'deathPlace', 'occupation', 'deceased'];
function applyPersonFields(m, i, body, partial) {
  const p = m.people[i];
  const cur = {
    given: p.given, surname: p.surname, sex: p.sex,
    birthDate: p.birth?.rawDate || '', birthPlace: p.birth?.place || '',
    deathDate: p.death?.rawDate || '', deathPlace: p.death?.place || '',
    occupation: p.occupation || '', deceased: !!p.death,
  };
  const v = partial ? { ...cur } : { ...cur, given: '', surname: '', sex: 'U', birthDate: '', birthPlace: '', deathDate: '', deathPlace: '', occupation: '', deceased: false };
  for (const k of PERSON_FIELDS) if (body[k] !== undefined) v[k] = body[k] === null ? (k === 'deceased' ? false : '') : body[k];
  if (body.name !== undefined && body.given === undefined && body.surname === undefined) {
    const m2 = /^(.*?)\s*\/([^/]*)\/\s*$/.exec(body.name) || /^(.*)\s+(\S+)$/.exec(body.name.trim());
    if (m2) { v.given = m2[1]; v.surname = m2[2]; } else { v.given = body.name; v.surname = ''; }
  }
  v.sex = String(v.sex || 'U').toUpperCase();
  if (!['M', 'F', 'U'].includes(v.sex)) throw new HttpError(400, 'sex must be M, F or U');
  for (const k of ['given', 'surname', 'birthDate', 'birthPlace', 'deathDate', 'deathPlace', 'occupation']) v[k] = String(v[k] ?? '');
  v.deceased = !!v.deceased || !!v.deathDate.trim() || !!v.deathPlace.trim();
  E.updatePerson(m, i, v);
}

function query(url) { return Object.fromEntries(url.searchParams); }
const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// ---------------- routes ----------------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}/?$`);
  routes.push({ method, re, keys, handler });
};

route('GET', '/api', () => ({ name: 'Rootscape API', version: VERSION, docs: 'See README.md#rest-api' }));
route('GET', '/api/health', () => ({ ok: true, version: VERSION, dataDir: DATA_DIR }));

// --- files ---
route('GET', '/api/files', async () => {
  const names = (await fs.readdir(DATA_DIR)).filter((n) => /\.ged$/i.test(n) && !n.startsWith('.'));
  const files = await Promise.all(names.map(async (name) => {
    const st = await fs.stat(filePath(name));
    const text = await fs.readFile(filePath(name), 'latin1');
    const people = (text.match(/^\s*0\s+@[^@]+@\s+INDI\b/gm) || []).length;
    const families = (text.match(/^\s*0\s+@[^@]+@\s+FAM\b/gm) || []).length;
    return { name, size: st.size, modified: st.mtime.toISOString(), people, families };
  }));
  files.sort((a, b) => b.modified.localeCompare(a.modified));
  return { files };
});

route('GET', '/api/files/:name', async (req, res, { name }) => {
  name = safeName(name);
  let buf;
  try { buf = await fs.readFile(filePath(name)); } catch { throw new HttpError(404, `No file named ${name}`); }
  const etag = etagOf(buf);
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, { etag }); res.end(); return undefined; }
  send(res, 200, decodeGedcom(buf), { etag, 'content-disposition': `inline; filename="${name}"`, 'cache-control': 'no-cache' });
  return undefined;
});

route('PUT', '/api/files/:name', async (req, res, { name }) => {
  name = safeName(name);
  return withLock(name, async () => {
    const buf = await readBody(req);
    let existing = null;
    try { existing = await fs.readFile(filePath(name)); } catch { /* new file */ }
    const ifMatch = req.headers['if-match'];
    if (ifMatch && existing && ifMatch !== etagOf(existing)) throw new HttpError(412, 'File has changed on the server (ETag mismatch)');
    if (ifMatch && !existing) throw new HttpError(412, 'File does not exist');
    const { model, gedcom: text, format } = await toStoredGedcom(buf);
    if (!model.people.length && !/^\s*0\s+HEAD/m.test(text)) throw new HttpError(422, 'Body does not look like a GEDCOM or Gramps file');
    const out = Buffer.from(text, 'utf8');
    if (existing) await fs.writeFile(`${filePath(name)}.bak`, existing);
    await writeAtomic(filePath(name), out);
    const etag = etagOf(out);
    send(res, existing ? 200 : 201, { name, etag, format, people: model.people.length, families: model.families.length }, { etag });
    return undefined;
  });
});

route('POST', '/api/import', async (req, res, params, url) => {
  const q = query(url);
  const src = q.filename || req.headers['x-filename'] || 'imported.ged';
  const name = safeName(q.name || gedName(String(src).split(/[\\/]/).pop()).replace(/[^\w.\- ()]+/g, '_'));
  const overwrite = q.overwrite === 'true';
  return withLock(name, async () => {
    const exists = await fs.stat(filePath(name)).then(() => true, () => false);
    if (exists && !overwrite) throw new HttpError(409, `${name} already exists — pass overwrite=true or choose another name`);
    const { model, gedcom, format } = await toStoredGedcom(await readBody(req));
    if (!model.people.length) throw new HttpError(422, 'No people found in that file');
    const out = Buffer.from(gedcom, 'utf8');
    await writeAtomic(filePath(name), out);
    const etag = etagOf(out);
    send(res, 201, { name, etag, format, people: model.people.length, families: model.families.length, header: model.headerInfo, brokenReferences: model.brokenRefs }, { etag, location: `/api/files/${encodeURIComponent(name)}` });
    return undefined;
  });
});

route('DELETE', '/api/files/:name', async (req, res, { name }) => {
  name = safeName(name);
  try { await fs.unlink(filePath(name)); } catch { throw new HttpError(404, `No file named ${name}`); }
  await fs.unlink(layoutPath(name)).catch(() => {});
  res.writeHead(204); res.end();
  return undefined;
});

route('GET', '/api/files/:name/layout', async (req, res, { name }) => {
  name = safeName(name);
  try { return JSON.parse(await fs.readFile(layoutPath(name), 'utf8')); } catch { return {}; }
});

route('PUT', '/api/files/:name/layout', async (req, res, { name }) => {
  name = safeName(name);
  const body = await readJson(req);
  if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Layout must be a JSON object');
  await writeAtomic(layoutPath(name), Buffer.from(JSON.stringify(body)));
  return { ok: true };
});

// --- tree queries ---
route('GET', '/api/trees/:name', async (req, res, { name }) => {
  const t = await loadTree(safeName(name));
  res.setHeader('etag', t.etag);
  return { name: safeName(name), etag: t.etag, ...stats(t.model, t.gen) };
});

route('GET', '/api/trees/:name/people', async (req, res, { name }, url) => {
  const { model, gen } = await loadTree(safeName(name));
  const q = query(url);
  const terms = q.q ? norm(q.q).split(/\s+/).filter(Boolean) : [];
  const limit = Math.min(1000, Math.max(1, +(q.limit || 100)));
  const offset = Math.max(0, +(q.offset || 0));
  let list = model.people.map((p) => p.idx);
  if (terms.length) list = list.filter((i) => { const p = model.people[i]; const hay = norm(`${p.name} ${p.birth?.place || ''} ${p.id}`); return terms.every((t) => hay.includes(t)); });
  if (q.sex) list = list.filter((i) => model.people[i].sex === q.sex.toUpperCase());
  if (q.surname) list = list.filter((i) => norm(model.people[i].surname) === norm(q.surname));
  if (q.generation) list = list.filter((i) => gen[i] + 1 === +q.generation);
  if (q.living !== undefined) list = list.filter((i) => !!model.people[i].living === (q.living === 'true'));
  if (q.bornAfter) list = list.filter((i) => model.people[i].by >= +q.bornAfter);
  if (q.bornBefore) list = list.filter((i) => model.people[i].by < +q.bornBefore);
  if (q.sort === 'birth') list.sort((a, b) => model.people[a].by - model.people[b].by);
  else if (q.sort === 'name') list.sort((a, b) => model.people[a].name.localeCompare(model.people[b].name));
  return { total: list.length, offset, limit, people: list.slice(offset, offset + limit).map((i) => personSummary(model, i, gen)) };
});

route('GET', '/api/trees/:name/people/:id', async (req, res, { name, id }) => {
  const { model, gen, etag } = await loadTree(safeName(name));
  res.setHeader('etag', etag);
  return personJson(model, findPerson(model, id), gen);
});

const walk = (model, start, nextFn, depth) => {
  const out = [];
  const seen = new Set([start]);
  let frontier = [start];
  for (let d = 1; frontier.length && d <= depth; d++) {
    const next = [];
    for (const i of frontier) for (const j of nextFn(model, i)) if (!seen.has(j)) { seen.add(j); next.push(j); out.push({ i: j, d }); }
    frontier = next;
  }
  return out;
};
for (const [kind, fn] of [['ancestors', E.parentsOf], ['descendants', E.childrenOf]]) {
  route('GET', `/api/trees/:name/people/:id/${kind}`, async (req, res, { name, id }, url) => {
    const { model, gen } = await loadTree(safeName(name));
    const i = findPerson(model, id);
    const depth = Math.min(100, Math.max(1, +(url.searchParams.get('depth') || 100)));
    return { id: cleanId(model.people[i].id), [kind]: walk(model, i, fn, depth).map(({ i: j, d }) => ({ ...personSummary(model, j, gen), depth: d })) };
  });
}

route('GET', '/api/trees/:name/families', async (req, res, { name }) => {
  const { model } = await loadTree(safeName(name));
  return { total: model.families.length, families: model.families.map((f) => familyJson(model, f)) };
});

route('GET', '/api/trees/:name/alive', async (req, res, { name }, url) => {
  const year = +(url.searchParams.get('year') || NaN);
  if (!Number.isFinite(year)) throw new HttpError(400, 'Query parameter "year" is required');
  const { model, gen } = await loadTree(safeName(name));
  const people = model.people.filter((p) => p.by <= year && year <= p.dy).map((p) => personSummary(model, p.idx, gen));
  return { year, total: people.length, people };
});

route('GET', '/api/trees/:name/export.json', async (req, res, { name }) => {
  const { model, gen } = await loadTree(safeName(name));
  return { name: safeName(name), people: model.people.map((p) => personJson(model, p.idx, gen)), families: model.families.map((f) => familyJson(model, f)) };
});

// --- tree mutations ---
route('POST', '/api/trees/:name/people', async (req, res, { name }) => {
  name = safeName(name);
  const body = await readJson(req);
  const { result: i, etag, model } = await mutate(req, name, (m) => {
    const idx = E.addPerson(m, { given: '', surname: '', sex: 'U' });
    applyPersonFields(m, idx, body, false);
    return idx;
  });
  send(res, 201, personJson(model, i), { etag, location: `/api/trees/${encodeURIComponent(name)}/people/${cleanId(model.people[i].id)}` });
  return undefined;
});

route('PATCH', '/api/trees/:name/people/:id', async (req, res, { name, id }) => {
  name = safeName(name);
  const body = await readJson(req);
  const { result: i, etag, model } = await mutate(req, name, (m) => {
    const idx = findPerson(m, id);
    applyPersonFields(m, idx, body, true);
    return idx;
  });
  send(res, 200, personJson(model, i), { etag });
  return undefined;
});

route('DELETE', '/api/trees/:name/people/:id', async (req, res, { name, id }) => {
  name = safeName(name);
  const { etag } = await mutate(req, name, (m) => E.deletePerson(m, findPerson(m, id)));
  res.writeHead(204, { etag }); res.end();
  return undefined;
});

const REL_TYPES = ['parent', 'child', 'spouse', 'sibling'];
route('POST', '/api/trees/:name/relationships', async (req, res, { name }) => {
  name = safeName(name);
  const body = await readJson(req);
  if (!REL_TYPES.includes(body.type)) throw new HttpError(400, `type must be one of ${REL_TYPES.join(', ')}`);
  if (!body.from || !body.to) throw new HttpError(400, '"from" and "to" person ids are required');
  const { etag, model, result } = await mutate(req, name, (m) => {
    const a = findPerson(m, body.from), b = findPerson(m, body.to);
    const err = E.canLink(m, body.type, a, b);
    if (err) throw new HttpError(409, err);
    if (body.type === 'parent') E.linkParent(m, a, b);
    else if (body.type === 'child') E.linkParent(m, b, a);
    else if (body.type === 'spouse') E.linkSpouse(m, a, b);
    else E.linkSibling(m, a, b);
    return [a, b];
  });
  send(res, 201, { ok: true, from: personJson(model, result[0]), to: personJson(model, result[1]) }, { etag });
  return undefined;
});

route('DELETE', '/api/trees/:name/relationships', async (req, res, { name }, url) => {
  name = safeName(name);
  const q = query(url);
  const body = q.from ? q : await readJson(req);
  if (!body.from || !body.to) throw new HttpError(400, '"from" and "to" person ids are required');
  const { etag } = await mutate(req, name, (m) => E.unlink(m, findPerson(m, body.from), findPerson(m, body.to)));
  res.writeHead(204, { etag }); res.end();
  return undefined;
});

// ---------------- static files ----------------
async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  let p = path.normalize(path.join(STATIC_DIR, rel));
  if (!p.startsWith(STATIC_DIR)) return send(res, 403, 'Forbidden');
  let st = await fs.stat(p).catch(() => null);
  if (!st || !st.isFile()) {
    if (path.extname(rel)) return send(res, 404, 'Not found');
    p = path.join(STATIC_DIR, 'index.html');
    st = await fs.stat(p).catch(() => null);
    if (!st) return send(res, 404, 'UI not built — run `npm run build`');
  }
  const immutable = p.includes(`${path.sep}assets${path.sep}`);
  res.writeHead(200, {
    'content-type': MIME[path.extname(p)] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(p).pipe(res);
  return undefined;
}

// ---------------- server ----------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const t0 = Date.now();
  res.on('finish', () => {
    if (url.pathname.startsWith('/api')) console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - t0}ms`);
  });
  try {
    if (url.pathname.startsWith('/api')) {
      if (CORS_ORIGIN) {
        res.setHeader('access-control-allow-origin', CORS_ORIGIN);
        res.setHeader('access-control-allow-headers', 'authorization, content-type, if-match, if-none-match');
        res.setHeader('access-control-allow-methods', 'GET, PUT, POST, PATCH, DELETE, OPTIONS');
        res.setHeader('access-control-expose-headers', 'etag, location');
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      if (API_TOKEN && req.headers.authorization !== `Bearer ${API_TOKEN}`) throw new HttpError(401, 'Missing or invalid API token');
      for (const r of routes) {
        if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
        const out = await r.handler(req, res, params, url);
        if (out !== undefined && !res.headersSent) send(res, 200, out);
        return;
      }
      const pathMatches = routes.some((r) => r.re.test(url.pathname));
      throw new HttpError(pathMatches ? 405 : 404, pathMatches ? 'Method not allowed' : 'Unknown API endpoint');
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    await serveStatic(req, res, url);
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    if (!res.headersSent) send(res, status, { error: e.message || 'Internal error', status });
    else res.end();
  }
});

if (!existsSync(STATIC_DIR)) console.warn(`[rootscape] static dir ${STATIC_DIR} missing — API only`);
server.listen(PORT, HOST, () => {
  console.log(`[rootscape] listening on http://${HOST}:${PORT}  data=${DATA_DIR}${API_TOKEN ? '  (token auth on)' : ''}`);
});
