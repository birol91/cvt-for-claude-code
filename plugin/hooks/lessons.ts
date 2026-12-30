// Personal lessons (Phase 6, DESIGN §4 "Kişisel dersler"): the author's explicit upward feedback ("vites yükselt",
// "daha derin düşün", "beğenmedim, tekrar", a bare `!düşün`) on a turn CVT had LOWERED becomes a lesson for that kind
// of message in that project (0.4.1: only in `on`, only after a lowered turn, never while frozen; frozen by default
// until the Phase 8 decision). Upward only: a lesson raises its type's floor one level (at most high) and is given to
// the classifier as data. A single feedback lives 7 days; a repeat, or an objective failure, refreshes that lesson
// (only it) to 30 days. Pure functions; register.tsx does the I/O (`lessons.jsonl`, append-only: a forget and a
// refresh are lines of their own; every line is read against a schema).
// 0.5.0, down lessons: the user's own grounded words ("bu tarz sorularım için düşük vites kullan", through cvt_settings)
// cap a type's level in a project until forgotten, whether lessons are frozen or not; in `on` and unfrozen, CVT also
// writes one after AUTO_DOWN.turns clean turns of a type that ran below the user's level (30 days). A cap takes the
// classifier's label's place; every safety floor still applies after it (policy.decideTurn). Upward feedback or a
// correction on the type removes its down lessons; a failed turn removes an automatic one and blocks the type.
import type { AutoDownLine, ClsType, JudgedLine, Level, LessonLine, TeachLine } from '../types'
import { BY_USER_TEXT, LEVELS, ROUTABLE, rank } from './policy'
import { CLS_TYPES, JUDGMENT_TYPES, RUBRIC_VERSION, sanitizeLessonText } from './rubric'
import type { LessonHint } from './rubric'
import { fnv1a, iso } from './store'

/** How long a lesson lives: one feedback, and a repeated or confirmed one (an objective failure). */
export const LESSON_DAYS_SHORT = 7
export const LESSON_DAYS = 30
/** The most lessons of a project the classifier is given. */
export const LESSON_HINTS = 12
const CAP: Level = 'high'
const DAY = 86_400_000

type Lesson = Extract<LessonLine, { kind: 'lesson' }>
type Refresh = Extract<LessonLine, { kind: 'refresh' }>
export type DownLesson = Extract<LessonLine, { kind: 'down' }>

/** Automatic down learning (0.5.0), every constant in one place: clean turns needed, a lesson's life, a block's life. */
export const AUTO_DOWN = { turns: 20, ttlDays: 30, blockDays: 30 } as const
/** The levels a down lesson may cap at. */
const DOWN_LEVELS: readonly Level[] = ['low', 'medium', 'high']
/** Who wrote a down lesson: the user's grounded words, or CVT from clean turns. */
export const DOWN_BY_USER = BY_USER_TEXT
const DOWN_BY_AUTO = 'cvt (auto)'

/** A type a down lesson may be about: a known one (not other, not belirsiz). */
export const downType = (t: ClsType | null | undefined): t is ClsType => !!t && t !== 'other' && t !== 'belirsiz'
/** A type CVT may learn down by itself: a known one, and no judgment work (debug, design, analysis, irreversible). */
export const autoDownType = (t: ClsType | null | undefined): t is ClsType => downType(t) && !JUDGMENT_TYPES.includes(t)

/**
 * A new lesson: the previous turn's type was not enough at `from`; the author wanted at least one level more. Null when its
 * text holds a level instruction ("bunu low ile çöz"): such a lesson is never written.
 */
export function newLesson(a: { project: string | null; clsType: ClsType | null; from: Level; text: string; ts: string; ttlDays?: number }): Lesson | null {
  const wanted = LEVELS[Math.min(rank('xhigh'), rank(a.from === 'max' ? 'xhigh' : a.from) + 1)]
  const text = sanitizeLessonText(a.text)
  if (text === null) return null
  const cls_type = a.clsType ?? 'other'
  return {
    v: 1, kind: 'lesson', id: `L${fnv1a(`${a.ts}|${a.project}|${cls_type}|${text}`).slice(0, 6)}`, project: a.project, cls_type, from: a.from, wanted, text,
    ts: a.ts, ttl_days: a.ttlDays ?? LESSON_DAYS_SHORT, rubric_version: RUBRIC_VERSION,
  }
}

