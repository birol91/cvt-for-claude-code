// CVT Monitor data model: folds CVT log lines (plugin/types LogLine) into what the UI shows.
// Pure, no I/O: the main process reads the files, the renderer feeds lines in. Works in Node (tests) and the browser.
(function (root) {
  'use strict';

  const LEVELS = ['low', 'medium', 'high', 'xhigh'];
  const DAY = 24 * 3600 * 1000;
  const WARM_MS = 55 * 60 * 1000;

  const t = s => { const n = Date.parse(s); return Number.isFinite(n) ? n : 0; };
  const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

  function createModel() {
    const sessions = new Map();   // id -> session record
    const prevOf = new Map();     // new session -> old session (renewal chain)
    const switchOf = new Map();   // renewal id -> old session (from `switch` lines)
    let settings = null;          // settings.json body
    let lessons = { up: 0, down: 0 };
    let arrival = 0;              // ingest order: breaks ties between equal timestamps

    function sess(id) {
      let s = sessions.get(id);
      if (!s) {
        s = { id, first: Infinity, last: 0, turns: [], renewal: [], keepwarm: [], subagents: [], lessonEvents: [],
          load: null, profile: null, profileMiss: 0, other: [], mode: null, model: null, renewalId: null, teach: null,
          client: undefined, ctx: null, repo: null };
        sessions.set(id, s);
      }
      return s;
    }

    /** Adds lines of one log file; returns the lines that are new events (all of them, in order). */
    function ingest(fileSession, lines) {
      const out = [];
      for (const l of lines) {
        if (!l || typeof l !== 'object' || typeof l.kind !== 'string') continue;
        const id = typeof l.session === 'string' && l.session ? l.session : fileSession;
        const s = sess(id);
        const ms = t(l.ts);
        s.seen = ++arrival;
        s.first = Math.min(s.first, ms || Infinity);
        s.last = Math.max(s.last, ms);
        if (l.mode) s.mode = l.mode;
        if (typeof l.repo === 'string' && l.repo) s.repo = l.repo;
        switch (l.kind) {
          case 'turn':
            s.turns.push(l);
            if (l.model) s.model = l.model;
            if (l.renewal && l.renewal.id) s.renewalId = l.renewal.id;
            break;
          case 'renewal':
            s.renewal.push(l);
            if (l.event === 'pickup' && l.old_session) prevOf.set(l.new_session || id, l.old_session);
            if ((l.event === 'switch' || l.event === 'auto') && l.renewal_id) switchOf.set(l.renewal_id, l.old_session || id);
            // 2026-12-06: the new session's start names its renewal, so it joins the chain before its pickup
            if (l.event === 'session-start' && l.renewal_id) s.renewalId = l.renewal_id;
            break;
          case 'keepwarm': s.keepwarm.push(l); break;
          case 'subagent': s.subagents.push(l); break;
          case 'lesson': s.lessonEvents.push(l); break;
          case 'load':
            s.load = l; s.other.push(l);
            if ('client' in l) s.client = l.client;   // plugin 0.7.4: cli, claude-vscode, sdk-… (null: not given)
            if ('interactive' in l) { s.interactive = l.interactive; s.surface = l.surface; }   // plugin 0.8.1
            break;
          case 'ctx': s.ctx = l; break;               // plugin 0.7.4: the context during a long turn
          case 'profile':
            s.other.push(l);
            if (l.event === 'would') s.profile = l;
            else if (l.event === 'would_miss') s.profileMiss++;
            break;
          case 'teach': s.teach = l; s.other.push(l); break; // teach mode: proposed / chosen (plugin 0.6.0)
          case 'start': s.start = l; break;           // plugin 0.8.20: the level a turn starts at, as it goes out
          default: s.other.push(l); break; // settings, decision, cls
        }
        out.push({ session: id, line: l });
      }
      return out;
    }

    function setSettings(body) { settings = body && typeof body === 'object' ? body : null; }
    let hafiza = '';
    /** hafiza.md: CVT's own readable memory (plugin 0.6.0), shown as it is. */
    function setHafiza(text) { hafiza = typeof text === 'string' ? text.slice(0, 20000) : ''; }

    /** lessons.jsonl text -> active up / down lessons (forgets removed, expired ones dropped). */
    function setLessons(text, now = Date.now()) {
      const items = new Map();
      for (const raw of String(text || '').split('\n')) {
        let l; try { l = JSON.parse(raw); } catch { continue; }
        if (!l || !l.id) continue;
        if (l.kind === 'lesson' || l.kind === 'down') {
          const ttl = l.ttl_days ?? (l.kind === 'lesson' ? 7 : null);
          items.set(l.id, { kind: l.kind, end: ttl == null ? Infinity : t(l.ts) + ttl * DAY });
        } else if (l.kind === 'forget') items.delete(l.id);
        else if (l.kind === 'refresh' && items.has(l.id)) items.get(l.id).end = t(l.ts) + (l.ttl_days || 30) * DAY;
      }
      lessons = { up: 0, down: 0 };
      for (const v of items.values()) if (v.end > now) lessons[v.kind === 'lesson' ? 'up' : 'down']++;
    }

    function prev(id) {
      if (prevOf.has(id)) return prevOf.get(id);
      const rid = sessions.get(id)?.renewalId;
      return rid && switchOf.has(rid) && switchOf.get(rid) !== id ? switchOf.get(rid) : null;
    }
    function chain(id) {
      const ids = [id], seen = new Set(ids);
      for (let p = prev(id); p && !seen.has(p); p = prev(p)) { ids.unshift(p); seen.add(p); }
      return ids;
    }

    /**
     * 2026-12-06 (the author): a renewal in progress on this session's chain: approved (`accept`) and not yet picked up by the
     * new session (or cancelled, declined, expired, failed); at most 15 minutes. The gears turn meanwhile.
     */
    const RENEWAL_ENDS = new Set(['pickup', 'cancel', 'decline', 'expire', 'error']);
    function renewing(id, now = Date.now()) {
      const evs = chain(id).flatMap(x => sessions.get(x)?.renewal || []).sort((a, b) => t(a.ts) - t(b.ts));
      let on = false, at = 0;
      for (const l of evs) {
        if (l.event === 'accept') { on = true; at = t(l.ts); }
        else if (RENEWAL_ENDS.has(l.event)) on = false;
      }
      return on && now - at < 15 * 60 * 1000;
    }

    /** Sessions, most recently written first. */
    function list() {
      return [...sessions.values()].filter(s => s.last > 0).sort((a, b) => b.last - a.last || b.seen - a.seen)
        .map(s => ({ id: s.id, n: chain(s.id).length, last: new Date(s.last).toISOString(), first: new Date(s.first).toISOString(),
          turns: s.turns.length, mode: s.mode }));
    }
    const latest = () => list()[0]?.id ?? null;
    /**
     * The session the window follows: the most recently written one that a person works in. A background session
     * (client `sdk-…`: an SDK host app, a hook's `claude -p`) is never followed; a session whose client is known comes
     * before one logged by an older plugin, which says nothing about its client. A renewed session with no load line
     * of its own has the client of the session it continues.
     */
    const clientOf = id => chain(id).map(x => sessions.get(x)?.client).reverse().find(c => c !== undefined);
    /**
     * A session no person is in: an SDK host (client `sdk-…`), or a `-p` run (not interactive and drawn nowhere; a hook's
     * `claude -p` started from the VS Code panel inherits the client name `claude-vscode`, seen live 2026-12-05). A
     * session that asked the person for a level (a teach line) is theirs whatever its load line says.
     */
    const background = s => {
      if (s.teach) return false;
      const c = clientOf(s.id);
      return (typeof c === 'string' && c.startsWith('sdk')) || (s.interactive === false && (s.surface ?? null) === null);
    };
    /** A session's context: the newest of its start load, a running turn's ctx line, its turns and a pickup. */
    function contextOf(s) {
      let ctx = null, ctxTs = 0;
      const see = (v, ts) => { if (Number.isFinite(v) && ts >= ctxTs) { ctx = v; ctxTs = ts; } };
      if (s.load && s.load.load) see(s.load.load.total, t(s.load.ts));
      if (s.ctx) see(s.ctx.context_tokens, t(s.ctx.ts));
      for (const l of s.turns) see(l.context_tokens, t(l.ts));
      for (const l of s.renewal) if (l.event === 'pickup') see(l.context_after, t(l.ts));
      return { ctx, ctxTs };
    }
    /**
     * The sessions a person is working in now, for the window's list: written within `windowMs`, no background
     * session, a renewed session in place of the one it continues; oldest first, so a row keeps its place. The
     * session the window would show (`keep`) is always in it, however long ago it was written.
     * `busy`: a proposal waits for its answer, or a turn is running (a ctx line newer than the last turn line).
     */
    function live(now = Date.now(), windowMs = 30 * 60 * 1000, keep = followed()) {
      const continued = new Set([...sessions.keys()].map(id => prev(id)).filter(Boolean));
      const projectOf = s => (s.repo || chain(s.id).map(x => sessions.get(x)?.repo).find(Boolean) || '').split('#')[0] || null;
      const shown = [...sessions.values()]
        .filter(s => s.last > 0 && (now - s.last <= windowMs || s.id === keep) && !continued.has(s.id))
        .filter(s => !background(s));
      // App 0.3.1 (the author): a session that went on in a new one of the same project and client (a host's restart resuming
      // a copy; no CVT renewal links them) leaves the list once the new one starts after its last line; sessions that
      // run at the same time both stay
      const replaced = s => s.id !== keep && shown.some(o => o !== s && o.first > s.last && projectOf(o) === projectOf(s)
        && projectOf(s) !== null && clientOf(o.id) === clientOf(s.id));
      return shown.filter(s => !replaced(s))
        .sort((a, b) => chain(a.id).map(x => sessions.get(x)?.first ?? Infinity)[0] - chain(b.id).map(x => sessions.get(x)?.first ?? Infinity)[0] || a.seen - b.seen)
        .map(s => {
          const lastTurn = s.turns[s.turns.length - 1] || null;
          const since = lastTurn ? t(lastTurn.ts) : 0;
          const waiting = !!s.teach && t(s.teach.ts) > since;
          return { id: s.id, project: projectOf(s),
            client: clientOf(s.id) ?? null, level: waiting ? (s.teach.chosen || s.teach.proposed) : lastTurn ? lastTurn.sent ?? null : null,
            context: contextOf(s).ctx, last: new Date(s.last).toISOString(), busy: waiting || (!!s.ctx && t(s.ctx.ts) > since) };
        });
    }
    function followed() {
      const client = clientOf;
      const order = list().filter(x => !background(sessions.get(x.id))).map(x => ({ id: x.id, client: client(x.id) }));
      return (order.find(s => typeof s.client === 'string') || order[0])?.id ?? null;
    }

    function effective() { return (settings && settings.effective) || {}; }
    function threshold() {
      const v = effective().renewalThreshold ?? settings?.overrides?.renewalThreshold;
      return Number.isFinite(v) && v > 0 ? v : 250000;  // the plugin's default since 0.8.5
    }

    /** Level counts and activity of one day over every session (today, else the last day with turns). */
    function distribution(now) {
      const all = [];
      for (const s of sessions.values()) for (const l of s.turns) all.push(l);
      if (!all.length) return null;
      let key = dayKey(now), day = all.filter(l => dayKey(t(l.ts)) === key);
      let today = true;
      if (!day.length) {
        const lastMs = Math.max(...all.map(l => t(l.ts)));
        key = dayKey(lastMs); day = all.filter(l => dayKey(t(l.ts)) === key); today = false;
      }
      const counts = { low: 0, medium: 0, high: 0, xhigh: 0 };
      const sent = { low: 0, medium: 0, high: 0, xhigh: 0 };
      let routed = 0, differ = 0, lowered = 0, raised = 0;
      for (const l of day) {
        if (!LEVELS.includes(l.would)) continue;
        counts[l.would]++; routed++;
        if (LEVELS.includes(l.sent)) sent[l.sent]++;
        if (l.user && l.would !== l.user) {
          differ++;
          if (LEVELS.indexOf(l.would) < LEVELS.indexOf(l.user)) lowered++; else raised++;
        }
      }
      return { isToday: today, date: new Date(day.length ? t(day[day.length - 1].ts) : now).toISOString(), turns: day.length,
        routed, dist: counts, sent, activity: routed ? differ / routed : 0, differ, lowered, raised };
    }

    /** The derived state for one session at time `now` (shape: app/STATE.md). */
    function view(id, now = Date.now()) {
      const s = id ? sessions.get(id) : null;
      const eff = effective();
      const ids = s ? chain(id) : [];
      const all = ids.map(x => sessions.get(x)).filter(Boolean);
      const newest = key => [...sessions.values()].filter(x => x[key]).sort((a, b) => t(b[key].ts) - t(a[key].ts))[0]?.[key] || null;

      let session = null, keepwarm = null, events = [];
      if (s) {
        const { ctx, ctxTs } = contextOf(s);
        session = { id, n: ids.length, chain: ids, mode: s.mode, model: s.model, context: ctx,
          contextTs: ctxTs ? new Date(ctxTs).toISOString() : null, turnCount: s.turns.length,
          first: new Date(s.first).toISOString(), last: new Date(s.last).toISOString() };

        // Keep-warm: last ping or would_ping; the cache lives ~55 min after the last request that used it.
        let lastUse = 0;
        for (const l of s.turns) if (l.usage && (l.usage.cache_write > 0 || l.usage.cache_read > 0)) lastUse = Math.max(lastUse, t(l.ts));
        for (const l of s.keepwarm) if (/^ping-\d+$/.test(l.event || '')) lastUse = Math.max(lastUse, t(l.ts));
        keepwarm = { last: s.keepwarm[s.keepwarm.length - 1] || null,
          pings: s.keepwarm.filter(l => /^ping-\d+$/.test(l.event || '')).length,
          wouldPings: s.keepwarm.filter(l => l.event === 'would_ping').length,
          lastCacheUse: lastUse ? new Date(lastUse).toISOString() : null,
          expires: lastUse ? new Date(lastUse + WARM_MS).toISOString() : null };

        for (const x of all) events.push(...x.renewal, ...x.keepwarm, ...x.subagents, ...x.lessonEvents, ...x.other);
        events.sort((a, b) => t(a.ts) - t(b.ts));
        events = events.slice(-50);
      }
      return {
        mode: eff.mode || s?.mode || null, settings: eff, threshold: threshold(),
        sessions: list(), session, turns: s ? s.turns.slice(-50) : [], events,
        today: distribution(now), lessons, keepwarm,
        lastLoad: (s && s.load) || newest('load'), lastProfile: (s && s.profile) || newest('profile'),
        profileMiss: s ? s.profileMiss : 0,
        // Teach mode: a proposal waits for the person's second Enter when its line is newer than the last turn line.
        teach: s && s.teach && (!s.turns.length || t(s.teach.ts) > t(s.turns[s.turns.length - 1].ts)) ? s.teach : null,
        teachOn: !!eff.teach,
        // plugin 0.8.20: a turn that started and has no turn line yet: the gears turn to its level now
        start: s && s.start && (!s.turns.length || t(s.start.ts) > t(s.turns[s.turns.length - 1].ts)) ? s.start : null,
        renewing: s ? renewing(id, now) : false,
        hafiza,
      };
    }

    return { ingest, setSettings, setLessons, setHafiza, view, list, latest, followed, live, chain };
  }

  const api = { createModel, LEVELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CVTModel = api;
})(typeof self !== 'undefined' ? self : this);
