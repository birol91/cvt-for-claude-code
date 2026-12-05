#!/usr/bin/env node
// CVT for Claude, the app's controls for another host (Claude Holo): the same reads and writes the window makes, so a
// host shows and changes CVT without its own copy of the rules. One JSON object out on stdout.
//
// usage: node cli.js <command> ['<json args>']
//   state                      { projects: [{dir, version, mode}], renewalChoice, threshold, mode, teach, messages, plugin }
//   set {key, value}           mode (off|on) · teach (bool) · renewalThreshold (250000 … 1000000)
//   renewal {choice}           off | ask | auto
//   project-mode {dir, mode}   default | off
//   messages {save?, load?}    the renewal messages (one line each, ≤ 500 characters; '' clears)
//   setup {dir} · remove {dir}
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const projects = require('./lib/projects');
const { writeSetting, writeProjectMode, projectMode, RENEWAL_CHOICES, renewalChoice } = require('./lib/settings');

const STATE_DIR = process.env.CVT_STATE_DIR || path.join(os.homedir(), '.claude', 'cvt');
const MARKET = path.join(os.homedir(), 'Library', 'Application Support', 'CVT for Claude', 'marketplace');
const PLUGIN_SRC = path.join(__dirname, '..', 'plugin');
const out = o => process.stdout.write(`${JSON.stringify(o)}\n`);
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

(async () => {
  const [cmd, raw] = process.argv.slice(2);
  let a = {};
  try { a = raw ? JSON.parse(raw) : {}; } catch { return out({ ok: false, message: 'bad arguments' }); }
  const installed = projects.installed();
  const known = dir => typeof dir === 'string' && installed.some(p => p.dir === dir);
  switch (cmd) {
    case 'state': {
      const eff = (readJson(path.join(STATE_DIR, 'settings.json')) || {}).effective || {};
      return out({ ok: true, projects: installed.map(p => ({ ...p, mode: projectMode(STATE_DIR, p.dir) })), renewalChoice: renewalChoice(eff),
        threshold: eff.renewalThreshold || 250000, mode: eff.mode || 'on', teach: eff.teach !== false,
        messages: installed[0] ? await projects.messages(installed[0].dir) : null,
        plugin: (readJson(path.join(PLUGIN_SRC, '.claude-plugin', 'plugin.json')) || {}).version || null });
    }
    case 'set': return out({ ok: writeSetting(STATE_DIR, a.key, a.value) });
    case 'renewal': {
      const c = RENEWAL_CHOICES[a.choice];
      return out({ ok: !!c && writeSetting(STATE_DIR, 'renewal', c.renewal) && writeSetting(STATE_DIR, 'renewalStanding', c.renewalStanding) });
    }
    case 'project-mode': return out({ ok: known(a.dir) && writeProjectMode(STATE_DIR, a.dir, a.mode) });
    case 'messages':
      if (!installed[0]) return out({ ok: false, message: 'Install CVT in a project first (Setup).' });
      return out(await projects.setMessages(installed[0].dir, { save: a.save, load: a.load }));
    case 'setup': {
      if (typeof a.dir !== 'string' || !fs.existsSync(a.dir)) return out({ ok: false, message: 'no such folder' });
      const r = await projects.install(path.resolve(a.dir), PLUGIN_SRC, MARKET);
      if (r.ok) { writeSetting(STATE_DIR, 'teach', true); writeSetting(STATE_DIR, 'mode', 'on'); }
      return out(r);
    }
    case 'remove': {
      if (!known(a.dir)) return out({ ok: false, message: 'CVT is not installed there' });
      const r = await projects.uninstall(a.dir);
      if (r.ok) writeProjectMode(STATE_DIR, a.dir, 'default');
      return out(r);
    }
    default: return out({ ok: false, message: `unknown command: ${cmd}` });
  }
})().catch(e => out({ ok: false, message: e.message }));
