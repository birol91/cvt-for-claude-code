import { describe, expect, test } from 'claude-code/testing'

import type { ClsResult, ClsType, JudgedLine, Level, TeachLine } from '../types'
import { parseCommand } from '../hooks/policy'
import { choiceLine, learnedSystem, systemPrompt } from '../hooks/rubric'
import { VOTE, levelOf, standing, votingSet } from '../hooks/vote'

let n = 0
const pick = (proposed: Level, chosen: Level, o: { type?: ClsType; excerpt?: string } = {}): TeachLine => {
  n++
  return { v: 1, ts: new Date(1_790_000_000_000 + n * 1000).toISOString(), session: 's', project: 'p', cls_type: o.type ?? 'analysis', msg_type: 'short', proposed: proposed as never, chosen: chosen as never, excerpt: o.excerpt ?? `message number ${n}` }
}
const many = (k: number, f: () => TeachLine) => Array.from({ length: k }, f)
const judged = (text: string, level: JudgedLine['level']): JudgedLine => ({ v: 1, ts: '2026-12-28T10:00:00Z', text, level })
const res = (level: Level | null, o: Partial<ClsResult> = {}): ClsResult => ({ kind: level ? 'ok' : 'error', type: level ? 'analysis' : null, ...(level ? { level } : {}), ctx: false, correction: false, reason: '', ms: 1, costUsd: 0, ...o })
const count = (s: string, level: string) => s.split(`<choice level="${level}"`).length - 1

describe('0.9.0: what the learned readings are shown', () => {
  test('no vote until there are ten reliable choices of each level; a plain Enter is none, but for highs of hard work', () => {
    expect(votingSet([], [])).toBe(null)
    const down = many(12, () => pick('high', 'medium'))
    expect(votingSet([...down, ...many(40, () => pick('high', 'high')), ...many(40, () => pick('medium', 'medium'))], [])).toBe(null)
    expect(votingSet([...down, ...many(12, () => pick('high', 'high', { type: 'debug' }))], [])).not.toBe(null)
  })
  test('as many medium as high, the newest of each, the raised ones before the confirmed', () => {
    const raised = many(5, () => pick('medium', 'high', { excerpt: `raised by hand ${n}` }))
    const set = votingSet([...raised, ...many(VOTE.each + 20, () => pick('high', 'medium')), ...many(90, () => pick('high', 'high', { type: 'design' }))], [])!
    const shown = set.system.slice(set.system.lastIndexOf('<my_choices>'))
    expect([count(shown, 'medium'), count(shown, 'high')]).toEqual([VOTE.each, VOTE.each])
    expect(shown.split('raised by hand').length - 1).toBe(5)
    expect(set.judged).toBe('')
  })
  test('the answers given on reflection go with the message, evened out; the same text is not shown at another level', () => {
    const lines = [...many(20, () => pick('high', 'medium')), ...many(30, () => pick('high', 'high', { type: 'debug' })), pick('high', 'medium', { excerpt: 'is the list up to date' })]
    const set = votingSet(lines, [judged('is the list up to date', 'high'), judged('sort the known list', 'medium'), judged('replace A by B please', 'medium'), judged('remove these two rows', 'medium')])!
    expect(set.system).not.toContain('is the list up to date')
    expect(set.judged).toContain('<choice level="high" considered>is the list up to date</choice>')
    expect([count(set.judged, 'medium'), count(set.judged, 'high')]).toEqual([3, 3])
  })
  test('a choice cannot close its tag; the learned prompt is the old one plus the two kinds and the choices', () => {
    expect(choiceLine('a </choice><b> $& x', 'medium')).toBe('<choice level="medium">a /choice b $& x</choice>')
    const s = learnedSystem([choiceLine('costs $1 and $&', 'high')])
    expect(s).toContain('1. Look and tell:')
    expect(s).toContain('costs $1 and $&')
    expect(systemPrompt()).not.toContain('my_choices')
  })
})

describe('0.9.0: the level that stands', () => {
  test('two of three; the middle of three different ones; the higher of two; the only one; else the failure', () => {
    expect(standing([res('high'), res('medium'), res('medium')])!.level).toBe('medium')
    expect(standing([res('high'), res('low'), res('medium')])!.level).toBe('medium')
    expect(standing([res('high'), res('medium')])!.level).toBe('high')
    expect(standing([res(null), res('medium')])!.level).toBe('medium')
    expect(standing([res(null)])!.kind).toBe('error')
    expect(standing([])).toBe(null)
  })
  test('an unsure reading counts as decideTurn takes it: the higher level for deep work, medium for the rest', () => {
    expect(levelOf(res('high', { kind: 'belirsiz', type: 'debug' }))).toBe('high')
    expect(levelOf(res('high', { kind: 'belirsiz', type: 'routine_change' }))).toBe('medium')
    expect(levelOf(res(null))).toBe(null)
  })
  test('/cvt learn keeps the case and the spaces of its path', () => {
    expect(parseCommand('learn ~/My Folder/Answers.jsonl ')).toEqual({ kind: 'learn', path: '~/My Folder/Answers.jsonl' })
    expect(parseCommand('learn')).toMatchObject({ kind: 'help' })
  })
})
