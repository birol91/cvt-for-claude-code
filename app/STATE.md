# CVT Monitor: the renderer's state

The main process folds CVT's log lines into one derived state (`lib/model.js` `view()` plus `main.js`
`buildState()`) and pushes it whole on every change, debounced 80 ms. The renderer never reads files. The window
(one small always-on-top view since 2026-12-05) draws the gears, the mode and the source / session lists from it; the
other fields are computed but not shown.

## API (`window.cvt`, from `preload.js`)

| Call | What it does |
|---|---|
| `onState(cb)` | `cb(state)` on every change; returns an unsubscribe function |
| `getState()` | Promise of the current state (null before a source is active) |
| `addSource()` | Folder picker; the chosen folder becomes the active source and is remembered. Promise<boolean> |
| `removeSource(dir)` | Forget an added folder (not the default one) |
| `setSource(dir)` | Make one of `state.sources[].dir` active |
| `setup()` | Folder picker, then CVT is installed in that project (MANUAL). Promise<{ ok, message, dir, version } \| null> |
| `setProjectMode(dir, mode)` | One project's own mode: `default`, `off`, `manual` or `auto` (the `projects` layer of `settings.json`). Promise<boolean> |
| `removeProject(dir)` | Take CVT out of a project of `state.projects`. Promise<{ ok, message, dir } \| null> |
| `pinSession(id)` | Stay on one session of `state.live`; `null` follows the events again |
| `windowAction(what)` | `'minimize'` or `'quit'` |
| `setSetting(key, value)` | CVT's controls: `mode` (`off` / `on`), `teach` (boolean) or `renewalThreshold` (100000, 200000, 500000, 750000, 1000000) of the active source's `settings.json`. Promise<boolean> |
| `rendered(seq)` | Tell main that the state with this `seq` is drawn (`--snapshot` waits for it) |

## State

Times are ISO strings unless noted. Raw log lines are passed as written (fields: `LogLine` in
`plugin/types/index.d.ts`).

```
seq          number   increases with every push
updatedAt    string
ready        boolean  false until the source's first scan is done (lines may still arrive)
empty        boolean  no session at all in this source
demo         boolean  running on the replayed fixture (--fixture)
snapshot     boolean  rendering for --snapshot (skip long animations)

source       { dir, exists, hasLog }            the active state folder
sources      [{ dir, label, kind }]             kind: default | env | added | demo; label has ~ for the home folder
projects     [{ dir, version, mode }]           the project folders CVT is installed in (Claude Code's install record);
                                                mode: default | off | manual | auto (the project's own layer)
live         [{ id, project, client, level, context, last, busy }]   the chips: the sessions a person works in (lib/model.js
                                                live()), written in the last 5 min, no background session, the three
                                                most recently active, oldest first
pinned       string | null                      the session the person clicked to stay on
about        { app, plugin }                    the app's version and the plugin version it carries

mode         'off' | 'on' | null                settings.json effective.mode, else the session's last line
settings     object   settings.json `effective` ({} when the file has none)
threshold    number   renewal threshold in tokens (effective.renewalThreshold, default 200000)

sessions     [{ id, n, first, last, turns, mode }]   newest first; n = position in its renewal chain ("Oturum #n")
session      null | { id, n, chain[], mode, model, context, contextTs, turnCount, first, last }
               chain: session ids oldest -> this one (linked by renewal `pickup` old_session -> new_session,
                      or a turn's renewal.id matching a `switch` line's renewal_id)
               context: tokens, the newest of the session-start load (load.total), a running turn's `ctx` line
                        (plugin 0.7.4), the turns' context_tokens and a pickup's context_after
               The shown session is `model.followed()`: the most recently written one that is not a background
               session (load line `client` starting with `sdk`); a known client comes before an unknown one.
turns        LogLine[]   the shown session's last 50 `turn` lines, oldest first (last = this turn)
events       LogLine[]   last 50 non-turn lines of the whole chain, oldest first:
                         renewal, keepwarm, subagent, lesson, load, profile, settings, decision, cls
fresh        LogLine[]   lines of the shown chain that arrived since the previous push (empty on the first
                         scan): animate on these (CVT writes a turn line when the turn ENDS)

today        null | { isToday, date, turns, routed, dist: {low, medium, high, xhigh}, activity, differ, lowered, raised }
               over every session of the source, today (local), else the last day that has turns (isToday false).
               dist counts `would`; routed = turns with a would level; activity = differ / routed where
               differ = would != user; lowered / raised split differ.
lessons      { up, down }   active lessons in lessons.jsonl (forgets removed, past TTL dropped; up TTL 7 d default)
keepwarm     null | { last, pings, wouldPings, lastCacheUse, expires }
               last: newest keepwarm line; lastCacheUse: newest turn with cache use or ping-n;
               expires: lastCacheUse + 55 min (the 1-hour cache, with margin)
lastLoad     LogLine | null   the session's `load` line, else the newest in the source (load.total, categories, skills, mcp_tools)
lastProfile  LogLine | null   the session's `profile` event `would` line, else the newest (profile.would_shorten, would_defer, est_tokens)
profileMiss  number   `profile` would_miss lines in the session
```

Useful fields on a turn line: `ts`, `start`, `mode`, `model`, `user`, `would`, `sent` (may be a number for a numeric
effort), `reason`, `source`, `rules[]`, `cls_type`, `cls_reason`, `msg_type`, `context_tokens`,
`usage {input, cache_read, cache_write, output, thinking}`, `duration_ms`, `classify_ms`, `renewal {id, turns_since}`,
`steps`, `failed`, `text` (masked, ≤ 200 characters). `would` is CVT's choice and `sent` the level that ran: the same in AUTO, the person's pick in MANUAL.
