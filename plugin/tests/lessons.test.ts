// Pure tests of the down lessons (0.5.0): explicit ones from the user's words, automatic ones from clean turns.
import { describe, expect, test } from 'claude-code/testing'

import {
  AUTO_DOWN, TEACH_RULE, activeDownLessons, activeLessons, autoDownDue, autoDownLevel, lessonCaps, lessonsText, memoryText, mergeTeach, newDownLesson, newLesson, teachRules,
  validAutoLine, validLessonLine, validTeachLine, GLOBAL_RULE, globalRules, mergeGlobal,
} from '../hooks/lessons'
import type { AutoDownLine, Level, LessonLine, TeachLine } from '../types'

const P = 'my-repo#abc'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const DAY = 86_400_000
const at = (ms: number) => new Date(ms).toISOString()

describe('down lessons', () => {
  test('constants in one place: 20 clean turns, 30-day life, 30-day block', () => {
    expect(AUTO_DOWN).toMatchObject({ turns: 20, ttlDays: 30, blockDays: 30 })
  })
  test('a user\'s down lesson has no end until forgotten; an automatic one lives 30 days; any valid forget removes a down lesson', () => {
    const user = newDownLesson({ project: P, clsType: 'routine_change', level: 'medium', by: 'user', ts: at(T0) })
    const auto = newDownLesson({ project: P, clsType: 'recall', level: 'low', by: 'auto', ts: at(T0), n: 20 })
    expect(user).toMatchObject({ v: 1, kind: 'down', project: P, cls_type: 'routine_change', level: 'medium', by: '/cvt (user text)' })
    expect(user.ttl_days).toBe(undefined)
    expect(auto).toMatchObject({ kind: 'down', by: 'cvt (auto)', ttl_days: 30, n: 20 })
    const lines: LessonLine[] = [user, auto]
    expect(activeDownLessons(lines, P, T0 + 400 * DAY).map(l => l.id)).toEqual([user.id])
    expect(activeDownLessons(lines, P, T0 + 29 * DAY).map(l => l.id)).toEqual([user.id, auto.id])
    expect(activeDownLessons(lines, 'other', T0)).toEqual([])
    // CVT's own removal (upward feedback) and the tool's forget count for a down lesson, not for an up lesson.
    const up = newLesson({ project: P, clsType: 'debug', from: 'medium', text: 'neden yavaş?', ts: at(T0) })!
    const forgets: LessonLine[] = [
      { v: 1, kind: 'forget', id: user.id, ts: at(T0 + 1), by: 'cvt' },
      { v: 1, kind: 'forget', id: up.id, ts: at(T0 + 1), by: 'cvt_settings' },
    ]
    const all = [...lines, up, ...forgets].map(validLessonLine).filter((l): l is LessonLine => l !== null)
    expect(all.length).toBe(5)
    expect(activeDownLessons(all, P, T0 + DAY).map(l => l.id)).toEqual([auto.id])
    expect(activeLessons(all, P, T0 + DAY).map(l => l.id)).toEqual([up.id])
  })
  test('the schema: a down line needs a usable type (not other or belirsiz), a level up to high and its writer', () => {
    const good = newDownLesson({ project: P, clsType: 'routine_change', level: 'low', by: 'user', ts: at(T0) })
    expect(validLessonLine(good)).not.toBe(null)
    for (const bad of [
      { ...good, cls_type: 'other' }, { ...good, cls_type: 'belirsiz' }, { ...good, level: 'xhigh' }, { ...good, by: 'cvt_settings' },
      { ...good, by: 'cvt (auto)', ttl_days: 400 }, { ...good, id: 'nope' }, { v: 1, kind: 'forget', id: good.id, ts: good.ts, by: 'someone' },
    ]) expect(validLessonLine(bad)).toBe(null)
  })
  test('caps: the highest level of the down lessons in force for a type', () => {
    const a = newDownLesson({ project: P, clsType: 'recall', level: 'low', by: 'auto', ts: at(T0) })
    const b = newDownLesson({ project: P, clsType: 'recall', level: 'medium', by: 'user', ts: at(T0 + 1000) })
    expect(lessonCaps([a, b])).toEqual({ recall: 'medium' })
  })
  test('/cvt dersler lists the down lessons with who set them', () => {
    const d = newDownLesson({ project: P, clsType: 'routine_change', level: 'medium', by: 'user', ts: at(T0) })
    const t = lessonsText([d], P, T0, true)
    expect(t).toContain('Down lessons')
    expect(t).toContain(`${d.id}`)
    expect(t).toContain('routine_change ≤ medium')
    expect(t).toContain('your words')
    expect(t).toContain('until forgotten')
  })
})

