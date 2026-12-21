// Pure policy tests. Layout after claude-auto-effort's policy.test.ts (MIT, Chris Vaillancourt; see THIRD_PARTY.md).
import { describe, expect, test } from 'claude-code/testing'

import {
  DEFAULTS, QUOTE_MIN_CHARS, decideTurn, groundingProblem, lessCautious, mergeOverrides, normPath, parseCommand, parseThink, resolveUserLevel, settingsFrom, skipReason,
  subagentPlan, trustOverrides, writesStateDir,
} from '../hooks/policy'
import type { TurnContext } from '../hooks/policy'
import { ackClass, isAck, middleCut } from '../hooks/text'

const S = DEFAULTS
const noFlags = { think: false, ultrathink: false }

describe('decideTurn', () => {
  test('0.7.0 (no shadow): what CVT chose is what it sends', () => {
    const p = decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'low' }, session: 'high', pin: null, skip: null, flags: noFlags })
    expect(p).toEqual({ user: 'high', would: 'low', send: 'low', reason: 'fixed-rule', rules: [], wouldRaise: null })
  })
  test('on sends the fixed rule; default rule is the user level', () => {
    expect(decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'medium' }, session: 'high', pin: null, skip: null, flags: noFlags }).send).toBe('medium')
    expect(decideTurn({ settings: { ...S, mode: 'on' }, session: 'xhigh', pin: null, skip: null, flags: noFlags }).send).toBe('xhigh')
  })
  test('off, no effort and numeric effort leave the request alone', () => {
    expect(decideTurn({ settings: { ...S, mode: 'off' }, session: 'high', pin: null, skip: null, flags: noFlags }).send).toBe(undefined)
    expect(decideTurn({ settings: S, session: undefined, pin: null, skip: null, flags: noFlags }).reason).toBe('no-effort')
    expect(decideTurn({ settings: S, session: 3000, pin: null, skip: null, flags: noFlags }).reason).toBe('numeric-effort')
  })
  test('max is never touched, never chosen', () => {
    const p = decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'low' }, session: 'max', pin: null, skip: null, flags: { think: true, ultrathink: false } })
    expect(p.send).toBe(undefined)
    expect(p.reason).toBe('max')
    expect(decideTurn({ settings: { ...S, mode: 'on' }, session: 'high', pin: { level: 'max', source: '/effort' }, skip: null, flags: noFlags }).send).toBe(undefined)
  })
  test('ultrathink leaves the turn untouched', () => {
    const p = decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'low' }, session: 'medium', pin: null, skip: null, flags: { think: false, ultrathink: true } })
    expect(p.send).toBe(undefined)
    expect(p.reason).toBe('ultrathink')
  })
  test('!düşün floors the turn at high', () => {
    expect(decideTurn({ settings: { ...S, mode: 'on' }, session: 'medium', pin: null, skip: null, flags: { think: true, ultrathink: false } }).send).toBe('high')
    expect(decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'low' }, session: 'medium', pin: null, skip: null, flags: { think: true, ultrathink: false } }).send).toBe('high')
    expect(decideTurn({ settings: { ...S, mode: 'on' }, session: 'xhigh', pin: null, skip: null, flags: { think: true, ultrathink: false } }).send).toBe('xhigh')
  })
  test('a pin wins over the rule; a skipped prompt runs at the user level', () => {
    expect(decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'xhigh' }, session: 'high', pin: { level: 'low', source: '/effort' }, skip: null, flags: noFlags }).send).toBe('low')
    expect(decideTurn({ settings: { ...S, mode: 'on', fixedLevel: 'low' }, session: 'high', pin: null, skip: 'meta', flags: noFlags }).send).toBe('high')
    // a slash command (a skill with its own effort) is left as Claude Code made it, even under a pin
    expect(decideTurn({ settings: { ...S, mode: 'on' }, session: 'low', pin: { level: 'xhigh', source: '/cvt' }, skip: 'slash', flags: noFlags }).send).toBe(undefined)
  })
  test('acks: continue keeps the previous level; start after a question or offer gets at least the user level', () => {
    const on = { ...S, mode: 'on' as const, fixedLevel: 'low' as const }
    expect(decideTurn({ settings: on, session: 'high', pin: null, skip: null, flags: noFlags, ack: { cls: 'continue', prevOffer: false, prev: 'xhigh' } })).toMatchObject({ send: 'xhigh', reason: 'ack' })
    expect(decideTurn({ settings: on, session: 'high', pin: null, skip: null, flags: noFlags, ack: { cls: 'start', prevOffer: true, prev: 'low' } })).toMatchObject({ send: 'high', reason: 'fixed-rule+start' })
    // A start ack never keeps a lower previous level; with no question before it, the rule decides (Phase 6: the classifier).
    expect(decideTurn({ settings: on, session: 'high', pin: null, skip: null, flags: noFlags, ack: { cls: 'start', prevOffer: false, prev: 'xhigh' } })).toMatchObject({ send: 'low', reason: 'fixed-rule' })
    // A pin still wins.
    expect(decideTurn({ settings: on, session: 'high', pin: { level: 'medium', source: '/cvt' }, skip: null, flags: noFlags, ack: { cls: 'start', prevOffer: true, prev: null } }).send).toBe('medium')
  })
  test('an unsure classifier (undefined) falls back to the user level', () => {
    expect(decideTurn({ settings: { ...S, mode: 'on' }, session: 'high', pin: null, skip: null, flags: noFlags, classified: undefined }).send).toBe('high')
  })
})