export const refreshOf = (id: string, ts: string, why: Refresh['why']): Refresh => ({ v: 1, kind: 'refresh', id, ts, ttl_days: LESSON_DAYS, why })

/**
 * A down lesson: the user's (no end until forgotten) or CVT's automatic one (AUTO_DOWN.ttlDays, from `n` clean turns).
 * `about`, the turn it was taken from, keeps two lessons made at the same moment apart.
 */
export function newDownLesson(a: { project: string | null; clsType: ClsType; level: Level; by: 'user' | 'auto'; ts: string; n?: number; about?: string }): DownLesson {
  const by = a.by === 'user' ? DOWN_BY_USER : DOWN_BY_AUTO
  return {
    v: 1, kind: 'down', id: `L${fnv1a(`down|${a.ts}|${a.project}|${a.clsType}|${a.level}|${by}|${a.about ?? ''}`).slice(0, 6)}`, project: a.project, cls_type: a.clsType,
    level: a.level, by, ts: a.ts, ...(a.by === 'auto' ? { ttl_days: AUTO_DOWN.ttlDays, n: a.n } : {}), rubric_version: RUBRIC_VERSION,
  }
}

const ID = /^L[0-9a-f]{6}$/
const isTs = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v))

/**
 * One line of lessons.jsonl checked against the schema, or null (skipped): a lesson's id, type (the closed list),
 * levels and text (≤ 200 characters, no level instruction); a forget only when the person's /cvt command wrote it; a
 * refresh of at most 30 days.
 */
export function validLessonLine(x: unknown): LessonLine | null {
  if (!x || typeof x !== 'object') return null
  const l = x as Record<string, unknown>
  if (l.v !== 1 || typeof l.id !== 'string' || !ID.test(l.id) || !isTs(l.ts)) return null
  if (l.kind === 'lesson') {
    if (!(CLS_TYPES as readonly unknown[]).includes(l.cls_type)) return null
    if (!(ROUTABLE as readonly unknown[]).includes(l.wanted) || !(LEVELS as readonly unknown[]).includes(l.from)) return null
    if (typeof l.text !== 'string' || l.text.length > 200 || sanitizeLessonText(l.text) === null) return null
    if (l.project !== null && typeof l.project !== 'string') return null
    if (l.ttl_days !== undefined && !(typeof l.ttl_days === 'number' && l.ttl_days > 0 && l.ttl_days <= LESSON_DAYS)) return null
    return l as unknown as LessonLine
  }
  if (l.kind === 'down') {
    if (!(CLS_TYPES as readonly unknown[]).includes(l.cls_type) || !downType(l.cls_type as ClsType)) return null
    if (!(DOWN_LEVELS as readonly unknown[]).includes(l.level) || (l.project !== null && typeof l.project !== 'string')) return null
    if (l.by === DOWN_BY_USER) return l.ttl_days === undefined ? (l as unknown as LessonLine) : null
    const ttl = l.ttl_days
    return l.by === DOWN_BY_AUTO && typeof ttl === 'number' && ttl > 0 && ttl <= AUTO_DOWN.ttlDays ? (l as unknown as LessonLine) : null
  }
  // A forget: the person's /cvt for any lesson; the tool's or CVT's own only ever count for a down lesson.
  if (l.kind === 'forget') return typeof l.by === 'string' && (l.by.startsWith('/cvt') || l.by === 'cvt_settings' || l.by === 'cvt') ? (l as unknown as LessonLine) : null
  if (l.kind === 'refresh') {
    return typeof l.ttl_days === 'number' && l.ttl_days > 0 && l.ttl_days <= LESSON_DAYS && (l.why === 'repeat' || l.why === 'failure') ? (l as unknown as LessonLine) : null
  }
  return null
}

/** When a lesson fades: its own life from its time, or 30 days from its last refresh, whichever is later. */
export function lessonEnd(l: Lesson, refreshes: readonly Refresh[]): number {
  const own = (Date.parse(l.ts) || 0) + (l.ttl_days ?? LESSON_DAYS_SHORT) * DAY
  return refreshes.filter(r => r.id === l.id).reduce((end, r) => Math.max(end, (Date.parse(r.ts) || 0) + r.ttl_days * DAY), own)
}

