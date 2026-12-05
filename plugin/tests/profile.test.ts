// Phase 7 project profile (logged only): pure rules of hooks/profile.ts.
import { describe, expect, test } from 'claude-code/testing'

import {
  DEFER_CANDIDATES, decideProfile, missLine, missOf, parseProfile, sessionLine, useLine, wouldLine,
} from '../hooks/profile'
import type { ProfileEntry, ProfileInput } from '../hooks/profile'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const P = 'Flanders_Karkas#1a2b3c4d'
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString()
const use = (kind: 'skill' | 'tool', name: string, daysAgo: number, project = P): ProfileEntry => ({ v: 1, ts: at(daysAgo), project, kind, name })
const sessions = (n: number, project = P): ProfileEntry[] =>
  Array.from({ length: n }, (_, i) => ({ v: 1 as const, ts: at(40 - i), project, kind: 'session' as const, name: `s${i}` }))

const SKILLS = [
  { name: 'vault-ops', tokens: 60 },
  { name: 'dataviz', tokens: 120 },
  { name: 'anthropic-skills:docx', tokens: 90 },
  { name: 'fea-kurallari', tokens: 80 },
]
const FRONT = [
  { name: 'Bash', description: 'x'.repeat(5000) },
  { name: 'Read', description: 'x'.repeat(3000) },
  { name: 'Workflow', description: 'x'.repeat(2690) },
  { name: 'ListAgents', description: 'x'.repeat(269) },
  { name: 'AskUserQuestion', description: 'x'.repeat(538) },
]
const input = (history: ProfileEntry[], over: Partial<ProfileInput> = {}): ProfileInput =>
  ({ history, nowMs: NOW, project: P, session: 'current', skills: SKILLS, front: FRONT, pinned: ['vault-ops'], ...over })

describe('profile.jsonl', () => {
  test('parses valid lines and skips bad ones', () => {
    const text = [
      JSON.stringify(use('skill', 'dataviz', 1)),
      'not json',
      JSON.stringify({ v: 2, ts: at(1), project: P, kind: 'skill', name: 'x' }),
      JSON.stringify({ v: 1, ts: 'never', project: P, kind: 'skill', name: 'x' }),
      JSON.stringify({ v: 1, ts: at(1), project: P, kind: 'mcp', name: 'x' }),
      JSON.stringify({ v: 1, ts: at(1), project: '', kind: 'tool', name: 'x' }),
      JSON.stringify(sessionLine(P, 's1', NOW)),
      '',
    ].join('\n')
    expect(parseProfile(text)).toEqual([use('skill', 'dataviz', 1), sessionLine(P, 's1', NOW)])
  })
  test('one use line per project, kind and name per UTC day', () => {
    const line = useLine([], P, 'tool', 'Workflow', NOW)
    expect(line).toEqual({ v: 1, ts: new Date(NOW).toISOString(), project: P, kind: 'tool', name: 'Workflow' })
    expect(useLine([line!], P, 'tool', 'Workflow', NOW + 3_600_000)).toBe(null)
    expect(useLine([line!], P, 'tool', 'Workflow', NOW + DAY)).not.toBe(null)
    expect(useLine([line!], 'Other#00000000', 'tool', 'Workflow', NOW)).not.toBe(null)
    expect(useLine([line!], P, 'skill', 'Workflow', NOW)).not.toBe(null)
  })
  test('a plugin-qualified skill and its bare name are one skill for the day', () => {
    const line = useLine([], P, 'skill', 'anthropic-skills:docx', NOW)!
    expect(useLine([line], P, 'skill', 'docx', NOW)).toBe(null)
  })
})

