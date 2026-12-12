// Generation assignment, horizontal ordering and per-mode 2D coordinates.
import { estimateDates } from './gedcom.js';

export const CFG = {
  SP: 16,        // horizontal spacing between people
  GEN_H: 44,     // vertical distance between generations
  YEAR_H: 1.5,   // vertical units per year in "years" mode
  TL_X: 1.6,     // horizontal units per year in timeline mode
  LANE_H: 5,     // lane height in timeline mode
  N_SEG: 12,     // segments per link curve
};

/**
 * Generation numbers: children one below parents, partners level with each other.
 * Robust to bad data (e.g. someone partnered with their own ancestor): partners are
 * merged into units; units that would form a cycle are split back into individuals.
 */
export function computeGenerations({ people, families }) {
  const n = people.length;
  const g = new Int32Array(n);
  if (!n) return g;
  const uf = new Int32Array(n);
  const find = (x) => { while (uf[x] !== x) { uf[x] = uf[uf[x]]; x = uf[x]; } return x; };
  const noMerge = new Uint8Array(n);
  let adj, order, rep;

  for (let attempt = 0; attempt < 8; attempt++) {
    for (let i = 0; i < n; i++) uf[i] = i;
    for (const f of families) {
      if (f.husb >= 0 && f.wife >= 0 && !noMerge[f.husb] && !noMerge[f.wife]) {
        const a = find(f.husb), b = find(f.wife);
        if (a !== b) uf[a] = b;
      }
    }
    rep = new Int32Array(n);
    for (let i = 0; i < n; i++) rep[i] = find(i);
    adj = Array.from({ length: n }, () => []);
    const bad = new Set();
    for (const f of families) {
      const pars = [f.husb, f.wife].filter((x) => x >= 0);
      for (const c of f.children) for (const p of pars) {
        if (rep[p] === rep[c]) bad.add(rep[p]); // a unit containing parent and child
        else adj[rep[p]].push(rep[c]);
      }
    }
    // Kahn topological sort over unit representatives; leftovers are in cycles
    const indeg = new Int32Array(n);
    for (let u = 0; u < n; u++) if (rep[u] === u) for (const v of adj[u]) indeg[v]++;
    const q = [];
    for (let u = 0; u < n; u++) if (rep[u] === u && !indeg[u]) q.push(u);
    order = [];
    while (q.length) {
      const u = q.pop();
      order.push(u);
      for (const v of adj[u]) if (--indeg[v] === 0) q.push(v);
    }
    for (let u = 0; u < n; u++) if (rep[u] === u && indeg[u] > 0) bad.add(u);
    const merged = [...bad].some((u) => { for (let i = 0; i < n; i++) if (rep[i] === u && i !== u) return true; return false; });
    if (!bad.size || !merged) {
      // only true descent cycles left (own-ancestor data): break them arbitrarily
      if (bad.size) for (let u = 0; u < n; u++) if (rep[u] === u && indeg[u] > 0) order.push(u);
      break;
    }
    // split every unit involved in a cycle back into individuals and retry
    for (let i = 0; i < n; i++) if (bad.has(rep[i])) noMerge[i] = 1;
  }

  // longest path along the topological order
  const ug = new Int32Array(n);
  const pos = new Int32Array(n).fill(-1);
  order.forEach((u, k) => { pos[u] = k; });
  const hasParent = new Uint8Array(n);
  for (const u of order) for (const v of adj[u]) {
    if (pos[v] <= pos[u]) continue; // ignore edges closing a cycle
    hasParent[v] = 1;
    if (ug[v] < ug[u] + 1) ug[v] = ug[u] + 1;
  }
  // pull parentless units down to sit just above their highest child
  for (let k = order.length - 1; k >= 0; k--) {
    const u = order[k];
    if (hasParent[u] || !adj[u].length) continue;
    let mc = Infinity;
    for (const v of adj[u]) if (pos[v] > pos[u]) mc = Math.min(mc, ug[v]);
    if (mc < Infinity && ug[u] < mc - 1) ug[u] = mc - 1;
  }
  let min = Infinity;
  for (let i = 0; i < n; i++) { g[i] = ug[rep[i]]; min = Math.min(min, g[i]); }
  for (let i = 0; i < n; i++) g[i] -= min;
  return g;
}