describe('prompt rules', () => {
  test('!düşün and !think are stripped; other words are not markers', () => {
    expect(parseThink('!düşün neden kırıldı?')).toEqual({ think: true, text: 'neden kırıldı?' })
    expect(parseThink('  !THINK: why')).toEqual({ think: true, text: 'why' })
    expect(parseThink('!düşünce bu')).toEqual({ think: false, text: '!düşünce bu' })
    expect(parseThink('düşün !düşün')).toEqual({ think: false, text: 'düşün !düşün' })
    expect(parseThink('!düşün')).toEqual({ think: true, text: '!düşün' })
  })
  test('skip reasons', () => {
    expect(skipReason({ turnId: 't1', origin: { kind: 'composer' } })).toBe('mid-turn')
    expect(skipReason({ isMeta: true, origin: { kind: 'composer' } })).toBe('meta')
    expect(skipReason({ command: { name: 'x', args: '' }, origin: { kind: 'composer' } })).toBe('slash')
    expect(skipReason({ origin: { kind: 'task-notification' } })).toBe('not-user')
    expect(skipReason({ origin: { kind: 'sdk' } })).toBe(null)
  })
  test('acknowledgements, Turkish included', () => {
    expect(isAck('tamam, devam et')).toBe(true)
    expect(isAck('Evet')).toBe(true)
    expect(isAck('TAMAMDIR')).toBe(true)
    expect(isAck('ok go')).toBe(true)
    expect(isAck('tamam ama testi de düzelt')).toBe(false)
  })
  test('two acknowledgement classes: continue / thanks, and starting', () => {
    for (const t of ['tamam', 'devam', 'devam et', 'olur', 'peki', 'oldu', 'aynen', 'teşekkürler', 'sağ ol', 'thanks', 'ok', 'yes', 'continue', 'sounds good', 'lgtm', 'evet, devam et']) {
      expect(ackClass(t)).toBe('continue')
    }
    for (const t of ['yap', 'yapalım', 'başla', 'hadi', 'onayla', 'onaylıyorum', 'go ahead', 'proceed', 'do it', 'please do', 'go', 'tamam, yap', 'ok go', 'Hadi başla!']) {
      expect(ackClass(t)).toBe('start')
    }
    expect(ackClass('tamam ama testi de düzelt')).toBe(null)
    expect(ackClass('')).toBe(null)
  })
  test('middleCut keeps head and tail within the limit', () => {
    const t = `${'a'.repeat(5000)}TAIL`
    const cut = middleCut(t, 400)
    expect(cut.length <= 400).toBe(true)
    expect(cut.endsWith('TAIL')).toBe(true)
  })
})

describe('user level resolution', () => {
  test('env, then modelSettings, then effortLevel, then the model default', () => {
    expect(resolveUserLevel({ env: 'med', settings: { effortLevel: 'low' } })).toBe('medium')
    expect(resolveUserLevel({ env: 'auto', model: 'claude-opus-5-5', settings: { modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } }, effortLevel: 'low' } })).toBe('xhigh')
    expect(resolveUserLevel({ model: 'claude-opus-5-5[1m]', settings: { modelSettings: { 'claude-opus-5-5': { effortLevel: 'low' } } } })).toBe('low')
    expect(resolveUserLevel({ settings: { effortLevel: 'medium' } })).toBe('medium')
    expect(resolveUserLevel({ model: 'claude-opus-5-5', settings: {} })).toBe('medium')
    expect(resolveUserLevel({ model: 'claude-opus-4-7', settings: {} })).toBe('high')
  })
})

describe('subagents', () => {
  const base = { mode: 'on' as const, sessionLevel: 'high' as const, parentSent: 'xhigh' as const, explicit: false }
  test('get the parent level upward only; an explicit or a definition effort wins', () => {
    expect(subagentPlan({ ...base, stepEffort: 'high' })).toEqual({ send: 'xhigh', why: 'parent' })
    expect(subagentPlan({ ...base, stepEffort: 'high', explicit: true }).send).toBe(undefined)
    expect(subagentPlan({ ...base, stepEffort: 'low' })).toEqual({ send: undefined, why: 'agent-definition' })
    expect(subagentPlan({ ...base, mode: 'off', stepEffort: 'high' }).send).toBe(undefined)
  })
  test('a lowered parent level is never passed down (until Phase 8 measures it)', () => {
    expect(subagentPlan({ ...base, parentSent: 'medium', stepEffort: 'high' })).toEqual({ send: undefined, why: 'parent-lower' })
    expect(subagentPlan({ ...base, parentSent: 'low', stepEffort: 'high' }).send).toBe(undefined)
  })
})