describe('automatic down learning', () => {
  const clean = (i: number, sent = 'medium', type = 'recall'): AutoDownLine => ({ v: 1, kind: 'clean', ts: at(T0 + i * 1000), project: P, cls_type: type as never, sent: sent as never })
  test('one level below the median sent level (the higher middle for an even count), never below low', () => {
    expect(autoDownLevel(['medium', 'medium', 'high'])).toBe('low')
    expect(autoDownLevel(['high', 'high', 'medium', 'medium'])).toBe('medium')
    expect(autoDownLevel(['low', 'low'])).toBe('low')
  })
  test('due after 20 clean turns of the type since the last lesson or block; not for a judgment, other or belirsiz type', () => {
    const lines = Array.from({ length: 19 }, (_, i) => clean(i))
    expect(autoDownDue(lines, [], P, 'recall', T0 + DAY)).toBe(null)
    const twenty = [...lines, clean(19)]
    expect(autoDownDue(twenty, [], P, 'recall', T0 + DAY)).toEqual({ n: 20, level: 'low' })
    expect(autoDownDue(twenty.map(l => ({ ...l, cls_type: 'debug' as never })), [], P, 'debug', T0 + DAY)).toBe(null)
    expect(autoDownDue(twenty.map(l => ({ ...l, cls_type: 'other' as never })), [], P, 'other', T0 + DAY)).toBe(null)
    expect(autoDownDue(twenty, [], 'another-project', 'recall', T0 + DAY)).toBe(null)
  })
  test('a block holds 30 days and the count restarts after it; a down or up lesson on the type stops it and restarts the count', () => {
    const twenty = Array.from({ length: 20 }, (_, i) => clean(i + 10))
    const block: AutoDownLine = { v: 1, kind: 'block', ts: at(T0 + 5_000), project: P, cls_type: 'recall', why: 'failed' }
    expect(autoDownDue([block, ...twenty], [], P, 'recall', T0 + DAY)).toBe(null)
    expect(autoDownDue([block, ...twenty], [], P, 'recall', T0 + 31 * DAY)).toEqual({ n: 20, level: 'low' })
    const late: AutoDownLine = { ...block, ts: at(T0 + 15_000) }
    expect(autoDownDue([...twenty, late], [], P, 'recall', T0 + 31 * DAY)).toBe(null)
    const up = newLesson({ project: P, clsType: 'recall', from: 'medium', text: 'şunu hatırla', ts: at(T0) })!
    expect(autoDownDue(twenty, [up], P, 'recall', T0 + DAY)).toBe(null)
    const down = newDownLesson({ project: P, clsType: 'recall', level: 'medium', by: 'user', ts: at(T0 + 15_000) })
    expect(autoDownDue(twenty, [down], P, 'recall', T0 + DAY)).toBe(null)
  })
  test('the autodown file is read against its schema', () => {
    expect(validAutoLine(clean(1))).not.toBe(null)
    expect(validAutoLine({ ...clean(1), sent: 'max' })).toBe(null)
    expect(validAutoLine({ ...clean(1), cls_type: 'nonsense' })).toBe(null)
    expect(validAutoLine({ v: 1, kind: 'block', ts: at(T0), project: P, cls_type: 'recall', why: 'whatever' })).toBe(null)
    expect(validAutoLine('x')).toBe(null)
  })
})

