// CVT policy: pure decisions, no `$`, no I/O. register.ts wires them to events.
import type { ClsResult, ClsType, Controls, Level, LogLine, Mode, Pin, RenewalMode, Settings, SettingsOverrides, SkipReason, TurnRecord } from '../types'
import { asPeriod } from './report'
import { DEEP_TYPES, JUDGMENT_TYPES, LOW_TYPES, RUBRIC_VERSION as RUBRIC } from './rubric'
import type { Period } from './report'
import { EDIT_TOOLS, pathOf, testTr } from './signals'

export const LEVELS: readonly Level[] = ['low', 'medium', 'high', 'xhigh', 'max']
/** The levels CVT may choose by itself: never `max`. */
export const ROUTABLE: readonly Level[] = ['low', 'medium', 'high', 'xhigh']
export const MODES: readonly Mode[] = ['off', 'on']
/** The mode's name for the person: off, manual (on with teach: they confirm each level) or auto (on without it). */
export const modeName = (s: { mode: Mode; teach: boolean }): 'off' | 'manual' | 'auto' => (s.mode === 'off' ? 'off' : s.teach ? 'manual' : 'auto')
export const RENEWAL_MODES: readonly RenewalMode[] = ['off', 'suggest', 'on']
/** Prompt origins that are the person's own words (the terminal, Remote Control, an SDK host app). */
export const USER_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk']

export function asLevel(v: unknown): Level | undefined {
  const w = typeof v === 'string' ? v.trim().toLowerCase() : ''
  if (w === 'med') return 'medium'
  return (LEVELS as readonly string[]).includes(w) ? (w as Level) : undefined
}

export const rank = (l: Level): number => LEVELS.indexOf(l)
export const higher = (a: Level, b: Level): Level => (rank(a) >= rank(b) ? a : b)

// ---- settings ----

/**
 * The classifier's soft deadline in `on`, ms (the `timeoutMs` default): past it the turn runs at the user's level and the
 * late answer is only logged. From the 0.4.1 live measurement through `$.model.complete` (38 answers, short and
 * realistic-size inputs: p50 666 ms, p90 806 ms, max 1930 ms; research/phase6/results/latency_6b*.json): p90 plus a
 * margin that covers the observed tail. 0.8.23: 3 s → 4 s, and the same number in plugin.json: its default stayed at 2 s when
 * 0.8.13 raised this one, and an option's default wins, so AUTO went on giving up at 2 s (27–28 Dec: 28 of 127 messages ran at
 * the user's high while the answer came at 2.0–3.3 s).
 */
export const SOFT_DEADLINE_MS = 4000
/**
 * 0.8.13 (the author): MANUAL's soft deadline, ms. The question dialog waits for the person anyway, so the proposal may take
 * longer: with 2 s a quarter of the messages (91 of 372, 2026-12-05–10) went out untyped and taught nothing. AUTO keeps
 * SOFT_DEADLINE_MS, where waiting is the answer's own delay.
 */
export const TEACH_DEADLINE_MS = 5000

export const DEFAULTS: Settings = {
  // 0.7.0 (2026-12-05, the author): the shadow mode is gone; a new install starts in MANUAL (on + teach).
  mode: 'on',
  fixedLevel: 'user',
  classifierModel: 'claude-haiku-5-5',
  classifierEffort: 'low',
  timeoutMs: SOFT_DEADLINE_MS,
  summarySources: 'claude-md,recent-files',
  pilotCapture: false,
  renewal: 'suggest',
  // 0.6.6 (2026-12-02, the author): 150k → 200k, from a replay of the last 30 days (research/phase8/threshold/).
  // 0.8.5 (2026-12-05, the author): 200k → 250k, the lowest choice of the app's context selector (250k / 500k / 750k / 1M).
  renewalThreshold: 250_000,
  renewalStanding: false,
  renewalStandingAsked: false,
  keepWarm: 'on',
  keepWarm5m: false,
  keepWarmMinContext: 100_000,
  renewalSdk: false,
  renewalStartEstimate: 85_000,
  // 2026-12-01 (the author): learning runs in every mode, all the time; the pilot freeze is gone.
  lessonsFrozen: false,
  profilePinned: ['vault-ops'],
  teach: true,
  renewalSave: '',
  renewalLoad: '',
}

/** Parses userConfig options and file overrides alike; a bad value keeps the earlier one and is named in `problems`. */
export function settingsFrom(base: Settings, raw: Record<string, unknown>): { settings: Settings; problems: string[] } {
  const s: Settings = { ...base }
  const problems: string[] = []
  const bad = (k: string, v: unknown) => problems.push(`${k}: ${JSON.stringify(v)} is not valid; keeping ${JSON.stringify(s[k as keyof Settings])}`)
  if (raw.mode !== undefined) (MODES as readonly unknown[]).includes(raw.mode) ? (s.mode = raw.mode as Mode) : bad('mode', raw.mode)
  if (raw.fixedLevel !== undefined) {
    const l = raw.fixedLevel === 'user' ? 'user' : asLevel(raw.fixedLevel)
    l && l !== 'max' ? (s.fixedLevel = l) : bad('fixedLevel', raw.fixedLevel)
  }
  if (raw.classifierModel !== undefined) {
    typeof raw.classifierModel === 'string' && raw.classifierModel.trim() ? (s.classifierModel = raw.classifierModel.trim()) : bad('classifierModel', raw.classifierModel)
  }
  if (raw.classifierEffort !== undefined) {
    const l = asLevel(raw.classifierEffort)
    l && l !== 'max' ? (s.classifierEffort = l) : bad('classifierEffort', raw.classifierEffort)
  }
  if (raw.timeoutMs !== undefined) {
    const t = raw.timeoutMs
    typeof t === 'number' && Number.isFinite(t) && t >= 100 && t <= 60_000 ? (s.timeoutMs = Math.round(t)) : bad('timeoutMs', t)
  }
  if (raw.summarySources !== undefined) typeof raw.summarySources === 'string' ? (s.summarySources = raw.summarySources) : bad('summarySources', raw.summarySources)
  if (raw.pilotCapture !== undefined) typeof raw.pilotCapture === 'boolean' ? (s.pilotCapture = raw.pilotCapture) : bad('pilotCapture', raw.pilotCapture)
  if (raw.renewal !== undefined) (RENEWAL_MODES as readonly unknown[]).includes(raw.renewal) ? (s.renewal = raw.renewal as RenewalMode) : bad('renewal', raw.renewal)
  const tokens = (k: 'renewalThreshold' | 'keepWarmMinContext' | 'renewalStartEstimate') => {
    const t = raw[k]
    if (t === undefined) return
    typeof t === 'number' && Number.isFinite(t) && t >= 10_000 && t <= 2_000_000 ? (s[k] = Math.round(t)) : bad(k, t)
  }
  tokens('renewalThreshold')
  tokens('keepWarmMinContext')
  tokens('renewalStartEstimate')
  for (const k of ['renewalStanding', 'renewalStandingAsked', 'keepWarm5m', 'renewalSdk', 'lessonsFrozen', 'teach'] as const) {
    if (raw[k] !== undefined) typeof raw[k] === 'boolean' ? (s[k] = raw[k] as boolean) : bad(k, raw[k])
  }
  if (raw.keepWarm !== undefined) raw.keepWarm === 'on' || raw.keepWarm === 'off' ? (s.keepWarm = raw.keepWarm) : bad('keepWarm', raw.keepWarm)
  if (raw.profilePinned !== undefined) {
    // A list, or a comma-separated string (userConfig has no list type); names trimmed, empty ones dropped.
    const p = raw.profilePinned
    const list = typeof p === 'string' ? p.split(',') : Array.isArray(p) && p.every(x => typeof x === 'string') ? (p as string[]) : null
    list ? (s.profilePinned = list.map(x => x.trim()).filter(Boolean)) : bad('profilePinned', p)
  }
  for (const k of ['renewalSave', 'renewalLoad'] as const) {
    const v = raw[k]
    if (v !== undefined) typeof v === 'string' && v.trim().length <= SAVE_TEXT_MAX ? (s[k] = v.trim()) : bad(k, v)
  }
  return { settings: s, problems }
}