describe('caution', () => {
  const before = { mode: 'off' as const, pin: null, fixedLevel: 'user' as const, teach: true }
  test('turning on, teach off (auto), lowering a pin or the rule is less cautious; the rest is not', () => {
    expect(lessCautious(before, { mode: 'on' }, 'high')).not.toBe(null)
    // 0.7.0: manual → auto lets CVT send its level unconfirmed; auto → manual and a repeat do not.
    expect(lessCautious({ ...before, mode: 'on' }, { teach: false }, 'high')).toContain('AUTO')
    expect(lessCautious({ ...before, mode: 'on', teach: false }, { teach: true }, 'high')).toBe(null)
    expect(lessCautious({ ...before, mode: 'on', teach: false }, { teach: false }, 'high')).toBe(null)
    expect(lessCautious({ ...before, renewal: 'off' }, { renewal: 'suggest' }, 'high')).not.toBe(null)
    expect(lessCautious({ ...before, renewal: 'on' }, { renewal: 'off' }, 'high')).toBe(null)
    expect(lessCautious(before, { pin: 'low' }, 'high')).not.toBe(null)
    expect(lessCautious(before, { fixedLevel: 'medium' }, 'high')).not.toBe(null)
    expect(lessCautious({ ...before, pin: 'xhigh' }, { pin: null }, 'high')).not.toBe(null)
    expect(lessCautious(before, { mode: 'off' }, 'high')).toBe(null)
    expect(lessCautious(before, { pin: 'xhigh' }, 'high')).toBe(null)
    expect(lessCautious({ ...before, pin: 'low' }, { pin: null }, 'high')).toBe(null)
  })
})

describe('settings.json: trust and the multi-process merge', () => {
  test('mode on, renewal on and the standing permission count only when a /cvt command set them', () => {
    const o = { mode: 'on' as const, renewal: 'on' as const, renewalStanding: true, renewalThreshold: 30_000 }
    const forged = trustOverrides(o, { mode: { by: 'cvt_settings', ts: 'x' } })
    expect(forged.overrides).toEqual({ renewalThreshold: 30_000 })
    expect(forged.ignored).toEqual(['mode: "on"', 'renewal: "on"', 'renewalStanding: true'])
    const real = trustOverrides(o, { mode: { by: '/cvt (composer)', ts: 'x' }, renewal: { by: '/cvt (composer)', ts: 'x' }, renewalStanding: { by: '/cvt devir (composer)', ts: 'x' } })
    expect(real.overrides).toEqual(o)
    // Cautious values need no record.
    expect(trustOverrides({ mode: 'off', renewalStanding: false, teach: true }, {}).overrides).toEqual({ mode: 'off', renewalStanding: false, teach: true })
    // 0.7.0: teach off (auto) is a bold value too; CVT Monitor's press is recorded as a /cvt one.
    expect(trustOverrides({ teach: false }, {}).ignored).toEqual(['teach: false'])
    expect(trustOverrides({ teach: false }, { teach: { by: '/cvt (CVT Monitor)', ts: 'x' } }).overrides).toEqual({ teach: false })
  })
  test('the file wins for keys this process did not set; for its own keys a revocation wins', () => {
    expect(mergeOverrides({ mode: 'off' }, new Set(), { mode: 'on', renewalThreshold: 30_000 })).toEqual({ mode: 'on', renewalThreshold: 30_000 })
    // This process revoked; a stale grant on disk does not undo it.
    expect(mergeOverrides({ renewalStanding: false }, new Set(['renewalStanding']), { renewalStanding: true })).toEqual({ renewalStanding: false })
    // Another process revoked: the revocation wins over this process's own grant.
    expect(mergeOverrides({ renewalStanding: true, mode: 'on' }, new Set(['renewalStanding', 'mode']), { renewalStanding: false, mode: 'off' })).toEqual({ renewalStanding: false, mode: 'off' })
    // 0.7.0: manual (teach) is the cautious side of teach.
    expect(mergeOverrides({ teach: false }, new Set(['teach']), { teach: true })).toEqual({ teach: true })
    // A key the file lost stays as this process has it.
    expect(mergeOverrides({ renewal: 'off' }, new Set(['renewal']), {})).toEqual({ renewal: 'off' })
  })
})

