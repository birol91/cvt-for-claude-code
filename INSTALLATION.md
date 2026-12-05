# Installation

Two parts: the **plugin** (it does the work inside Claude Code) and the **app** (a small window that shows it working
and installs the plugin into a project for you). You can use the plugin without the app.

Developed and tested on macOS (Apple silicon) with Claude Code 2.1.322. Not affiliated with Anthropic.

## What you need

- Claude Code, a build with the plugin hooks-module API (check with `claude --version`; `claude plugin --help` must
  list `install` and `marketplace`).
- For the app: Node.js 20 or newer and npm.

## A. With the app (no terminal after the first build)

1. Get the repository:

   ```sh
   git clone https://github.com/birol91/cvt-for-claude-code.git
   cd cvt-for-claude-code/app
   npm install
   ```

2. Start it, or build a double-clickable app:

   ```sh
   npm start            # runs from the folder
   npm run build        # writes release/mac-arm64/CVT for Claude.app (unsigned)
   ```

   The built app is not signed. The first time, open it with a right-click → **Open** (or allow it under
   System Settings → Privacy & Security).

3. In the app press the gear (⚙) → **Setup…** and choose the project folder you want CVT in. The app runs Claude
   Code's own command for you (`claude plugin install cvt@cvt-local --scope local`, in that folder). In the project
   only `.claude/settings.local.json` changes.

4. **Reopen the Claude Code session** that is open in that project (terminal: quit and start `claude` again; VS Code:
   a new chat, or reload the window). A plugin is loaded when a session starts.

5. Send a message. In MANUAL (the default) Claude Code's question dialog asks at which level it should go; CVT's
   pick is the first option. The gears in the app turn to the level sent.

To take it out again: ⚙ → **Remove** beside the project, then reopen the session.

## B. The plugin alone

In Claude Code:

```
/plugin marketplace add birol91/cvt-for-claude-code
/plugin install cvt@cvt-for-claude-code
```

or from a clone, for one project only:

```sh
cd /path/to/your/project
claude plugin marketplace add /path/to/cvt-for-claude-code
claude plugin install cvt@cvt-for-claude-code --scope local
```

Reopen the session. `/cvt` lists the commands, `/cvt status` says what it is doing.

## Using it

| You want | Do |
|---|---|
| CVT proposes, you confirm (default) | `/cvt manual`, or **MANUAL** in the app |
| CVT sends its level by itself | `/cvt auto`, or **AUTO** in the app |
| CVT does nothing | `/cvt off`, or ⚙ → **OFF** in the app |
| Another context size for the renewal offer | ⚙ → **Context** in the app (100k … 1M; 200k by default) |
| See what it did | `/cvt report`, `/cvt explain` |

The buttons at the top of the app set the mode. To keep CVT out of one project: ⚙ → **OFF** beside that project.
The threshold is one setting for every project.

## Where things are

- `~/.claude/cvt/`: CVT's own state: `settings.json`, `log/` (one line per turn, your text masked and cut to 200
  characters), what it learned. Delete the folder to start over.
- `<project>/.claude/settings.local.json`: the line that turns the plugin on in that project.
- The app keeps the plugin copy it installs from in its own data folder
  (`~/Library/Application Support/CVT for Claude/marketplace`).

## If something is off

- **Setup says Claude Code was not found**: the app looks for `claude` in `/opt/homebrew/bin`, `/usr/local/bin`,
  `~/.local/bin` and `~/.claude/local`.
- **No question appears after Enter**: the session was not reopened after Setup, or CVT is off, or the host has no
  prompt box (an SDK session, `claude -p`): there MANUAL cannot ask.
- **The gears do not move**: the app follows the session a person worked in last; background sessions are ignored.
  Check ⚙ → Source points at `~/.claude/cvt`.
- **Remove everything**: Remove in the app (or `claude plugin uninstall cvt@cvt-local --scope local` in the project),
  `claude plugin marketplace remove cvt-local`, then delete `~/.claude/cvt/`.
