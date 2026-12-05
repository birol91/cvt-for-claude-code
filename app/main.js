// CVT Monitor, main process: watches CVT state folders, folds the log lines into one derived state
// (lib/model.js, shape in STATE.md) and pushes it to a sandboxed renderer. No network, no telemetry.
// Its writes: three keys of a state folder's settings.json (lib/settings.js) and Setup (lib/projects.js).
//
// One small window (2026-12-05; the full view and the mini switch are gone), an ordinary window, not always on top.
// Flags: --fixture (demo: replays fixtures/state into a temp folder),
//        --snapshot <png> (render hidden, save a PNG of the window, quit).
'use strict';

const { app, BrowserWindow, ipcMain, dialog, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createModel } = require('./lib/model');
const { StateWatcher } = require('./lib/watch');
const { startDemo, removeDemo } = require('./lib/demo');
const { writeSetting, writeProjectMode, projectMode, RENEWAL_CHOICES, renewalChoice } = require('./lib/settings');
const projects = require('./lib/projects');

const argv = process.argv.slice(1);
const flag = name => argv.includes(name);
const arg = name => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null; };
const FIXTURE = flag('--fixture');
const SNAPSHOT = arg('--snapshot');

const SIZE = { width: 320, height: 496 };
const LIVE_MS = 5 * 60 * 1000;   // a session quiet for this long leaves the chips
const LIVE_MAX = 3;              // the chips shown: the sessions active most recently
const DWELL_MS = 3000;  // the least time one session stays on screen before another session's event takes over
const DEFAULT_DIR = process.env.CVT_STATE_DIR || path.join(os.homedir(), '.claude', 'cvt');

app.setName('CVT for Claude');
// About (the settings view): the app's own version and the plugin it carries (what Setup installs).
const PLUGIN_SRC = app.isPackaged ? path.join(process.resourcesPath, 'plugin') : path.join(__dirname, '..', 'plugin');
const ABOUT = { app: app.getVersion(), plugin: (() => { try { return JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, '.claude-plugin', 'plugin.json'), 'utf8')).version; } catch { return null; } })() };

// ---------- config (the app's own userData; never inside a state folder) ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return { sources: Array.isArray(c.sources) ? c.sources.filter(s => typeof s === 'string') : [], active: typeof c.active === 'string' ? c.active : null };
  } catch { return { sources: [], active: null }; }
}
function saveConfig() {
  if (FIXTURE) return;  // the demo changes nothing on disk outside its temp folder
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify({ sources: config.sources, active: active?.dir ?? null }, null, 2));
}
let config = { sources: [], active: null };

// ---------- sources ----------
let demo = null;
function sourceList() {
  if (demo) return [{ dir: demo.dir, label: 'Demo (synthetic fixture)', kind: 'demo' }];
  const home = os.homedir();
  const label = d => (d.startsWith(home + path.sep) ? '~' + d.slice(home.length) : d);
  const out = [{ dir: DEFAULT_DIR, label: label(DEFAULT_DIR), kind: process.env.CVT_STATE_DIR ? 'env' : 'default' }];
  for (const d of config.sources) if (d !== DEFAULT_DIR) out.push({ dir: d, label: label(d), kind: 'added' });
  return out;
}

let active = null;   // { dir, watcher, model, ready, fresh[] }
let seq = 0;

function activate(dir) {
  if (active) active.watcher.stop();
  const model = createModel();
  const a = { dir, model, ready: false, fresh: [], watcher: null, pinned: null, shown: null, shownAt: 0 };
  a.watcher = new StateWatcher(dir, {
    lines: (fileSession, lines) => {
      if (active !== a) return;
      const evs = model.ingest(fileSession, lines);
      if (a.ready) a.fresh.push(...evs);
      schedulePush();
    },
    settings: o => { if (active === a) { model.setSettings(o); schedulePush(); } },
    lessons: text => { if (active === a) { model.setLessons(text); schedulePush(); } },
    hafiza: text => { if (active === a) { model.setHafiza(text); schedulePush(); } },
  });
  active = a;
  a.watcher.start().then(() => { if (active === a) { a.ready = true; push(); } });
}

/**
 * Which session the window shows. A pinned one (the person clicked its row) while it is in the list. Otherwise the
 * session the last event came from; when events come from several sessions at once, each stays at least DWELL_MS,
 * so the gears do not flicker between them.
 */
function shownSession(live) {
  const a = active, now = Date.now();
  if (a.pinned && !live.some(s => s.id === a.pinned)) a.pinned = null;
  if (a.pinned) return (a.shown = a.pinned);
  const want = a.model.followed();
  if (want !== a.shown && a.shown && live.some(s => s.id === a.shown) && now - a.shownAt < DWELL_MS) {
    setTimeout(schedulePush, a.shownAt + DWELL_MS - now + 20);
    return a.shown;
  }
  if (want !== a.shown) { a.shown = want; a.shownAt = now; }
  return a.shown;
}