/** Pool-adjacent-violators: closest positions to `desired` respecting min gaps, order preserved. */
function pava(desired, weights, gaps) {
  const n = desired.length;
  const cum = new Float64Array(n);
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + gaps[i - 1];
  const blocks = [];
  for (let i = 0; i < n; i++) {
    let b = { sw: weights[i] * (desired[i] - cum[i]), w: weights[i], n: 1 };
    while (blocks.length && blocks[blocks.length - 1].sw / blocks[blocks.length - 1].w >= b.sw / b.w) {
      const p = blocks.pop();
      b = { sw: p.sw + b.sw, w: p.w + b.w, n: p.n + b.n };
    }
    blocks.push(b);
  }
  const out = new Float64Array(n);
  let k = 0;
  for (const b of blocks) {
    const v = b.sw / b.w;
    for (let j = 0; j < b.n; j++, k++) out[k] = v + cum[k];
  }
  return out;
}

/** Order people into units (couples) per generation and compute x positions. */
export function computeTreeLayout(model, gen, opts = {}) {
  const { people, families } = model;
  const { SP } = CFG;
  const n = people.length;
  const placed = new Uint8Array(n);
  const dfsOrder = [];
  let maxG = 0;
  for (let i = 0; i < n; i++) maxG = Math.max(maxG, gen[i]);
  const genUnits = Array.from({ length: maxG + 1 }, () => []);
  const unitOf = new Int32Array(n).fill(-1);
  const units = [];
  const byBirth = (a, b) => people[a].by - people[b].by;

  const visit = (start) => {
    const stack = [start];
    while (stack.length) {
      const i = stack.pop();
      if (placed[i]) continue;
      placed[i] = 1;
      const members = [i];
      for (const fi of people[i].fams) {
        const f = families[fi];
        const s = f.husb === i ? f.wife : f.husb;
        if (s >= 0 && !placed[s] && gen[s] === gen[i]) {
          placed[s] = 1;
          if (people[i].sex === 'F') members.unshift(s); else members.push(s);
        }
      }
      const u = { id: units.length, members, g: gen[i], x: 0 };
      units.push(u);
      genUnits[u.g].push(u);
      for (const m of members) { unitOf[m] = u.id; dfsOrder.push(m); }
      // children pushed in reverse so the eldest is visited first
      const kids = [];
      for (const m of members) for (const fi of people[m].fams) {
        const ch = [...families[fi].children].sort(byBirth);
        for (const c of ch) if (!placed[c]) kids.push(c);
      }
      for (let k = kids.length - 1; k >= 0; k--) stack.push(kids[k]);
    }
  };
  const roots = [...Array(n).keys()].sort((a, b) => gen[a] - gen[b] || people[a].by - people[b].by);
  for (const r of roots) visit(r);

  const x = new Float64Array(n);
  const width = (u) => (u.members.length - 1) * SP;
  const setMembers = (u) => {
    const w = width(u);
    u.members.forEach((m, k) => { x[m] = u.x - w / 2 + k * SP; });
  };
  const siblings = (a, b) => a.members.some((m) => people[m].famc.some((fi) => b.members.some((o) => people[o].famc.includes(fi))));
  const gapsFor = (list) => {
    const gaps = new Float64Array(Math.max(0, list.length - 1));
    for (let i = 0; i < list.length - 1; i++) {
      gaps[i] = (width(list[i]) + width(list[i + 1])) / 2 + (siblings(list[i], list[i + 1]) ? SP : SP * 1.9);
    }
    return gaps;
  };
  // initial packing
  for (const list of genUnits) {
    let cx = 0;
    const gaps = gapsFor(list);
    list.forEach((u, i) => { u.x = cx; if (i < gaps.length) cx += gaps[i]; setMembers(u); });
  }

  const unionX = (f) => {
    const ps = [f.husb, f.wife].filter((p) => p >= 0);
    return ps.reduce((s, p) => s + x[p], 0) / ps.length;
  };
  const place = (list, desired, weights, reorder) => {
    if (!list.length) return;
    if (reorder) {
      const idx = list.map((_, i) => i).sort((a, b) => desired[a] - desired[b] || a - b);
      const nl = idx.map((i) => list[i]);
      const nd = idx.map((i) => desired[i]);
      const nw = idx.map((i) => weights[i]);
      list.splice(0, list.length, ...nl);
      desired = nd; weights = nw;
    }
    const pos = pava(desired, weights, gapsFor(list));
    list.forEach((u, i) => { u.x = pos[i]; setMembers(u); });
  };

  const placement = (ROUNDS, reorderRounds) => {
  for (let round = 0; round < ROUNDS; round++) {
    const reorder = round < reorderRounds;
    // down sweep: children under their parents
    for (let g = 1; g <= maxG; g++) {
      const list = genUnits[g];
      const desired = [], weights = [];
      for (const u of list) {
        const w = width(u);
        let s = 0, c = 0;
        u.members.forEach((m, k) => {
          for (const fi of people[m].famc) {
            const f = families[fi];
            if (f.husb < 0 && f.wife < 0) continue;
            s += unionX(f) - (-w / 2 + k * SP); c++;
          }
        });
        desired.push(c ? s / c : u.x);
        weights.push(c ? c : 0.05);
      }
      place(list, desired, weights, reorder);
    }
    if (round === ROUNDS - 1) break;
    // up sweep: parents centred over their children
    for (let g = maxG - 1; g >= 0; g--) {
      const list = genUnits[g];
      const desired = [], weights = [];
      for (const u of list) {
        const w = width(u);
        let s = 0, c = 0;
        const seen = new Set();
        u.members.forEach((m) => {
          for (const fi of people[m].fams) {
            if (seen.has(fi)) continue;
            seen.add(fi);
            const f = families[fi];
            const kids = f.children.filter((k) => gen[k] === u.g + 1);
            if (!kids.length) continue;
            const cx = kids.reduce((a, k) => a + x[k], 0) / kids.length;
            const inUnit = [f.husb, f.wife].filter((p) => p >= 0 && unitOf[p] === u.id);
            const off = inUnit.reduce((a, p) => a + (-w / 2 + u.members.indexOf(p) * SP), 0) / inUnit.length;
            s += (cx - off) * kids.length; c += kids.length;
          }
        });
        desired.push(c ? s / c : u.x);
        weights.push(c ? c : 0.05);
      }
      place(list, desired, weights, false);
    }
  }
  };
  placement(14, 10);
  let crossingsBefore = null;
  if (opts.detangle && n > 2) {
    crossingsBefore = countCrossings(model, gen, x);
    detangleOrder(model, gen, genUnits, maxG);
    placement(12, 0); // keep the detangled order; only re-space
  }
  const crossings = countCrossings(model, gen, x);
  // centre horizontally
  let minX = Infinity, maxX = -Infinity;
  for (let i = 0; i < n; i++) { minX = Math.min(minX, x[i]); maxX = Math.max(maxX, x[i]); }
  const mid = n ? (minX + maxX) / 2 : 0;
  for (let i = 0; i < n; i++) x[i] -= mid;
  return { x, maxG, dfsOrder, minX: minX - mid, maxX: maxX - mid, crossings, crossingsBefore };
}