/**
 * The lessons in force for `project` at `nowMs`: not forgotten, and within their own life (a refresh extends only the
 * lesson it names, never its whole group). Oldest first.
 */
export function activeLessons(lines: readonly LessonLine[], project: string | null, nowMs: number): Lesson[] {
  const gone = new Set(lines.filter(l => l.kind === 'forget' && l.by.startsWith('/cvt')).map(l => l.id))
  const refreshes = lines.filter((l): l is Refresh => l.kind === 'refresh')
  return lines
    .filter((l): l is Lesson => l.kind === 'lesson' && l.project === project && !gone.has(l.id) && nowMs <= lessonEnd(l, refreshes))
    .sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0))
}

/** The down lessons in force for `project` at `nowMs`: not forgotten (any forget), an automatic one within its life. Oldest first. */
export function activeDownLessons(lines: readonly LessonLine[], project: string | null, nowMs: number): DownLesson[] {
  const gone = new Set(lines.filter(l => l.kind === 'forget').map(l => l.id))
  return lines
    .filter((l): l is DownLesson => l.kind === 'down' && l.project === project && !gone.has(l.id)
      && (l.ttl_days === undefined || nowMs <= (Date.parse(l.ts) || 0) + l.ttl_days * DAY))
    .sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0))
}

/** Each type's cap: the highest level of its down lessons in force (the more cautious one). */
export function lessonCaps(active: readonly DownLesson[]): Partial<Record<ClsType, Level>> {
  const out: Partial<Record<ClsType, Level>> = {}
  for (const l of active) {
    const cur = out[l.cls_type]
    if (!cur || rank(l.level) > rank(cur)) out[l.cls_type] = l.level
  }
  return out
}

/** An automatic lesson's level: one below the median sent level (the higher middle for an even count), never below low. */
export function autoDownLevel(sents: readonly Level[]): Level {
  const sorted = [...sents].sort((a, b) => rank(a) - rank(b))
  const median = sorted[Math.floor(sorted.length / 2)] ?? 'low'
  return ROUTABLE[Math.max(0, Math.min(rank(median), rank('xhigh')) - 1)]
}

/**
 * Whether CVT writes an automatic down lesson for `type` now: a type it may learn by itself, no block in the last
 * AUTO_DOWN.blockDays, no lesson (up or down) in force on it, and at least AUTO_DOWN.turns clean turns since its last
 * block or lesson. The level comes from the last AUTO_DOWN.turns of them.
 */
export function autoDownDue(auto: readonly AutoDownLine[], lessons: readonly LessonLine[], project: string | null, type: ClsType, nowMs: number): { n: number; level: Level } | null {
  if (!autoDownType(type)) return null
  const mine = auto.filter(l => l.project === project && l.cls_type === type)
  const blocks = mine.filter(l => l.kind === 'block').map(l => Date.parse(l.ts) || 0)
  if (blocks.some(b => nowMs - b < AUTO_DOWN.blockDays * DAY)) return null
  if (activeLessons(lessons, project, nowMs).some(l => l.cls_type === type) || activeDownLessons(lessons, project, nowMs).some(l => l.cls_type === type)) return null
  const lessonTimes = lessons.filter(l => (l.kind === 'lesson' || l.kind === 'down') && l.project === project && l.cls_type === type).map(l => Date.parse(l.ts) || 0)
  const reset = Math.max(Number.NEGATIVE_INFINITY, ...blocks, ...lessonTimes)
  const clean = mine.filter((l): l is Extract<AutoDownLine, { kind: 'clean' }> => l.kind === 'clean' && (Date.parse(l.ts) || 0) > reset)
  if (clean.length < AUTO_DOWN.turns) return null
  const last = clean.slice(-AUTO_DOWN.turns)
  return { n: last.length, level: autoDownLevel(last.map(l => l.sent)) }
}