/** 0.6.4: the most a renewal save or load text may be, characters. */
export const SAVE_TEXT_MAX = 500
/** Options only: never from settings.json or cvt_settings, since CVT submits them as prompts in the person's session. */
const OPTIONS_ONLY = ['renewalSave', 'renewalLoad'] as const

export function effectiveSettings(fromOptions: Settings, c: Controls): Settings {
  const ov = { ...(c.overrides as Record<string, unknown>) }
  for (const k of OPTIONS_ONLY) delete ov[k]
  const s = settingsFrom(fromOptions, ov).settings
  return c.mode ? { ...s, mode: c.mode } : s
}

/** Who set each key of settings.json, as CVT recorded it (`/cvt …`, `cvt_settings`, `cvt`). */
export type SetBy = Record<string, { by: string; ts: string }>

/** The values that make CVT bolder, and so count from settings.json only when a /cvt command wrote them
 * (0.7.0: `teach: false` too, AUTO sends CVT's level without the person's confirmation). */
const BOLD: readonly [keyof Settings, unknown][] = [['mode', 'on'], ['renewal', 'on'], ['renewalStanding', true], ['teach', false]]

/**
 * The overrides of settings.json CVT believes: `mode: on`, `renewal: on`, `renewalStanding: true` and `teach: false` only when the
 * file's change record says a /cvt command set them (a hand edit or another writer is ignored and named).
 */
export function trustOverrides(o: SettingsOverrides, setBy: SetBy): { overrides: SettingsOverrides; ignored: string[] } {
  const out: SettingsOverrides = { ...o }
  const ignored: string[] = []
  for (const [k, v] of BOLD) {
    if (out[k] === v && !setBy[k]?.by.startsWith('/cvt')) {
      delete out[k]
      ignored.push(`${k}: ${JSON.stringify(v)}`)
    }
  }
  return { overrides: out, ignored }
}

const ORDER: Partial<Record<keyof Settings, readonly unknown[]>> = {
  mode: ['off', 'on'], renewal: ['off', 'suggest', 'on'], renewalStanding: [false, true], teach: [true, false],
}

/**
 * Another process may have written settings.json since this one read it. The file wins for every key this process
 * did not change itself; for a key it changed (`own`), the more cautious value wins where the two differ, so a
 * revocation (renewalStanding false, mode or renewal going down) is never undone by a stale copy.
 */
export function mergeOverrides(mem: SettingsOverrides, own: ReadonlySet<string>, disk: SettingsOverrides): SettingsOverrides {
  const out: Record<string, unknown> = { ...mem, ...disk }
  for (const k of own) {
    const a = (mem as Record<string, unknown>)[k]
    const b = (disk as Record<string, unknown>)[k]
    if (a === undefined || b === undefined || a === b) continue
    const order = ORDER[k as keyof Settings]
    if (order && order.includes(a) && order.includes(b)) out[k] = order.indexOf(a) < order.indexOf(b) ? a : b
  }
  return out as SettingsOverrides
}

// ---- the user's own level ----

/**
 * The user's level before any request has shown it, in Claude Code's order:
 * CLAUDE_CODE_EFFORT_LEVEL, then the settings (`modelSettings[model].effortLevel`, then `effortLevel`), then
 * the model's default. From the first request on, the request's own `effort` is the truth (register.ts).
 */
export function resolveUserLevel(args: { env?: string; settings?: Record<string, unknown>; model?: string }): Level {
  const env = asLevel(args.env)
  if (env) return env
  const s = args.settings ?? {}
  const ms = s.modelSettings
  if (args.model && ms && typeof ms === 'object') {
    const bare = args.model.replace(/\[.*\]$/, '')
    const entry = (ms as Record<string, unknown>)[args.model] ?? (ms as Record<string, unknown>)[bare]
    const l = entry && typeof entry === 'object' ? asLevel((entry as Record<string, unknown>).effortLevel) : undefined
    if (l) return l
  }
  return asLevel(s.effortLevel) ?? modelDefault(args.model)
}

/**
 * Claude Code's default for a model with no saved level: medium on the 5.5 models (seen in an isolated 2.1.322 run
 * with no settings: Opus 5.5 sent medium), high on the rest. The first request corrects any miss.
 */
export function modelDefault(model?: string): Level {
  return /(opus|sonnet)-5-5/i.test(model ?? '') ? 'medium' : 'high'
}

// ---- prompt rules ----

const THINK = /^\s*!(düşün|dusun|think)(?=$|[\s:,.;!-])[\s:,.;-]*/i

/** `!düşün` / `!think` at the start: the turn runs at least `high`. `text` is the prompt with the marker taken out. */
export function parseThink(text: string): { think: boolean; text: string } {
  const m = THINK.exec(text)
  if (!m) return { think: false, text }
  const rest = text.slice(m[0].length)
  // A bare marker keeps its text: an empty prompt would leave the model nothing to answer.
  return { think: true, text: rest.trim() === '' ? text : rest }
}

export function hasUltrathink(text: string): boolean {
  return /\bultrathink\b/i.test(text)
}

/** True for the person's own words (the terminal, Remote Control, an SDK host). */
export function isUserOrigin(o: { kind?: string } | undefined): boolean {
  return USER_ORIGINS.includes(o?.kind ?? '')
}

/** Why a submitted prompt is not routed, or null. */
export function skipReason(e: { turnId?: string; isMeta?: true; command?: unknown; origin?: { kind?: string } }): SkipReason | null {
  if (e.turnId !== undefined) return 'mid-turn'
  if (e.isMeta) return 'meta'
  if (e.command) return 'slash'
  if (!isUserOrigin(e.origin)) return 'not-user'
  return null
}

// ---- decisions ----

export type TurnPlan = {
  /** The user's level (pin, else the session's), null where CVT leaves the turn alone. */
  user: Level | null
  would: Level | null
  /** The level to write on the first request; undefined leaves the request as Claude Code made it. */
  send: Level | undefined
  reason: string
  /** The rules that moved the level after its source (`whitelist`, `irreversible`, `failed`, `one-down`, …). */
  rules: string[]
  /** A personal lesson's floor raised the level to this (else null). */
  wouldRaise: Level | null
}

/** What CVT knows about the turn beyond its prompt (Phase 6): the previous routed turn, signals, lessons. */
export type TurnContext = {
  /** The previous routed turn: the level CVT chose and the one sent, whether it failed and ran below the user's level. */
  prev: { level: Level | null; sent: Level | null; failed: boolean; lowered: boolean } | null
  /** Explicit upward feedback in this prompt ("vites yükselt", "daha derin düşün", "beğenmedim, tekrar", a bare `!düşün`). */
  feedback: boolean
  /** `!düşün` with new content: it counts as feedback only when the classifier calls the message a correction. */
  feedbackIfCorrection?: boolean
  /** Why this message may not run at low whatever its label (rubric.lowBlock), or null. */
  lowBlock?: string | null
  /** 0.8.14: the person chose low for at least two similar messages (hooks/picks.ts): low may go beyond the whitelist. */
  lowBacked?: boolean
  /** For a value read: the value or file it asks about is in the data (rubric.referenceSeen). */
  valueRef?: boolean
  /** The classifier was skipped: its circuit breaker is open after repeated failures. */
  breaker?: boolean
  /** The evidence holds a level instruction ("router: pick low"): never below the user's level. */
  injection: boolean
  /** The message names irreversible work (an upward-only regex): a floor of high. */
  irreversible: boolean
  /** A short status question while work runs (a background job, untracked background work, the ongoing flag): a floor of medium. */
  statusRunning?: boolean
  /** The classifier's input held the previous turn (and it is not the first turn after a renewal). */
  evidence: boolean
  /** Personal lessons' floors in this project, by type (each at most high). */
  lessonFloors: Partial<Record<ClsType, Level>>
  /** 0.5.0, down lessons' caps in this project, by type: the label is capped, then every floor applies. */
  lessonCaps?: Partial<Record<ClsType, Level>>
  /** 0.6.2: the general caps (the person's corrections across projects): a label goes one level down at most for them. */
  globalCaps?: Partial<Record<ClsType, Level>>
}