function buildState() {
  // the chips under the gears: at most LIVE_MAX sessions, the most recently active, in a stable order (oldest first)
  const all = active.model.live(Date.now(), LIVE_MS, null);
  const newest = new Set([...all].sort((a, b) => Date.parse(b.last) - Date.parse(a.last)).slice(0, LIVE_MAX).map(s => s.id));
  const live = all.filter(s => newest.has(s.id));
  const v = active.model.view(shownSession(live));
  const chain = new Set(v.session ? v.session.chain : []);
  const fresh = active.fresh.filter(e => chain.has(e.session)).map(e => e.line);
  active.fresh = [];
  const exists = fs.existsSync(active.dir);
  return Object.assign(v, {
    seq: ++seq,
    updatedAt: new Date().toISOString(),
    ready: active.ready,
    empty: v.sessions.length === 0,
    source: { dir: active.dir, exists, hasLog: fs.existsSync(path.join(active.dir, 'log')) },
    sources: sourceList(),
    projects: demo ? [] : projects.installed().map(p => ({ ...p, mode: projectMode(DEFAULT_DIR, p.dir) })),
    about: ABOUT,
    renewalChoice: renewalChoice(v.settings || {}),
    messages: demo ? null : messagesCache,
    live,
    pinned: active.pinned,
    fresh,
    demo: !!demo,
    snapshot: !!SNAPSHOT,
  });
}

let win = null, pushTimer = null, lastState = null;
function schedulePush() { if (!pushTimer) pushTimer = setTimeout(push, 80); }
function push() {
  clearTimeout(pushTimer); pushTimer = null;
  if (!active) return;
  lastState = buildState();
  if (win && !win.isDestroyed()) win.webContents.send('cvt:state', lastState);
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    ...SIZE,
    minWidth: 240, minHeight: 300,
    show: false,
    backgroundColor: '#0a0f1e',
    title: 'CVT for Claude',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  if (process.platform === 'darwin') win.setWindowButtonVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  if (!SNAPSHOT) win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; });
}

// The renewal messages, as Claude Code holds them (one CLI call: read at start and after a change, not at every push)
let messagesCache = null;
async function refreshMessages() {
  const dir = projects.installed()[0]?.dir;
  messagesCache = dir ? await projects.messages(dir) : null;
  push();
}