/** One line of autodown.jsonl checked against the schema, or null (skipped). */
export function validAutoLine(x: unknown): AutoDownLine | null {
  if (!x || typeof x !== 'object') return null
  const l = x as Record<string, unknown>
  if (l.v !== 1 || !isTs(l.ts) || (l.project !== null && typeof l.project !== 'string') || !(CLS_TYPES as readonly unknown[]).includes(l.cls_type)) return null
  if (l.kind === 'clean') return (ROUTABLE as readonly unknown[]).includes(l.sent) ? (l as unknown as AutoDownLine) : null
  if (l.kind === 'block') return l.why === 'feedback' || l.why === 'correction' || l.why === 'failed' ? (l as unknown as AutoDownLine) : null
  return null
}

/** Each type's floor: the highest level wanted in its lessons, at most high. */
export function lessonFloors(active: readonly Lesson[]): Partial<Record<ClsType, Level>> {
  const out: Partial<Record<ClsType, Level>> = {}
  for (const l of active) {
    const w = rank(l.wanted) > rank(CAP) ? CAP : l.wanted
    const cur = out[l.cls_type]
    if (!cur || rank(w) > rank(cur)) out[l.cls_type] = w
  }
  return out
}

/** The project's last lessons as the classifier's data. */
export const lessonHints = (active: readonly Lesson[]): LessonHint[] =>
  active.slice(-LESSON_HINTS).map(l => ({ cls_type: l.cls_type, wanted: rank(l.wanted) > rank(CAP) ? CAP : l.wanted, text: l.text }))

/** A short hash of the lessons in force (`none` when there are none): logged with every decision. */
export const lessonsVersion = (active: readonly { id: string }[]): string => (active.length ? `${active.length}:${fnv1a(active.map(l => l.id).join(','))}` : 'none')

const TYPE_TR: Partial<Record<ClsType, string>> = {
  value_read: 'value read', readonly_command: 'read-only command', recall: 'recall', small_edit: 'small edit',
  routine_change: 'routine change', debug: 'debugging', multi_file: 'multi-file change', design: 'design',
  analysis: 'analysis', irreversible: 'irreversible work', other: 'other',
}

/** The silent note after a lesson: "Öğrendim: bu projede 'hata ayıklama' mesajları artık en az high." */
export const learnedNote = (l: Lesson): string =>
  `CVT learned: in this project '${TYPE_TR[l.cls_type] ?? l.cls_type}' messages now go at least at ${rank(l.wanted) > rank(CAP) ? CAP : l.wanted} (${l.ttl_days ?? LESSON_DAYS_SHORT} days; /cvt lessons, /cvt forget ${l.id}).`

/** `/cvt dersler` and `cvt_lessons`: the lessons in force for the project, newest first, and the floors; then the down lessons. */
export function lessonsText(lines: readonly LessonLine[], project: string | null, nowMs: number, frozen: boolean): string {
  const active = activeLessons(lines, project, nowMs)
  const refreshes = lines.filter((l): l is Refresh => l.kind === 'refresh')
  const head = `CVT lessons for ${project ?? 'this folder'}: ${active.length} in force${frozen ? ' (frozen: no new lessons until the Phase 8 decision)' : ''}.`
  const down = downText(activeDownLessons(lines, project, nowMs))
  if (!active.length) return [`${head}\nIn on mode, a lesson is written when you ask for more ("think harder", "think deeper", a bare !think) right after a turn CVT ran below your level.`, ...down].join('\n')
  const floors = Object.entries(lessonFloors(active)).map(([t, l]) => `${t} ≥ ${l}`).join(', ')
  const rows = [...active].reverse().map(l => `- ${l.id} · ${l.ts.slice(0, 10)} · ${l.cls_type}: ${l.from} → ${l.wanted} · until ${iso(lessonEnd(l, refreshes)).slice(0, 10)} · "${l.text.slice(0, 80)}"`)
  return [head, `Floors: ${floors}`, ...rows, 'Forget one with /cvt forget <id> (your own command only).', ...down].join('\n')
}

/** The down lessons in force as lines (none: no lines), newest first: /cvt dersler, cvt_lessons and the report. */
export function downText(down: readonly DownLesson[]): string[] {
  if (!down.length) return []
  const rows = [...down].reverse().map(l => `- ${l.id} · ${l.ts.slice(0, 10)} · ${l.cls_type} ≤ ${l.level} · ${l.by === DOWN_BY_USER
    ? 'your words, until forgotten'
    : `automatic from ${l.n ?? AUTO_DOWN.turns} clean turns, until ${iso((Date.parse(l.ts) || 0) + (l.ttl_days ?? AUTO_DOWN.ttlDays) * DAY).slice(0, 10)}`}`)
  return [`Down lessons: ${down.length} in force (each caps its type's level; every safety floor still applies):`, ...rows, 'Forget one with /cvt forget <id>, or ask Claude to forget it; asking for more on that type ("vites yükselt") removes it too.']
}

