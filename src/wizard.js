// Three-step GEDCOM import wizard: source → review → options.
import { loadFamilyFile, gedName, ACCEPT } from './importers.js';
import { computeGenerations } from './layout.js';
import { icon, hydrateIcons } from './icons.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STEPS = ['Choose file', 'Review', 'Options'];

function analyse(model) {
  const ps = model.people;
  const n = ps.length || 1;
  const sex = { M: 0, F: 0, U: 0 };
  let noBirth = 0, noName = 0, years = [];
  for (const p of ps) {
    sex[p.sex]++;
    if (!p.birth?.date) noBirth++; else years.push(p.birth.date.year);
    if (p.name === '(Unknown)') noName++;
  }
  const gen = computeGenerations(model);
  let maxG = 0;
  for (const g of gen) maxG = Math.max(maxG, g);
  const isolated = ps.filter((p) => !p.famc.length && !p.fams.length).length;
  const warnings = [];
  if (model.brokenRefs) warnings.push({ level: 'warn', text: `${model.brokenRefs} reference${model.brokenRefs > 1 ? 's' : ''} point to missing records — those links are skipped.` });
  if (noBirth) warnings.push({ level: noBirth / n > 0.5 ? 'warn' : 'info', text: `${noBirth} ${noBirth > 1 ? 'people have' : 'person has'} no birth date — dates will be estimated from relatives.` });
  if (sex.U) warnings.push({ level: 'info', text: `${sex.U} ${sex.U > 1 ? 'people have' : 'person has'} unknown gender (shown grey).` });
  if (noName) warnings.push({ level: 'info', text: `${noName} ${noName > 1 ? 'people have' : 'person has'} no name.` });
  if (isolated) warnings.push({ level: 'info', text: `${isolated} ${isolated > 1 ? 'people are' : 'person is'} not connected to any family.` });
  if (!ps.length) warnings.push({ level: 'err', text: 'No individuals (INDI records) were found. Is this a GEDCOM file?' });
  years.sort((a, b) => a - b);
  const oldest = [...ps].filter((p) => p.birth?.date).sort((a, b) => a.birth.date.year - b.birth.date.year).slice(0, 4);
  return { sex, gens: ps.length ? maxG + 1 : 0, span: years.length ? [Math.floor(years[0]), Math.floor(years[years.length - 1])] : null, warnings, oldest };
}

