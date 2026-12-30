// CVT Monitor: the planetary gear set (geometry from docs/cvt-visual-v3.html; look: "Arka ışık", 2026-12-01: dark
// gear silhouettes, cyan light leaking between the teeth, a solid glowing context arc). Haiku 5.5 is the sun, the four effort
// levels are the planets, the fixed model is the ring; a CACHE arc around the ring fills with the context.
// buildGears(svg, { mini }) returns a small controller the app drives from CVT's log lines.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const LEVELS = [
    { key: 'low', color: '#34d1bf' },
    { key: 'medium', color: '#4f9dff' },
    { key: 'high', color: '#f5c542' },
    { key: 'xhigh', color: '#ff5d73' },
  ];
  const ZS = 20, ZP = 16, ZR = 52, M = 6.5, RP = M * ZP / 2, A = M * (ZS + ZP) / 2;
  const PHI = LEVELS.map((_, i) => -Math.PI / 2 + i * Math.PI / 2);
  const P = (r, a) => `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
  const deg = r => r * 180 / Math.PI;
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const P0 = PHI.map(f => f + Math.PI + f * ZS / ZP - Math.PI / ZP);
  const R0 = PHI[0] - ((PHI[0] - P0[0]) * ZP - Math.PI) / ZR;

  function gearPath(z, internal, m = M) {
    const p = 2 * Math.PI / z, rp = m * z / 2;
    const root = internal ? rp + 1.25 * m : rp - 1.25 * m, tip = internal ? rp - m : rp + m;
    const wr = .34 * p, wt = .17 * p;
    let d = '';
    for (let k = 0; k < z; k++) {
      const a = k * p;
      d += k === 0 ? `M${P(root, a - wr)}` : `A${root} ${root} 0 0 1 ${P(root, a - wr)}`;
      d += `L${P(tip, a - wt)}A${tip} ${tip} 0 0 1 ${P(tip, a + wt)}L${P(root, a + wr)}`;
    }
    return d + `A${root} ${root} 0 0 1 ${P(root, -wr)}Z`;
  }
  const el = (tag, attrs, parent, text) => {
    const n = document.createElementNS(NS, tag);
    // style goes through the CSSOM: the page's CSP blocks style attributes, set ones included.
    for (const [k, v] of Object.entries(attrs)) k === 'style' ? (n.style.cssText = v) : n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };

  let uid = 0;
  function buildGears(svg, opts = {}) {
    const id = `g${++uid}`;
    const mini = !!opts.mini;
    svg.setAttribute('viewBox', mini ? '-250 -250 500 500' : '-285 -285 570 570');
    // "Arka ışık" (the author's reference, 2026-12-01): dark silhouettes, a backlight behind them, one cyan palette.
    const C = { bg: '#05080B', disc: '#071015', ring: '#060C10', body: '#081318', sunBody: '#081318', line: '#1C9DB5',
      cyan: '#22D3EE', cyanHi: '#67E8F9', text: '#E2EEF2', label: '#7FD8E8', labelHi: '#E6FBFF', muted: '#8A9BA6',
      violet: '#A78BFA', dot: '#22D3EE', track: '#0D1A20', amber: '#F59E0B', red: '#F87171', activeFill: '#22D3EE' }
    // Tones (2026-12-05): 'full' as drawn so far; 'soft' a dimmer backlight and edges; 'quiet' no backlight, the
    // gears in faint outline and only the level in use lit.
    const tone = ['soft', 'quiet'].includes(opts.tone) ? opts.tone : 'full';
    const T = { full: { back: [.55, .28], glow: 6, edge: 1, arc: 7 }, soft: { back: [.28, .14], glow: 4, edge: .6, arc: 5 },
      quiet: { back: [0, 0], glow: 3, edge: .35, arc: 4 } }[tone];
    if (tone !== 'full') Object.assign(C, { line: tone === 'soft' ? '#178197' : '#145F6E', dot: tone === 'soft' ? '#1AA9C2' : '#16606E',
      label: tone === 'soft' ? '#6BB8C6' : '#5E8F99', activeFill: tone === 'soft' ? '#1EB6CF' : '#0B3E4A' });
    const FONT = 'Space Grotesk, SF Pro Display, -apple-system, Inter, system-ui, sans-serif'
    const defs = el('defs', {}, svg);
    const glow = el('filter', { id: `${id}Glow`, x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
    el('feGaussianBlur', { stdDeviation: T.glow, result: 'b' }, glow);
    const mg = el('feMerge', {}, glow); el('feMergeNode', { in: 'b' }, mg); el('feMergeNode', { in: 'SourceGraphic' }, mg);
    const url = n => `url(#${id}${n})`;
    const soft = el('filter', { id: `${id}Soft`, x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
    el('feGaussianBlur', { stdDeviation: 3, result: 'b' }, soft);
    const ms = el('feMerge', {}, soft); el('feMergeNode', { in: 'b' }, ms); el('feMergeNode', { in: 'SourceGraphic' }, ms);
    // the backlight: brightest at the centre, fading out before the ring
    const back = el('radialGradient', { id: `${id}Back` }, defs);
    el('stop', { offset: '0%', 'stop-color': C.cyan, 'stop-opacity': T.back[0] }, back);
    el('stop', { offset: '45%', 'stop-color': '#0E7490', 'stop-opacity': T.back[1] }, back);
    el('stop', { offset: '100%', 'stop-color': C.disc, 'stop-opacity': 0 }, back);

    // the frame: a thin outer circle, the context track, a thin inner circle
    el('circle', { r: 247, fill: 'none', stroke: C.line, 'stroke-width': 1, opacity: .3 }, svg);
    el('circle', { r: 232, fill: 'none', stroke: C.track, 'stroke-width': 12 }, svg);
    el('circle', { r: 219, fill: 'none', stroke: C.line, 'stroke-width': 1, opacity: .45 }, svg);

    // the CONTEXT arc, clockwise from the top; the full circle is the renewal threshold (2026-12-06, the author; before: 1.5 ×)
    const arc = el('path', { d: '', fill: 'none', stroke: C.cyan, 'stroke-width': T.arc, 'stroke-linecap': 'round', filter: url('Soft') }, svg);
    if (!mini) el('text', { x: 0, y: -258, 'text-anchor': 'middle', fill: C.cyanHi, 'font-size': 10, 'letter-spacing': 2, 'font-weight': 700 }, svg, "THIS TURN'S EFFORT")
    const tri = el('path', { d: 'M -7 -250 L 7 -250 L 0 -238 Z', fill: C.cyan }, svg)
    // The working sweep (option B of docs/app-working-designs.html, 2026-12-05): a soft comet of light runs clockwise
    // round the context track every 3.5 s, with a thin glint on the outer line; above the arc, below the pointer. It
    // fades in and out with the working state (setMotion).
    const sweepBlur = el('filter', { id: `${id}Sweep`, x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
    el('feGaussianBlur', { stdDeviation: 2.5 }, sweepBlur);
    const sweep = el('g', { opacity: 0, 'pointer-events': 'none' }, svg);
    svg.insertBefore(sweep, tri);
    sweep.style.mixBlendMode = 'screen';
    const tail = (r, span, n, width) => {
      for (let j = 0; j < n; j++) {
        const t0 = span * j / n, t1 = span * (j + 1) / n;
        el('path', { d: `M ${P(r, -Math.PI / 2 - t1)} A ${r} ${r} 0 0 1 ${P(r, -Math.PI / 2 - t0)}`, fill: 'none',
          stroke: C.cyanHi, 'stroke-width': width, opacity: (0.9 * Math.pow(1 - j / n, 2)).toFixed(3) }, sweep);
      }
    };
    tail(232, 1.35, 28, 6);
    tail(247, 0.8, 16, 1.6);
    el('circle', { cx: 0, cy: -232, r: 5, fill: C.cyanHi, filter: url('Sweep'), opacity: .9 }, sweep);
    let sweepAng = 0, sweepK = 0;
    const tick = el('g', {}, svg);
    const tickLine = el('line', { stroke: C.text, 'stroke-width': 2.5 }, tick);
    const tickNum = mini ? null : el('text', { 'text-anchor': 'end', fill: C.text, 'font-size': 11, 'font-weight': 700 }, tick, '200k');
    const tickSub = mini ? null : el('text', { 'text-anchor': 'end', fill: C.text, 'font-size': 11 }, tick, 'renewal');
    let ctxBig = null, ctxSess = null;
    if (!mini) {
      const g = el('g', { 'font-weight': 700, 'text-anchor': 'start' }, svg);
      el('text', { x: -262, y: -238, fill: C.muted, 'font-size': 10, 'letter-spacing': 1.5, 'font-weight': 600 }, g, 'CACHE / CONTEXT');
      ctxBig = el('text', { x: -262, y: -208, fill: C.cyan, 'font-size': 30, 'font-family': FONT }, g, '—');
      ctxSess = el('text', { x: -262, y: -190, fill: C.violet, 'font-size': 12, 'font-weight': 600 }, g, 'Session #1');
    }
    const wave = el('circle', { r: 0, fill: 'none', stroke: C.violet, 'stroke-width': 10, opacity: 0, 'pointer-events': 'none' }, svg);

    // ring (the fixed model): a dark disc lit from behind, then the internal gear as a dark silhouette
    el('circle', { r: 192, fill: C.disc }, svg);
    el('circle', { r: 190, fill: url('Back') }, svg);
    const ringGear = el('path', { d: `M 213 0 A 213 213 0 1 1 -213 0 A 213 213 0 1 1 213 0 Z ${gearPath(ZR, true)}`, 'fill-rule': 'evenodd',
      fill: C.ring, stroke: C.line, 'stroke-width': 1.2, 'stroke-linejoin': 'round', transform: `rotate(${deg(R0)})` }, svg);
    if (!mini) el('text', { x: 0, y: 266, 'text-anchor': 'middle', fill: C.muted, 'font-size': 10, 'letter-spacing': 2, 'font-weight': 600 }, svg, 'FIXED MODEL · NEVER CHANGES');

    // a gear silhouette: dark body with a thin lit edge, eight small lit dots, a dark hub
    const holed = (parent, z, m, holeR, holeAt, hubR, body, line, width) => {
      const spin = el('g', {}, parent);
      el('path', { d: gearPath(z, false, m), fill: body, stroke: line, 'stroke-width': width, 'stroke-linejoin': 'round' }, spin);
      const holes = [];
      for (let k = 0; k < 8; k++) {
        const a = k * Math.PI / 4 + Math.PI / 8;
        holes.push(el('circle', { cx: (holeAt * Math.cos(a)).toFixed(2), cy: (holeAt * Math.sin(a)).toFixed(2), r: holeR, fill: C.dot, opacity: .85 * T.edge + (1 - T.edge) * .4 }, spin));
      }
      const hub = el('circle', { r: hubR, fill: C.bg, stroke: line, 'stroke-width': 1.5 }, parent);
      return { spin, body: spin.firstChild, hub, holes };
    };

    // carrier, planets, sun
    const carrier = el('g', {}, svg);
    const planetsG = el('g', {}, svg);
    const planets = LEVELS.map(lv => {
      const g = el('g', {}, planetsG);
      const ghost = el('g', { opacity: 0, style: 'transition: opacity .6s' }, g);
      el('circle', { r: RP + 15, fill: 'none', stroke: C.cyanHi, 'stroke-width': 2, 'stroke-dasharray': '3 6', opacity: .95 }, ghost);
      const gear = holed(g, ZP, M, 2.4, 37, 31, C.body, C.line, 1.2);
      const label = el('text', { 'text-anchor': 'middle', y: 5, fill: C.label, 'font-size': 14, 'font-weight': 600 }, g, lv.key);
      const ghostTag = el('g', { opacity: 0, style: 'transition: opacity .6s' }, g);
      el('rect', { x: -40, y: RP + 18, width: 80, height: 18, rx: 9, fill: C.bg, stroke: C.cyanHi, 'stroke-width': 1.2 }, ghostTag);
      el('text', { 'text-anchor': 'middle', y: RP + 31, fill: C.cyanHi, 'font-size': 10.5, 'font-weight': 700 }, ghostTag, 'CVT would pick');
      return { g, spin: gear.spin, body: gear.body, hub: gear.hub, holes: gear.holes, label, ghost, ghostTag };
    });
    const sun = el('g', {}, svg);
    const sunGear = holed(sun, ZS, M, 2.6, 52, 44, C.sunBody, tone === 'quiet' ? C.line : C.cyan, 1.5);
    if (opts.onSun) { sun.style.cursor = 'pointer'; sun.addEventListener('click', opts.onSun); }
    const sunText = el('g', { 'pointer-events': 'none' }, svg);
    el('text', { y: -2, 'text-anchor': 'middle', fill: C.labelHi, 'font-size': 16.5, 'font-weight': 700, 'font-family': FONT }, sunText, 'Haiku 5.5');
    el('text', { y: 15, 'text-anchor': 'middle', fill: C.cyanHi, 'font-size': 11.5, 'font-weight': 600 }, sunText, 'classifier');

    // the subagent satellite (shown briefly when a subagent line arrives)
    const sat = el('g', { style: 'opacity:0; transition: opacity .5s' }, svg);
    let satSpin = null, satLabel = null;
    if (!mini) {
      el('line', { x1: 150, y1: -150, x2: 200, y2: -200, stroke: C.line, 'stroke-width': 1.5, 'stroke-dasharray': '4 4' }, sat);
      const sg = el('g', { transform: 'translate(222 -222)' }, sat);
      satSpin = el('g', {}, sg);
      el('path', { d: gearPath(10, false, 4.2), fill: C.body, stroke: C.cyan, 'stroke-width': 1.5 }, satSpin);
      el('circle', { r: 9, fill: C.bg, stroke: C.cyan, 'stroke-width': 2 }, sg);
      el('text', { x: 222, y: -172, 'text-anchor': 'middle', fill: C.cyan, 'font-size': 11, 'font-weight': 700 }, sat, 'subagent');
      satLabel = el('text', { x: 222, y: -158, 'text-anchor': 'middle', fill: C.muted, 'font-size': 10.5 }, sat, '');
    }
    // ---- motion ----
    let theta = 0, ctx = 0, threshold = 200000, satAngle = 0, satOn = false, busy = Promise.resolve();
    const load = () => 0.75 + Math.min(ctx / threshold, 1.5) / 1.5 * 0.9; // a big context makes the gears heavier
    // `sp`: the gears turning in place (2026-12-05): the sun turns by sp, the planets and the ring follow as meshed gears,
    // and the carrier stays, so the level in use stays under the pointer
    let sp = 0;
    // A gear that turns is a picture of its own (will-change): the screen turns the picture instead of painting every tooth
    // again in each frame. What stands still is not touched.
    const turn = (e, a) => { e.style.transform = `rotate(${deg(a)}deg)`; };
    [ringGear, sunGear.spin, ...planets.map(p => p.spin)].forEach(e => { e.style.willChange = 'transform'; });
    let drawn = null;
    function draw(tc) {
      const ts = tc * (ZS + ZR) / ZS + sp;
      turn(ringGear, R0 - sp * ZS / ZR);
      turn(sunGear.spin, ts);
      const moved = tc !== drawn;
      drawn = tc;
      if (moved) carrier.setAttribute('transform', `rotate(${deg(tc)})`);
      planets.forEach((p, i) => {
        const f = PHI[i] + tc, tp = P0[i] + tc - (ts - tc) * ZS / ZP;
        if (moved) p.g.setAttribute('transform', `translate(${(A * Math.cos(f)).toFixed(2)} ${(A * Math.sin(f)).toFixed(2)})`);
        turn(p.spin, tp);
      });
    }
    const animate = (dur, step) => new Promise(res => {
      const t0 = performance.now();
      const frame = now => {
        const k = Math.min(1, (now - t0) / dur);
        step(ease(k));
        k < 1 ? requestAnimationFrame(frame) : res();
      };
      requestAnimationFrame(frame);
    });
    let satRuns = false;  // one loop, and only while a sub-agent is shown
    function satLoop() {
      satRuns = satOn && !!satSpin;
      if (!satRuns) return;
      satAngle += 2.2; satSpin.setAttribute('transform', `rotate(${satAngle})`);
      requestAnimationFrame(satLoop);
    }

    const idx = level => LEVELS.findIndex(l => l.key === level);
    // Turn the carrier until the level's planet sits under the pointer; then one full working turn.
    function rotateTo(level, { work = true } = {}) {
      const i = idx(level);
      if (i < 0) return busy;
      busy = busy.then(async () => {
        const target = -Math.PI / 2 - PHI[i];
        const delta = ((target - theta) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        const from = theta;
        if (delta > .01) await animate((800 + delta * 380) * load(), e => { theta = from + delta * e; draw(theta); });
        if (work) { const f2 = theta; await animate(1500 * load(), e => { theta = f2 + 2 * Math.PI * e; draw(theta); }); }
      });
      return busy;
    }
    function jumpTo(level) {
      const i = idx(level);
      if (i < 0) return;
      theta = -Math.PI / 2 - PHI[i]; draw(theta);
    }
    function setActive(sent, would) {
      const si = idx(sent), wi = would && would !== sent ? idx(would) : -1;
      planets.forEach((p, k) => {
        const on = k === si;
        p.g.setAttribute('filter', on ? url('Glow') : '');
        p.body.setAttribute('fill', on ? C.activeFill : C.body);
        p.body.setAttribute('stroke', on ? C.cyanHi : C.line);
        p.holes.forEach(h => h.setAttribute('fill', on ? '#0B4552' : C.dot));
        p.hub.setAttribute('fill', on ? '#020507' : C.bg);
        p.hub.setAttribute('stroke', on ? '#ECFEFF' : C.line);
        p.hub.setAttribute('stroke-width', on ? 2.5 : 1.5);
        p.label.setAttribute('fill', on ? C.labelHi : C.label);
        p.label.setAttribute('font-size', on ? 16.5 : 14);
        p.label.setAttribute('font-weight', on ? 700 : 600);
        p.ghost.setAttribute('opacity', k === wi ? 1 : 0);
        p.ghostTag.setAttribute('opacity', k === wi && !mini ? 1 : 0);
      });
    }
    function setThreshold(t) {
      threshold = t > 0 ? t : 200000;
      const a = -Math.PI / 2 + 2 * Math.PI / 1.5; // (2026-12-06: the full circle is the threshold; the mark is hidden below)
      tick.setAttribute('opacity', 0);
      const c = Math.cos(a), s = Math.sin(a);
      tickLine.setAttribute('x1', 224 * c); tickLine.setAttribute('y1', 224 * s);
      tickLine.setAttribute('x2', 246 * c); tickLine.setAttribute('y2', 246 * s);
      if (tickNum) {
        tickNum.textContent = `${Math.round(threshold / 1000)}k`;
        tickNum.setAttribute('x', 250 * c - 6); tickNum.setAttribute('y', 250 * s + 14);
        tickSub.setAttribute('x', 250 * c - 6); tickSub.setAttribute('y', 250 * s + 28);
      }
      setCtx(ctx);
    }
    function setCtx(tokens) {
      ctx = Math.max(0, tokens || 0);
      const frac = Math.min(ctx / threshold, 1);  // full at the renewal threshold
      // opts.plainArc (2026-12-06): the arc keeps its cyan however full the context is (a host that wants no alarm colour)
      const hot = !opts.plainArc && ctx >= threshold, warm = !opts.plainArc && ctx >= threshold * .6;
      const on = hot ? C.red : warm ? C.amber : C.cyan;
      const end = -Math.PI / 2 + Math.max(frac, .002) * 2 * Math.PI * .9999;
      arc.setAttribute('d', `M 0 -232 A 232 232 0 ${frac > .5 ? 1 : 0} 1 ${P(232, end)}`);
      arc.setAttribute('stroke', on);
      arc.setAttribute('opacity', ctx ? 1 : 0);
      tri.setAttribute('fill', C.cyan);
      if (ctxBig) {
        ctxBig.textContent = ctx ? `${Math.round(ctx / 1000)}k` : '—';
        ctxBig.setAttribute('fill', hot ? C.red : warm ? C.amber : C.cyan);
      }
    }
    function setSession(n) { if (ctxSess) ctxSess.textContent = `Session #${n}`; }
    function pulse() {
      const t0 = performance.now();
      const frame = now => {
        const k = Math.min(1, (now - t0) / 1100);
        wave.setAttribute('r', 40 + k * 200); wave.setAttribute('opacity', (1 - k) * .9); wave.setAttribute('stroke-width', 12 - k * 9);
        if (k < 1) requestAnimationFrame(frame); else wave.setAttribute('opacity', 0);
      };
      requestAnimationFrame(frame);
    }
    function showSubagent(label) {
      if (!satLabel) return;
      satLabel.textContent = label; sat.style.opacity = 1; satOn = true;
      if (!satRuns) satLoop();
      clearTimeout(showSubagent.t);
      showSubagent.t = setTimeout(() => { sat.style.opacity = 0; satOn = false; }, 6000);
    }
    jumpTo('high'); setActive('high'); setThreshold(200000);
    /**
     * Motion between moves (2026-12-05): 'working' turns the gears in place like a spinner while a message is asked or
     * runs, 'idle' turns them slowly and fades the drawing, 'rest' is idle standing still, 'still' stops them. A big context makes them heavier.
     */
    const RATE = { still: 0, rest: 0, idle: 0.07, working: 0.9 };
    // One loop, whatever the switches between working and idle (2026-12-28: each switch used to add another one, so the load
    // grew with every message), and no more frames than the motion needs instead of the screen's own rate.
    // Each frame is timed from the screen update of the last one, so they come evenly: a clock of its own drifts against the
    // screen's, and a frame then comes one update early and the next one late (2026-12-29: the gears seemed to catch).
    // A host with loops of its own gives its nextFrame (opts), so all of them change in one screen update.
    const FPS = { working: 30, idle: 8 };  // idle turns so slowly that a frame moves it less than a pixel
    let motion = 'still', lastFrame = 0, spins = false;
    const nextFrame = opts.nextFrame || ((ms, draw, from) => {
      // asked for early and passed on until the wanted update: after a pause Chromium skips one, at 60 Hz the very one needed
      const turn = now => (now < from + ms - 4 ? requestAnimationFrame(turn) : draw(now));
      setTimeout(() => requestAnimationFrame(turn), from + ms - 10 - performance.now());
    });
    svg.style.transition = 'opacity .8s ease';
    const idleOpacity = String(opts.idleOpacity ?? 0.42);  // the app does not fade (1, 2026-12-05); a host app may keep 0.42
    function setMotion(m) {
      const next = RATE[m] === undefined ? 'still' : m;
      svg.style.opacity = next === 'idle' || next === 'rest' ? idleOpacity : '1';
      if (next === motion) return;
      motion = next;
      if (RATE[motion] && !spins) { spins = true; lastFrame = 0; requestAnimationFrame(spinFrame); }
    }
    function spinFrame(now) {
      if (!RATE[motion]) { spins = false; sweep.setAttribute('opacity', 0); sweepK = 0; return; }
      if (lastFrame) {
        const dt = Math.min(0.2, (now - lastFrame) / 1000);
        sp += RATE[motion] * dt / load(); draw(theta);
        // the sweep eases to full while working and out (with its pace) when idle, over ~0.8 s like the fade
        sweepK += ((motion === 'working' ? 1 : 0) - sweepK) * Math.min(1, dt / 0.27);
        sweepAng = (sweepAng + dt * (360 / 3.5) * sweepK) % 360;
        sweep.setAttribute('transform', `rotate(${sweepAng.toFixed(2)})`);
        sweep.setAttribute('opacity', sweepK.toFixed(3));
      }
      lastFrame = now;
      nextFrame(1000 / FPS[motion], spinFrame, now);
    }
    return { rotateTo, jumpTo, setActive, setCtx, setThreshold, setSession, pulse, showSubagent, setMotion, LEVELS };
  }

  window.CVTGears = { buildGears, LEVELS };
})();