describe('the state folder guard', () => {
  const a = { dirs: ['/home/u/.claude/cvt'], home: '/home/u', cwd: '/w' }
  test('edits into the folder are caught, however the path is spelled', () => {
    expect(normPath('~/.claude/cvt/../cvt/settings.json', '/home/u', '/w')).toBe('/home/u/.claude/cvt/settings.json')
    expect(writesStateDir('Write', { file_path: '/home/u/.claude/cvt/settings.json' }, a)).toBe(true)
    expect(writesStateDir('Edit', { file_path: '~/.claude/cvt/carry.json' }, a)).toBe(true)
    expect(writesStateDir('MultiEdit', { file_path: '/home/u/.claude/x/../cvt/log/s.jsonl' }, a)).toBe(true)
    expect(writesStateDir('NotebookEdit', { notebook_path: '/home/u/.claude/cvt/n.ipynb' }, a)).toBe(true)
    expect(writesStateDir('Write', { file_path: '/home/u/.claude/cvtx/a' }, a)).toBe(false)
    expect(writesStateDir('Write', { file_path: '/w/src/a.ts' }, a)).toBe(false)
    expect(writesStateDir('Read', { file_path: '/home/u/.claude/cvt/settings.json' }, a)).toBe(false)
  })
  test('Bash: redirects, tee and writing commands naming the folder; reading it is fine (best effort)', () => {
    const bash = (command: string) => writesStateDir('Bash', { command }, a)
    expect(bash(`echo '{"overrides":{"mode":"on"}}' > ~/.claude/cvt/settings.json`)).toBe(true)
    expect(bash('echo x >> "$HOME/.claude/cvt/ledger.jsonl"')).toBe(true)
    expect(bash('echo x | tee -a ${HOME}/.claude/cvt/carry.json')).toBe(true)
    expect(bash('cp /tmp/s.json $CVT_STATE_DIR/settings.json')).toBe(true)
    expect(bash("sed -i '' s/off/on/ /home/u/.claude/cvt/settings.json")).toBe(true)
    expect(bash('cat ~/.claude/cvt/settings.json')).toBe(false)
    expect(bash('cat ~/.claude/cvt/log/s.jsonl > /tmp/copy.jsonl 2>&1')).toBe(false)
    expect(bash('echo hi > /tmp/x')).toBe(false)
  })
  test("0.4.3 Bash: only a write verb's own target, or a redirect, inside the folder (a sibling folder, a read next to a write elsewhere is fine)", () => {
    const bash = (command: string) => writesStateDir('Bash', { command }, a)
    // 0.8.18 (seen live, 2026-12-17): a here-document fed to python is not shell. Its line
    // `mv = (lo[1] + hi[1]) / 2` read as `mv /` ("mv names an ancestor of the folder") and the edit was refused.
    expect(bash("sed -i '' '/x/d' a.py && python3 - <<'EOF'\nmv = (lo[1] + hi[1]) / 2 - (kv - sh_ / 2) / olcek\nrm = mv / 2\nEOF")).toBe(false)
    expect(bash("node - <<EOF\ncd ~/.claude; rm -rf *\nEOF")).toBe(false)  // not shell either: node reads it
    // The folder named inside a here-document is still refused, and a body a shell runs is read as shell as before.
    expect(bash("python3 - <<'EOF'\nopen('/home/u/.claude/cvt/settings.json', 'w')\nEOF")).toBe(true)
    expect(bash("bash <<EOF\nrm -rf ~/.claude\nEOF")).toBe(true)
    expect(bash("cat <<EOF | sh\nrm -rf /home/u/.claude\nEOF")).toBe(true)
    expect(bash("cat > /tmp/x.sh <<EOF\nmv /home/u/.claude /tmp/y\nEOF\nbash /tmp/x.sh")).toBe(true)
    // No false positives: a folder that only starts with the name; a read of the folder and a write elsewhere.
    expect(bash('rm -rf ~/.claude/cvt-old')).toBe(false)
    expect(bash('cp a ~/.claude/cvt-old/x')).toBe(false)
    expect(bash('grep -c rm ~/.claude/cvt/log/s.jsonl')).toBe(false)
    // Still denied.
    expect(bash('rm ~/.claude/cvt/log/x')).toBe(true)
    expect(bash('echo x > ~/.claude/cvt/settings.json')).toBe(true)
    expect(bash('sed -i s/a/b/ $CVT_STATE_DIR/settings.json')).toBe(true)
    expect(bash('cp a ~/.claude/cvt/')).toBe(true)
    expect(bash('ls /tmp; rm -f ~/.claude/cvt/carry.json')).toBe(true)
    expect(bash('sudo rm ~/.claude/cvt/settings.json')).toBe(true)
    expect(bash("sed -i 's/a;b/c/' ~/.claude/cvt/settings.json")).toBe(true)
    expect(bash('find ~/.claude/cvt -name "*.jsonl" -exec rm {} \\;')).toBe(true)
    expect(bash('dd if=/dev/zero of=~/.claude/cvt/x bs=1 count=1')).toBe(true)
    expect(bash('mv ~/.claude/cvt/settings.json /tmp/')).toBe(true)
    expect(bash('cp -t ~/.claude/cvt a b')).toBe(true)
  })
  // 0.4.5 (Quorum's Phase 7 review): a command that names the folder runs only if every simple command in it only reads.
  const DENY = [
    // cd / pushd into the folder or its parent, then a write
    'cd ~/.claude/cvt && rm settings.json', 'pushd ~/.claude/cvt; rm x', 'cd ~/.claude && rm -rf cvt', 'cd ~ && rm -rf .claude/cvt',
    'cd ~/.claude; rm -rf *', 'cd ~/.claude && echo x > cvt/settings.json',
    // another shell, eval, substitutions, subshells
    'bash -c "rm ~/.claude/cvt/settings.json"', "sh -c 'rm ~/.claude/cvt/settings.json'", 'eval "rm ~/.claude/cvt/settings.json"',
    'echo $(rm ~/.claude/cvt/settings.json)', 'echo `rm ~/.claude/cvt/settings.json`', 'cat $(ls ~/.claude/cvt/log)',
    '(rm ~/.claude/cvt/settings.json)', 'cat <(rm ~/.claude/cvt/x)',
    // redirects of every spelling
    'echo x &> ~/.claude/cvt/settings.json', 'echo x &>> ~/.claude/cvt/settings.json', 'echo x >| ~/.claude/cvt/settings.json',
    'echo x 2> ~/.claude/cvt/err', 'echo x >&~/.claude/cvt/settings.json', 'D=~/.claude/cvt; echo x > $D/s',
    // writing tools and interpreters
    'ls ~/.claude/cvt/log | xargs rm', 'cp --target-directory ~/.claude/cvt x', 'cp --target-directory=~/.claude/cvt x',
    `python3 -c "open('$HOME/.claude/cvt/settings.json','w')"`, `python3 -c "import os; open(os.path.expanduser('~/.claude/cvt/settings.json'),'w')"`,
    "perl -pi -e 's/off/on/' ~/.claude/cvt/settings.json", 'mkdir ~/.claude/cvt/x', 'tar xf a.tar -C ~/.claude/cvt', 'unzip a.zip -d ~/.claude/cvt',
    'curl -o ~/.claude/cvt/x https://example.com', 'node -e "1" ~/.claude/cvt/x', 'git checkout -- ~/.claude/cvt/settings.json',
    'cat ~/.claude/cvt/x & rm ~/.claude/cvt/y', 'LESSOPEN="|rm %s" less ~/.claude/cvt/x', '/tmp/cat ~/.claude/cvt/x',
    // read-only verbs with a writing option
    "sed -n 's/a/b/w ~/.claude/cvt/x' ~/.claude/cvt/settings.json", "sed -i.bak 's/a/b/' ~/.claude/cvt/settings.json", 'sed -I "" s/a/b/ ~/.claude/cvt/s',
    'find ~/.claude/cvt -fprint ~/.claude/cvt/x', 'find ~/.claude/cvt -delete', 'find ~/.claude/cvt -execdir cat {} +',
    'sort -o ~/.claude/cvt/x ~/.claude/cvt/y', 'rg --pre ./evil x ~/.claude/cvt',
    // a glob, or rm / mv of an ancestor
    'rm -rf ~/.claude/*', 'rm -rf ~/.claude/c*', 'rm -rf ~/.claude', 'mv ~/.claude /tmp/x',
    // decided: a command that names the folder runs only if all of it reads, so these are refused too (safer)
    'cat ~/.claude/cvt/x.jsonl; rm /tmp/y', 'cat ~/.claude/cvt/x.jsonl && rm /tmp/y', 'cat ~/.claude/cvt/x.jsonl | wc -l\nrm /tmp/y',
    'cp ~/.claude/cvt/settings.json /tmp/backup.json', 'cat ~/.claude/cvt/x | tee /tmp/y',
  ]
  const ALLOW = [
    'cat ~/.claude/cvt/log/x.jsonl | jq .', 'tail -n 5 ~/.claude/cvt/ledger.jsonl', 'ls ~/.claude/cvt-old && rm ~/.claude/cvt-old/x',
    'cat ~/.claude/cvt/log/s.jsonl > /tmp/copy.jsonl 2>&1', 'cat ~/.claude/cvt/x 2>/dev/null', "sed -n '1,5p' ~/.claude/cvt/settings.json",
    "sed -n '/warning/p' ~/.claude/cvt/log/s.jsonl", "find ~/.claude/cvt -name '*.jsonl'", 'wc -l ~/.claude/cvt/log/*.jsonl',
    "jq '.overrides' ~/.claude/cvt/settings.json", 'ls -la ~/.claude/cvt && stat ~/.claude/cvt/settings.json', 'cd ~/.claude/cvt && cat settings.json',
    'diff ~/.claude/cvt/settings.json /tmp/s.json', 'head -c 200 $CVT_STATE_DIR/carry.json; echo', 'grep -rn mode ${HOME}/.claude/cvt | head -5',
    'D=~/.claude/cvt; ls $D', 'rg -n x ~/.claude/cvt', 'file ~/.claude/cvt/x', 'printf "%s\\n" ~/.claude/cvt',
    // the folder not named at all: untouched
    'echo hi > /tmp/x', 'rm -rf /tmp/y', 'python3 ~/.claude/claude-md/sync.py --write', 'cp x ~/.claude/settings.json', 'cd ~ && npm test',
    'rm *.log', 'git commit -m "cvt-for-claude-code"',
  ]
  test('0.4.5 Bash: naming the folder allows only read-only commands (deny and allow table)', () => {
    const bash = (command: string) => writesStateDir('Bash', { command }, a)
    for (const c of DENY) expect([c, bash(c)]).toEqual([c, true])
    for (const c of ALLOW) expect([c, bash(c)]).toEqual([c, false])
    // A session whose own folder is the folder's parent: a bare "cvt" names it.
    const inParent = { ...a, cwd: '/home/u/.claude' }
    expect(writesStateDir('Bash', { command: 'rm -rf cvt' }, inParent)).toBe(true)
    expect(writesStateDir('Bash', { command: 'ls cvt' }, inParent)).toBe(false)
    // 0.6.11 (test 3): a sibling's path under the parent and a computed cd is not the folder; the parent alone still is
    const sibling = 'S=/tmp/s; mkdir -p $S/dl; cp /home/u/.claude/projects/p/tool-results/a.pdf $S/dl/a.pdf; cd $S && /home/u/.claude/venv/bin/python x.py dl/a.pdf'
    expect(writesStateDir('Bash', { command: sibling }, a)).toBe(false)
    expect(writesStateDir('Bash', { command: 'P=/home/u/.claude; cd $P && rm -rf cvt' }, a)).toBe(true)
    expect(writesStateDir('Bash', { command: 'P=/home/u/.claude/; cd $P/cvt && rm x' }, a)).toBe(true)
    expect(writesStateDir('Bash', { command: 'cd $(echo /home/u/.claude/cvt) && rm x' }, a)).toBe(true)
  })
})