// ---- 0.6.0, teach mode: rules from the person's picks (teach.jsonl) ----

/** Teach rules, every constant in one place: the window read, and the overrides the same way that make a rule. */
export const TEACH_RULE = { days: 30, overrides: 2, downOverrides: 3, downDays: 2 } as const
export type TeachRule = { cls_type: ClsType; kind: 'floor' | 'cap'; level: Level; n: number }

/** One line of judged.jsonl (0.9.0) checked, its text masked again; null when it is none. */
export function validJudgedLine(x: unknown): JudgedLine | null {
  if (!x || typeof x !== 'object') return null
  const l = x as Record<string, unknown>
  const text = typeof l.text === 'string' ? sanitizeLessonText(l.text) : null
  if (l.v !== 1 || !isTs(l.ts) || !text || !(ROUTABLE as readonly unknown[]).includes(l.level)) return null
  return { v: 1, ts: l.ts as string, text, level: l.level as JudgedLine['level'] }
}

/** One line of teach.jsonl checked against the schema, its fields only (a text, were one there, is dropped), or null. */
export function validTeachLine(x: unknown): TeachLine | null {
  if (!x || typeof x !== 'object') return null
  const l = x as Record<string, unknown>
  if (l.v !== 1 || !isTs(l.ts) || typeof l.session !== 'string' || (l.project !== null && typeof l.project !== 'string')) return null
  if (l.cls_type !== null && !(CLS_TYPES as readonly unknown[]).includes(l.cls_type)) return null
  if (!(ROUTABLE as readonly unknown[]).includes(l.proposed) || !(ROUTABLE as readonly unknown[]).includes(l.chosen)) return null
  if (!['ack', 'short', 'medium', 'long'].includes(l.msg_type as string)) return null
  // The 0.6.2 fields are optional; a malformed one is dropped, the line kept.
  const extra: Partial<TeachLine> = {}
  if (typeof l.turnId === 'string') extra.turnId = l.turnId
  if (l.cls_level_raw === null || (LEVELS as readonly unknown[]).includes(l.cls_level_raw)) extra.cls_level_raw = l.cls_level_raw as Level | null
  if (Array.isArray(l.rules) && l.rules.every(r => typeof r === 'string')) extra.rules = l.rules as string[]
  if (typeof l.rubric_version === 'string') extra.rubric_version = l.rubric_version
  // 0.8.14: the excerpt (masked when written) is read back masked again; a level instruction drops it
  if (typeof l.excerpt === 'string') { const e = sanitizeLessonText(l.excerpt); if (e) extra.excerpt = e }
  return {
    v: 1, ts: l.ts as string, session: l.session, project: l.project as string | null, cls_type: l.cls_type as ClsType | null,
    msg_type: l.msg_type as TeachLine['msg_type'], proposed: l.proposed as Level, chosen: l.chosen as Level, ...extra,
  }
}

/**
 * The rules the person taught in `project` over the last TEACH_RULE.days, per known type: after the most recent
 * override in the opposite direction, TEACH_RULE.overrides or more picks above CVT's proposal make a floor at the
 * lowest level chosen among them, as many below it a cap at the highest. An accepted proposal makes nothing and resets
 * nothing. At most one rule per type (the latest overrides go one way).
 */
