// node test/model.test.js — the model against the fixture, and the watcher's incremental reads on a temp folder.
'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createModel } = require('../lib/model');
const { StateWatcher } = require('../lib/watch');

const FIX = path.join(__dirname, '..', 'fixtures', 'state');
const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b';
const readJsonl = p => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const NOW = Date.parse('2026-12-01T12:00:00Z');

// ---- model on the fixture ----
const m = createModel();
m.ingest(A, readJsonl(path.join(FIX, 'log', `${A}.jsonl`)));
m.ingest(B, readJsonl(path.join(FIX, 'log', `${B}.jsonl`)));
m.setSettings(JSON.parse(fs.readFileSync(path.join(FIX, 'settings.json'), 'utf8')));
m.setLessons(fs.readFileSync(path.join(FIX, 'lessons.jsonl'), 'utf8'), NOW);

assert.strictEqual(m.latest(), B, 'the newest session is followed');
const v = m.view(B, NOW);
assert.deepStrictEqual(v.session.chain, [A, B], 'renewal chain via the pickup line');
assert.strictEqual(v.session.n, 2);
assert.strictEqual(v.session.context, 48100);
assert.strictEqual(v.mode, 'on');
assert.strictEqual(v.threshold, 150000);
assert.strictEqual(v.turns.length, 3);
assert.deepStrictEqual(v.lessons, { up: 1, down: 1 });
assert.strictEqual(v.keepwarm.pings, 1);
assert.strictEqual(v.today.routed, 11);
assert.strictEqual(v.today.isToday, true);
assert.ok(v.events.some(e => e.event === 'would_offer') && v.events.some(e => e.event === 'switch'), 'chain events include session #1');
assert.strictEqual(v.lastLoad.load.total, 41200);
assert.strictEqual(v.lastProfile.profile.would_shorten.count, 14);
assert.strictEqual(m.view(A, NOW).session.n, 1);
// A lesson past its TTL and a forgotten one are not counted.
m.setLessons(fs.readFileSync(path.join(FIX, 'lessons.jsonl'), 'utf8') + JSON.stringify({ v: 1, kind: 'forget', id: 'D0d3m01', ts: '2026-12-01T10:00:00Z', by: '/cvt' }) + '\n', NOW + 8 * 86400e3);
assert.deepStrictEqual(m.view(B, NOW).lessons, { up: 0, down: 0 });
// Chain through a turn's renewal id when there is no pickup line.
const m2 = createModel();
m2.ingest('x', [{ ts: '2026-12-01T10:00:00Z', kind: 'renewal', event: 'switch', renewal_id: 'r1', old_session: 'x', session: 'x' }]);
m2.ingest('y', [{ ts: '2026-12-01T10:01:00Z', kind: 'turn', session: 'y', renewal: { id: 'r1', turns_since: 1 }, would: 'low', user: 'high', sent: 'high' }]);
assert.strictEqual(m2.view('y').session.n, 2);
// Equal timestamps: the session written last is the latest.
m2.ingest('z', [{ ts: '2026-12-01T10:01:00Z', kind: 'turn', session: 'z', would: 'low' }]);
assert.strictEqual(m2.latest(), 'z');