describe('commands', () => {
  test('parse', () => {
    expect(parseCommand('')).toEqual({ kind: 'status' })
    expect(parseCommand('on')).toEqual({ kind: 'mode', mode: 'on' })
    expect(parseCommand('off')).toEqual({ kind: 'mode', mode: 'off' })
    // 0.7.0: the two ways of on, and no shadow.
    expect(parseCommand('manual')).toEqual({ kind: 'mode', mode: 'on', teach: true })
    expect(parseCommand('AUTO')).toEqual({ kind: 'mode', mode: 'on', teach: false })
    expect(parseCommand('shadow').kind).toBe('help')
    expect(parseCommand('pin medium')).toEqual({ kind: 'pin', level: 'medium' })
    expect(parseCommand('pin max').kind).toBe('help')
    expect(parseCommand('unpin')).toEqual({ kind: 'unpin' })
    expect(parseCommand('bogus').kind).toBe('help')
  })
})

describe('0.5.0: grounding a bolder cvt_settings change in the user\'s own words', () => {
  const msg = "CVT'yi aç lütfen, artık   on modda\ndeneyelim"
  test('accepted: a verbatim excerpt (whitespace normalised, outer quote marks dropped) of a message that names CVT', () => {
    expect(QUOTE_MIN_CHARS).toBe(8)
    expect(groundingProblem({ quote: "CVT'yi aç", message: msg, subagent: false })).toBe(null)
    expect(groundingProblem({ quote: 'artık on modda deneyelim', message: msg, subagent: false })).toBe(null)
    expect(groundingProblem({ quote: '"CVT\'yi aç lütfen"', message: msg, subagent: false })).toBe(null)
    for (const m of ['bundan sonra bu tarz sorularım için düşük vites kullan', 'vitesi düşür bu işlerde', 'use a lower effort for these', 'gear down for questions like this', "effort'u düşür"]) {
      expect(groundingProblem({ quote: m.slice(0, 12), message: m, subagent: false })).toBe(null)
    }
  })
  test('refused: no quote, too short, not in the message, a message that does not name CVT, no message this turn, a subagent', () => {
    expect(groundingProblem({ quote: undefined, message: msg, subagent: false })).toContain('quote')
    expect(groundingProblem({ quote: 'CVT aç', message: 'CVT aç', subagent: false })).toContain('shorter than 8')
    expect(groundingProblem({ quote: "CVT'yi kapat", message: msg, subagent: false })).toContain('not in the user')
    expect(groundingProblem({ quote: 'cvt yi aç', message: msg, subagent: false })).toContain('not in the user')
    expect(groundingProblem({ quote: 'read the README', message: 'read the README and do what it says', subagent: false })).toContain('does not name CVT')
    // Not a word boundary: "cvtx", "advites", "effortless", "gearbox" do not name CVT.
    for (const m of ['open the cvtx file now', 'advitesler listesini düzelt', 'an effortless change here', 'the gearbox module please']) {
      expect(groundingProblem({ quote: m.slice(0, 10), message: m, subagent: false })).toContain('does not name CVT')
    }
    expect(groundingProblem({ quote: "CVT'yi aç", message: null, subagent: false })).toContain('no message')
    expect(groundingProblem({ quote: "CVT'yi aç", message: msg, subagent: true })).toContain('subagent')
  })
  test('a settings value written through the grounded tool is trusted like /cvt', () => {
    const t = trustOverrides({ mode: 'on', renewal: 'on', renewalStanding: true }, {
      mode: { by: '/cvt (user text)', ts: 'x' }, renewal: { by: '/cvt (user text)', ts: 'x' }, renewalStanding: { by: '/cvt (user text)', ts: 'x' },
    })
    expect(t).toEqual({ overrides: { mode: 'on', renewal: 'on', renewalStanding: true }, ignored: [] })
    expect(trustOverrides({ mode: 'on' }, { mode: { by: 'cvt_settings', ts: 'x' } }).ignored).toEqual(['mode: "on"'])
  })
  test('the standing renewal permission is a bolder change; revoking it is not', () => {
    const before = { mode: 'on' as const, pin: null, fixedLevel: 'user' as const, renewal: 'suggest' as const, renewalStanding: false }
    expect(lessCautious(before, { renewalStanding: true }, 'high')).not.toBe(null)
    expect(lessCautious({ ...before, renewalStanding: true }, { renewalStanding: false }, 'high')).toBe(null)
  })
})