describe('0.6.0: teach rules (from the person\'s picks in teach mode)', () => {
  let k = 0
  /** One confirmed teach turn `min` minutes after T0 (or `days` before it). */
  const pick = (proposed: Level, chosen: Level, o: { type?: TeachLine['cls_type']; project?: string; min?: number; daysAgo?: number } = {}): TeachLine => ({
    v: 1, ts: at(T0 - (o.daysAgo ?? 0) * DAY + (o.min ?? ++k) * 60_000), session: 's', project: o.project ?? P, cls_type: o.type === undefined ? 'debug' : o.type, msg_type: 'short', proposed, chosen,
  })
  const NOW = T0 + DAY
  test('constants in one place: the last 30 days, 2 overrides the same way', () => {
    expect(TEACH_RULE).toMatchObject({ days: 30, overrides: 2 })
  })
  test('two overrides up make a floor at the lowest level chosen among them; one makes nothing', () => {
    expect(teachRules([pick('medium', 'xhigh')], P, NOW).floors).toEqual({})
    const r = teachRules([pick('medium', 'xhigh'), pick('low', 'high')], P, NOW)
    expect(r.floors).toEqual({ debug: 'high' })
    expect(r.caps).toEqual({})
    expect(r.items).toEqual([{ cls_type: 'debug', kind: 'floor', level: 'high', n: 2 }])
  })
  test('down is stricter (0.6.2): three overrides on two days make a cap at the highest level chosen; two do not; never for judgment work', () => {
    expect(teachRules([pick('high', 'medium', { type: 'recall' }), pick('xhigh', 'low', { type: 'recall' })], P, NOW).caps).toEqual({})
    const three = [pick('high', 'medium', { type: 'recall', daysAgo: 1 }), pick('xhigh', 'low', { type: 'recall' }), pick('high', 'low', { type: 'recall' })]
    const r = teachRules(three, P, NOW)
    expect(r.caps).toEqual({ recall: 'medium' })
    expect(r.floors).toEqual({})
    expect(teachRules([pick('high', 'low', { type: 'recall' }), pick('high', 'low', { type: 'recall' }), pick('high', 'low', { type: 'recall' })], P, NOW).caps).toEqual({})
    expect(teachRules(three.map(l => ({ ...l, cls_type: 'debug' as const })), P, NOW).caps).toEqual({})
  })
  test('only the overrides after the most recent one in the opposite direction count', () => {
    expect(teachRules([pick('low', 'high'), pick('low', 'high'), pick('high', 'low')], P, NOW).items).toEqual([])
    expect(teachRules([pick('low', 'high'), pick('high', 'low', { type: 'recall' })], P, NOW).items).toEqual([])
    expect(teachRules([pick('low', 'high', { type: 'recall', daysAgo: 2 }), pick('high', 'low', { type: 'recall', daysAgo: 1 }), pick('high', 'medium', { type: 'recall' }), pick('high', 'medium', { type: 'recall' })], P, NOW).caps).toEqual({ recall: 'medium' })
    expect(teachRules([pick('high', 'low'), pick('low', 'high'), pick('medium', 'xhigh')], P, NOW).floors).toEqual({ debug: 'high' })
  })
  test('accepts create nothing and reset nothing; lines older than 30 days, other projects and unknown types are left out', () => {
    expect(teachRules([pick('low', 'low'), pick('medium', 'medium')], P, NOW).items).toEqual([])
    expect(teachRules([pick('low', 'high'), pick('medium', 'medium'), pick('low', 'high')], P, NOW).floors).toEqual({ debug: 'high' })
    expect(teachRules([pick('low', 'high', { daysAgo: 31 }), pick('low', 'high')], P, NOW).items).toEqual([])
    expect(teachRules([pick('low', 'high', { project: 'other#1' }), pick('low', 'high')], P, NOW).items).toEqual([])
    expect(teachRules([pick('low', 'high', { type: 'belirsiz' }), pick('low', 'high', { type: 'belirsiz' })], P, NOW).items).toEqual([])
    expect(teachRules([pick('low', 'high', { type: null }), pick('low', 'high', { type: null })], P, NOW).items).toEqual([])
  })
  test('merge: the highest floor wins; a down lesson wins over a teach cap; a floor on the type drops a teach cap', () => {
    const m = mergeTeach({ debug: 'medium', recall: 'high' }, { value_read: 'medium' }, { floors: { debug: 'xhigh', design: 'high' }, caps: { value_read: 'low', recall: 'low', small_edit: 'low' } })
    expect(m.lessonFloors).toEqual({ debug: 'xhigh', recall: 'high', design: 'high' })
    expect(m.lessonCaps).toEqual({ value_read: 'medium', small_edit: 'low' })
  })
  test('a teach.jsonl line is read against its schema and keeps its fields only (never a text)', () => {
    const l = pick('low', 'high')
    expect(validTeachLine({ ...l, text: 'secret words' })).toEqual(l)
    expect(validTeachLine({ ...l, chosen: 'max' })).toBe(null)
    expect(validTeachLine({ ...l, cls_type: 'nonsense' })).toBe(null)
    expect(validTeachLine({ ...l, v: 2 })).toBe(null)
    expect(validTeachLine('x')).toBe(null)
  })
})