// Which session is followed (plugin 0.7.4, the load line's client) and its context before a turn has ended.
{
  const m3 = createModel();
  const load = (session, ts, client, total) => ({ ts, kind: 'load', session, ...(client === undefined ? {} : { client }), load: { total } });
  m3.ingest('old', [{ ts: '2026-12-05T12:00:00Z', kind: 'turn', session: 'old', would: 'high', context_tokens: 70000 }]);
  assert.strictEqual(m3.followed(), 'old', 'logs of an older plugin (no client) are still followed');
  m3.ingest('code', [load('code', '2026-12-05T12:01:00Z', 'claude-vscode', 46000)]);
  assert.strictEqual(m3.followed(), 'code');
  assert.strictEqual(m3.view('code').session.context, 46000, 'the session-start load until a turn ends');
  m3.ingest('sdk-app', [load('sdk-app', '2026-12-05T12:02:00Z', 'sdk-py', 30000), { ts: '2026-12-05T12:02:30Z', kind: 'turn', session: 'sdk-app', would: 'medium', context_tokens: 50000 }]);
  m3.ingest('hook', [load('hook', '2026-12-05T12:03:00Z', 'sdk-cli', 14000), { ts: '2026-12-05T12:03:20Z', kind: 'turn', session: 'hook', would: 'high', context_tokens: 116000 }]);
  m3.ingest('old', [{ ts: '2026-12-05T12:04:00Z', kind: 'turn', session: 'old', would: 'high', context_tokens: 71000 }]);
  assert.strictEqual(m3.latest(), 'old');
  assert.strictEqual(m3.followed(), 'code', 'background sessions never, a known client before an unknown one');
  m3.ingest('code', [{ ts: '2026-12-05T12:05:00Z', kind: 'ctx', session: 'code', turnId: 't', context_tokens: 61000 }]);
  assert.strictEqual(m3.view('code').session.context, 61000, 'a running turn\'s ctx line');
  assert.ok(!m3.view('code').events.some(e => e.kind === 'ctx'), 'ctx lines are not events');
  m3.ingest('code', [{ ts: '2026-12-05T12:06:00Z', kind: 'turn', session: 'code', would: 'high', sent: 'high', context_tokens: 64000 }]);
  assert.strictEqual(m3.view('code').session.context, 64000);
  // a renewed session with no load line of its own keeps the client of the session it continues
  m3.ingest('code2', [{ ts: '2026-12-05T12:07:00Z', kind: 'renewal', event: 'pickup', session: 'code2', old_session: 'code', new_session: 'code2', context_after: 52000 }]);
  assert.strictEqual(m3.followed(), 'code2');
  // the window's list: the sessions a person works in, oldest first; a renewed one replaces the one it continues
  m3.ingest('term', [load('term', '2026-12-05T12:08:00Z', 'cli', 20000), { ts: '2026-12-05T12:08:10Z', kind: 'teach', event: 'proposed', session: 'term', proposed: 'medium', chosen: 'medium', repo: 'other-app#1a2b' }]);
  const NOW3 = Date.parse('2026-12-05T12:09:00Z');
  const rows = m3.live(NOW3);
  assert.deepStrictEqual(rows.map(r => r.id), ['old', 'code2', 'term'], 'no background session, code2 in place of code');
  assert.deepStrictEqual(rows.find(r => r.id === 'term'), { id: 'term', project: 'other-app', client: 'cli', level: 'medium', context: 20000, last: '2026-12-05T12:08:10.000Z', busy: true });
  assert.strictEqual(rows.find(r => r.id === 'code2').context, 52000);
  assert.deepStrictEqual(m3.live(NOW3 + 40 * 60 * 1000).map(r => r.id), [m3.followed()], 'sessions quiet for more than half an hour leave the list, but for the one shown');
  // a hook's `claude -p` started from VS Code carries the client name but is not interactive and draws nowhere (0.8.1)
  m3.ingest('hookvs', [{ ts: '2026-12-05T12:08:30Z', kind: 'load', session: 'hookvs', client: 'claude-vscode', interactive: false, surface: null, load: { total: 9000 } },
    { ts: '2026-12-05T12:08:40Z', kind: 'turn', session: 'hookvs', would: 'high', sent: 'high', context_tokens: 130000 }]);
  assert.ok(!m3.live(NOW3).some(r => r.id === 'hookvs') && m3.followed() !== 'hookvs', 'not listed, not followed');
  m3.ingest('panel', [{ ts: '2026-12-05T12:08:50Z', kind: 'load', session: 'panel', client: 'claude-vscode', interactive: false, surface: null, load: { total: 9000 } },
    { ts: '2026-12-05T12:08:55Z', kind: 'teach', event: 'proposed', session: 'panel', proposed: 'high', chosen: 'high' }]);
  assert.ok(m3.live(NOW3).some(r => r.id === 'panel'), 'a session that asked the person for a level is theirs');
  const only = createModel();
  only.ingest('sdk-app', [load('sdk-app', '2026-12-05T12:02:00Z', 'sdk-py', 30000)]);
  assert.strictEqual(only.followed(), null, 'nothing to follow when only background sessions exist');
}

