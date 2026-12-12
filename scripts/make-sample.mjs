// Generates a fictional multi-generation GEDCOM for demos: `npm run sample`.
let seed = 20261212;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const randint = (a, b) => a + Math.floor(rnd() * (b - a + 1));

const MALE = ['William', 'Thomas', 'John', 'James', 'George', 'Henry', 'Edward', 'Arthur', 'Albert', 'Frederick', 'Samuel', 'Joseph', 'Walter', 'Harold', 'Robert', 'Charles', 'Daniel', 'Oliver', 'Leo', 'Noah', 'Felix', 'Hugo'];
const FEMALE = ['Mary', 'Elizabeth', 'Ann', 'Sarah', 'Jane', 'Margaret', 'Emma', 'Alice', 'Florence', 'Edith', 'Ada', 'Clara', 'Rose', 'Grace', 'Lily', 'Harriet', 'Eleanor', 'Matilda', 'Ivy', 'Maya', 'Isla', 'Ruby'];
const SURNAMES = ['Hartley', 'Pemberton', 'Thorne', 'Whitlock', 'Fairbairn', 'Calloway', 'Brightwell', 'Ravenscroft', 'Ellery', 'Marlowe', 'Fenwick', 'Holloway', 'Kingsley', 'Lockwood', 'Sinclair'];
const PLACES = ['Halden, Yorkshire', 'Marrow Bay, Cornwall', 'Easthollow, Kent', 'Brackenridge, Cumbria', 'Little Fennick, Norfolk', 'Port Ashby, Devon', 'Leeds, Yorkshire', 'Manchester, Lancashire', 'Toronto, Ontario', 'Melbourne, Victoria', 'Boston, Massachusetts'];
const JOBS = ['Weaver', 'Farmer', 'Blacksmith', 'Schoolteacher', 'Mill worker', 'Clerk', 'Nurse', 'Engineer', 'Shopkeeper', 'Seamstress', 'Carpenter', 'Doctor', 'Software developer', 'Architect'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const people = [];
const fams = [];
const date = (y) => {
  const r = rnd();
  if (y < 1800 && r < 0.3) return `ABT ${y}`;
  if (r < 0.15) return `${y}`;
  return `${randint(1, 28)} ${pick(MONTHS)} ${y}`;
};

function person(sex, surname, by, gen) {
  const p = { id: `I${people.length + 1}`, sex, given: pick(sex === 'M' ? MALE : FEMALE), surname, by, gen, fams: [], famc: null };
  if (rnd() < 0.3) p.given += ` ${pick(sex === 'M' ? MALE : FEMALE)}`;
  const life = by < 1850 ? randint(28, 85) : by < 1930 ? randint(50, 95) : randint(60, 100);
  p.dy = by + life <= 2026 ? by + life : null;
  p.place = pick(PLACES);
  if (rnd() < 0.5) p.job = pick(JOBS);
  p.hideBirth = rnd() < 0.08;
  p.hideSex = rnd() < 0.025;
  people.push(p);
  return p;
}

function family(h, w, gen) {
  const f = { id: `F${fams.length + 1}`, h, w, kids: [], my: Math.max(h.by, w.by) + randint(20, 28) };
  h.fams.push(f); w.fams.push(f);
  fams.push(f);
  return f;
}

function grow(f, gen) {
  if (gen > 8) return;
  const n = gen <= 2 ? randint(2, 5) : gen < 6 ? randint(1, 4) : randint(0, 3);
  let y = f.my + randint(1, 2);
  for (let k = 0; k < n; k++) {
    if (y > 2018) break;
    const c = person(rnd() < 0.5 ? 'M' : 'F', f.h.surname, y, gen);
    c.famc = f; f.kids.push(c);
    y += randint(2, 4);
    const marries = c.by < 1995 && rnd() < (gen < 5 ? 0.85 : 0.6);
    if (marries && people.length < 230) {
      const sp = person(c.sex === 'M' ? 'F' : 'M', pick(SURNAMES), c.by + randint(-4, 4), gen);
      // sometimes the in-law's parents are recorded too
      if (rnd() < 0.18) {
        const fp = person('M', sp.surname, sp.by - randint(24, 34), gen - 1);
        const mp = person('F', pick(SURNAMES), fp.by + randint(-3, 3), gen - 1);
        const pf = family(fp, mp);
        sp.famc = pf; pf.kids.push(sp);
      }
      const nf = c.sex === 'M' ? family(c, sp) : family(sp, c);
      grow(nf, gen + 1);
      // occasional second marriage
      if (rnd() < 0.06 && people.length < 230) {
        const sp2 = person(c.sex === 'M' ? 'F' : 'M', pick(SURNAMES), c.by + randint(-6, 6), gen);
        const nf2 = c.sex === 'M' ? family(c, sp2) : family(sp2, c);
        nf2.my += randint(10, 16);
        grow(nf2, gen + 2);
      }
    }
  }
}

const adam = person('M', 'Ashworth', 1722, 0);
const eve = person('F', 'Brightwell', 1725, 0);
grow(family(adam, eve), 1);

const out = ['0 HEAD', '1 SOUR ROOTSCAPE', '2 NAME Rootscape sample generator', '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8', '1 NOTE Fictional family generated for demonstration purposes.'];
for (const p of people) {
  out.push(`0 @${p.id}@ INDI`, `1 NAME ${p.given} /${p.surname}/`, `2 GIVN ${p.given}`, `2 SURN ${p.surname}`);
  out.push(`1 SEX ${p.hideSex ? 'U' : p.sex}`);
  if (!p.hideBirth) out.push('1 BIRT', `2 DATE ${date(p.by)}`, `2 PLAC ${p.place}`);
  if (p.dy) out.push('1 DEAT', `2 DATE ${date(p.dy)}`);
  if (p.job) out.push(`1 OCCU ${p.job}`);
  if (p.famc) out.push(`1 FAMC @${p.famc.id}@`);
  for (const f of p.fams) out.push(`1 FAMS @${f.id}@`);
}
for (const f of fams) {
  out.push(`0 @${f.id}@ FAM`, `1 HUSB @${f.h.id}@`, `1 WIFE @${f.w.id}@`);
  if (f.my < 2026) out.push('1 MARR', `2 DATE ${date(f.my)}`);
  for (const c of f.kids) out.push(`1 CHIL @${c.id}@`);
}
out.push('0 TRLR');
process.stdout.write(out.join('\n') + '\n');