describe('decideProfile', () => {
  test('fewer than 5 earlier sessions: nothing is touched', () => {
    const d = decideProfile(input(sessions(4)))
    expect(d.reason).toBe('unknown-project')
    expect(d.sessions_seen).toBe(4)
    expect(d.would_shorten).toEqual([])
    expect(d.would_defer).toEqual([])
    expect(d.est_tokens).toBe(null)
  })
  test('the current session and other projects do not count toward the 5', () => {
    const h = [...sessions(4), { ...sessionLine(P, 'current', NOW) }, ...sessions(10, 'Other#00000000')]
    expect(decideProfile(input(h)).reason).toBe('unknown-project')
    expect(decideProfile(input([...sessions(5)])).reason).toBe('profile')
  })
  test('no project identity: nothing is touched', () => {
    const d = decideProfile(input(sessions(9), { project: null }))
    expect(d.reason).toBe('no-project')
    expect(d.would_shorten).toEqual([])
  })
  test('unused skills and candidate tools would be cut; sizes estimated', () => {
    const d = decideProfile(input(sessions(6)))
    expect(d.reason).toBe('profile')
    expect(d.would_shorten).toEqual(['dataviz', 'anthropic-skills:docx', 'fea-kurallari'])
    expect(d.would_defer).toEqual(['Workflow', 'ListAgents', 'AskUserQuestion'])
    // skills: tokens − ceil((name + 3) / 2.66); tools: description / 2.69
    const skills = (120 - Math.ceil(10 / 2.66)) + (90 - Math.ceil(24 / 2.66)) + (80 - Math.ceil(16 / 2.66))
    expect(d.est_tokens).toBe(skills + 1000 + 100 + 200)
  })
  test('core tools are never deferred, used or not', () => {
    const d = decideProfile(input(sessions(6), { front: [...FRONT, { name: 'Edit' }, { name: 'ToolSearch' }, { name: 'mcp__x__y' }] }))
    for (const core of ['Bash', 'Read', 'Edit', 'ToolSearch', 'mcp__x__y']) expect(d.would_defer.includes(core)).toBe(false)
    expect(d.would_defer.every(t => DEFER_CANDIDATES.includes(t))).toBe(true)
  })
  test('a candidate that is not in front is not deferred again', () => {
    const d = decideProfile(input(sessions(6), { front: [{ name: 'Bash' }] }))
    expect(d.would_defer).toEqual([])
  })
  test('30-day window: used 29 days ago stays full, 31 days ago is cut', () => {
    const d = decideProfile(input([...sessions(6), use('skill', 'dataviz', 29), use('skill', 'fea-kurallari', 31), use('tool', 'Workflow', 29), use('tool', 'ListAgents', 31)]))
    expect(d.kept.skills).toEqual(['dataviz'])
    expect(d.would_shorten.includes('fea-kurallari')).toBe(true)
    expect(d.kept.tools).toEqual(['Workflow'])
    expect(d.would_defer.includes('ListAgents')).toBe(true)
  })
  test('exactly 30 days ago still counts as used', () => {
    expect(decideProfile(input([...sessions(6), use('skill', 'dataviz', 30)])).kept.skills).toEqual(['dataviz'])
  })
  test('a use in another project does not count here', () => {
    const d = decideProfile(input([...sessions(6), use('skill', 'dataviz', 1, 'Other#00000000')]))
    expect(d.would_shorten.includes('dataviz')).toBe(true)
  })
  test('vault-ops is never shortened, even with an empty pinned list', () => {
    const d = decideProfile(input(sessions(6), { pinned: [] }))
    expect(d.pinned).toEqual(['vault-ops'])
    expect(d.would_shorten.includes('vault-ops')).toBe(false)
  })
  test('profilePinned skills are never shortened (bare or qualified name)', () => {
    const d = decideProfile(input(sessions(6), { pinned: ['vault-ops', 'fea-kurallari', 'docx'] }))
    expect(d.pinned).toEqual(['vault-ops', 'anthropic-skills:docx', 'fea-kurallari'])
    expect(d.would_shorten).toEqual(['dataviz'])
  })
  test('a skill used by its bare name keeps the qualified listing full', () => {
    const d = decideProfile(input([...sessions(6), use('skill', 'docx', 2)]))
    expect(d.kept.skills).toEqual(['anthropic-skills:docx'])
  })
  test('used this session: cut this session (fixed), full from the next one', () => {
    const before = [...sessions(6)]
    const d1 = decideProfile(input(before))
    expect(d1.would_shorten.includes('dataviz')).toBe(true)
    // the use is recorded during the session; the next session start reads it
    const rec = useLine(before, P, 'skill', 'dataviz', NOW + 60_000)!
    const next = [...before, sessionLine(P, 'current', NOW), rec]
    const d2 = decideProfile(input(next, { nowMs: NOW + DAY, session: 'next' }))
    expect(d2.would_shorten.includes('dataviz')).toBe(false)
    expect(d2.kept.skills).toEqual(['dataviz'])
    expect(d2.sessions_seen).toBe(7)
  })
  test('a use stamped after now (clock skew) is ignored', () => {
    const d = decideProfile(input([...sessions(6), { ...use('skill', 'dataviz', 0), ts: new Date(NOW + DAY).toISOString() }]))
    expect(d.would_shorten.includes('dataviz')).toBe(true)
  })
  test('no sizes known: est_tokens is null', () => {
    const d = decideProfile(input(sessions(6), { skills: [{ name: 'dataviz' }], front: [{ name: 'Workflow' }] }))
    expect(d.would_shorten).toEqual(['dataviz'])
    expect(d.would_defer).toEqual(['Workflow'])
    expect(d.est_tokens).toBe(null)
  })
})