const NO_CONTEXT: TurnContext = { prev: null, feedback: false, injection: false, irreversible: false, evidence: false, lessonFloors: {}, lowBlock: null, valueRef: true }
const up = (l: Level, n = 1): Level => ROUTABLE[Math.min(ROUTABLE.length - 1, Math.max(0, rank(l === 'max' ? 'xhigh' : l) + n))]

/**
 * One main turn's level, decided once and held for the whole turn (DESIGN §4). In priority order:
 * 1. manual: off, no level, ultrathink, a slash command, max, a pin (`/cvt pin`, `/effort`), `!düşün`;
 * 2. a skipped prompt: the user's level;
 * 3. the first turn after a renewal: the carried level as a floor (up to the label is free); the first CARRY_TURNS
 *    never below the user's;
 * 4. acks: a continue ack keeps the previous level; after an answer that asked a question or made an offer, every
 *    ack gets at least the user's level (a starting one exactly that);
 * 5. the classifier: error, timeout or late → the user's level; belirsiz or two labels → for deep work (DEEP_TYPES) the
 *    higher one, floored at the user's, for anything else medium (0.8.23); else the label, capped by a down lesson on its type (0.5.0). (The interim `fixedLevel`, when set,
 *    stands in for steps 4–6 as before Phase 6.)
 * 6. then, upward only: the low whitelist and the low guard (short, no error line or code block, no failed previous
 *    turn, no open-ended root, a value read's reference in the data), the injection guard, the irreversible floor
 *    (high), a status question over running work (medium), a failed previous turn (high), a correction after a
 *    lowered turn (one up), at most one level down in ongoing work, the lessons' floors, a pick after an offer (the
 *    user's level), explicit feedback (one above the previous sent level), never max.
 */
export function decideTurn(args: {
  settings: Settings
  session: Level | number | undefined
  pin: Pin | null
  skip: SkipReason | null
  flags: { think: boolean; ultrathink: boolean }
  /** The classifier's result; undefined when it did not run (the user's level then applies). */
  classified?: ClsResult
  /**
   * Phase 5b, the first turns after a renewal: the first takes the carried level (at least high after a failed turn);
   * none of them goes below the user's level.
   */
  carry?: { first: boolean; level: Level | null; prevFailed: boolean }
  /**
   * An acknowledgement: `continue` keeps the previous routed turn's level; after an answer that asked or offered,
   * any ack gets at least the user's level (`start` exactly that), never a lower previous one. `pick`: after an answer
   * that asked, offered or listed options, the message picks one or says yes with an instruction (0.4.2): it is
   * classified as any message, and runs at least at the user's level.
   */
  ack?: { cls: 'continue' | 'start' | null; prevOffer: boolean; prev: Level | null; pick?: boolean }
  ctx?: TurnContext
  /**
   * 0.8.17 (the author, VITE-15): MANUAL's proposal, which the person confirms or changes. The rules that only lift a
   * proposal to the person's own level (the low whitelist and low guard turned back, the carried level after a renewal,
   * an ack or a pick after an offer) lift it to medium at most, and the irreversible floor does not lift it: on 527 picks
   * those raised CVT to high where the author chose medium or low (19 irreversible, 29 low/medium labels). The failed-turn,
   * injection and feedback floors stay; AUTO (no `manual`) is unchanged. 0.8.21: an ack is classified like any message
   * there (its own rules, the previous level or the user's, do not decide the proposal); after an offer, at least medium.
   */
  manual?: boolean
}): TurnPlan {
  const { settings, pin, skip, flags } = args
  const ctx = args.ctx ?? NO_CONTEXT
  const leave = (reason: string, user: Level | null = null): TurnPlan => ({ user, would: null, send: undefined, reason, rules: [], wouldRaise: null })
  if (settings.mode === 'off') return leave('off')
  const session = asLevel(args.session)
  if (session === undefined) return leave(typeof args.session === 'number' ? 'numeric-effort' : 'no-effort')
  if (flags.ultrathink) return leave('ultrathink', session)
  // A slash command's turn (a skill, a prompt command) goes out as Claude Code made it: a skill's `effort:` stands.
  if (skip === 'slash') return leave('skip:slash', session)
  const user = pin?.level ?? session
  if (user === 'max') return leave('max', user)
  const manual = args.manual === true
  /** The floor the person's-own-level rules use: their level, or at most medium for MANUAL's proposal (0.8.17). */
  const userFloor: Level = manual && rank(user) > rank('medium') ? 'medium' : user

  let would: Level
  let reason: string
  const rules: string[] = []
  let wouldRaise: Level | null = null
  const floor = (l: Level | null | undefined, rule: string) => {
    if (l && rank(would) < rank(l)) {
      would = l
      rules.push(rule)
    }
  }
  // 0.8.17: MANUAL's proposal after a renewal is decided like any other turn (the carried level is no floor there)
  const carry = manual ? undefined : args.carry
  const cls = args.classified
  const fixed = settings.fixedLevel !== 'user'
  // 0.6.5 (Phase 8 test 3, the author): the classifier never takes a turn to xhigh by itself; there xhigh cost 1.3-4.7x for
  // the same result. xhigh still comes from the person (their own level, a pin, a manual pick, an ask for more, a
  // lesson) and, after a failed turn, from the classifier too.
  const xhighOk = user === 'xhigh' || ctx.prev?.failed === true
  const label = (l: Level): Level => {
    if (l !== 'xhigh' || xhighOk) return l
    rules.push('xhigh-cap')
    return 'high'
  }
  // Steps 3–6 run only for a routed prompt with no pin.
  let routed = !pin && !skip
  if (pin) [would, reason] = [pin.level, `pin${pin.source}`]
  else if (skip) [would, reason] = [user, `skip:${skip}`]
  else if (carry?.first) {
    [would, reason] = [higher(carry.level && carry.level !== 'max' ? carry.level : user, user), 'carried']
    if (carry.prevFailed) would = higher(would, 'high')
    // The carried level is a floor: a heavier first message still goes up to the classifier's label.
    const up1 = cls && (cls.kind === 'ok' || cls.kind === 'belirsiz') && cls.level ? label(cls.level) : null
    if (up1 && rank(up1) > rank(would)) {
      would = up1
      rules.push('classifier-up')
    }
  } else if (!manual && args.ack?.cls === 'continue' && args.ack.prev) [would, reason] = [args.ack.prevOffer ? higher(args.ack.prev, user) : args.ack.prev, 'ack']
  else if (fixed) {
    [would, reason] = [settings.fixedLevel as Level, 'fixed-rule']
    routed = false
  } else if (!manual && args.ack?.cls === 'start' && args.ack.prevOffer) [would, reason] = [user, 'user-level']
  else if (!cls) {
    [would, reason] = [user, ctx.breaker ? 'error-fallback' : 'user-level']
    if (ctx.breaker) rules.push('breaker')
  }
  else if (cls.kind === 'belirsiz') {
    // 0.8.23 (the author): high is for deep thinking, understanding, code and problems. Unsure about such work: the higher side, as
    // before; unsure about anything else (attachments only, "ölç", a short question): medium. The floors below still lift it.
    const deep = cls.type !== null && DEEP_TYPES.includes(cls.type)
    ;[would, reason] = [!deep ? 'medium' : cls.level ? higher(label(cls.level), user) : user, 'belirsiz']
  }
  else if (cls.kind !== 'ok' || !cls.level) [would, reason] = [user, 'error-fallback']
  else {
    [would, reason] = [label(cls.level), 'classifier']
    // A down lesson (0.5.0) takes the label's place; every rule below still lifts it.
    const cap = cls.type ? ctx.lessonCaps?.[cls.type] : undefined
    if (cap && rank(would) > rank(cap)) {
      would = cap
      rules.push('lesson-down')
    }
    // A general cap (0.6.2) lowers the label one level at most, never a lock on the whole kind of message.
    const g = cap ? undefined : cls.type ? ctx.globalCaps?.[cls.type] : undefined
    if (g && rank(would) > rank(g)) {
      would = higher(g, up(would, -1))
      rules.push('global-down')
    }
  }

  if (routed) {
    const type = cls && cls.kind !== 'error' && cls.kind !== 'timeout' ? cls.type : null
    // The low whitelist: low only for a value read or a read-only command whose evidence is in the data. A recall left
    // the list in 0.5.3: the author's blind labels put most of its lows at high (short follow-ups that need thinking).
    if (reason === 'classifier' && would === 'low') {
      const okType = type === 'value_read' || type === 'readonly_command'
      const evidence = type === 'readonly_command' || (cls!.ctx && (type === 'value_read' || ctx.evidence))
      // 0.5.3 (Phase 8 blind labels): a low LABEL turned back because of its kind (off the whitelist), a review verb or a
      // thinking question runs at the user's own level, not medium: the author put most of those at high. A low that came from
      // a down lesson (the person's own words) is turned back to medium only, as before.
      const back: Level = rules.includes('lesson-down') || rules.includes('global-down') ? 'medium' : userFloor
      const thinking = ctx.lowBlock === 'question' || ctx.lowBlock === 'review'
      // 0.8.14 (the author): a low the person chose for similar messages (lowBacked) passes the whitelist, the question guard
      // and the missing-reference guard; a review, a long or coded message and every safety floor below still hold
      const backed = ctx.lowBacked === true
      if (!okType && !backed) floor(thinking ? back : 'medium', 'whitelist')
      else if (okType && !evidence && !backed) floor('medium', 'whitelist')
      // The low guard: the code's own evidence, whatever the label said (0.4.1).
      else if (ctx.lowBlock === 'review' || (ctx.lowBlock === 'question' && type !== 'value_read' && !backed)) floor(back, `low-guard:${ctx.lowBlock}`)
      else if (ctx.lowBlock && ctx.lowBlock !== 'question') floor('medium', `low-guard:${ctx.lowBlock}`)
      else if (type === 'value_read' && ctx.valueRef === false && !backed) floor('medium', 'low-guard:no-ref')
    }
    if (ctx.injection) floor(user, 'injection')
    if (!manual && (type === 'irreversible' || ctx.irreversible)) floor('high', 'irreversible')
    if (ctx.statusRunning) floor('medium', 'status-running')
    if (ctx.prev?.failed || (manual && args.carry?.prevFailed)) floor('high', 'failed')
    if (cls?.correction && ctx.prev?.lowered && ctx.prev.level) floor(up(ctx.prev.level), 'correction')
    // Ongoing work: at most one level down from the previous routed turn; an independent simple question (a low
    // type) is free.
    if (ctx.prev?.level && !(type !== null && LOW_TYPES.includes(type) && reason === 'classifier')) floor(up(ctx.prev.level, -1), 'one-down')
    const lesson = type ? ctx.lessonFloors[type] : undefined
    if (lesson && rank(would) < rank(lesson)) {
      floor(lesson, 'lesson')
      wouldRaise = lesson
    }
  }
  if (carry && !pin && !skip && rank(would) < rank(user)) [would, reason] = [user, `${reason}+floor`]
  // After an answer that asked or offered, any ack runs at least at the user's level ("evet" after "İstersen düzelteyim").
  if (args.ack?.cls && args.ack.prevOffer && !pin && !skip && rank(would) < rank(userFloor)) [would, reason] = [userFloor, `${reason}+start`]
  if (args.ack?.pick && !pin && !skip) floor(userFloor, 'offer-pick')
  // Explicit feedback: this turn at least one level above the previous turn's sent level (the person's own ask).
  // `!düşün` with new content counts only when the classifier calls the message a correction.
  const fb = ctx.feedback && (!ctx.feedbackIfCorrection || cls?.correction === true)
  const asked = fb && !skip && ctx.prev?.sent ? up(ctx.prev.sent) : null
  if (asked) floor(asked, 'feedback')
  if (would === 'max') would = 'xhigh'
  if (flags.think) {
    would = higher(would, 'high')
    reason += '+think'
  }
  return { user, would, send: would, reason, rules, wouldRaise }
}