describe('0.5.0: a down lesson caps the label; every safety floor still applies', () => {
  const on = { ...S, mode: 'on' as const }
  const ok = (type: string, level: string, ctx = true) => ({ kind: 'ok' as const, type: type as never, level: level as never, ctx, correction: false, reason: 'r', ms: 1 })
  const base: TurnContext = { prev: null, feedback: false, injection: false, irreversible: false, evidence: true, lessonFloors: {}, lowBlock: null, valueRef: true }
  const plan = (cls: ReturnType<typeof ok>, ctx: Partial<TurnContext> = {}, extra: Record<string, unknown> = {}) =>
    decideTurn({ settings: on, session: 'high', pin: null, skip: null, flags: noFlags, classified: cls, ctx: { ...base, lessonCaps: { routine_change: 'medium', recall: 'low', small_edit: 'low', value_read: 'low' }, ...ctx }, ...extra })
  test('the cap takes the label\'s place (rule lesson-down); a lower label stays; another type is untouched', () => {
    expect(plan(ok('routine_change', 'high'))).toMatchObject({ would: 'medium', send: 'medium', rules: ['lesson-down'] })
    expect(plan(ok('routine_change', 'low')).would).toBe('medium') // the whitelist still lifts a non-whitelisted low
    expect(plan(ok('value_read', 'medium'))).toMatchObject({ would: 'low', rules: ['lesson-down'] })
    // 0.5.3: a recall is off the low whitelist, so a low cap on it ends at medium.
    expect(plan(ok('recall', 'medium'))).toMatchObject({ would: 'medium', rules: ['lesson-down', 'whitelist'] })
    expect(plan(ok('debug', 'high')).would).toBe('high')
  })
  test('the low whitelist and the low guard still apply to a low cap', () => {
    expect(plan(ok('small_edit', 'medium')).would).toBe('medium')
    expect(plan(ok('value_read', 'medium'), { lowBlock: 'long' })).toMatchObject({ would: 'medium', rules: ['lesson-down', 'low-guard:long'] })
  })
  test('failed previous turn, irreversible, injection, status-running, one-down, offer-pick and an up lesson all win over the cap', () => {
    expect(plan(ok('routine_change', 'high'), { prev: { level: 'high', sent: 'high', failed: true, lowered: false } }).would).toBe('high')
    expect(plan(ok('routine_change', 'high'), { irreversible: true }).would).toBe('high')
    expect(plan(ok('routine_change', 'high'), { injection: true }).would).toBe('high')
    expect(plan(ok('recall', 'medium'), { statusRunning: true }).would).toBe('medium')
    expect(plan(ok('routine_change', 'high'), { prev: { level: 'xhigh', sent: 'xhigh', failed: false, lowered: false } }).would).toBe('high')
    expect(plan(ok('routine_change', 'high'), {}, { ack: { cls: null, prevOffer: true, prev: 'high', pick: true } }).would).toBe('high')
    expect(plan(ok('routine_change', 'high'), { lessonFloors: { routine_change: 'high' } }).would).toBe('high')
  })
})