describe('would_miss', () => {
  const d = decideProfile(input(sessions(6)))
  test('a use of a would-cut skill or would-deferred tool is a miss', () => {
    expect(missOf(d, 'skill', 'dataviz')).toBe('dataviz')
    expect(missOf(d, 'skill', 'docx')).toBe('anthropic-skills:docx')
    expect(missOf(d, 'tool', 'Workflow')).toBe('Workflow')
  })
  test('pinned, kept, core and unknown names are not', () => {
    expect(missOf(d, 'skill', 'vault-ops')).toBe(null)
    expect(missOf(d, 'tool', 'Bash')).toBe(null)
    expect(missOf(d, 'skill', 'never-listed')).toBe(null)
    expect(missOf(decideProfile(input(sessions(2))), 'tool', 'Workflow')).toBe(null)
  })
})

describe('log lines', () => {
  test('would: counts and names only', () => {
    const d = decideProfile(input([...sessions(6), use('tool', 'ListAgents', 3)]))
    const line = wouldLine({ ts: at(0), session: 'current', repo: P, mode: 'on', d, skills: SKILLS.length, front: FRONT.length })
    expect(line.kind).toBe('profile')
    expect(line.event).toBe('would')
    expect(line.why).toBe('profile')
    expect(line.profile).toEqual({
      sessions_seen: 6,
      would_shorten: { count: 3, names: ['dataviz', 'anthropic-skills:docx', 'fea-kurallari'] },
      would_defer: { count: 2, names: ['Workflow', 'AskUserQuestion'] },
      kept: { skills: [], tools: ['ListAgents'] },
      pinned: ['vault-ops'],
      est_tokens: d.est_tokens,
      listed: { skills: 4, front_tools: 5 },
    })
    expect(JSON.stringify(line).includes('/')).toBe(false)
  })
  test('would_miss: category and name, the turn when known', () => {
    expect(missLine({ ts: at(0), session: 'current', repo: P, mode: 'on', turnId: 't1', category: 'skill', name: 'dataviz' })).toEqual({
      v: 1, ts: at(0), kind: 'profile', event: 'would_miss', session: 'current', repo: P, mode: 'on', why: null, turnId: 't1',
      profile: { category: 'skill', name: 'dataviz' },
    })
    expect('turnId' in missLine({ ts: at(0), session: 'c', repo: null, mode: 'on', category: 'tool', name: 'Workflow' })).toBe(false)
  })
})