/** Number of strict inversions in an array (merge sort, O(n log n)). */
function inversions(a) {
  let count = 0;
  const buf = new Float64Array(a.length);
  const sort = (lo, hi) => {
    if (hi - lo < 2) return;
    const mid = (lo + hi) >> 1;
    sort(lo, mid); sort(mid, hi);
    let i = lo, j = mid, k = lo;
    while (i < mid && j < hi) {
      if (a[j] < a[i]) { count += mid - i; buf[k++] = a[j++]; } else buf[k++] = a[i++];
    }
    while (i < mid) buf[k++] = a[i++];
    while (j < hi) buf[k++] = a[j++];
    for (k = lo; k < hi; k++) a[k] = buf[k];
  };
  sort(0, a.length);
  return count;
}

/**
 * Count parent→child line crossings. Lines are grouped by the parents' generation;
 * two lines cross when their order at the parents differs from their order at the children.
 */
export function countCrossings({ people, families }, gen, pos) {
  const groups = new Map();
  for (const f of families) {
    const pars = [f.husb, f.wife].filter((p) => p >= 0);
    if (!pars.length) continue;
    const pg = gen[pars[0]];
    let u = 0;
    for (const p of pars) u += pos[p];
    u /= pars.length;
    let list = groups.get(pg);
    if (!list) groups.set(pg, (list = []));
    for (const c of f.children) if (gen[c] > pg) list.push([u, pos[c]]);
  }
  let total = 0;
  for (const list of groups.values()) {
    list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    total += inversions(Float64Array.from(list, (e) => e[1]));
  }
  return total;
}

