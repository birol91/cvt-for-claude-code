# CVT for Claude (eski adı: CVT Monitor)

A small desktop app that shows the CVT for Claude Code plugin working live, switches its mode, sets the context size
at which a renewal is offered, and turns CVT on in a project folder (Setup) without a terminal: the effort level of each turn (what was
sent and, when you sent another level in MANUAL, what CVT had picked), the context against the renewal threshold, renewals across
sessions, keep-warm pings, lessons, the start load and the project profile.

Not affiliated with Anthropic.

## Run

```sh
npm install
npm start          # watches the default state folder (or $CVT_STATE_DIR)
npm run demo       # replays the bundled synthetic fixture (fixtures/state) so lines arrive live
npm test           # model and file watcher checks, and Setup against a throwaway Claude Code config (Node, no window)
npm run build      # release/mac-arm64/CVT for Claude.app (unsigned; carries a copy of ../plugin)
```

`--snapshot <png>` renders without showing a window, saves a PNG of it and quits; add `--fixture` for the demo data.
`npm run snapshot` writes `snapshots/mini.png`.

## What it shows (`ui/`)

One small window (320 × 496, 2026-12-05, the author's request; the full view with its cards and the mini switch are gone,
a copy of the old files is in `_old_full_ui/`, not shipped). It has no title bar buttons and is an ordinary window,
not always on top; Minimize and Quit are in the settings view:

- **Top**: `MANUAL` on the left and `AUTO` on the right, the gear selector. The mode in force is lit; neither is lit
  while CVT is off.
- **The gears** (`ui/gears.js`, always built with `mini: true` and the full tone, the first look (2026-12-05;
  a host app may keep the soft tone, option D of `docs/app-tone-designs.html`): they turn in place while a message is asked or a turn runs, with a soft comet of light
  sweeping round the context track every 3.5 s (option B of `docs/app-working-designs.html`), slowly without the sweep and without
  fading when idle (a host app may fade it to ~40 %), still with CVT off; geometry from `docs/cvt-visual-v3.html`, look "Arka
  ışık": one cyan palette on near-black, dark gear silhouettes lit from behind, a solid glowing context arc on a dark
  track): Haiku 5.5 in the centre, the four effort levels around it, the fixed model as the ring. On each new turn the
  carrier turns the level that was sent under the pointer (in MANUAL as soon as the level is asked; no extra turn when
  the answer ends); when the level sent is not the
  one CVT picked (your own pick in MANUAL), CVT's pick gets a dashed halo. The arc fills with the context (full at the
  renewal threshold, since 2026-12-06; before, 1.5 × with a white tick at the threshold; amber at 60 %, red at the
  threshold). The context is the newest of
  the session-start load, a running turn's `ctx` line (plugin 0.7.4, at most every 10 s) and the last turn. A renewal sends a wave. Only lines from the last minute or two
  animate; older ones settle in place. In MANUAL, CVT's proposal turns the gears to that level at the first Enter.
