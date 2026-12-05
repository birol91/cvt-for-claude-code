'use strict';
// CVT's controls in the app (plugin 0.6.0; the renewal threshold since 2026-12-05). One allowed key of a state folder's
// settings.json at a time, in the plugin's own format (overrides, set_by, effective; every other key kept), written
// whole through a temporary file and a rename. Recorded as '/cvt (CVT Monitor)': the person's own press, which the
// plugin believes like their /cvt command (a model cannot write the state folder: the plugin's guard refuses it).
const fs = require('fs');
const path = require('path');

const THRESHOLDS = [100000, 200000, 500000, 750000, 1000000];
const ALLOWED = { mode: v => ['off', 'on'].includes(v), teach: v => typeof v === 'boolean', renewalThreshold: v => THRESHOLDS.includes(v),
  renewal: v => ['off', 'suggest', 'on'].includes(v), renewalStanding: v => typeof v === 'boolean' };
/** The Renewal choice in the settings view (2026-12-05): Off, Ask (suggest), Auto (on + the standing permission). */
const RENEWAL_CHOICES = { off: { renewal: 'off', renewalStanding: false }, ask: { renewal: 'suggest', renewalStanding: false }, auto: { renewal: 'on', renewalStanding: true } };
const renewalChoice = eff => (eff.renewal === 'off' ? 'off' : eff.renewal === 'on' && eff.renewalStanding === true ? 'auto' : 'ask');

/** Writes `key` = `value` into `<dir>/settings.json`; false (nothing written) for a key or value not allowed. */
function writeSetting(dir, key, value, now = new Date()) {
  if (!Object.prototype.hasOwnProperty.call(ALLOWED, key) || !ALLOWED[key](value)) return false;
  const file = path.join(dir, 'settings.json');
  let body = {};
  try { body = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { body = {}; }
  const ts = now.toISOString();
  body = { ...body, schema: body.schema ?? 1, updated: ts,
    overrides: { ...(body.overrides || {}), [key]: value },
    set_by: { ...(body.set_by || {}), [key]: { by: '/cvt (CVT Monitor)', ts } },
    effective: { ...(body.effective || {}), [key]: value } };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.monitor-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return true;
}

/**
 * One project's own mode (plugin 0.8.0): the `projects` layer of settings.json, keyed by the project folder, which
 * goes over the general mode in sessions of that folder. `mode`: 'default' (no layer: the general mode applies),
 * 'off', 'manual' or 'auto'. Recorded like the general controls; every other key of the file is kept.
 */
const PROJECT_MODES = { default: null, off: { mode: 'off' }, manual: { mode: 'on', teach: true }, auto: { mode: 'on', teach: false } };
function writeProjectMode(dir, project, mode, now = new Date()) {
  if (typeof project !== 'string' || !project || !Object.prototype.hasOwnProperty.call(PROJECT_MODES, mode)) return false;
  const file = path.join(dir, 'settings.json');
  let body = {};
  try { body = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { body = {}; }
  const ts = now.toISOString();
  const projects = { ...(body.projects || {}) };
  const overrides = PROJECT_MODES[mode];
  if (overrides) projects[project] = { overrides, set_by: Object.fromEntries(Object.keys(overrides).map(k => [k, { by: '/cvt (CVT Monitor)', ts }])) };
  else delete projects[project];
  body = { ...body, schema: body.schema ?? 1, updated: ts, overrides: body.overrides || {}, set_by: body.set_by || {}, projects };
  if (!Object.keys(projects).length) delete body.projects;
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.monitor-${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(body, null, 2)}\n`);
  fs.renameSync(tmp, file);
  return true;
}

/** What `writeProjectMode` would read back for a project: 'default' | 'off' | 'manual' | 'auto'. */
function projectMode(dir, project) {
  let o = null;
  try { o = (JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).projects || {})[project]?.overrides || null; } catch { o = null; }
  if (!o) return 'default';
  return o.mode === 'off' ? 'off' : o.teach === false ? 'auto' : o.teach === true || o.mode === 'on' ? 'manual' : 'default';
}

module.exports = { writeSetting, writeProjectMode, projectMode, ALLOWED, THRESHOLDS, RENEWAL_CHOICES, renewalChoice };