/**
 * Crossing minimisation on the order of couple-units within each generation
 * (Sugiyama-style barycentre sweeps + adjacent transposition + partner flips).
 * Mutates genUnits in place, keeping the best order found.
 */
function detangleOrder(model, gen, genUnits, maxG) {
  const { people, families } = model;
  const n = people.length;
  const npos = new Float64Array(n);
  const famPars = families.map((f) => [f.husb, f.wife].filter((p) => p >= 0));
  const computeGen = (g) => {
    const list = genUnits[g];
    let total = 0;
    for (const u of list) total += u.members.length;
    let k = 0;
    for (const u of list) for (const m of u.members) npos[m] = (k++ + 0.5) / total;
  };
  const computeAll = () => { for (let g = 0; g <= maxG; g++) computeGen(g); };
  const unionPos = (fi) => { const ps = famPars[fi]; let s = 0; for (const p of ps) s += npos[p]; return s / ps.length; };
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const upOf = (m, g) => {
    const out = [];
    for (const fi of people[m].famc) if (famPars[fi].length && gen[famPars[fi][0]] < g) out.push(unionPos(fi));
    return out;
  };
  const upVals = (u) => { const out = []; for (const m of u.members) out.push(...upOf(m, u.g)); return out; };
  const downVals = (u) => {
    const out = [];
    const seen = new Set();
    for (const m of u.members) for (const fi of people[m].fams) {
      if (seen.has(fi)) continue;
      seen.add(fi);
      for (const c of families[fi].children) if (gen[c] > u.g) out.push(npos[c]);
    }
    return out;
  };
  const crossings = () => { computeAll(); return countCrossings(model, gen, npos); };
  const snap = () => genUnits.map((l) => l.map((u) => [u, u.members.slice()]));
  const restore = (sn) => sn.forEach((l, g) => {
    genUnits[g].length = 0;
    for (const [u, mem] of l) { u.members = mem.slice(); genUnits[g].push(u); }
  });

  const sortGen = (g, valsFn) => {
    const list = genUnits[g];
    const keyed = list.map((u, i) => {
      const v = valsFn(u);
      return { u, i, k: v.length ? mean(v) : mean(u.members.map((m) => npos[m])) };
    });
    keyed.sort((a, b) => a.k - b.k || a.i - b.i);
    list.splice(0, list.length, ...keyed.map((o) => o.u));
    computeGen(g);
  };
  // put each partner on the side nearest their own parents
  const flipUnit = (u) => {
    if (u.members.length < 2) return;
    const keys = u.members.map((m) => { const v = upOf(m, u.g); return v.length ? mean(v) : null; }).filter((k) => k !== null);
    if (keys.length < 2) return;
    let inv = 0, ord = 0;
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) { if (keys[i] > keys[j]) inv++; else if (keys[i] < keys[j]) ord++; }
    if (inv > ord) u.members.reverse();
  };
  const pairsGreater = (a, b) => { let c = 0; for (const x of a) for (const y of b) if (x > y) c++; return c; };

  let best = crossings();
  let bestSnap = snap();
  const R = n > 5000 ? 6 : n > 1500 ? 12 : 24;
  let stale = 0;
  for (let r = 0; r < R && stale < 4 && best > 0; r++) {
    for (let g = 1; g <= maxG; g++) {
      sortGen(g, upVals);
      for (const u of genUnits[g]) flipUnit(u);
      computeGen(g);
    }
    for (let g = maxG - 1; g >= 0; g--) sortGen(g, downVals);
    const c = crossings();
    if (c < best) { best = c; bestSnap = snap(); stale = 0; } else stale++;
  }
  restore(bestSnap);

  // adjacent transposition: swap neighbours while it reduces local crossings
  computeAll();
  for (let pass = 0; pass < 6; pass++) {
    let improved = false;
    for (let g = 0; g <= maxG; g++) {
      const list = genUnits[g];
      for (let i = 0; i < list.length - 1; i++) {
        const A = list[i], B = list[i + 1];
        const ua = upVals(A), ub = upVals(B), da = downVals(A), db = downVals(B);
        const keep = pairsGreater(ua, ub) + pairsGreater(da, db);
        const swap = pairsGreater(ub, ua) + pairsGreater(db, da);
        if (swap < keep) { list[i] = B; list[i + 1] = A; computeGen(g); improved = true; }
      }
    }
    if (!improved) break;
  }
  if (crossings() > best) restore(bestSnap);
}