- **Under the gears**: a chip for each session you are working in (0.3.1: a session that went on in a newer one of the
  same project and app, such as a resumed copy, leaves at once), three at most (the most recently active; no
  background session, no hook's `claude -p`): a number and the project (the level is on the gears). One chip sits in the middle, two side by side. A session quiet for 5 minutes loses its chip and the others
  move up. The window shows the session the last event came from; when several are active at once each stays at
  least 3 s. A click on a chip stays on that session, a second click follows the events again. (Chosen from three
  designs, `docs/app-session-designs.html`, 2026-12-05.)
- **Bottom**: the name in the middle and the settings button (⚙) on the right.
- **Settings** (opens over the gears): CVT `ON` / `OFF`, the context (the renewal threshold: 250k, 500k, 750k
  or 1M; the plugin's default is 250k), the data source (with "＋" to add a state folder), Setup with the list of
  projects CVT is on in, Minimize and Quit, and an About line (the app's version and the plugin version it carries). The gears follow the session a person worked in most recently: a background session (the
  load line's `client` starts with `sdk`: an SDK host app, a hook's `claude -p`; plugin 0.7.4) is never followed.
- The page's CSP blocks inline style attributes: colours are classes, SVG styles go through the CSSOM.

The interface is in English (2026-12-01, the author's request).

## Controls (plugin 0.7.0)

**MANUAL** (at your Enter CVT asks at which level to send, its pick first, and turns the gears; the arrow keys move and
Enter sends, plugin 0.7.7; the plugin's default) and **AUTO** (one Enter: CVT picks and sends) are the plugin's `mode: on` with `teach` on / off;
**OFF** (CVT does nothing) is the switch in the settings view, and `ON` there brings back the mode used last. The
context selector writes `renewalThreshold` the same way. **Renewal** sets what happens past the threshold: Off
(`renewal: off`), Ask (`suggest`: CVT asks, you approve; the default) or Auto (`renewal: on` and the standing
permission `renewalStanding: true`: at a task boundary after 3 quiet minutes CVT renews by itself and leaves a quiet
note; not in SDK host apps, where renewal stays off). One key of the active source's `settings.json` at a time (`lib/settings.js`), in the
plugin's own format, recorded as `/cvt (CVT Monitor)` so the plugin believes it like the person's own `/cvt` command;
every other key is kept and the file is replaced whole (temporary file + rename). The plugin reads it at the next
prompt. Not in the demo.

## The renewal messages

Under Renewal, two fields: **Before renewing** (sent to the old session before it is cleared, for example "save where
we are, the decisions and open items to my notes") and **New session asks** (added to the new session's first message
after the handoff note, for example "read where we left off from my notes"). They are the plugin's own options
`renewalSave` and `renewalLoad`, kept by Claude Code for every project (`claude plugin configure … --values-stdin`, run
in a project CVT is installed in; `lib/projects.js` `messages`, `setMessages`), at most 500 characters, one line. Only
the person sets them: CVT never accepts them from settings.json or from Claude, because CVT sends them as prompts. A
session reads them when it starts.

## For other hosts (`cli.js`)

`node cli.js <command> '<json>'` makes the same reads and writes as the window, one JSON object out: `state`, `set`,
`renewal`, `project-mode`, `messages`, `setup`, `remove`. A host app can use it, so it keeps no copy of
the rules.

## Setup (`lib/projects.js`)

"Setup…" opens a folder picker and turns CVT on in the chosen project: the app runs Claude Code's own command,
`claude plugin install cvt@cvt-local --scope local`, in that folder. In the project only `.claude/settings.local.json`
changes (`enabledPlugins`); Claude Code keeps its own install record under `~/.claude/plugins/`. "Remove" beside a
project runs `claude plugin uninstall … --scope local --keep-data` (what CVT learned stays). The session that is open
in the project has to be reopened either way.

- The plugin is installed from a local marketplace, `cvt-local`, a folder the app keeps in its own data folder
  (`<userData>/marketplace`, declared once in the user's Claude Code settings; the declaration turns nothing on). It
  holds a copy of the plugin the app was built with (`extraResources`; `../plugin` when run with `npm start`), replaced
  when the app carries another version. Claude Code reads a folder marketplace in place, which is why the app does not
  point it at the development folder.
- A copy handed over to someone can bring its renewal messages in `lib/messages.json` (`{"save": …, "load": …}`): the first
  Setup on that computer writes them where none is set.
- Every Setup puts CVT in MANUAL (`teach: true`, `mode: on` in `~/.claude/cvt/settings.json`).
- Each project row has its own **ON / OFF** switch (plugin 0.8.0): ON follows the mode at the top (MANUAL / AUTO and
  the general ON / OFF); OFF turns CVT off in that project only (the `projects` layer of `settings.json`, keyed by the
  project folder; `lib/settings.js` `writeProjectMode`). It applies at that project's next message. The threshold is one setting for every project.
- A host that opens its session in that project folder and loads local settings (an SDK host app may) loads the plugin
  too; MANUAL does not work there.

## Data it reads

A CVT state folder: `~/.claude/cvt` by default, or `$CVT_STATE_DIR`, plus any folder added with "＋" in the settings view
(remembered in the app's own config under its userData folder).

- `log/<session>.jsonl`: one JSON line per event (`LogLine` in `plugin/types/index.d.ts`). Each file is read from its
  last offset (a half-written line waits for its newline); a file's first read is capped at its last 8 MB; log files
  untouched for 14 days are skipped at start.
- `settings.json` (`effective`: mode, renewal threshold, teach) and `lessons.jsonl` (active lessons up and down).
- `hafiza.md`: CVT's readable memory (teach mode), shown as it is (no HTML from the file).

Changes are picked up with `fs.watch` and a 1.5 s poll as a fallback. The demo copies the fixture into its own temp
folder (timestamps moved to now) and deletes it on quit.

## Privacy

Local: apart from the controls above the app never writes, creates or deletes anything in a state folder, and Setup changes only what is listed above; it makes no network requests
(any non-file request is cancelled) and sends no telemetry. The renderer is sandboxed (context isolation on, no Node)
and gets only the derived state through a minimal preload API (`STATE.md`). The decision log's `text` field is
already masked by CVT.