export function teachRules(lines: readonly TeachLine[], project: string | null, nowMs: number): { floors: Partial<Record<ClsType, Level>>; caps: Partial<Record<ClsType, Level>>; items: TeachRule[] } {
  const floors: Partial<Record<ClsType, Level>> = {}
  const caps: Partial<Record<ClsType, Level>> = {}
  const items: TeachRule[] = []
  const byType = new Map<ClsType, TeachLine[]>()
  for (const l of lines) {
    const t = Date.parse(l.ts) || 0
    if (l.project !== project || !downType(l.cls_type) || l.chosen === l.proposed || t > nowMs || nowMs - t > TEACH_RULE.days * DAY) continue
    byType.set(l.cls_type, [...(byType.get(l.cls_type) ?? []), l])
  }
  for (const [type, all] of byType) {
    const newest = [...all].sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0))
    const isUp = (l: TeachLine) => rank(l.chosen) > rank(l.proposed)
    const [latest] = newest
    if (!latest) continue
    const up = isUp(latest)
    const run: TeachLine[] = []
    for (const l of newest) {
      if (isUp(l) !== up) break
      run.push(l)
    }
    if (run.length < TEACH_RULE.overrides) continue
    // Down is stricter (0.6.2, Quorum): no judgment work, three picks, two separate days.
    if (!up && (!autoDownType(type) || run.length < TEACH_RULE.downOverrides || new Set(run.map(l => l.ts.slice(0, 10))).size < TEACH_RULE.downDays)) continue
    const level = run.map(l => l.chosen).reduce((a, b) => (up ? (rank(b) < rank(a) ? b : a) : (rank(b) > rank(a) ? b : a)))
    ;(up ? floors : caps)[type] = level
    items.push({ cls_type: type, kind: up ? 'floor' : 'cap', level, n: run.length })
  }
  return { floors, caps, items }
}

/**
 * The lessons' floors and caps with the teach rules merged in: the highest floor wins; a down lesson wins over a teach
 * cap; a floor on a type (a lesson's or a teach rule's) drops a teach cap there. Every safety floor of decideTurn
 * still applies after them.
 */
export function mergeTeach(floors: Partial<Record<ClsType, Level>>, caps: Partial<Record<ClsType, Level>>, teach: { floors: Partial<Record<ClsType, Level>>; caps: Partial<Record<ClsType, Level>> }): { lessonFloors: Partial<Record<ClsType, Level>>; lessonCaps: Partial<Record<ClsType, Level>> } {
  const lessonFloors = { ...floors }
  for (const [t, l] of Object.entries(teach.floors) as [ClsType, Level][]) {
    const cur = lessonFloors[t]
    if (!cur || rank(l) > rank(cur)) lessonFloors[t] = l
  }
  const lessonCaps = { ...caps }
  for (const [t, l] of Object.entries(teach.caps) as [ClsType, Level][]) if (!lessonCaps[t] && !lessonFloors[t]) lessonCaps[t] = l
  return { lessonFloors, lessonCaps }
}

// ---- 0.6.2, general rules: the person's picks across every project ----

/** General rules, every constant in one place: the window read, and what makes a floor (up) or a cap (down). */
export const GLOBAL_RULE = {
  days: 60,
  up: { picks: 5, projects: 2, share: 0.8 },
  down: { picks: 12, projects: 2, days: 3, share: 0.85 },
} as const
export type GlobalRule = { cls_type: ClsType; kind: 'floor' | 'cap'; level: Level; n: number; projects: number; share: number }

/**
 * What the person's CORRECTIONS say about a kind of message whatever the project (the author, 2026-12-01: "şu dosya nerede"
 * picked low in project after project → propose low everywhere). Accepted proposals never count: they would only
 * confirm CVT's own choice (Quorum, 0.6.2). Over the last GLOBAL_RULE.days, per known type: corrections up from at least
 * `up.projects` projects, at least `up.picks` of them and `up.share` of the type's corrections → a floor at the lowest
 * level chosen; corrections down (never judgment work), at least `down.picks` from `down.projects` projects on
 * `down.days` separate days and `down.share` of the corrections → a cap at the highest level chosen. Corrections the
 * other way bring the share down, and the rule goes by itself.
 */
