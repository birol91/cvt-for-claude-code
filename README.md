# CVT for Claude Code

A continuously variable transmission for Claude Code: a plugin that picks the **reasoning effort** (`low`, `medium`,
`high`, `xhigh`) of every message from how hard the work is. The model never changes; only the effort does, so the
prompt cache stays intact.

Not affiliated with Anthropic. A personal project, shared as it is.

![How it works: Haiku in the centre picks the level of each message, the ring is the fixed model, the arc is the context](docs/images/visual.png)

## What it does

- **One decision per message.** Before your message reaches the model, a small classifier (Haiku) reads it together
  with the end of the previous turn and proposes a level. The level holds for the whole turn.
- **MANUAL by default.** At your Enter, CVT asks in Claude Code's own question dialog at which level the message should
  go: `low`, `medium`, `high` or `xhigh`, its pick first; the arrow keys move, Enter sends. CVT never proposes `max`. Your corrections teach it (see below).
- **It learns from your corrections.** Every proposal you change becomes an example. Once there are ten such choices of
  `medium` and of `high`, Haiku reads each message three times at once, twice with your examples beside it, and the level two
  readings share stands. MANUAL and AUTO work the same way. `/cvt learn <file>` adds levels you decided on reflection.
- **AUTO when you ask for it.** One Enter; CVT sends its level by itself. Only you can turn this on.
- **Cautious downward, free upward.** Failed or timed out: your own level. Unsure: the higher level for debugging, design,
  analysis and multi-file work, `medium` for the rest. After a failed turn or for
  irreversible work: at least `high`. Never `max` by itself, never `xhigh` by itself.
- **Context renewal.** Past a threshold (250k by default) and at a task boundary, CVT offers to move to a fresh
  session with a handoff note. It switches only when you approve (`/cvt renew`, or `/cvt renew high` to also pick the
  level of the optional save turn). In our runs most of the saving came from this.
- **Keeps the cache warm** while you are away (a tiny request before the one-hour cache expires).
- **Everything is logged locally** (`~/.claude/cvt/`): each turn's level, why, tokens and time. `/cvt report` shows it.
  Nothing goes to a third party; the classifier runs on your own session's client.

## Where it runs

- **Claude Code in the terminal and in VS Code**: developed and tested there.
- **The Claude desktop app**: not tested. It runs Claude Code too, so CVT may work there, but we have not tried it.

What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## Install

The plugin needs a Claude Code build with the plugin hooks-module API (developed and tested on 2.1.322).

In Claude Code:

```
/plugin marketplace add birol91/cvt-for-claude-code
/plugin install cvt@cvt-for-claude-code
```

Install it for one project (scope `local`) rather than for everything until you trust it, and reopen the session.
It starts in MANUAL. `/cvt` shows the commands; `/cvt off` turns it off.

Step by step, with the app or without it: [INSTALLATION.md](INSTALLATION.md).

## The app

`app/` is a small Electron window that shows CVT working: the gears turn to the level of each message, the arc fills
with the context, and a list shows the sessions you are working in. It switches MANUAL / AUTO / OFF (for everything
or per project), sets the renewal threshold, and its Setup button installs the plugin into a project folder or removes
it, without a terminal.

| | |
|---|---|
| ![The app: the gears and the mode buttons](docs/images/app-main.png) | ![The app's settings: on/off, context threshold, source, projects](docs/images/app-settings.png) |

```
cd app && npm install && npm start      # npm run demo replays a bundled sample
```

## What we measured

One project (a 140-message working session building a small demo), run once without CVT at a fixed `high` and then
with CVT picking the level of every message. Single runs; quality is a blind review of the finished project out of 5, whose own run-to-run noise is
about 0.25.

| | Without CVT | With CVT (it picks the level) |
|---|---|---|
| Time | 57.7 min | 50.4 min (−13%) |
| Cost | $28.34 | $20.49 (−28%) |
| Tokens | 87.3M | 45.1M (−48%) |

Read it with care:

- Cost and time went down. The review score did not hold in this run; an earlier version in the same layout kept it
  (4.65 against 4.75, cost −18%).
- In this run none of the counted defects sat at a message where CVT had lowered the level; two came from the
  session asking a question that the test driver never answered, one was an ordinary bug at `high`. A person in
  MANUAL answers such questions; the test could not.
- Do not make a habit of lowering levels below CVT's proposal: when we did that for a whole session, quality fell
  every time. The safe arrangement is CVT's own proposal, corrected by you where it is wrong.

So: a clear saving, and no proof yet that quality is kept. Use MANUAL.

## Getting good results

- **Start in MANUAL and stay there for the first day or two.** Every time you change CVT's pick it remembers the
  message as an example (a masked excerpt, on your machine; similar ones go to Haiku with your next messages). Only a change
  teaches reliably; a plain Enter counts for little.
- **Move to AUTO after that**, for the projects where its proposals have been right for you. AUTO after such a
  learning period is how CVT is meant to be used; we have not measured it yet.

## Limits

- One user's setup, a handful of runs, one kind of project. No claim beyond that.
- The handoff note and some recognised phrases are Turkish (the author's working language); the interface is English.
- Subagents are not routed; they take their parent's level.
- In a host that draws its own interface (an SDK session) the MANUAL question is handed to that host; where nobody
  answers, or nobody can be asked (`claude -p`), MANUAL leaves the message at the session's own level.

## Layout

| Path | What |
|---|---|
| `plugin/` | the plugin: `hooks/` (the module), `tests/` (run with `claude plugin test plugin`), `README.md` (every rule and setting) |
| `app/` | the desktop window |
| `docs/visual.html` | the animated explanation the picture above is taken from |
| `.claude-plugin/marketplace.json` | so the repository installs as a marketplace |

## License

MIT. Parts of the plugin's start-up code come from another project; see `plugin/THIRD_PARTY.md`.