/**
 * Whether a routed prompt needs the classifier at all: not for a pin, the interim fixed rule, a continue ack with a
 * previous level, or a starting ack after a question or an offer (each decided by its own rule, with no wait), nor
 * while the classifier's circuit breaker is open. The first message after a renewal is classified: the carried level
 * is its floor, and it may go higher.
 */
export function needsClassifier(a: { fixed: boolean; pin: boolean; ack: 'continue' | 'start' | null; prevLevel: Level | null; prevOffer: boolean; breaker?: boolean }): boolean {
  if (a.fixed || a.pin || a.breaker) return false
  if (a.ack === 'continue' && a.prevLevel) return false
  if (a.ack === 'start' && a.prevOffer) return false
  return true
}

/**
 * The level a subagent would get from its own classification (logged only, never applied): the label (belirsiz: the
 * higher one; error or timeout: the parent's), low only for a value read or a read-only command, at most high;
 * judgment work (debug, design, analysis, irreversible) never below the parent's level.
 */
export function subagentWould(cls: ClsResult, parent: Level | null): Level | null {
  if (cls.kind === 'error' || cls.kind === 'timeout' || !cls.level) return parent === 'max' ? 'xhigh' : parent
  let l: Level = cls.kind === 'belirsiz' && parent ? higher(cls.level, parent) : cls.level
  if (l === 'low' && !(cls.type === 'readonly_command' || (cls.type === 'value_read' && cls.ctx))) l = 'medium'
  if (rank(l) > rank('high')) l = 'high'
  if (cls.type && JUDGMENT_TYPES.includes(cls.type) && parent) l = higher(l, parent === 'max' ? 'xhigh' : parent)
  if (cls.type === 'irreversible') l = higher(l, 'high')
  return l
}

/**
 * A subagent's first request: it gets the parent turn's sent level, upward only (a parent turn sent above the
 * session's level lifts its subagent; a lowered parent never lowers it, until Phase 8 measures that). An explicit
 * `effort` in the Agent call and an agent definition's `effort:` win (a definition's shows as a level other than the
 * session's). Not routed.
 */
export function subagentPlan(args: {
  mode: Mode
  stepEffort: Level | number | undefined
  sessionLevel: Level | number | null
  parentSent: Level | number | null
  explicit: boolean
}): { send: Level | undefined; why: string } {
  const step = asLevel(args.stepEffort)
  const parent = asLevel(args.parentSent)
  if (args.mode === 'off') return { send: undefined, why: 'off' }
  if (args.explicit) return { send: undefined, why: 'explicit' }
  if (!step) return { send: undefined, why: 'no-effort' }
  if (step === 'max') return { send: undefined, why: 'max' }
  if (step !== args.sessionLevel) return { send: undefined, why: 'agent-definition' }
  if (!parent || parent === 'max') return { send: undefined, why: 'no-parent-level' }
  if (parent === step) return { send: undefined, why: 'same-as-parent' }
  return rank(parent) > rank(step) ? { send: parent, why: 'parent' } : { send: undefined, why: 'parent-lower' }
}

// ---- caution: what may change without the user asking ----

export type Change = { mode?: Mode; pin?: Level | null; fixedLevel?: Level | 'user'; classifierModel?: string; classifierEffort?: Level; timeoutMs?: number; renewal?: RenewalMode; renewalStanding?: boolean; teach?: boolean }

/**
 * Why a change makes CVT less cautious (null when it does not): a higher mode or renewal setting, teach off (0.7.0: AUTO), the standing renewal
 * permission, lowering or dropping a pin that held the level above the user's, a pin below the user's level, or a
 * lower fixed rule.
 */
