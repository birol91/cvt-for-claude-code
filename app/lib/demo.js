// Demo: replays the bundled synthetic fixture (fixtures/state) into a temp folder of the app's own, with the
// timestamps moved to now, so the monitor sees lines arrive as a live CVT would write them. The fixture is not changed.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const readJsonl = p => fs.readFileSync(p, 'utf8').split('\n').filter(s => s.trim()).map(s => JSON.parse(s));
const shiftIso = (iso, d) => (typeof iso === 'string' && Number.isFinite(Date.parse(iso)) ? new Date(Date.parse(iso) + d).toISOString() : iso);

/**
 * @param {string} fixtureDir
 * @param {{instant: boolean}} opt  instant: write everything now (the last line ~4 min ago); else replay over ~40 s.
 * @returns {{dir: string, done: Promise<void>, stop: () => void}}
 */
function startDemo(fixtureDir, { instant }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvt-monitor-demo-'));
  fs.mkdirSync(path.join(dir, 'log'));
  const logDir = path.join(fixtureDir, 'log');
  const all = [];
  for (const f of fs.readdirSync(logDir).filter(n => n.endsWith('.jsonl'))) {
    for (const line of readJsonl(path.join(logDir, f))) all.push({ file: f, line });
  }
  all.sort((a, b) => Date.parse(a.line.ts) - Date.parse(b.line.ts));
  const lastTs = Date.parse(all[all.length - 1].line.ts);
  const base = Date.now();
  const shiftAll = d => obj => {
    const o = { ...obj, ts: shiftIso(obj.ts, d) };
    if (o.start) o.start = shiftIso(o.start, d);
    return o;
  };

  // settings.json and lessons.jsonl as they are, with their times moved to now.
  const dAll = base - 4 * 60 * 1000 - lastTs;
  const settings = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'settings.json'), 'utf8'));
  settings.updated = shiftIso(settings.updated, dAll);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings, null, 2) + '\n');
  const lessons = readJsonl(path.join(fixtureDir, 'lessons.jsonl')).map(shiftAll(dAll));
  fs.writeFileSync(path.join(dir, 'lessons.jsonl'), lessons.map(l => JSON.stringify(l)).join('\n') + '\n');

  const write = (e, d) => fs.appendFileSync(path.join(dir, 'log', e.file), JSON.stringify(shiftAll(d)(e.line)) + '\n');
  if (instant) {
    for (const e of all) write(e, dAll);
    return { dir, done: Promise.resolve(), stop() {} };
  }

  // Replay: the first three lines at once, then a turn every ~2.4 s (other lines faster); each line's time = when written.
  let i = 0, timer = null, stopped = false;
  const done = new Promise(resolve => {
    const next = () => {
      if (stopped || i >= all.length) return resolve();
      const e = all[i++];
      write(e, Date.now() - Date.parse(e.line.ts));
      timer = setTimeout(next, i < 3 ? 0 : e.line.kind === 'turn' ? 2400 : 700);
    };
    timer = setTimeout(next, 600);
  });
  return { dir, done, stop() { stopped = true; clearTimeout(timer); } };
}

/** Removes the demo's own temp folder (never anything else). */
function removeDemo(dir) {
  if (!dir || !path.basename(dir).startsWith('cvt-monitor-demo-')) return;
  const parent = path.dirname(dir);
  if (parent === os.tmpdir() || parent === fs.realpathSync(os.tmpdir())) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { startDemo, removeDemo };