describe('0.6.0: hafiza.md, the readable memory', () => {
  const line = (proposed: Level, chosen: Level, type: TeachLine['cls_type'], min: number, project = P): TeachLine => ({ v: 1, ts: at(T0 + min * 60_000), session: 's', project, cls_type: type, msg_type: 'short', proposed, chosen })
  test('its sections in order, bullets only, no message text: the picks kept as examples (0.8.14), lessons up and down, the acceptance rate of the last 30 days', () => {
    const lessons: LessonLine[] = [
      newLesson({ project: P, clsType: 'debug', from: 'medium', text: 'secret debug words', ts: at(T0), ttlDays: 30 })!,
      newDownLesson({ project: P, clsType: 'readonly_command', level: 'medium', by: 'user', ts: at(T0) }),
    ]
    const teach = [{ ...line('medium', 'xhigh', 'routine_change', 1), excerpt: 'rename parse_args' }, line('medium', 'xhigh', 'routine_change', 2), line('high', 'high', 'design', 3), line('low', 'low', 'design', 4, 'other#2')]
    const text = memoryText(lessons, teach, T0 + DAY)
    const heads = text.split('\n').filter(l => l.startsWith('#'))
    expect(heads).toEqual(['# CVT memory', '## Your picks as examples', '## Lessons (up / down)', '## Last 30 days: share of accepted proposals'])
    expect(text.split('\n').filter(l => l.trim() && !l.startsWith('#') && !l.startsWith('(')).every(l => l.startsWith('- '))).toBe(true)
    expect(text).toContain(`- ${P}: 1 picks kept as examples (last 60 days)`)
    expect(text).not.toContain('rename parse_args')
    expect(text).toContain(`- ${P} · debug (debugging): at least high (up lesson`)
    expect(text).toContain(`- ${P} · readonly_command (read-only command): at most medium (down lesson`)
    expect(text).toContain('- total: 2/4 accepted (50%)')
    expect(text).toContain('- design: 2/2')
    expect(text).toContain('- routine_change: 0/2')
    expect(text).not.toContain('secret')
  })
  test('empty: each section says so', () => {
    const text = memoryText([], [], T0)
    expect(text.split('\n').filter(l => l === '- none')).toHaveLength(3)
  })
})