export function globalRules(lines: readonly TeachLine[], nowMs: number): { floors: Partial<Record<ClsType, Level>>; caps: Partial<Record<ClsType, Level>>; items: GlobalRule[] } {
  const floors: Partial<Record<ClsType, Level>> = {}
  const caps: Partial<Record<ClsType, Level>> = {}
  const items: GlobalRule[] = []
  const byType = new Map<ClsType, TeachLine[]>()
  for (const l of lines) {
    const t = Date.parse(l.ts) || 0
    if (!downType(l.cls_type) || l.chosen === l.proposed || t > nowMs || nowMs - t > GLOBAL_RULE.days * DAY) continue
    byType.set(l.cls_type, [...(byType.get(l.cls_type) ?? []), l])
  }
  const projects = (ls: readonly TeachLine[]) => new Set(ls.map(l => l.project)).size
  for (const [type, all] of byType) {
    const ups = all.filter(l => rank(l.chosen) > rank(l.proposed))
    const downs = all.filter(l => rank(l.chosen) < rank(l.proposed))
    const U = GLOBAL_RULE.up, D = GLOBAL_RULE.down
    if (ups.length >= U.picks && projects(ups) >= U.projects && ups.length / all.length >= U.share) {
      const level = ups.map(l => l.chosen).reduce((a, b) => (rank(b) < rank(a) ? b : a))
      floors[type] = level
      items.push({ cls_type: type, kind: 'floor', level, n: ups.length, projects: projects(ups), share: Math.round((ups.length / all.length) * 100) / 100 })
    } else if (autoDownType(type) && downs.length >= D.picks && projects(downs) >= D.projects
      && new Set(downs.map(l => l.ts.slice(0, 10))).size >= D.days && downs.length / all.length >= D.share) {
      const level = downs.map(l => l.chosen).reduce((a, b) => (rank(b) > rank(a) ? b : a))
      caps[type] = level
      items.push({ cls_type: type, kind: 'cap', level, n: downs.length, projects: projects(downs), share: Math.round((downs.length / all.length) * 100) / 100 })
    }
  }
  return { floors, caps, items }
}

/**
 * The general rules under the project's own: a type with a floor or a cap of the project (a lesson, a down lesson, a
 * teach rule) keeps it. A general floor joins the floors; a general cap goes apart (`globalCaps`): decideTurn lowers a
 * label by one level at most for it (Quorum, 0.6.2: never a lock on a whole kind of message). Every safety floor still
 * applies after them.
 */
export function mergeGlobal(merged: { lessonFloors: Partial<Record<ClsType, Level>>; lessonCaps: Partial<Record<ClsType, Level>> }, global: { floors: Partial<Record<ClsType, Level>>; caps: Partial<Record<ClsType, Level>> }): { lessonFloors: Partial<Record<ClsType, Level>>; lessonCaps: Partial<Record<ClsType, Level>>; globalCaps: Partial<Record<ClsType, Level>> } {
  const lessonFloors = { ...merged.lessonFloors }
  const lessonCaps = { ...merged.lessonCaps }
  const globalCaps: Partial<Record<ClsType, Level>> = {}
  const own = (t: ClsType) => !!(merged.lessonFloors[t] || merged.lessonCaps[t])
  for (const [t, l] of Object.entries(global.floors) as [ClsType, Level][]) if (!own(t)) lessonFloors[t] = l
  for (const [t, l] of Object.entries(global.caps) as [ClsType, Level][]) if (!own(t)) globalCaps[t] = l
  return { lessonFloors, lessonCaps, globalCaps }
}

/** The general rules in force as lines (none: no lines): /cvt dersler, cvt_lessons and the report. */
export function globalText(items: readonly GlobalRule[]): string[] {
  if (!items.length) return []
  return [
    `General rules: ${items.length} in force (your corrections across projects, last ${GLOBAL_RULE.days} days; a project's own rule wins; every safety floor still applies):`,
    ...items.map(r => `- ${r.cls_type} ${r.kind === 'floor' ? '≥' : '≤'} ${r.level}${r.kind === 'cap' ? ' (one level below the label at most)' : ''} · ${r.n} corrections in ${r.projects} projects (${Math.round(r.share * 100)}% that way)`),
  ]
}

/** The teach rules in force as lines (none: no lines): /cvt dersler, cvt_lessons and the report. */
export function teachText(items: readonly TeachRule[]): string[] {
  if (!items.length) return []
  return [
    `Teach rules: ${items.length} in force (from your picks in teach mode, last ${TEACH_RULE.days} days; every safety floor still applies):`,
    ...items.map(r => `- ${r.cls_type} ${r.kind === 'floor' ? '≥' : '≤'} ${r.level} · ${r.n} picks ${r.kind === 'floor' ? 'above' : 'below'} CVT's proposal`),
    'A pick the other way on that kind of message starts the count again.',
  ]
}