/** Full layout: generations, date estimates, tree x, timeline lanes. */
export function buildLayout(model, opts = {}) {
  const gen = computeGenerations(model);
  estimateDates(model, gen);
  const tree = computeTreeLayout(model, gen, opts);
  const { people } = model;
  let y0 = Infinity, y1 = -Infinity;
  for (const p of people) { y0 = Math.min(y0, p.by); y1 = Math.max(y1, p.dy); }
  if (!people.length) { y0 = 1900; y1 = 2000; }
  y0 = Math.floor(y0 / 10) * 10;
  y1 = Math.ceil(y1 / 10) * 10;
  const laneFamily = new Int32Array(people.length);
  tree.dfsOrder.forEach((p, i) => { laneFamily[p] = i; });
  const laneBirth = new Int32Array(people.length);
  [...people.keys()].sort((a, b) => people[a].by - people[b].by).forEach((p, i) => { laneBirth[p] = i; });
  // representative birth year for each generation
  const genYears = [];
  for (let g = 0; g <= tree.maxG; g++) {
    const ys = people.filter((p) => gen[p.idx] === g).map((p) => p.by).sort((a, b) => a - b);
    genYears.push(ys.length ? ys[Math.floor(ys.length / 2)] : null);
  }
  // wide trees: grow generation spacing so the chart isn't a thin strip (aim for ≤ 3:1)
  const width = tree.maxX - tree.minX;
  const genH = Math.min(600, Math.max(CFG.GEN_H, width / 3 / Math.max(1, tree.maxG)));
  const yearH = CFG.YEAR_H * (genH / CFG.GEN_H);
  // timeline: stretch the time axis so the chart is ~1.7x wider than tall
  const tlx = Math.min(10, Math.max(CFG.TL_X, (people.length * CFG.LANE_H * 1.7) / Math.max(50, y1 - y0)));
  return { gen, ...tree, y0, y1, laneFamily, laneBirth, genYears, tlx, genH, yearH };
}

/**
 * 2D coordinates (u = horizontal, v = vertical, up positive) for a mode.
 * Returns { start: Float32Array(2n), end: Float32Array(2n), scale, linkPts, grid }.
 */