// ---------- IPC: a small surface ----------
function handlers() {
  ipcMain.handle('cvt:get', () => (active ? (lastState = buildState()) : null));
  ipcMain.handle('cvt:addSource', async () => {
    if (demo) return false;
    const r = await dialog.showOpenDialog(win, { title: 'Choose a CVT state folder', properties: ['openDirectory', 'showHiddenFiles'] });
    if (r.canceled || !r.filePaths[0]) return false;
    const dir = path.resolve(r.filePaths[0]);
    if (dir !== DEFAULT_DIR && !config.sources.includes(dir)) config.sources.push(dir);
    activate(dir); saveConfig();
    return true;
  });
  ipcMain.handle('cvt:removeSource', (_, dir) => {
    if (typeof dir !== 'string' || !config.sources.includes(dir)) return false;
    config.sources = config.sources.filter(d => d !== dir);
    if (active && active.dir === dir) activate(DEFAULT_DIR);
    saveConfig(); push();
    return true;
  });
  ipcMain.handle('cvt:setSource', (_, dir) => {
    if (typeof dir !== 'string' || !sourceList().some(s => s.dir === dir)) return false;
    if (!active || active.dir !== dir) { activate(dir); saveConfig(); }
    return true;
  });
  // Controls (plugin 0.6.0): mode, teach and the renewal threshold (lib/settings.js).
  ipcMain.handle('cvt:setSetting', (_, key, value) => (active && !demo ? writeSetting(active.dir, key, value) : false));
  // The renewal messages (plugin options): read from Claude Code in a project CVT is installed in
  ipcMain.handle('cvt:setMessages', async (_, m) => {
    const dir = projects.installed()[0]?.dir;
    if (demo || !dir || !m || typeof m !== 'object') return { ok: false, message: 'Install CVT in a project first (Setup).' };
    const r = await projects.setMessages(dir, { save: typeof m.save === 'string' ? m.save : undefined, load: typeof m.load === 'string' ? m.load : undefined });
    if (r.ok) await refreshMessages();
    return r;
  });
  // Renewal: off | ask | auto, written as the plugin's two keys (renewal, renewalStanding)
  ipcMain.handle('cvt:setRenewal', (_, choice) => {
    const c = RENEWAL_CHOICES[choice];
    if (!active || demo || !c) return false;
    return writeSetting(active.dir, 'renewal', c.renewal) && writeSetting(active.dir, 'renewalStanding', c.renewalStanding);
  });
  // Setup: a folder picker, then the plugin goes into that project (lib/projects.js). A new install starts in MANUAL.
  ipcMain.handle('cvt:setup', async () => {
    if (demo) return null;
    const r = await dialog.showOpenDialog(win, { title: 'Choose the project folder to turn CVT on in', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const dir = path.resolve(r.filePaths[0]);
    const res = await projects.install(dir, PLUGIN_SRC, path.join(app.getPath('userData'), 'marketplace'));
    if (res.ok) { writeSetting(DEFAULT_DIR, 'teach', true); writeSetting(DEFAULT_DIR, 'mode', 'on'); refreshMessages(); }
    push();
    return { ...res, dir };
  });
  // One project's own mode (plugin 0.8.0): 'default' follows the general mode.
  ipcMain.handle('cvt:setProjectMode', (_, dir, mode) => {
    if (demo || typeof dir !== 'string' || !projects.installed().some(p => p.dir === dir)) return false;
    const ok = writeProjectMode(DEFAULT_DIR, dir, mode);
    push();
    return ok;
  });
  ipcMain.handle('cvt:removeProject', async (_, dir) => {
    if (demo || typeof dir !== 'string' || !projects.installed().some(p => p.dir === dir)) return null;
    const res = await projects.uninstall(dir);
    if (res.ok) writeProjectMode(DEFAULT_DIR, dir, 'default');
    push();
    return { ...res, dir };
  });
  // A click on a row of the list: show that session until the row is clicked again (null follows the events).
  ipcMain.handle('cvt:pinSession', (_, id) => {
    if (!active || (id !== null && typeof id !== 'string')) return false;
    active.pinned = id; push();
    return true;
  });
  ipcMain.handle('cvt:window', (_, what) => { if (what === 'minimize') win?.minimize(); else if (what === 'quit') app.quit(); });
  ipcMain.on('cvt:rendered', (_, n) => { if (typeof n === 'number') rendered(n); });
}

// ---------- snapshot ----------
let renderedSeq = 0, snapWaiter = null;
function rendered(n) { renderedSeq = Math.max(renderedSeq, n); if (snapWaiter) snapWaiter(); }
async function takeSnapshot() {
  const out = path.resolve(process.cwd(), SNAPSHOT);
  // Wait until the renderer has drawn a state that has finished its first scan, or 10 s.
  await new Promise(resolve => {
    const t0 = Date.now();
    const check = () => {
      if ((lastState && lastState.ready && renderedSeq >= lastState.seq) || Date.now() - t0 > 10000) { snapWaiter = null; resolve(); }
    };
    snapWaiter = check;
    const iv = setInterval(() => { check(); if (!snapWaiter) clearInterval(iv); }, 200);
  });
  await new Promise(r => setTimeout(r, Number(process.env.CVT_SNAPSHOT_DELAY_MS) || 1200));  // let animations settle
  const img = await win.webContents.capturePage();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, img.toPNG());
  const { width, height } = img.getSize();
  process.stdout.write(`snapshot: ${out} (${width}x${height})\n`);
}

// ---------- start ----------
app.whenReady().then(async () => {
  // No network: anything that is not a local file (or devtools) is cancelled; no permission is granted.
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|devtools|chrome-extension):/.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_, __, cb) => cb(false));

  config = loadConfig();
  if (FIXTURE) demo = startDemo(path.join(__dirname, 'fixtures', 'state'), { instant: !!SNAPSHOT });
  if (process.platform === 'darwin' && !app.isPackaged) app.dock.setIcon(path.join(__dirname, 'build', 'icon.png'));  // the packaged app has its .icns
  handlers();
  createWindow();
  setInterval(schedulePush, 20000);
  if (!demo) refreshMessages();   // nothing was written: a chip still has to leave when its session falls quiet
  const dirs = sourceList().map(s => s.dir);
  // $CVT_STATE_DIR wins at launch; otherwise the source used last time.
  activate(demo ? demo.dir : process.env.CVT_STATE_DIR ? DEFAULT_DIR : dirs.includes(config.active) ? config.active : dirs[0]);

  if (SNAPSHOT) {
    try { await takeSnapshot(); } catch (e) { process.stderr.write(`snapshot failed: ${e.message}\n`); process.exitCode = 1; }
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  if (active) active.watcher.stop();
  if (demo) { demo.stop(); try { removeDemo(demo.dir); } catch { /* best effort */ } }
});