export function openWizard({ server, serverFiles = [], initialFile, defaults = {} }) {
  return new Promise((resolve) => {
    const st = { step: 0, text: null, name: '', model: null, info: null, source: 'upload', mode: defaults.mode || 'generations', shape: defaults.shape || 'flat', save: server };
    const bd = document.createElement('div');
    bd.className = 'modal-backdrop';
    bd.innerHTML = `<div class="modal glass wizard">
      <div class="modal-head"><h2>${icon('upload')} Import a family tree</h2><button class="icon-btn" data-x>${icon('x')}</button></div>
      <ol class="wz-steps">${STEPS.map((s, k) => `<li data-k="${k}"><span>${k + 1}</span>${s}</li>`).join('')}</ol>
      <div class="wz-body"></div>
      <div class="modal-foot"><button class="btn ghost" data-back>Back</button><span style="flex:1"></span><button class="btn primary" data-next>Next</button></div>
    </div>`;
    document.body.appendChild(bd);
    const body = bd.querySelector('.wz-body');
    const nextBtn = bd.querySelector('[data-next]');
    const backBtn = bd.querySelector('[data-back]');
    const close = (v) => { bd.remove(); window.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(null); } };
    window.addEventListener('keydown', onKey, true);
    bd.addEventListener('click', (e) => { if (e.target === bd || e.target.closest('[data-x]')) close(null); });

    const ingest = async (bytes, name) => {
      try {
        const res = await loadFamilyFile(bytes);
        st.model = res.model;
        st.text = res.gedcom;
        st.format = res.format;
      } catch (e) {
        st.model = null;
        renderErr(`Could not read this file: ${e.message}`);
        return;
      }
      st.name = gedName(name).replace(/[^\w.\- ()]+/g, '_');
      if (server && serverFiles.some((f) => f.name === st.name)) st.name = st.name.replace(/\.ged$/i, `-${new Date().toISOString().slice(0, 10)}.ged`);
      st.info = analyse(st.model);
      st.step = 1;
      render();
    };
    const readFile = async (file) => {
      if (file.size > 200 * 1024 * 1024) { renderErr('That file is larger than 200 MB.'); return; }
      ingest(await file.arrayBuffer(), file.name);
    };
    const renderErr = (msg) => {
      const el = body.querySelector('.wz-error');
      if (el) { el.textContent = msg; el.hidden = false; }
    };

    function render() {
      bd.querySelectorAll('.wz-steps li').forEach((li) => {
        const k = +li.dataset.k;
        li.classList.toggle('done', k < st.step);
        li.classList.toggle('active', k === st.step);
      });
      backBtn.style.visibility = st.step ? 'visible' : 'hidden';
      nextBtn.hidden = st.step === 0;
      nextBtn.disabled = st.step === 1 && !st.model?.people.length;
      nextBtn.innerHTML = st.step === 2 ? `${icon('sparkle')}Open tree` : 'Next';
      if (st.step === 0) {
        body.innerHTML = `
          <div class="wz-tabs">
            <button class="${st.source === 'upload' ? 'active' : ''}" data-src="upload">${icon('upload')}Upload</button>
            <button class="${st.source === 'paste' ? 'active' : ''}" data-src="paste">${icon('file')}Paste text</button>
          </div>
          ${st.source === 'upload' ? `
            <label class="wz-drop" tabindex="0">
              <input type="file" accept="${ACCEPT}" hidden />
              ${icon('upload')}
              <b>Drop a GEDCOM or Gramps file here</b>
              <span>or click to browse · <code>.ged</code> from Ancestry, FamilySearch, MyHeritage, RootsMagic… · <code>.gramps</code> / <code>.gpkg</code> from Gramps</span>
            </label>` : `
            <textarea class="wz-paste" placeholder="Paste GEDCOM text (0 HEAD …) or Gramps XML (&lt;?xml … &lt;database …)" spellcheck="false"></textarea>
            <div class="wz-row"><input class="wz-name" placeholder="File name" value="pasted-tree.ged" /><button class="btn primary" data-parse>Read file</button></div>`}
          <div class="wz-error" hidden></div>`;
        const drop = body.querySelector('.wz-drop');
        if (drop) {
          const input = drop.querySelector('input');
          input.addEventListener('change', () => input.files[0] && readFile(input.files[0]));
          drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') input.click(); });
          drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
          drop.addEventListener('dragleave', () => drop.classList.remove('over'));
          drop.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) readFile(f); });
        }
        body.querySelector('[data-parse]')?.addEventListener('click', () => {
          const t = body.querySelector('.wz-paste').value;
          if (!t.trim()) { renderErr('Paste some GEDCOM text first.'); return; }
          ingest(new TextEncoder().encode(t), body.querySelector('.wz-name').value || 'pasted-tree.ged');
        });
        body.querySelectorAll('[data-src]').forEach((b) => b.addEventListener('click', () => { st.source = b.dataset.src; render(); }));
      } else if (st.step === 1) {
        const { info, model } = st;
        const total = Math.max(1, model.people.length);
        const pct = (v) => `${((v / total) * 100).toFixed(1)}%`;
        const hi = model.headerInfo || {};
        body.innerHTML = `
          <div class="wz-file">${icon('file')}<div><b>${esc(st.name)}</b><small>${esc([hi.source && `from ${hi.source}`, hi.version && (st.format === 'gedcom' ? `GEDCOM ${hi.version}` : hi.version), hi.charset].filter(Boolean).join(' · ') || 'GEDCOM')}</small></div>
            ${st.format !== 'gedcom' ? `<span class="chip est" title="Stored and edited as GEDCOM">Converted from ${st.format === 'gpkg' ? 'Gramps package' : 'Gramps XML'}</span>` : ''}</div>
          <div class="stats wz-stats">
            <div class="stat"><b>${model.people.length.toLocaleString()}</b><span>People</span></div>
            <div class="stat"><b>${model.families.length.toLocaleString()}</b><span>Families</span></div>
            <div class="stat"><b>${info.gens}</b><span>Generations</span></div>
            <div class="stat"><b>${info.span ? `${info.span[0]}–${info.span[1]}` : '—'}</b><span>Births recorded</span></div>
          </div>
          <div class="wz-sexbar" title="Gender split">
            <i style="width:${pct(info.sex.M)};background:var(--male)"></i><i style="width:${pct(info.sex.F)};background:var(--female)"></i><i style="width:${pct(info.sex.U)};background:var(--unknown)"></i>
          </div>
          <div class="wz-sexkey"><span><span class="dot M"></span>${info.sex.M} male</span><span><span class="dot F"></span>${info.sex.F} female</span><span><span class="dot U"></span>${info.sex.U} unknown</span></div>
          ${info.oldest.length ? `<h4 class="wz-h">Earliest ancestors</h4><div class="wz-oldest">${info.oldest.map((p) => `<span class="chip"><span class="dot ${p.sex}"></span>${esc(p.name)} · ${Math.floor(p.birth.date.year)}</span>`).join('')}</div>` : ''}
          <h4 class="wz-h">Checks</h4>
          <ul class="wz-warn">${info.warnings.length ? info.warnings.map((w) => `<li class="${w.level}">${w.text}</li>`).join('') : '<li class="ok">Everything looks good.</li>'}</ul>`;
      } else {
        body.innerHTML = `
          <div class="form-grid">
            <label class="span2">Save as<input class="wz-fname" value="${esc(st.name)}" /></label>
            <label class="toggle span2 ${server ? '' : 'disabled'}"><input type="checkbox" class="wz-save" ${st.save && server ? 'checked' : ''} ${server ? '' : 'disabled'} /><span class="sw"></span>
              ${server ? 'Store on the server (so edits can be saved and shared via the API)' : 'Server storage unavailable — the tree stays in this browser'}</label>
          </div>
          <h4 class="wz-h">Start with</h4>
          <div class="wz-cards">
            ${[['generations', 'Generations', 'Rows of generations, parents above children'], ['years', 'Years', 'Height = birth year, bars show lifespans'], ['timeline', 'Timeline', 'One lifespan bar per person']]
              .map(([k, t, d]) => `<button class="wz-card ${st.mode === k ? 'active' : ''}" data-mode="${k}"><b>${t}</b><small>${d}</small></button>`).join('')}
          </div>
          <div class="wz-row" style="margin-top:12px"><span class="muted small">Shape</span>
            ${['flat', 'arc', 'cylinder'].map((k) => `<button class="btn sm ${st.shape === k ? 'active' : ''}" data-shape="${k}">${k[0].toUpperCase() + k.slice(1)}</button>`).join('')}
          </div>`;
        body.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { st.mode = b.dataset.mode; render(); }));
        body.querySelectorAll('[data-shape]').forEach((b) => b.addEventListener('click', () => { st.shape = b.dataset.shape; render(); }));
        body.querySelector('.wz-fname').addEventListener('input', (e) => { st.name = e.target.value; });
        body.querySelector('.wz-save').addEventListener('change', (e) => { st.save = e.target.checked; });
      }
      hydrateIcons(body);
    }

    nextBtn.addEventListener('click', () => {
      if (st.step === 1) { st.step = 2; render(); return; }
      if (st.step === 2) {
        let name = (st.name || 'family-tree.ged').trim().replace(/[^\w.\- ()]+/g, '_');
        if (!/\.ged$/i.test(name)) name += '.ged';
        close({ model: st.model, text: st.text, name, saveToServer: st.save && server, mode: st.mode, shape: st.shape });
      }
    });
    backBtn.addEventListener('click', () => { st.step = Math.max(0, st.step - 1); render(); });

    render();
    if (initialFile) readFile(initialFile);
  });
}
