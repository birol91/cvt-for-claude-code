// CVT for Claude: binds the derived state from the main process (window.cvt) to the gears, the mode buttons and the
// settings view. One small window (2026-12-05); the full view's cards are gone (a copy is in ../_old_full_ui).
(() => {
  const $ = id => document.getElementById(id);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  $('stage').appendChild(svg);
  const g = window.CVTGears.buildGears(svg, { mini: true, idleOpacity: 1 });   // the first look again (2026-12-05, the author): full tone, no fading when idle

  const recent = (ts, ms) => Date.now() - Date.parse(ts) < ms;
  const THRESHOLDS = [250000, 500000, 750000, 1000000];
  const lvl = l => (typeof l === 'string' ? l : typeof l === 'number' ? String(l) : '—');
  const api = window.cvt || {};
  const HINT = $('setupMsg').textContent;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function renderSettings(state) {
    const sel = $('sourceSel');
    const list = state.sources || (state.source ? [state.source] : []);
    const label = s => (typeof s === 'string' ? s : s.label || s.dir);
    const val = s => (typeof s === 'string' ? s : s.dir);
    const cur = typeof state.source === 'string' ? state.source : state.source && state.source.dir;
    const html = list.map(s => `<option value="${esc(val(s))}"${val(s) === cur ? ' selected' : ''}>${esc(label(s))}</option>`).join('');
    if (sel.innerHTML !== html) sel.innerHTML = html;
    // the renewal threshold: four choices, plus the value in force when it is another one
    const thr = state.threshold || 250000;
    const th = [...new Set([...THRESHOLDS, thr])].sort((x, y) => x - y)
      .map(v => `<option value="${v}"${v === thr ? ' selected' : ''}>${v >= 1e6 ? `${v / 1e6}M` : `${Math.round(v / 1000)}k`}</option>`).join('');
    if ($('thresholdSel').innerHTML !== th) $('thresholdSel').innerHTML = th;
    $('thresholdSel').disabled = $('setupBtn').disabled = $('renewalSel').disabled = !!state.demo;
    if (state.renewalChoice && document.activeElement !== $('renewalSel')) $('renewalSel').value = state.renewalChoice;
    const m = state.messages;
    for (const [id, k] of [['msgSave', 'save'], ['msgLoad', 'load']]) {
      $(id).disabled = !m;
      if (m && document.activeElement !== $(id) && !$(id).dataset.dirty) $(id).value = m[k] || '';
    }
    const ab = state.about || {};
    $('about').textContent = `CVT for Claude ${ab.app || ''} · plugin ${ab.plugin || '—'} · not affiliated with Anthropic`;
    // each project: ON (it follows the mode at the top) or OFF for this project only
    const ph = (state.projects || []).map(p => {
      const off = p.mode === 'off';
      return `<div class="proj"><span title="${esc(p.dir)}">&lrm;${esc(p.dir.split('/').filter(Boolean).pop() || p.dir)}</span>`
        + `<div class="power small" title="CVT in this project only; ON follows MANUAL / AUTO at the top">`
        + `<button data-pon="${esc(p.dir)}" data-v="default" class="${off ? '' : 'on'}">ON</button><button data-pon="${esc(p.dir)}" data-v="off" class="${off ? 'on' : ''}">OFF</button></div>`
        + `<button data-remove="${esc(p.dir)}">Remove</button></div>`;
    }).join('');
    if ($('projects').innerHTML !== ph) {
      $('projects').innerHTML = ph;
      $('projects').querySelectorAll('[data-pon]').forEach(n => { n.onclick = () => api.setProjectMode && api.setProjectMode(n.dataset.pon, n.dataset.v); });
      $('projects').querySelectorAll('[data-remove]').forEach(b => { b.onclick = () => project(b, () => api.removeProject(b.dataset.remove), 'CVT removed from'); });
    }
  }

  // The sessions a person is working in (state.live, three at most): a chip each under the gears: its number and
  // the project (the level is on the gears). One chip sits in the middle, two side by side; a quiet session's chip leaves.
  function renderLive(state) {
    const shown = state.session && state.session.id;
    const html = (state.live || []).map((s, i) => {
      const cls = ['sess', s.id === shown ? 'shown' : '', s.id === state.pinned ? 'pinned' : ''].filter(Boolean).join(' ');
      return `<div class="${cls}" data-sess="${esc(s.id)}" title="${esc(s.project || 'session')} · ${lvl(s.level)} · ${s.context ? Math.round(s.context / 1000) + 'k' : '—'}">`
        + `<span class="num">${i + 1}</span><span class="name">${esc(s.project || 'session')}</span></div>`;
    }).join('');
    if ($('live').innerHTML === html) return;
    $('live').innerHTML = html;
    $('live').className = `live n${(state.live || []).length}`;
    $('live').querySelectorAll('[data-sess]').forEach(n => { n.onclick = () => api.pinSession && api.pinSession(n.dataset.sess === state.pinned ? null : n.dataset.sess); });
  }

  // ---------- render ----------
  let lastKey = null, lastCtx = null, lastSession = null, lastSessionN = null, lastEvent = null, first = true;

  function render(state) {
    if (!state) return;
    const mode = state.mode || (state.session && state.session.mode) || '—';
    // MANUAL = on + the first Enter proposes, the second sends (teach); AUTO = on without teach; off lights neither.
    const pick = mode !== 'on' ? '' : state.teachOn ? 'manual' : 'auto';
    document.querySelectorAll('[data-mode]').forEach(b => { b.classList.toggle('on', b.dataset.mode === pick); b.disabled = !!state.demo; });
    document.querySelectorAll('[data-power]').forEach(b => { b.classList.toggle('on', b.dataset.power === mode); b.disabled = !!state.demo; });
    renderSettings(state);
    renderLive(state);
    const turns = state.turns || [];
    g.setThreshold(state.threshold || 250000);

    const n = (state.session && state.session.n) || 1;
    const sid = state.session && state.session.id;
    if (lastSessionN !== null && sid === lastSession && n > lastSessionN) g.pulse();
    if (sid !== lastSession && lastSession !== null && state.session && state.session.viaRenewal) g.pulse();
    const switched = sid !== lastSession;   // another session came on screen: its state settles, no working turn
    lastSession = sid; lastSessionN = n;
    g.setSession(n);

    const last = turns[turns.length - 1];
    const key = last ? `${last.session}|${last.ts}|${last.turnId || ''}` : null;
    const ctx = state.session && typeof state.session.context === 'number' ? state.session.context
      : last && typeof last.context_tokens === 'number' ? last.context_tokens : null;
    if (last && key !== lastKey) {
      // The end of a turn: the gears already turned to its level when it was asked (MANUAL) and only move if it went
      // at another level (AUTO, a skipped question); no extra working turn (2026-12-05). On start or on a session
      // switch they settle without a show.
      if (!first && !switched && recent(last.ts, 120000)) {
        g.setActive(lvl(last.sent), last.would);
        g.rotateTo(lvl(last.sent), { work: false }).then(() => g.setCtx(ctx || 0));
      } else {
        g.jumpTo(lvl(last.sent)); g.setActive(lvl(last.sent), last.would); g.setCtx(ctx || 0);
      }
      lastKey = key;
    } else if (ctx !== lastCtx) {
      g.setCtx(ctx || 0);  // no new turn line: the session-start load, or a running turn's context
    }
    lastCtx = ctx;
    renderStart(state);
    renderTeach(state);
    lastState = state; motion();

    // a renewal that just happened sends the wave
    const evs = state.events || [];
    const lastEv = evs[evs.length - 1];
    if (lastEv) {
      const evKey = `${lastEv.ts}|${lastEv.kind}|${lastEv.event || ''}`;
      if (evKey !== lastEvent && !first && recent(lastEv.ts, 60000)
        && lastEv.kind === 'renewal' && (lastEv.event === 'switch' || lastEv.event === 'pickup')) g.pulse();
      lastEvent = evKey;
    }
    first = false;
  }

  // plugin 0.8.20: a turn's level as it goes out (its start line): the gears turn to it while the model starts
  let lastStart = null;
  function renderStart(state) {
    const p = state.start;
    if (!p) return;
    const level = lvl(p.sent), key = `${p.ts}|${level}`;
    if (key === lastStart) return;
    lastStart = key;
    g.setActive(level, p.would || null); g.rotateTo(level, { work: false });
  }

  // MANUAL (plugin 0.6.0): a proposal waits for the second Enter; the gears show it before the turn goes.
  let lastTeach = null;
  function renderTeach(state) {
    const p = state.teach;
    if (!p) { lastTeach = null; return; }
    const level = lvl(p.chosen || p.proposed);
    const key = `${p.ts}|${p.event}|${level}`;
    if (key === lastTeach) return;
    lastTeach = key;
    g.setActive(level, null); g.rotateTo(level, { work: false });
  }

  // Working (the gears turn in place) while the shown session's question waits or a turn runs (a ctx line newer than its
  // last turn line); idle (slow, dimmer) otherwise; still with CVT off. A line that just came no longer counts: the turn
  // line itself kept the gears working ~8 s after the answer (removed 2026-12-05, the author).
  let lastState = null;
  function motion() {
    const st = lastState;
    if (!st) return;
    const sid = st.session && st.session.id;
    const row = (st.live || []).find(s => s.id === sid);
    const off = (st.mode || '') === 'off';
    g.setMotion(off ? 'still' : (st.teach || st.renewing || (row && row.busy)) ? 'working' : 'idle');  // a renewal too (2026-12-06)
  }
  setInterval(motion, 1000);

  // ---------- controls ----------
  $('addSource').onclick = () => api.addSource && api.addSource();
  $('sourceSel').onchange = e => api.setSource && api.setSource(e.target.value);
  $('thresholdSel').onchange = e => api.setSetting && api.setSetting('renewalThreshold', Number(e.target.value));
  $('renewalSel').onchange = e => api.setRenewal && api.setRenewal(e.target.value);
  // the renewal messages: saved when the field is left or Enter is pressed
  for (const [id, k] of [['msgSave', 'save'], ['msgLoad', 'load']]) {
    const f = $(id);
    f.oninput = () => { f.dataset.dirty = '1'; };
    const save = async () => {
      if (!f.dataset.dirty || !api.setMessages) return;
      const r = await api.setMessages({ [k]: f.value });
      delete f.dataset.dirty;
      $('msgHint').className = r && r.ok ? 'hint ok' : 'hint bad';
      $('msgHint').textContent = r && r.ok ? 'Saved. Used at the next renewal of a session opened after this.' : `Not saved: ${(r && r.message) || 'no answer'}`;
    };
    f.onblur = save;
    f.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); f.blur(); } };
  }
  // Setup and Remove: one at a time; the answer of Claude Code's own command is shown under the list.
  async function project(btn, call, done) {
    btn.disabled = true;
    $('setupMsg').className = 'hint'; $('setupMsg').textContent = 'Working…';
    const r = await call();
    btn.disabled = false;
    if (!r) { $('setupMsg').textContent = HINT; return; }
    $('setupMsg').className = r.ok ? 'hint ok' : 'hint bad';
    $('setupMsg').textContent = r.ok ? `${done} ${r.dir}. Reopen the open session in that project.` : `Failed: ${r.message}`;
  }
  $('setupBtn').onclick = () => api.setup && project($('setupBtn'), api.setup, 'CVT is on (MANUAL) in');
  $('minBtn').onclick = () => api.windowAction && api.windowAction('minimize');
  $('quitBtn').onclick = () => api.windowAction && api.windowAction('quit');
  $('settingsBtn').onclick = () => {
    const open = $('settings').hidden;
    $('settings').hidden = !open;
    $('settingsBtn').classList.toggle('on', open);
  };
  const TEACH = { manual: true, auto: false };
  document.querySelectorAll('[data-mode]').forEach(b => {
    b.onclick = async () => {
      if (!api.setSetting) return;
      await api.setSetting('teach', TEACH[b.dataset.mode]);
      await api.setSetting('mode', 'on');
    };
  });
  document.querySelectorAll('[data-power]').forEach(b => { b.onclick = () => api.setSetting && api.setSetting('mode', b.dataset.power); });
  const draw = state => {
    try { render(state); } finally { if (state && api.rendered) api.rendered(state.seq); }
  };
  if (api.onState) api.onState(draw);
  if (api.getState) api.getState().then(s => s && draw(s));
  else render({ mode: null, turns: [], events: [], source: '(no connection)' });
})();