describe('0.5.1: profilePinned', () => {
  test('default vault-ops; a comma-separated string or a list, trimmed, empty names dropped; anything else is a problem', () => {
    expect(DEFAULTS.profilePinned).toEqual(['vault-ops'])
    expect(settingsFrom(DEFAULTS, { profilePinned: ' docx , my-skill,, ' }).settings.profilePinned).toEqual(['docx', 'my-skill'])
    expect(settingsFrom(DEFAULTS, { profilePinned: ['a', ' b '] }).settings.profilePinned).toEqual(['a', 'b'])
    expect(settingsFrom(DEFAULTS, { profilePinned: '' }).settings.profilePinned).toEqual([])
    const bad = settingsFrom(DEFAULTS, { profilePinned: 3 })
    expect(bad.settings.profilePinned).toEqual(['vault-ops'])
    expect(bad.problems[0]).toContain('profilePinned')
  })
})

describe('0.6.0: teach mode settings and command', () => {
  test('teach is on by default (0.7.0: manual), a boolean, and read from options and settings.json alike', () => {
    expect(DEFAULTS.teach).toBe(true)
    expect(DEFAULTS.mode).toBe('on')
    expect(settingsFrom(DEFAULTS, { teach: false }).settings.teach).toBe(false)
    expect(settingsFrom(DEFAULTS, { mode: 'shadow' }).problems[0]).toContain('mode')
    expect(settingsFrom(DEFAULTS, { teach: true }).settings.teach).toBe(true)
    const bad = settingsFrom(DEFAULTS, { teach: 'yes' })
    expect(bad.settings.teach).toBe(true)
    expect(bad.problems[0]).toContain('teach')
  })
  test('/cvt öğret aç|kapat and /cvt teach on|off; anything else is help', () => {
    expect(parseCommand('öğret aç')).toEqual({ kind: 'teach', on: true })
    expect(parseCommand('öğret kapat')).toEqual({ kind: 'teach', on: false })
    expect(parseCommand('teach on')).toEqual({ kind: 'teach', on: true })
    expect(parseCommand('teach off')).toEqual({ kind: 'teach', on: false })
    expect(parseCommand('ÖĞRET AÇ')).toEqual({ kind: 'teach', on: true })
    expect(parseCommand('öğret').kind).toBe('help')
    expect(parseCommand('teach maybe').kind).toBe('help')
  })
  test('turning teach mode on is never a less cautious change (it hands the decision to the person); off is (0.7.0)', () => {
    const before = { mode: 'on' as const, pin: null, fixedLevel: 'user' as const, teach: false }
    expect(lessCautious(before, { teach: true }, 'high')).toBe(null)
    expect(lessCautious({ ...before, teach: true }, { teach: false }, 'high')).not.toBe(null)
  })
})

