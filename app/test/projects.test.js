'use strict';
// Setup (lib/projects.js) against the real `claude` command line, in a throwaway Claude Code config folder
// ($CLAUDE_CONFIG_DIR) and a throwaway project: nothing of the person's own setup is read or changed, no model is called.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cvt-app-projects-')));
process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'config');
const { install, uninstall, installed, messages, setMessages, ID } = require('../lib/projects');

(async () => {
  const project = path.join(tmp, 'project'), market = path.join(tmp, 'market with space');
  fs.mkdirSync(project);
  const local = () => JSON.parse(fs.readFileSync(path.join(project, '.claude', 'settings.local.json'), 'utf8'));
  const pluginSrc = path.join(__dirname, '..', '..', 'plugin');
  const version = JSON.parse(fs.readFileSync(path.join(pluginSrc, '.claude-plugin', 'plugin.json'), 'utf8')).version;

  assert.deepStrictEqual(installed(), []);
  const bad = await install(project, path.join(tmp, 'no-plugin-here'), market);
  assert.strictEqual(bad.ok, false);

  const a = await install(project, pluginSrc, market);
  assert.strictEqual(a.ok, true, a.message);
  assert.strictEqual(a.version, version);
  assert.strictEqual(local().enabledPlugins[ID], true);
  assert.deepStrictEqual(installed(), [{ dir: project, version }]);
  assert.ok(fs.existsSync(path.join(market, 'cvt', 'hooks', 'register.tsx')));
  assert.deepStrictEqual(fs.readdirSync(project), ['.claude']);                 // nothing else in the project
  assert.strictEqual((await install(project, pluginSrc, market)).ok, true);     // a second Setup is harmless
  // the renewal messages: the plugin's own options, kept by Claude Code
  assert.deepStrictEqual(await messages(project), { save: '', load: '' });
  assert.strictEqual((await setMessages(project, { save: 'Save our progress\n to the notes.', load: 'Read where we left off.' })).ok, true);
  assert.deepStrictEqual(await messages(project), { save: 'Save our progress to the notes.', load: 'Read where we left off.' });
  assert.strictEqual((await setMessages(project, { load: '' })).ok, true);
  assert.deepStrictEqual(await messages(project), { save: 'Save our progress to the notes.', load: '' });
  assert.strictEqual((await setMessages(project, { save: 'x'.repeat(501) })).ok, false);

  const r = await uninstall(project);
  assert.strictEqual(r.ok, true, r.message);
  assert.ok(!local().enabledPlugins[ID]);
  assert.deepStrictEqual(installed(), []);
  // a handed-over copy's own messages: written at the first Setup, never over what the person did later
  // (Claude Code drops the options with the last uninstall)
  const start = { save: 'Notlara kaydet', load: 'Nerede kaldık?' };
  await install(project, pluginSrc, market, start);
  assert.deepStrictEqual(await messages(project), start);
  await setMessages(project, { save: '', load: '' });
  await install(project, pluginSrc, market, start);
  assert.deepStrictEqual(await messages(project), { save: '', load: '' });
  await uninstall(project);
  assert.strictEqual((await uninstall(project)).ok, false);                     // not installed: said, not thrown

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('ok: projects (setup and remove)');
})().catch(e => { console.error(e); process.exit(1); });