export function modeCoords(model, L, mode, laneSort, offsets) {
  const { people, families } = model;
  const { LANE_H, N_SEG } = CFG;
  const GEN_H = L.genH, YEAR_H = L.yearH;
  const TL_X = L.tlx;
  const n = people.length;
  const start = new Float32Array(n * 2);
  const end = new Float32Array(n * 2);
  const lane = laneSort === 'birth' ? L.laneBirth : L.laneFamily;
  const yv = (yr) => -(yr - L.y0) * YEAR_H;
  for (let i = 0; i < n; i++) {
    const p = people[i];
    if (mode === 'generations') {
      start[2 * i] = end[2 * i] = L.x[i];
      start[2 * i + 1] = end[2 * i + 1] = -L.gen[i] * GEN_H;
    } else if (mode === 'years') {
      start[2 * i] = end[2 * i] = L.x[i];
      start[2 * i + 1] = yv(p.by);
      end[2 * i + 1] = yv(p.dy);
    } else {
      start[2 * i] = (p.by - L.y0) * TL_X;
      end[2 * i] = (p.dy - L.y0) * TL_X;
      start[2 * i + 1] = end[2 * i + 1] = -lane[i] * LANE_H;
    }
  }

  const baseBounds = boundsOf(start, end, n);
  if (offsets) {
    for (const [i, [du, dv]] of offsets) {
      start[2 * i] += du; start[2 * i + 1] += dv;
      end[2 * i] += du; end[2 * i + 1] += dv;
    }
  }

  // Links: per family one spouse link + one link per child, each N_SEG segments.
  let segCount = 0;
  for (const f of families) segCount += (1 + f.children.length) * N_SEG;
  const linkPts = new Float32Array(segCount * 4); // 2 points * (u,v)
  let o = 0;
  const pushLine = (a, b, c, d) => {
    for (let s = 0; s < N_SEG; s++) {
      const t0 = s / N_SEG, t1 = (s + 1) / N_SEG;
      linkPts[o++] = a + (c - a) * t0; linkPts[o++] = b + (d - b) * t0;
      linkPts[o++] = a + (c - a) * t1; linkPts[o++] = b + (d - b) * t1;
    }
  };
  const bez = (t, p0, p1, p2, p3) => {
    const it = 1 - t;
    return it * it * it * p0 + 3 * it * it * t * p1 + 3 * it * t * t * p2 + t * t * t * p3;
  };
  const pushCurve = (ux, uy, cx, cy) => {
    const my = (uy + cy) / 2;
    let px = ux, py = uy;
    for (let s = 1; s <= N_SEG; s++) {
      const t = s / N_SEG;
      const qx = bez(t, ux, ux, cx, cx), qy = bez(t, uy, my, my, cy);
      linkPts[o++] = px; linkPts[o++] = py; linkPts[o++] = qx; linkPts[o++] = qy;
      px = qx; py = qy;
    }
  };
  const S = (i) => [start[2 * i], start[2 * i + 1]];
  for (const f of families) {
    const h = f.husb, w = f.wife;
    if (mode === 'timeline') {
      const kidsBy = f.children.map((k) => people[k].by);
      let mu;
      if (f.marriage?.date) mu = f.marriage.date.year;
      else if (kidsBy.length) mu = Math.min(...kidsBy) - 1;
      else mu = Math.max(...[h, w].filter((p) => p >= 0).map((p) => people[p].by), L.y0) + 24;
      const mx = (mu - L.y0) * TL_X;
      const hv = h >= 0 ? start[2 * h + 1] : null, wv = w >= 0 ? start[2 * w + 1] : null;
      const pv = wv ?? hv;
      if (pv == null) {
        const c = f.children[0];
        const [cx, cy] = c !== undefined ? S(c) : [0, 0];
        pushLine(cx, cy, cx, cy);
        for (const k of f.children) { const [kx, ky] = S(k); pushLine(kx, ky, kx, ky); }
        continue;
      }
      pushLine(mx, hv ?? pv, mx, wv ?? pv);
      for (const k of f.children) { const [kx, ky] = S(k); pushLine(kx, pv, kx, ky); }
    } else {
      const ps = [h, w].filter((p) => p >= 0);
      if (!ps.length) {
        for (let j = 0; j <= f.children.length; j++) {
          const k = f.children[Math.max(0, j - 1)];
          const [kx, ky] = k !== undefined ? S(k) : [0, 0];
          pushLine(kx, ky, kx, ky);
        }
        continue;
      }
      const [ax, ay] = S(ps[0]);
      const [bx, by] = S(ps[ps.length - 1]);
      pushLine(ax, ay, bx, by);
      const ux = (ax + bx) / 2, uy = (ay + by) / 2;
      for (const k of f.children) { const [kx, ky] = S(k); pushCurve(ux, uy, kx, ky); }
    }
  }

  // Grid + axis labels
  const grid = { lines: [], labels: [] };
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    minU = Math.min(minU, start[2 * i], end[2 * i]); maxU = Math.max(maxU, start[2 * i], end[2 * i]);
    minV = Math.min(minV, start[2 * i + 1], end[2 * i + 1]); maxV = Math.max(maxV, start[2 * i + 1], end[2 * i + 1]);
  }
  if (!n) { minU = maxU = minV = maxV = 0; }
  const padU = CFG.SP * 2;
  if (mode === 'generations') {
    for (let g = 0; g <= L.maxG; g++) {
      const v = -g * GEN_H;
      grid.lines.push({ a: [minU - padU, v], b: [maxU + padU, v], major: false });
      const yr = L.genYears[g];
      grid.labels.push({ u: minU - padU, v, text: `Gen ${g + 1}`, sub: yr ? `c. ${Math.round(yr / 5) * 5}` : '', side: 'left' });
    }
  } else if (mode === 'years') {
    const span = L.y1 - L.y0;
    const major = span > 250 ? 50 : 25;
    const minor = span > 400 ? 50 : 10;
    for (let yr = L.y0; yr <= L.y1; yr += minor) {
      const v = yv(yr);
      const isMajor = yr % major === 0;
      grid.lines.push({ a: [minU - padU, v], b: [maxU + padU, v], major: isMajor });
      if (isMajor || minor >= 25) grid.labels.push({ u: minU - padU, v, text: String(yr), side: 'left' });
    }
  } else {
    const span = L.y1 - L.y0;
    const major = span > 250 ? 50 : 25;
    for (let yr = L.y0; yr <= L.y1; yr += 10) {
      const u = (yr - L.y0) * TL_X;
      const isMajor = yr % major === 0;
      grid.lines.push({ a: [u, LANE_H * 2], b: [u, minV - LANE_H * 2], major: isMajor });
      if (isMajor) grid.labels.push({ u, v: LANE_H * 3.2, text: String(yr), side: 'top' });
    }
  }
  return { start, end, linkPts, grid, bounds: { minU, maxU, minV, maxV }, baseBounds, nodeScale: mode === 'timeline' ? 2.1 : 3.4 };
}

function boundsOf(start, end, n) {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < n; i++) {
    minU = Math.min(minU, start[2 * i], end[2 * i]); maxU = Math.max(maxU, start[2 * i], end[2 * i]);
    minV = Math.min(minV, start[2 * i + 1], end[2 * i + 1]); maxV = Math.max(maxV, start[2 * i + 1], end[2 * i + 1]);
  }
  if (!n) return { minU: 0, maxU: 0, minV: 0, maxV: 0 };
  return { minU, maxU, minV, maxV };
}

/** Map a year to the 2D coordinate of the "alive in year" cursor line. */
export function yearCursor(L, mode, year, bounds) {
  const { LANE_H, SP } = CFG;
  const YEAR_H = L.yearH;
  const TL_X = L.tlx;
  if (mode === 'years') {
    const v = -(year - L.y0) * YEAR_H;
    return { a: [bounds.minU - SP * 2, v], b: [bounds.maxU + SP * 2, v] };
  }
  if (mode === 'timeline') {
    const u = (year - L.y0) * TL_X;
    return { a: [u, LANE_H * 2], b: [u, bounds.minV - LANE_H * 2] };
  }
  return null;
}