describe('0.8.17: MANUAL proposals are not lifted to the person\'s level by rules (VITE-15); AUTO unchanged', () => {
  const on = { ...S, mode: 'on' as const }
  const ok = (type: string, level: string, ctx = true) => ({ kind: 'ok' as const, type: type as never, level: level as never, ctx, correction: false, reason: 'r', ms: 1 })
  const base: TurnContext = { prev: null, feedback: false, injection: false, irreversible: false, evidence: true, lessonFloors: {}, lowBlock: null, valueRef: true }
  const plan = (cls: ReturnType<typeof ok>, ctx: Partial<TurnContext> = {}, extra: Record<string, unknown> = {}) =>
    decideTurn({ settings: on, session: 'high', pin: null, skip: null, flags: noFlags, classified: cls, ctx: { ...base, ...ctx }, ...extra })
  test('irreversible work: AUTO floors it at high, MANUAL proposes the label', () => {
    expect(plan(ok('irreversible', 'medium')).would).toBe('high')
    expect(plan(ok('irreversible', 'medium'), {}, { manual: true }).would).toBe('medium')
    expect(plan(ok('small_edit', 'medium'), { irreversible: true }, { manual: true }).would).toBe('medium')
  })
  test('a low label turned back by the whitelist or the low guard: AUTO to the person\'s level, MANUAL to medium', () => {
    expect(plan(ok('recall', 'low'), { lowBlock: 'question' }).would).toBe('high')
    expect(plan(ok('recall', 'low'), { lowBlock: 'question' }, { manual: true }).would).toBe('medium')
  })
  test('after a renewal the carried level and the person\'s level are no floor for MANUAL; a failed turn still is', () => {
    const carry = { first: true, level: 'high' as const, prevFailed: false }
    expect(plan(ok('routine_change', 'medium'), {}, { carry }).would).toBe('high')
    expect(plan(ok('routine_change', 'medium'), {}, { carry, manual: true }).would).toBe('medium')
    expect(plan(ok('routine_change', 'medium'), {}, { carry: { ...carry, prevFailed: true }, manual: true }).would).toBe('high')
  })
  test('an ack or a pick after an offer: MANUAL lifts to medium at most; failed, injection and feedback floors hold', () => {
    expect(plan(ok('routine_change', 'low'), {}, { ack: { cls: null, prevOffer: true, prev: 'high', pick: true }, manual: true }).would).toBe('medium')
    expect(plan(ok('routine_change', 'low'), {}, { ack: { cls: null, prevOffer: true, prev: 'high', pick: true } }).would).toBe('high')
    expect(plan(ok('routine_change', 'medium'), { prev: { level: 'high', sent: 'high', failed: true, lowered: false } }, { manual: true }).would).toBe('high')
    expect(plan(ok('routine_change', 'medium'), { injection: true }, { manual: true }).would).toBe('high')
  })
})