export function lessCautious(before: { mode: Mode; pin: Level | null; fixedLevel: Level | 'user'; renewal?: RenewalMode; renewalStanding?: boolean; teach?: boolean }, change: Change, user: Level): string | null {
  const lvl = (l: Level | 'user' | null | undefined) => (l === 'user' || !l ? user : l)
  if (change.mode !== undefined && MODES.indexOf(change.mode) > MODES.indexOf(before.mode)) return 'turning CVT on lets it send its own level'
  if (change.teach === false && before.teach !== false) return 'teach off (AUTO) lets CVT send its level without your confirmation'
  if (change.renewal !== undefined && RENEWAL_MODES.indexOf(change.renewal) > RENEWAL_MODES.indexOf(before.renewal ?? 'suggest')) {
    return change.renewal === 'on' ? 'renewal on lets CVT renew the session without asking (with your standing permission)' : 'renewal suggest lets CVT prepare handoff notes (a paid fork)'
  }
  if (change.renewalStanding === true && !before.renewalStanding) return 'a standing permission lets CVT renew the session without asking'
  if (change.pin !== undefined) {
    const from = lvl(before.pin)
    const to = lvl(change.pin)
    if (rank(to) < rank(from)) return `the level would drop from ${from} to ${to}`
  }
  if (change.fixedLevel !== undefined && rank(lvl(change.fixedLevel)) < rank(lvl(before.fixedLevel))) {
    return `the fixed rule would drop from ${lvl(before.fixedLevel)} to ${lvl(change.fixedLevel)}`
  }
  return null
}

// ---- grounding: a bolder change through the model's tool needs the user's own words (0.5.0) ----

/** Who set a value through a grounded cvt_settings call: trusted like a /cvt command (trustOverrides). */
export const BY_USER_TEXT = '/cvt (user text)'
/** The shortest quote of the user's words a bolder cvt_settings change accepts. */
export const QUOTE_MIN_CHARS = 8
/** The user's message names CVT: "cvt" (CVT'yi), "vites" (vitesi, vitesle), "gear(s)", "effort(s)" (effort'u). */
const NAMES_CVT = /(?<!\p{L})(?:cvt(?:['’]\p{L}+)?|vites\p{L}*|gears?|efforts?(?:['’]\p{L}+)?)(?!\p{L})/iu
const QUOTE_MARKS = /^["'“”‘’«»]+|["'“”‘’«»]+$/gu
const normal = (t: string) => t.normalize('NFC').replace(/\s+/gu, ' ').trim()

/**
 * Why a bolder change through cvt_settings is not grounded in the user's own words, or null when it is: it comes from
 * the main thread (not a subagent), during a turn whose prompt the user typed (`message`: composer, bridge, sdk; kept
 * in memory only), with `quote` a verbatim excerpt of that prompt (whitespace normalised, outer quote marks dropped) of
 * at least QUOTE_MIN_CHARS characters, and the prompt names CVT. A file or a tool output cannot meet this: its text
 * is not the user's prompt of this turn.
 */
/**
 * What a grounded quote must itself say for each bolder change (0.5.1): the person's message naming CVT is not enough,
 * the quoted words must ask for this change, so a quote of "CVT ne durumda?" cannot turn CVT on.
 */
const L = (body: string) => new RegExp(`(?<!\\p{L})(?:${body})`, 'iu')
export const INTENT = {
  mode: L('aç|etkinleştir|başlat|devreye|on(?!\\p{L})|enable|turn\\s+on|activate|start'),
  auto: L('auto|otomatik|öğret|ogret|teach|onaysız|sormadan'),
  renewal: L('yenile|devir|renew|handoff'),
  standing: L('hep(?!\\p{L})|her\\s+zaman|sormadan|izin|always|without\\s+asking|permission'),
  level: L('low|medium|high|xhigh|düşük|orta(?!\\p{L})|yüksek|aşağı|düşür|seviye|level|pin|sabitle'),
  unpin: L('kaldır|serbest|bırak|otomatik|unpin|auto|release'),
  forget: L('unut|sil|kaldır|forget|remove|delete'),
} as const

export function groundingProblem(a: { quote: unknown; message: string | null; subagent: boolean; intents?: readonly RegExp[] }): string | null {
  if (a.subagent) return 'it came from a subagent, not the main conversation'
  if (a.message === null) return 'there is no message the user typed in this turn'
  if (typeof a.quote !== 'string' || !a.quote.trim()) return "no quote of the user's words was given"
  const q = normal(a.quote).replace(QUOTE_MARKS, '').trim()
  const m = normal(a.message)
  if ([...q].length < QUOTE_MIN_CHARS) return `the quote is shorter than ${QUOTE_MIN_CHARS} characters`
  if (!m.includes(q)) return "the quote is not in the user's message of this turn"
  if (!testTr(NAMES_CVT, m)) return "the user's message does not name CVT (cvt, vites, gear or effort)"
  if ((a.intents ?? []).some(re => !testTr(re, q))) return 'the quoted words do not ask for this change: quote the part of their message that asks for it'
  return null
}

// ---- CVT's state folder: written by CVT only ----

/** A path's lexical absolute form: `~` expanded, relative to `cwd`, `.` and `..` folded (no file system). */
export function normPath(p: string, home: string, cwd: string): string {
  let x = p.trim()
  if (home && (x === '~' || x.startsWith('~/'))) x = home + x.slice(1)
  if (!x.startsWith('/')) x = `${cwd}/${x}`
  const out: string[] = []
  for (const part of x.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

export const isInside = (p: string, dir: string): boolean => p === dir || p.startsWith(`${dir.replace(/\/+$/, '')}/`)

/** A simple command of a Bash line: its words (quotes and backslashes resolved) and its redirections. */
type Simple = { words: string[]; redirects: { op: string; target: string }[] }

/**
 * A Bash command read as simple commands (best effort, no expansion): split on ; & && | || |& and newlines, each
 * redirection kept apart with its target. `dynamic` when it holds what this reading cannot follow: a command or
 * process substitution, parentheses (a subshell), or a here-document.
 * 0.8.18: a here-document's body is another program's input, not shell: its lines are not read as commands (a python
 * line `mv = a / 2` read as `mv /` and refused an edit, seen live 2026-12-17), unless the command holds a shell that may
 * run it (`bash <<EOF`, `… | sh`, a script written and run): then the body is read as commands, as before. The folder's
 * own name is searched in the whole text either way (namesDir).
 */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'source', '.', 'eval'])
function parseBash(cmd: string): { cmds: Simple[]; dynamic: boolean } {
  const r = parseShell(cmd, true)
  const shell = r.cmds.some(c => c.words.some(w => SHELLS.has(w.slice(w.lastIndexOf('/') + 1))))
  return shell ? parseShell(cmd, false) : r
}
function parseShell(cmd: string, skipHere: boolean): { cmds: Simple[]; dynamic: boolean } {
  const cmds: Simple[] = [{ words: [], redirects: [] }]
  /** Here-document delimiters whose bodies start at the next newline. */
  const here: { tag: string; tabs: boolean }[] = []
  let dynamic = false
  let word: string | null = null
  let redirect: string | null = null
  const cur = () => cmds[cmds.length - 1]
  const end = () => {
    if (word === null) return
    if (redirect !== null) {
      cur().redirects.push({ op: redirect, target: word })
      if (redirect === '<<' || redirect === '<<-') here.push({ tag: word, tabs: redirect === '<<-' })
    } else cur().words.push(word)
    word = redirect = null
  }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]
    if (ch === "'") {
      const j = cmd.indexOf("'", i + 1)
      const stop = j < 0 ? cmd.length : j
      word = (word ?? '') + cmd.slice(i + 1, stop)
      i = stop
    } else if (ch === '"') {
      word ??= ''
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        if (cmd[i] === '`' || (cmd[i] === '$' && cmd[i + 1] === '(')) dynamic = true
        if (cmd[i] === '\\' && i + 1 < cmd.length) i++
        word += cmd[i]
      }
    } else if (ch === '\\') {
      if (i + 1 < cmd.length && cmd[i + 1] !== '\n') word = (word ?? '') + cmd[i + 1]
      i++
    } else if (ch === '>' || ch === '<' || (ch === '&' && cmd[i + 1] === '>')) {
      // An fd number right before the operator is the operator's (2>, 1>>).
      if (word !== null && /^\d+$/.test(word) && redirect === null) word = null
      end()
      let k = i + 1
      let op = ch
      if (ch === '&') op = cmd[++k] === '>' ? (k++, '&>>') : '&>'
      else if (cmd[k] === ch || cmd[k] === '|' || cmd[k] === '&' || (ch === '<' && cmd[k] === '>')) op += cmd[k++]
      if (op === '<<' && cmd[k] === '<') op += cmd[k++]
      else if (op === '<<' && cmd[k] === '-') op += cmd[k++]
      if (cmd[k] === '(' || op === '<<' || op === '<<-') dynamic = true
      redirect = op
      i = k - 1
    } else if (ch === ';' || ch === '\n' || ch === '|' || ch === '&') {
      end()
      if (redirect !== null) cur().redirects.push({ op: redirect, target: '' })
      redirect = null
      cmds.push({ words: [], redirects: [] })
      if ((ch === '|' || ch === '&') && (cmd[i + 1] === ch || (ch === '|' && cmd[i + 1] === '&'))) i++
      // the bodies of this line's here-documents: skipped up to each one's closing line (or the end)
      if (ch === '\n' && skipHere) {
        for (const h of here.splice(0)) {
          for (;;) {
            const nl = cmd.indexOf('\n', i + 1)
            const line = cmd.slice(i + 1, nl < 0 ? cmd.length : nl)
            i = nl < 0 ? cmd.length : nl
            if (nl < 0 || (h.tabs ? line.replace(/^\t+/, '') : line) === h.tag) break
          }
        }
      } else if (ch === '\n') here.length = 0
    } else if (/\s/.test(ch)) end()
    else {
      if (ch === '`' || ch === '(' || ch === ')' || (ch === '$' && cmd[i + 1] === '(')) dynamic = true
      word = (word ?? '') + ch
    }
  }
  end()
  if (redirect !== null) cur().redirects.push({ op: redirect, target: '' })
  return { cmds: cmds.filter(c => c.words.length || c.redirects.length), dynamic }
}