const typeName = (t: ClsType): string => (TYPE_TR[t] ? `${t} (${TYPE_TR[t]})` : t)

/**
 * `hafiza.md`, CVT's memory as the person reads it (0.6.0): the teach rules, the lessons up and down, and how often a
 * proposal was accepted in the last 30 days, for every project in the files. Bullets only; no message text, no names
 * but the projects'.
 */
export function memoryText(lessons: readonly LessonLine[], teach: readonly TeachLine[], nowMs: number): string {
  const none = (rows: string[]) => (rows.length ? rows : ['- none'])
  const projects = [...new Set([...lessons.flatMap(l => ('project' in l ? [l.project] : [])), ...teach.map(l => l.project)])]
  const label = (p: string | null) => p ?? 'this folder'
  // 0.8.14: the picks teach through the classifier (similar messages as examples); per project, how many can serve
  const examples = projects.flatMap(p => {
    const n = teach.filter(l => l.project === p && l.excerpt && nowMs - (Date.parse(l.ts) || 0) <= 60 * DAY).length
    return n ? [`- ${label(p)}: ${n} picks kept as examples (last 60 days)`] : []
  })
  const refreshes = lessons.filter((l): l is Refresh => l.kind === 'refresh')
  const day = (ms: number) => iso(ms).slice(0, 10)
  const learned = projects.flatMap(p => [
    ...activeLessons(lessons, p, nowMs).map(l => `- ${label(p)} · ${typeName(l.cls_type)}: at least ${rank(l.wanted) > rank(CAP) ? CAP : l.wanted} (up lesson ${l.id}, until ${day(lessonEnd(l, refreshes))})`),
    ...activeDownLessons(lessons, p, nowMs).map(l => `- ${label(p)} · ${typeName(l.cls_type)}: at most ${l.level} (down lesson ${l.id}, ${l.by === DOWN_BY_USER
      ? 'your words, until forgotten'
      : `automatic, ${l.n ?? AUTO_DOWN.turns} clean turns, until ${day((Date.parse(l.ts) || 0) + (l.ttl_days ?? AUTO_DOWN.ttlDays) * DAY)}`})`),
  ])
  const recent = teach.filter(l => {
    const t = Date.parse(l.ts) || 0
    return t <= nowMs && nowMs - t <= TEACH_RULE.days * DAY
  })
  const rate: string[] = []
  if (recent.length) {
    const ok = recent.filter(l => l.chosen === l.proposed).length
    rate.push(`- total: ${ok}/${recent.length} accepted (${Math.round((ok / recent.length) * 100)}%)`)
    const byType = new Map<string, { ok: number; n: number }>()
    for (const l of recent) {
      const k = l.cls_type ?? 'unknown'
      const c = byType.get(k) ?? { ok: 0, n: 0 }
      byType.set(k, { ok: c.ok + (l.chosen === l.proposed ? 1 : 0), n: c.n + 1 })
    }
    for (const [k, c] of [...byType].sort((a, b) => a[0].localeCompare(b[0]))) rate.push(`- ${k}: ${c.ok}/${c.n}`)
  }
  return [
    '# CVT memory', '',
    '## Your picks as examples', '(For a new message, the most similar earlier picks go to the classifier with the level you chose: it learns your choices, lower or higher, from the content.)',
    ...none(examples), '', '## Lessons (up / down)', ...none(learned), '',
    '## Last 30 days: share of accepted proposals', ...none(rate), '',
  ].join('\n')
}

/** Downward feedback ("bu kadar düşünmene gerek yoktu"): only logged as a candidate for the weekly review, never applied. */
const DOWN = /(?<!\p{L})(?:bu\s+kadar\s+(?:düşünmene|uzun\s+düşünmene|uğraşmana)\s+gerek\s+yok(?:tu)?|fazla\s+düşündün|gereğinden\s+fazla\s+düşündün|overthinking|overthought|didn'?t\s+need\s+(?:that|so)\s+much\s+(?:thinking|effort)|too\s+much\s+(?:thinking|effort))(?!\p{L})/iu
export const isDownwardFeedback = (text: string): boolean => DOWN.test(text) || DOWN.test(text.toLocaleLowerCase('tr'))