describe('0.6.2: general rules (from the person\'s corrections across projects)', () => {
  let k = 0
  /** One correction (or acceptance) `daysAgo` days before NOW, a minute apart. */
  const pick = (project: string | null, proposed: Level, chosen: Level, o: { type?: TeachLine['cls_type']; daysAgo?: number } = {}): TeachLine => ({
    v: 1, ts: at(T0 - (o.daysAgo ?? 0) * DAY + ++k * 60_000), session: 's', project, cls_type: o.type === undefined ? 'readonly_command' : o.type,
    msg_type: 'short', proposed, chosen,
  })
  const NOW = T0 + DAY
  const downs = (n: number, o: { type?: TeachLine['cls_type']; days?: number } = {}) =>
    Array.from({ length: n }, (_, i) => pick(i % 2 ? 'A' : 'B', 'medium', 'low', { type: o.type, daysAgo: i % (o.days ?? 3) }))
  test('constants in one place: 60 days; up 5 corrections / 2 projects / 80 %; down 12 / 2 projects / 3 days / 85 %', () => {
    expect(GLOBAL_RULE).toMatchObject({ days: 60, up: { picks: 5, projects: 2, share: 0.8 }, down: { picks: 12, projects: 2, days: 3, share: 0.85 } })
  })
  test('accepted proposals never count (they would only confirm CVT itself)', () => {
    const accepts = Array.from({ length: 20 }, (_, i) => pick(i % 2 ? 'A' : 'B', 'low', 'low', { daysAgo: i % 5 }))
    expect(globalRules(accepts, NOW).items).toEqual([])
  })
  test('12 corrections down from 2 projects over 3 days make a cap at the highest level chosen; 11 do not', () => {
    const r = globalRules(downs(12), NOW)
    expect(r.caps).toEqual({ readonly_command: 'low' })
    expect(r.items).toEqual([{ cls_type: 'readonly_command', kind: 'cap', level: 'low', n: 12, projects: 2, share: 1 }])
    expect(globalRules(downs(11), NOW).items).toEqual([])
  })
  test('down: no rule within 2 days only, nor for judgment work (debug, design, analysis, irreversible)', () => {
    expect(globalRules(downs(12, { days: 2 }), NOW).items).toEqual([])
    expect(globalRules(downs(12, { type: 'debug' }), NOW).items).toEqual([])
  })
  test('5 corrections up from 2 projects make a floor at the lowest level chosen', () => {
    const ups = [pick('A', 'medium', 'high'), pick('A', 'low', 'high'), pick('B', 'medium', 'xhigh'), pick('B', 'medium', 'high'), pick('B', 'high', 'xhigh')]
    const r = globalRules(ups, NOW)
    expect(r.floors).toEqual({ readonly_command: 'high' })
    expect(r.items[0]).toMatchObject({ kind: 'floor', level: 'high', n: 5, projects: 2 })
  })
  test('no rule: one project only, or older than 60 days, or no known type; it fades when corrections go the other way', () => {
    expect(globalRules(Array.from({ length: 12 }, (_, i) => pick('A', 'medium', 'low', { daysAgo: i % 3 })), NOW).items).toEqual([])
    expect(globalRules(downs(12).map(l => ({ ...l, ts: at(T0 - 61 * DAY) })), NOW).items).toEqual([])
    expect(globalRules(downs(12, { type: 'other' }), NOW).items).toEqual([])
    expect(globalRules([...downs(12), pick('C', 'low', 'high'), pick('C', 'low', 'high'), pick('C', 'low', 'high')], NOW).items).toEqual([])
  })
  test('the merge: a project\'s own floor, cap or lesson on a type wins; a general floor joins the floors, a general cap goes apart (one level at most)', () => {
    const merged = { lessonFloors: { debug: 'high' as Level }, lessonCaps: { recall: 'medium' as Level } }
    const g = { floors: { debug: 'xhigh' as Level, small_edit: 'high' as Level }, caps: { recall: 'low' as Level, readonly_command: 'low' as Level } }
    expect(mergeGlobal(merged, g)).toEqual({
      lessonFloors: { debug: 'high', small_edit: 'high' },
      lessonCaps: { recall: 'medium' },
      globalCaps: { readonly_command: 'low' },
    })
  })
  test('0.8.14: hafiza.md no longer lists general rules (the picks teach through the classifier)', () => {
    const md = memoryText([], downs(12), NOW)
    expect(md).not.toContain('## General rules (all projects)')
    expect(md).toContain('## Your picks as examples')
  })
})