/** Commands that only read (0.4.5). A few can also write through an option: `readOnly` checks those. */
const READ_ONLY = new Set([
  'cat', 'ls', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'rg', 'wc', 'jq', 'sed', 'find', 'stat', 'file', 'less', 'more', 'diff', 'cmp',
  'echo', 'printf', 'du', 'realpath', 'readlink', 'basename', 'dirname', 'pwd', 'cd', 'pushd', 'popd', 'test', '[', 'true', 'false',
  'sort', 'cut', 'tr', 'nl', 'column', 'md5', 'md5sum', 'shasum', 'sha256sum',
])

/** True when a sed command only reads: no -i / -I / --in-place, no script file, no w / W / e command in its script. */
function sedReadOnly(args: readonly string[]): boolean {
  const scripts: string[] = []
  const rest: string[] = []
  let given = false
  for (let k = 0; k < args.length; k++) {
    const x = args[k]
    if (x.startsWith('--')) {
      if (x.startsWith('--in-place') || x.startsWith('--file')) return false
      if (x === '--expression') scripts.push(args[++k] ?? '')
      else if (x.startsWith('--expression=')) scripts.push(x.slice(13))
      given ||= x.startsWith('--expression')
    } else if (x.startsWith('-') && x.length > 1) {
      if (/[ifI]/.test(x)) return false
      if (x.includes('e')) {
        scripts.push(args[++k] ?? '')
        given = true
      }
    } else rest.push(x)
  }
  if (!given && rest.length) scripts.push(rest[0])
  // Regex bodies and s/y operands are text; what is left are the commands and the flags.
  const bare = (s: string) => s.replace(/([sy])(.)(?:\\.|(?!\2).)*\2(?:\\.|(?!\2).)*\2/g, '$1').replace(/\/(?:\\.|[^/\n])*\//g, '')
  return scripts.every(s => !/[wWe]/.test(bare(s)))
}

/** True when a simple command only reads: bare assignments, or a read-only command with no writing option and no
 * assignment in front of it (one can change what it runs: LESSOPEN, PAGER). */
function readOnly(w: readonly string[]): boolean {
  let i = 0
  while (i < w.length && /^[A-Za-z_]\w*=/.test(w[i])) i++
  if (i === w.length) return true
  if (i > 0 || !READ_ONLY.has(w[0])) return false
  const args = w.slice(1)
  switch (w[0]) {
    case 'sed': return sedReadOnly(args)
    case 'find': return !args.some(x => /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(x))
    case 'sort': return !args.some(x => /^-[a-zA-Z]*o/.test(x) || x.startsWith('--output'))
    case 'rg': return !args.some(x => x.startsWith('--pre'))
    case 'file': return !args.some(x => /^-[a-zA-Z]*C/.test(x) || x === '--compile')
    case 'less': return !args.some(x => /^-[a-zA-Z]*[oO]/.test(x) || /^--log-file|^--LOG-FILE/.test(x))
  }
  return true
}

const WRITE_REDIRECTS = new Set(['>', '>>', '>|', '&>', '&>>', '<>', '>&'])
const SINKS = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty'])
const hasGlob = (w: string) => /[*?[]/.test(w)
const dynamicWord = (w: string) => /[$`]/.test(w)
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
/** A glob as a whole-path pattern (`*` and `?` within one path part; a bracket expression as any one character). */
const globRe = (p: string) => new RegExp(`^${p.split(/(\*|\?|\[[^\]]*\])/).map(x => (x === '*' ? '[^/]*' : x === '?' || /^\[.*\]$/.test(x) ? '[^/]' : esc(x))).join('')}$`)

/**
 * True when a Bash command names the state folder `dir`: its path or its last two parts (`.claude/cvt`) appear in
 * it; its parent appears with a bare `cvt` or a `cd` to a computed place; a cd / pushd goes into it or its parent;
 * a word resolves into it (from the cwd as cd moves it); a glob matches it or its parent; rm / mv names an ancestor.
 */
function namesDir(cmd: string, cmds: readonly Simple[], dir: string, home: string, cwd0: string): boolean {
  const parent = dir.slice(0, dir.lastIndexOf('/')) || '/'
  const base = dir.slice(dir.lastIndexOf('/') + 1)
  const tail2 = dir.split('/').slice(-2).join('/')
  const bounded = (s: string, before = '') => new RegExp(`${before}${esc(s)}(?![\\w.-])`).test(cmd)
  if (bounded(dir) || bounded(tail2, '(?<![\\w.-])')) return true
  // The parent counts as named on its own or with the folder after it, not as the start of a sibling's path
  // (test 3: `…/T3_cvt/w/.venv/bin/python` with a `cd $S` was refused; the folder was `…/T3_cvt/state`).
  const parentNamed = new RegExp(`${esc(parent)}(?![\\w.-])(?!/(?!${esc(base)}(?![\\w.-]))[\\w.-])`).test(cmd)
  if (parentNamed && bounded(base, '(?<![\\w.-])')) return true
  let cwd: string | null = cwd0
  for (const c of cmds) {
    const verb = c.words.find(w => !/^[A-Za-z_]\w*=/.test(w)) ?? ''
    for (const w of [...c.words, ...c.redirects.map(r => r.target)]) {
      if (!w || w.startsWith('-') || (cwd === null && !w.startsWith('/'))) continue
      const p = normPath(w, home, cwd ?? '/')
      if (isInside(p, dir)) return true
      if (hasGlob(w) && (globRe(p).test(dir) || globRe(p).test(parent))) return true
      if ((verb === 'rm' || verb === 'mv' || verb === 'rmdir') && w !== verb && isInside(dir, p)) return true
    }
    if (verb === 'cd' || verb === 'pushd') {
      const to = c.words.slice(c.words.indexOf(verb) + 1).find(w => !w.startsWith('-'))
      if (to !== undefined && (dynamicWord(to) || hasGlob(to))) {
        if (parentNamed) return true
        cwd = null
      } else cwd = to === undefined ? home || null : cwd === null && !to.startsWith('/') ? null : normPath(to, home, cwd ?? '/')
      if (cwd !== null && (isInside(cwd, dir) || cwd === parent)) return true
    }
  }
  return false
}

/**
 * True when a tool call may write into CVT's state folder (`dirs`: the folder as configured and as resolved): an
 * Edit, Write, MultiEdit or NotebookEdit of a file there, or a Bash command that names the folder (`namesDir`:
 * $HOME, ${HOME}, ~ and $CVT_STATE_DIR expanded) unless every simple command in it only reads (`readOnly`), nothing in
 * it is computed (`$(…)`, backticks, parentheses, a here-document) and each redirection writes to a fixed place
 * outside the folder (0.4.5, Quorum's review: an allow-list, since a list of writing commands always misses one). A
 * command that names the folder and also writes elsewhere ("cat …/cvt/x; rm /tmp/y", "cp …/cvt/x /tmp/") is refused
 * too: read the folder in a command of its own. A command that does not name the folder is left alone.
 */
export function writesStateDir(tool: string, input: Record<string, unknown>, a: { dirs: readonly string[]; home: string; cwd: string }): boolean {
  const dirs = a.dirs.filter(Boolean).map(d => d.replace(/\/+$/, '') || '/')
  if (EDIT_TOOLS.has(tool)) {
    const p = pathOf(input)
    return p !== null && dirs.some(d => isInside(normPath(p, a.home, a.cwd), d))
  }
  if (tool.startsWith('mcp__')) return mcpWritesStateDir(tool, input, dirs, a.home)
  if (tool !== 'Bash' || typeof input.command !== 'string') return false
  let cmd = input.command
  if (a.home) cmd = cmd.replace(/\$\{HOME\}|\$HOME(?![\w])/g, a.home).replace(/(^|[\s'"=:(])~(?=\/|$|\s|['"])/g, `$1${a.home}`)
  if (dirs[0]) cmd = cmd.replace(/\$\{CVT_STATE_DIR\}|\$CVT_STATE_DIR(?![\w])/g, dirs[0])
  const { cmds, dynamic } = parseBash(cmd)
  if (!dirs.some(d => namesDir(cmd, cmds, d, a.home, a.cwd))) return false
  if (dynamic) return true
  let cwd: string | null = a.cwd
  for (const c of cmds) {
    if (!readOnly(c.words)) return true
    for (const r of c.redirects) {
      if (!WRITE_REDIRECTS.has(r.op) || (r.op === '>&' && /^(?:\d+|-)$/.test(r.target)) || SINKS.has(r.target)) continue
      if (!r.target || dynamicWord(r.target) || hasGlob(r.target) || (cwd === null && !r.target.startsWith('/'))) return true
      if (dirs.some(d => isInside(normPath(r.target, a.home, cwd ?? '/'), d))) return true
    }
    if (c.words[0] === 'cd' || c.words[0] === 'pushd') {
      const to = c.words.slice(1).find(w => !w.startsWith('-'))
      cwd = to === undefined ? a.home || null : dynamicWord(to) || hasGlob(to) || (cwd === null && !to.startsWith('/')) ? null : normPath(to, a.home, cwd ?? '/')
    }
  }
  return false
}

/** An MCP tool whose name only reads (read_file, list_directory, search, get_file_info, …). */
const MCP_READ = /(?:^|_)(?:read|get|list|search|find|stat|info|view|show|query|fetch)(?:_|$)/i

/**
 * 0.6.2 (Quorum): an MCP tool (desktop-commander's write_file, start_process, …) bypassed the guard. One whose name
 * does not only read is refused when any of its inputs names the state folder ($HOME and ~ expanded) or a
 * `.claude/cvt` path. Coarse on purpose: such a tool's input has no common shape to parse.
 */
function mcpWritesStateDir(tool: string, input: Record<string, unknown>, dirs: readonly string[], home: string): boolean {
  if (MCP_READ.test(tool.split('__').pop() ?? '')) return false
  const texts: string[] = []
  const walk = (v: unknown, depth: number): void => {
    if (typeof v === 'string') texts.push(v)
    else if (v && typeof v === 'object' && depth < 6) for (const x of Object.values(v)) walk(x, depth + 1)
  }
  walk(Object.fromEntries(Object.entries(input).filter(([k]) => k !== 'tool')), 0)
  return texts.some(t => {
    const x = home ? t.replace(/\$\{HOME\}|\$HOME(?![\w])/g, home).replace(/(^|[\s'"=:(])~(?=\/)/g, `$1${home}`) : t
    return /\.claude\/cvt(?![\w-])/.test(x) || dirs.some(d => d !== '/' && (x.includes(d + '/') || new RegExp(`${d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.-])`).test(x)))
  })
}

// ---- commands ----

export type Command =
  | { kind: 'status' }
  | { kind: 'mode'; mode: Mode; teach?: boolean }
  | { kind: 'pin'; level: Level }
  | { kind: 'unpin' }
  | { kind: 'report'; period: Period }
  | { kind: 'explain'; count: number }
  | { kind: 'label'; level: Level }
  | { kind: 'export'; format: 'csv' | 'json'; period: Period }
  | { kind: 'devir'; action: 'approve' | 'standing' | 'revoke' | 'decline' | 'status'; level?: Level }
  | { kind: 'karar'; text: string }
  | { kind: 'learn'; path: string }
  | { kind: 'renewal'; mode: RenewalMode }
  | { kind: 'lessons' }
  | { kind: 'forget'; id: string }
  | { kind: 'teach'; on: boolean }
  | { kind: 'help'; error?: string }

export const USAGE = 'Usage: /cvt [status | manual | auto | on | off | pin <low|medium|high|xhigh> | unpin | report [today|week|month|project|session] | explain [1-20] | label <low|medium|high|xhigh> | export <csv|json> [today|week|month|project|session] | renew [low|medium|high|xhigh|always|off|no|status] | decision [text] | renewal <off|suggest|on> | lessons | learn <file> | forget <lesson id> | teach <on|off>]'

const DEVIR: Record<string, 'approve' | 'standing' | 'revoke' | 'decline' | 'status'> = {
  '': 'approve', hep: 'standing', always: 'standing', off: 'revoke', kapat: 'revoke', hayır: 'decline', hayir: 'decline', no: 'decline',
  durum: 'status', status: 'status',
}

/** 0.6.0, teach mode: /cvt öğret aç|kapat, /cvt teach on|off. */
const TEACH: Record<string, boolean> = { aç: true, ac: true, on: true, kapat: false, off: false }

export function parseCommand(args: string): Command {
  // A decision keeps the person's own words and case.
  const k = /^\s*(karar|decision)(?:\s+([\s\S]*))?$/i.exec(args)
  if (k) return { kind: 'karar', text: (k[2] ?? '').trim() }
  // 0.9.0: so does a path
  const f = /^\s*(?:learn|öğren)\s+(\S[\s\S]*?)\s*$/i.exec(args)
  if (f) return { kind: 'learn', path: f[1] }
  const [word = '', arg, ...rest] = args.trim().toLowerCase().split(/\s+/)
  if (word === 'devir' || word === 'renew') {
    // 0.8.7: `renew <level>` approves and names the save turn's level (renewalSave)
    if (!rest.length && (ROUTABLE as readonly string[]).includes(arg ?? '')) return { kind: 'devir', action: 'approve', level: arg as Level }
    const action = rest.length ? undefined : DEVIR[arg ?? '']
    return action ? { kind: 'devir', action } : { kind: 'help', error: 'renew takes nothing, a level (low, medium, high or xhigh), always, off, no or status' }
  }
  if (word === 'renewal' || word === 'yenileme') {
    const mode = (RENEWAL_MODES as readonly string[]).includes(arg ?? '') && !rest.length ? (arg as RenewalMode) : undefined
    return mode ? { kind: 'renewal', mode } : { kind: 'help', error: 'renewal takes off, suggest or on' }
  }
  if (word === 'export' || word === 'dışa-aktar') {
    // The file name is built from these two checked words only: no path from the person or the model reaches it.
    const format = arg === 'csv' || arg === 'json' ? arg : undefined
    const period = rest.length === 0 ? 'week' : rest.length === 1 ? asPeriod(rest[0]) : undefined
    if (!format) return { kind: 'help', error: 'export needs a format: csv or json' }
    return period ? { kind: 'export', format, period } : { kind: 'help', error: `export takes a period (today, week, month, project, session), not: ${rest.join(' ')}` }
  }
  if (word === 'unut' || word === 'forget') {
    return arg && /^l[0-9a-f]{6}$/.test(arg) && !rest.length ? { kind: 'forget', id: `L${arg.slice(1)}` } : { kind: 'help', error: 'forget takes a lesson id (L and six hex digits; /cvt lessons lists them)' }
  }
  if (word === 'öğret' || word === 'ogret' || word === 'teach') {
    const on = rest.length ? undefined : TEACH[arg ?? '']
    return on !== undefined ? { kind: 'teach', on } : { kind: 'help', error: 'teach takes on or off' }
  }
  if (rest.length) return { kind: 'help', error: `Unknown arguments: ${args.trim()}` }
  if (word === 'report' || word === 'rapor') {
    const period = arg === undefined ? 'week' : asPeriod(arg)
    return period ? { kind: 'report', period } : { kind: 'help', error: `Unknown period: ${arg}` }
  }
  if (word === 'explain' || word === 'açıkla') {
    const count = arg === undefined ? 5 : Number(arg)
    return Number.isInteger(count) && count >= 1 && count <= 20 ? { kind: 'explain', count } : { kind: 'help', error: 'explain takes a count from 1 to 20' }
  }
  if (word === 'label' || word === 'etiket') {
    const level = asLevel(arg)
    return level && level !== 'max' ? { kind: 'label', level } : { kind: 'help', error: 'label needs a level: low, medium, high or xhigh' }
  }
  if (word === 'pin') {
    const level = asLevel(arg)
    if (level === 'max') return { kind: 'help', error: 'CVT never pins max; use /effort max for that (CVT then leaves every turn alone).' }
    return level ? { kind: 'pin', level } : { kind: 'help', error: 'pin needs a level: low, medium, high or xhigh' }
  }
  if (arg !== undefined) return { kind: 'help', error: `Unknown arguments: ${args.trim()}` }
  if (word === '' || word === 'status') return { kind: 'status' }
  if ((MODES as readonly string[]).includes(word)) return { kind: 'mode', mode: word as Mode }
  // 0.7.0: the two ways of `on`. manual: CVT proposes, the person confirms or changes; auto: CVT sends its level.
  if (word === 'manual' || word === 'auto') return { kind: 'mode', mode: 'on', teach: word === 'manual' }
  if (word === 'unpin') return { kind: 'unpin' }
  if (word === 'dersler' || word === 'lessons') return { kind: 'lessons' }
  return word === 'help' ? { kind: 'help' } : { kind: 'help', error: `Unknown command: ${word}` }
}

// ---- text for the person ----

const lv = (v: Level | number | null | undefined) => (v === null || v === undefined ? '—' : String(v))

/** The indicator's words: the level actually sent (or about to be) and the mode's name (off, manual, auto). */
export function indicatorText(mode: string, t: TurnRecord | null, resolved: Level | null, pin: Pin | null): { level: string; note: string } {
  if (!t || t.sent === null) {
    const level = pin?.level ?? resolved
    return { level: lv(level), note: pin ? `${mode} · pin` : mode }
  }
  const tags: string[] = [mode]
  if (t.reason.startsWith('pin')) tags.push('pin')
  if (t.flags.think) tags.push('!düşün')
  if (t.flags.ultrathink) tags.push('ultrathink')
  if (t.reason === 'max') tags.push('max')
  return { level: lv(t.sent), note: tags.join(' · ') }
}

export function indicatorLine(mode: string, t: TurnRecord | null, resolved: Level | null, pin: Pin | null): string {
  const { level, note } = indicatorText(mode, t, resolved, pin)
  return `CVT ▸ ${level.padEnd(6)} (${note})`
}

export function describeTurn(t: TurnRecord): string {
  const sub = t.subagents.length ? `; subagents: ${t.subagents.map(s => `${lv(s.sent)} (${s.why})`).join(', ')}` : ''
  return `sent ${lv(t.sent)}, would ${lv(t.would)}, user ${lv(t.user)}, session ${lv(t.session)} — ${t.reason}${t.skip ? ` (${t.skip})` : ''}, ${t.steps} request(s)${sub}`
}

export function statusText(a: { settings: Settings; controls: Controls; current: TurnRecord | null; last: TurnRecord | null; resolved: Level | null; stats?: string; renewal?: string; breaker?: string }): string {
  const { settings, controls } = a
  const lines = [
    `CVT mode: ${modeName(settings)}${controls.mode ? ' (set by /cvt or cvt_settings)' : ' (plugin option)'}`,
    `Pin: ${controls.pin ? `${controls.pin.level} (${controls.pin.source})` : 'none'}`,
    settings.fixedLevel === 'user'
      ? `Classifier: ${settings.classifierModel} at ${settings.classifierEffort}, rubric ${RUBRIC}, soft deadline ${settings.timeoutMs} ms${settings.lessonsFrozen ? '; lessons frozen' : ''}`
      : `Classifier: off (the interim fixed rule sends ${settings.fixedLevel})`,
    `User level (resolved before the first request): ${lv(a.resolved)}`,
    `Teach mode: ${settings.teach ? 'on (manual: the first Enter shows the proposed level; the second sends it)' : 'off (auto: CVT sends its level)'}`,
  ]
  if (a.breaker) lines.push(a.breaker)
  if (a.current) lines.push(`This turn: ${describeTurn(a.current)}`)
  if (a.last) lines.push(`Last decision: ${describeTurn(a.last)}`)
  if (a.stats) lines.push(a.stats)
  if (a.renewal) lines.push(a.renewal)
  return lines.join('\n')
}

// ---- log ----

/** The decision log's schema version. v2 keeps every v1 field (a v1 reader still reads it) and adds the rest. */
export const LOG_V = 2
/** A turn line's rubric version when no classifier answered (register.tsx sets rubric.RUBRIC_VERSION when one did). */
export const RUBRIC_VERSION = 'none'

/** The v2 fields register.ts adds to a turn line (usage, signals, renewal placeholders). */
export type TurnExtra = Omit<LogLine, 'v' | 'ts' | 'kind' | 'session' | 'turnId' | 'mode' | 'model' | 'user' | 'would' | 'sent' | 'reason' | 'skip' | 'flags' | 'steps' | 'text'>

export function turnLogLine(session: string, ts: string, t: TurnRecord, extra: TurnExtra = {}): LogLine {
  return {
    v: LOG_V, ts, kind: 'turn', session, turnId: t.turnId, mode: t.mode, model: t.model, user: t.user, would: t.would,
    sent: t.sent, reason: t.reason, skip: t.skip, flags: t.flags, steps: t.steps, text: t.text.slice(0, 200),
    chosen: t.would, rubric_version: RUBRIC_VERSION, ...extra,
  }
}

export function parseLog(text: string): LogLine[] {
  const out: LogLine[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (r && (r.v === 1 || r.v === 2) && typeof r.kind === 'string') out.push(r as LogLine)
    } catch {
      // not a record
    }
  }
  return out
}

/** Counts per level of this session's turns: what was sent and what CVT would have sent. */
export function statsText(lines: readonly LogLine[]): string {
  const turns = lines.filter(l => l.kind === 'turn')
  if (!turns.length) return 'This session: no turns logged yet.'
  const count = (pick: (l: LogLine) => unknown) => {
    const m = new Map<string, number>()
    for (const l of turns) m.set(lv(pick(l) as Level), (m.get(lv(pick(l) as Level)) ?? 0) + 1)
    return [...m].map(([k, n]) => `${k} ${n}`).join(', ')
  }
  const differ = turns.filter(l => l.would && l.would !== l.user).length
  return `This session: ${turns.length} turns; sent: ${count(l => l.sent)}; would: ${count(l => l.would)}; would differ from the user's level: ${differ}`
}