// ---- watcher ----
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvt-monitor-test-'));
  const got = [];
  let settings = 'unset';
  const w = new StateWatcher(dir, { lines: (s, ls) => got.push(...ls.map(l => [s, l.n])), settings: o => { settings = o; }, lessons: () => {} });
  await w.start();
  assert.strictEqual(got.length, 0, 'no log folder yet');
  assert.strictEqual(settings, null);

  fs.mkdirSync(path.join(dir, 'log'));                              // log/ appears later
  const f = path.join(dir, 'log', 's1.jsonl');
  fs.writeFileSync(f, '{"kind":"turn","n":1}\n{"kind":"turn","n"');   // half a line
  await sleep(2200);
  assert.deepStrictEqual(got, [['s1', 1]], 'a half-written line waits');
  fs.appendFileSync(f, ':2}\n');
  await sleep(2200);
  assert.deepStrictEqual(got, [['s1', 1], ['s1', 2]], 'the rest of the line is read, nothing twice');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"effective":{"mode":"off"}}');
  fs.writeFileSync(f, '{"kind":"turn","n":3}\n');                   // truncated / replaced
  await sleep(2200);
  assert.deepStrictEqual(got.slice(2), [['s1', 3]], 'a truncated file is read from the start');
  assert.deepStrictEqual(settings, { effective: { mode: 'off' } });
  w.stop();

  // A big file's first read starts near its end (8 MB tail), at a line boundary.
  const big = path.join(dir, 'log', 'big.jsonl');
  const row = JSON.stringify({ kind: 'turn', n: 0, pad: 'x'.repeat(1000) }) + '\n';
  fs.writeFileSync(big, row.repeat(10000) + '{"kind":"turn","n":99}\n');
  const got2 = [];
  const w2 = new StateWatcher(dir, { lines: (s, ls) => { if (s === 'big') got2.push(...ls); }, settings() {}, lessons() {} });
  await w2.start(); w2.stop();
  assert.ok(got2.length > 7000 && got2.length < 10001, `tail read: ${got2.length} lines`);
  assert.strictEqual(got2[got2.length - 1].n, 99);
  fs.rmSync(dir, { recursive: true, force: true });
  // Controls (lib/settings.js): one allowed key, the plugin's format, every other key kept, no temp file left.
  {
    const { writeSetting } = require('../lib/settings');
    const sdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cvt-monitor-settings-'));
    fs.writeFileSync(path.join(sdir, 'settings.json'), JSON.stringify({ schema: 1, overrides: { renewal: 'off' }, set_by: { renewal: { by: '/cvt (composer)', ts: 'x' } }, effective: { renewal: 'off', mode: 'off' } }));
    assert.strictEqual(writeSetting(sdir, 'mode', 'on', new Date('2026-12-01T21:00:00Z')), true);
    assert.strictEqual(writeSetting(sdir, 'teach', true, new Date('2026-12-01T21:00:01Z')), true);
    assert.strictEqual(writeSetting(sdir, 'mode', 'max'), false);
    assert.strictEqual(writeSetting(sdir, 'renewal', 'always'), false);   // renewal itself is allowed since the Renewal choice
    assert.strictEqual(writeSetting(sdir, 'teach', 'yes'), false);
    assert.strictEqual(writeSetting(sdir, 'renewalThreshold', 150000), false);
    assert.strictEqual(writeSetting(sdir, 'renewalThreshold', 500000), true);
    const body = JSON.parse(fs.readFileSync(path.join(sdir, 'settings.json'), 'utf8'));
    assert.deepStrictEqual(body.overrides, { renewal: 'off', mode: 'on', teach: true, renewalThreshold: 500000 });
    assert.strictEqual(body.effective.renewalThreshold, 500000);
    assert.strictEqual(body.set_by.mode.by, '/cvt (CVT Monitor)');
    assert.strictEqual(body.set_by.renewal.by, '/cvt (composer)');
    // the Renewal choice: two plugin keys, read back as one choice
    const { RENEWAL_CHOICES, renewalChoice } = require('../lib/settings');
    for (const [k, v] of Object.entries(RENEWAL_CHOICES.auto)) assert.strictEqual(writeSetting(sdir, k, v), true);
    const ren = JSON.parse(fs.readFileSync(path.join(sdir, 'settings.json'), 'utf8'));
    assert.strictEqual(renewalChoice(ren.effective), 'auto');
    assert.strictEqual(ren.set_by.renewalStanding.by, '/cvt (CVT Monitor)');
    assert.strictEqual(writeSetting(sdir, 'renewal', 'always'), false);
    for (const [k, v] of Object.entries(RENEWAL_CHOICES.ask)) writeSetting(sdir, k, v);
    assert.strictEqual(renewalChoice(JSON.parse(fs.readFileSync(path.join(sdir, 'settings.json'), 'utf8')).effective), 'ask');
    assert.strictEqual(renewalChoice({}), 'ask');
    // one project's own mode (plugin 0.8.0): a layer keyed by the folder; the general keys stay; 'default' removes it
    const { writeProjectMode, projectMode } = require('../lib/settings');
    assert.strictEqual(projectMode(sdir, '/p/a'), 'default');
    assert.strictEqual(writeProjectMode(sdir, '/p/a', 'auto'), true);
    assert.strictEqual(writeProjectMode(sdir, '/p/b', 'off'), true);
    assert.strictEqual(writeProjectMode(sdir, '/p/a', 'turbo'), false);
    const lay = JSON.parse(fs.readFileSync(path.join(sdir, 'settings.json'), 'utf8'));
    assert.deepStrictEqual(lay.projects['/p/a'].overrides, { mode: 'on', teach: false });
    assert.strictEqual(lay.projects['/p/a'].set_by.teach.by, '/cvt (CVT Monitor)');
    assert.deepStrictEqual(lay.overrides, { ...body.overrides, renewal: 'suggest', renewalStanding: false });   // the general keys stay (Renewal set to Ask above)
    assert.deepStrictEqual([projectMode(sdir, '/p/a'), projectMode(sdir, '/p/b')], ['auto', 'off']);
    writeProjectMode(sdir, '/p/a', 'default'); writeProjectMode(sdir, '/p/b', 'default');
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(sdir, 'settings.json'), 'utf8')).projects, undefined);
    assert.strictEqual(body.effective.mode, 'on');
    assert.strictEqual(body.effective.teach, true);
    assert.deepStrictEqual(fs.readdirSync(sdir), ['settings.json']);
    fs.rmSync(sdir, { recursive: true, force: true });
  }
  // App 0.3.1 (2026-12-06, the author): a session that went on in a new one (a host's restart resuming a copy, not a CVT
  // renewal, so no chain links them) leaves the list once the new one starts after its last line; two sessions of a
  // project that run at the same time both stay
  {
    const r = createModel();
    const at = m => `2026-12-06T12:${m}:00Z`, now = Date.parse(at('35'));
    const lines = (id, from, to) => [
      { ts: at(from), kind: 'load', session: id, repo: 'proj#x', client: 'sdk-py', interactive: false, surface: null },
      { ts: at(from), kind: 'teach', event: 'proposed', session: id, repo: 'proj#x', proposed: 'high', chosen: 'high' },
      { ts: at(to), kind: 'turn', session: id, repo: 'proj#x', sent: 'high', context_tokens: 100000 }];
    r.ingest('old', lines('old', '00', '30'));
    r.ingest('new', lines('new', '32', '34'));
    assert.deepStrictEqual(r.live(now).map(x => x.id), ['new'], 'the old one went on in the new one: one chip');
    r.ingest('par', lines('par', '10', '33'));  // started while "old" was still writing: a parallel session
    assert.deepStrictEqual(r.live(now).map(x => x.id).sort(), ['new', 'par'], 'a session running at the same time stays');
    const o = createModel();
    o.ingest('a', lines('a', '00', '30'));
    o.ingest('b', [...lines('b', '32', '34')].map(l => ({ ...l, repo: 'other#y' })));
    assert.deepStrictEqual(o.live(now).map(x => x.id).sort(), ['a', 'b'], 'another project does not replace it');
  }
  // 2026-12-06: a renewal in progress turns the gears: from the approval to the new session's pickup
  {
    const r = createModel();
    const at = s => `2026-12-06T09:00:${s}Z`, now = Date.parse(at('59'));
    r.ingest('old', [{ ts: at('00'), kind: 'turn', session: 'old', sent: 'medium', context_tokens: 300000 },
      { ts: at('05'), kind: 'renewal', event: 'offer', session: 'old', renewal_id: 'r9' }]);
    assert.strictEqual(r.view('old', now).renewing, false, 'an offer alone is no renewal');
    r.ingest('old', [{ ts: at('10'), kind: 'renewal', event: 'accept', session: 'old', renewal_id: 'r9' },
      { ts: at('20'), kind: 'renewal', event: 'note', session: 'old', renewal_id: 'r9' },
      { ts: at('30'), kind: 'renewal', event: 'switch', session: 'old', renewal_id: 'r9', old_session: 'old' }]);
    assert.strictEqual(r.view('old', now).renewing, true, 'approved: the note, the save and the switch');
    r.ingest('new', [{ ts: at('31'), kind: 'renewal', event: 'session-start', session: 'new', renewal_id: 'r9' }]);
    assert.strictEqual(r.view('new', now).renewing, true, 'the new session before its pickup');
    r.ingest('new', [{ ts: at('45'), kind: 'renewal', event: 'pickup', session: 'new', renewal_id: 'r9', old_session: 'old', new_session: 'new' }]);
    assert.strictEqual(r.view('new', now).renewing, false, 'picked up: done');
    const c = createModel();
    c.ingest('x', [{ ts: at('10'), kind: 'renewal', event: 'accept', session: 'x' }, { ts: at('12'), kind: 'renewal', event: 'cancel', session: 'x' }]);
    assert.strictEqual(c.view('x', now).renewing, false, 'cancelled');
  }
  console.log('ok: model and watcher');
})().catch(e => { console.error(e); process.exit(1); });
