'use strict';
// Setup (2026-12-05): puts the CVT plugin into one project folder, or takes it out, through Claude Code's own command
// line, so the person types nothing in a terminal. `claude plugin install cvt@cvt-local --scope local`, run in the
// project folder, changes that project's .claude/settings.local.json (enabledPlugins) and Claude Code's own install
// record; nothing else in the project is touched. The plugin comes from a local marketplace folder the app keeps for
// itself (a copy of the plugin the app was built with): Claude Code reads a folder marketplace in place, so pointing
// it at the development folder would let every edit there reach the person's open sessions.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MARKET = 'cvt-local';
const ID = `cvt@${MARKET}`;
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** The Claude Code command line; an app started from the Finder has no shell PATH, so the usual places are tried. */
function claudeBin() {
  const home = os.homedir();
  return ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude')]
    .find(p => fs.existsSync(p)) || null;
}

/** Runs `claude <args> --json` in `cwd`; resolves { ok, message } from the result line Claude Code prints. */
function run(args, cwd) {
  return new Promise(resolve => {
    const bin = claudeBin();
    if (!bin) return resolve({ ok: false, message: 'Claude Code (the claude command) was not found on this computer.' });
    execFile(bin, [...args, '--json'], { cwd, timeout: 60000 }, (err, stdout, stderr) => {
      const out = String(stdout).trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).pop();
      if (out) return resolve({ ok: out.outcome === 'ok', message: String(out.message || '').split('\n')[0] });
      resolve({ ok: false, message: (String(stderr) || (err && err.message) || 'no answer from claude').trim().slice(0, 300) });
    });
  });
}

/**
 * The renewal messages (plugin options `renewalSave`, `renewalLoad`): what CVT sends to the old session before it
 * renews (save your progress to your notes) and what the new session's first message asks (read them back). They are
 * the plugin's own options, kept by Claude Code (`pluginConfigs` in the user's settings) for every project, and only
 * the person sets them: CVT itself never accepts them from settings.json or from Claude. Claude Code's command runs in
 * a project folder CVT is installed in (`dir`). A session reads them when it starts.
 */
const MESSAGE_MAX = 500;
function configure(dir, values) {
  return new Promise(resolve => {
    const bin = claudeBin();
    if (!bin) return resolve({ ok: false, message: 'Claude Code (the claude command) was not found on this computer.' });
    const args = ['plugin', 'configure', ID, '--json', ...(values ? ['--values-stdin'] : [])];
    const p = spawn(bin, args, { cwd: dir });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => p.kill(), 60000);
    p.on('error', e => { clearTimeout(timer); resolve({ ok: false, message: e.message }); });
    p.on('close', code => {
      clearTimeout(timer);
      let j = null;
      try { j = JSON.parse(out); } catch { j = String(out).trim().split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).pop() || null; }
      if (code !== 0 && !j) return resolve({ ok: false, message: (err || out || `exit ${code}`).trim().slice(0, 300) });
      resolve({ ok: !j || j.outcome === undefined || j.outcome === 'ok', message: j && j.message ? String(j.message).split('\n')[0] : '', data: j });
    });
    if (values) p.stdin.write(JSON.stringify(values));
    p.stdin.end();
  });
}

/** The renewal messages as Claude Code holds them: { save, load } ('' when unset), or null when it cannot say. */
async function messages(dir) {
  const r = await configure(dir, null);
  const inputs = r.data && r.data.inputs;
  return inputs ? { save: String(inputs.renewalSave || ''), load: String(inputs.renewalLoad || '') } : null;
}

/** Sets either or both messages; text is one line, at most MESSAGE_MAX characters; '' clears it. */
async function setMessages(dir, { save, load } = {}) {
  const values = {};
  for (const [k, v] of [['renewalSave', save], ['renewalLoad', load]]) {
    if (v === undefined) continue;
    const t = String(v).replace(/\s+/g, ' ').trim();
    if (t.length > MESSAGE_MAX) return { ok: false, message: `At most ${MESSAGE_MAX} characters.` };
    values[k] = t;
  }
  if (!Object.keys(values).length) return { ok: true, message: '' };
  return configure(dir, values);
}

/** Writes the marketplace folder: the plugin copy (replaced when the app carries another version) and its catalog. */
function prepareMarket(pluginSrc, marketDir) {
  const version = dir => (readJson(path.join(dir, '.claude-plugin', 'plugin.json')) || {}).version || null;
  const dst = path.join(marketDir, 'cvt');
  const want = version(pluginSrc);
  if (!want) throw new Error(`no plugin at ${pluginSrc}`);
  if (version(dst) !== want) {
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(pluginSrc, dst, { recursive: true });
  }
  fs.mkdirSync(path.join(marketDir, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(marketDir, '.claude-plugin', 'marketplace.json'), `${JSON.stringify({
    name: MARKET, owner: { name: 'local' },
    plugins: [{ name: 'cvt', source: './cvt', description: 'CVT for Claude Code (installed by the CVT for Claude app)' }],
  }, null, 2)}\n`);
  return want;
}

/**
 * Turns CVT on in `dir`. Resolves { ok, message, version }. `first`: the renewal messages ({ save, load }) a copy that is
 * handed over brings along in lib/messages.json; written only at the very first Setup on a computer and only where none
 * is set, so a message the person changed or cleared stays as it is. This project has no such file.
 */
async function install(dir, pluginSrc, marketDir, first = readJson(path.join(__dirname, 'messages.json'))) {
  let version;
  const fresh = !installed().length;
  try { version = prepareMarket(pluginSrc, marketDir); } catch (e) { return { ok: false, message: e.message }; }
  const added = await run(['plugin', 'marketplace', 'add', marketDir], dir);
  if (!added.ok) return added;
  const r = { ...(await run(['plugin', 'install', ID, '--scope', 'local'], dir)), version };
  if (r.ok && first && fresh) {
    const now = await messages(dir);
    if (now && !now.save && !now.load) await setMessages(dir, first);
  }
  return r;
}

/** Takes CVT out of `dir`; what CVT learned (its saved data) is kept. */
const uninstall = dir => run(['plugin', 'uninstall', ID, '--scope', 'local', '--keep-data'], dir);

/** The project folders CVT is installed in, from Claude Code's own install record: [{ dir, version }]. */
function installed() {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plugins', 'installed_plugins.json');
  const rows = ((readJson(file) || {}).plugins || {})[ID];
  return (Array.isArray(rows) ? rows : []).filter(r => r && r.scope === 'local' && typeof r.projectPath === 'string')
    .map(r => ({ dir: r.projectPath, version: r.version || null }));
}

module.exports = { install, uninstall, installed, prepareMarket, messages, setMessages, MESSAGE_MAX, ID };
