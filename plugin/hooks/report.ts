// `/cvt report`, `cvt_report`, `cvt_explain` and `/cvt export`: pure math over the decision log, the ledger and the
// labels. No `$`, no I/O: register.ts reads the files and writes the export.
// The layout by token type, the median next to the mean, small groups hidden and the list-price caveat follow
// claude-code-effort (MIT, jinhuang712); no code was copied. Misrouting flags and the undecided-turn rate follow
// effort-router (cfitzgerald-pd; idea only).
import type { LabelLine, LedgerLine, Level, LogLine, Mode, Signal, Source, TurnUsage } from '../types'
import type { CostSplit } from './usage'
import { PRICES, costSplit, family, total } from './usage'

export const PERIODS = ['today', 'week', 'month', 'project', 'session'] as const
export type Period = (typeof PERIODS)[number]
const PERIOD_ALIASES: Record<string, Period> = { bugün: 'today', bugun: 'today', hafta: 'week', ay: 'month', proje: 'project', oturum: 'session' }

export function asPeriod(v: unknown): Period | undefined {
  const w = typeof v === 'string' ? v.trim().toLowerCase() : ''
  return (PERIODS as readonly string[]).includes(w) ? (w as Period) : PERIOD_ALIASES[w]
}

/** A group with fewer turns than this is hidden (its numbers would mislead). */
export const MIN_GROUP = 5
/** Above this share of turns at the user's own level CVT counts as passive (DESIGN §4: the target is ≤ 60%). */
export const STAY_WARN = 0.7
const LEVELS: readonly Level[] = ['low', 'medium', 'high', 'xhigh', 'max']
/**
 * Output + thinking tokens per level relative to `high`: the Phase 3 medians of thinking tokens on a hard question
 * (low 2,782, medium 3,080, high 4,374, xhigh 5,193; research/prototype/RESULTS.md T1c). Unvalidated: one question,
 * not checked on real work; the report says so.
 */
export const OUTPUT_FACTOR: Record<string, number> = { low: 0.64, medium: 0.7, high: 1, xhigh: 1.19 }
/** Underrouted: a turn at low/medium this long or costly. Overrouted: a turn at high/xhigh this short. */
export const UNDER = { steps: 12, cost: 0.5, ms: 300_000 }
export const OVER = { steps: 1, output: 300 }

// ---- rows ----

export type Row = {
  v: number
  tsMs: number
  ts: string
  session: string
  turnId: string
  repo: string | null
  mode: Mode
  model: string | null
  user: Level | null
  chosen: Level | null
  sent: Level | number | null
  seen: Level | number | null
  source: Source
  reason: string
  skip: string | null
  steps: number
  usage: TurnUsage | null
  cost: CostSplit | null
  durationMs: number | null
  failed: boolean
  prevFailed: boolean
  askedAgain: string | null
  prevLowered: string | null
  lowered: boolean
  wouldLower: boolean
  classifyMs: number | null
  /** Phase 6: the classifier's result kind, type and cost (null when it did not run). */
  clsKind: string | null
  clsType: string | null
  clsCost: number | null
  /** The classifier's reason or failure (`parse:…`, `call:…`, `late`), for the health counts. */
  clsReason: string | null
  /** A rule that skipped the classifier (its circuit breaker) or guarded `low`, as logged. */
  rules: string[]
  text: string
  /** The renewal the turn's session came from (null: none). */
  renewalId: string | null
  contextTokens: number | null
}

/** Where a decision came from, read from its reason (v1 lines have no `source`). */
export function sourceOf(reason: string, think = reason.endsWith('+think')): Source {
  if (think) return '!düşün'
  const r = reason.replace(/\+think$/, '').replace(/(?:\+floor|\+start)+$/, '')
  if (r === 'skip:handoff') return 'handoff'
  if (r === 'pending') return 'error-fallback'
  if (r === 'pin/effort' || r === 'pinsession-change') return '/effort'
  if (r.startsWith('pin')) return 'pin'
  if (r.startsWith('skip:')) return 'skip'
  if (r === 'numeric-effort' || r === 'no-effort') return 'no-effort'
  if (['fixed-rule', 'user-level', 'classifier', 'belirsiz', 'ultrathink', 'max', 'off', 'ack', 'error-fallback', 'carried', 'teach'].includes(r)) return r as Source
  return 'error-fallback'
}

const lvl = (v: unknown): Level | null => (typeof v === 'string' && (LEVELS as readonly string[]).includes(v) ? (v as Level) : null)
const rank = (l: unknown) => LEVELS.indexOf(l as Level)

/** A turn line of either schema as one shape; null for other lines. */
export function normalize(l: LogLine): Row | null {
  if (l.kind !== 'turn' || !l.turnId) return null
  const chosen = lvl(l.chosen ?? l.would)
  const usage = l.usage ?? null
  const tsMs = Date.parse(l.ts)
  return {
    v: l.v, tsMs: Number.isFinite(tsMs) ? tsMs : 0, ts: l.ts, session: l.session, turnId: l.turnId, repo: l.repo ?? null,
    mode: l.mode ?? 'off', model: l.model ?? null, user: lvl(l.user), chosen, sent: l.sent ?? null, seen: l.seen ?? null,
    source: l.source ?? sourceOf(l.reason ?? 'pending', l.flags?.think), reason: l.reason ?? '', skip: l.skip ?? null,
    steps: l.steps ?? 0, usage, cost: usage ? costSplit(usage, l.model) : null, durationMs: l.duration_ms ?? null,
    failed: l.failed ?? false, prevFailed: l.prev_failed ?? false, askedAgain: l.asked_again ?? null, prevLowered: l.prev_lowered ?? null,
    lowered: l.lowered ?? rank(l.sent) < rank(l.user), wouldLower: l.would_lower ?? (chosen !== null && rank(chosen) < rank(l.user)),
    classifyMs: l.classify_ms ?? null, clsKind: l.cls_kind ?? null, clsType: l.cls_type ?? null, clsCost: l.cls_cost_usd ?? null,
    clsReason: l.cls_reason ?? null, rules: Array.isArray(l.rules) ? l.rules : [], text: l.text ?? '', renewalId: l.renewal?.id ?? null, contextTokens: l.context_tokens ?? null,
  }
}

/** The first millisecond a period covers; `project` and `session` are not time-bound. */
export function periodStart(period: Period, nowMs: number): number {
  if (period === 'today') {
    const d = new Date(nowMs)
    d.setHours(0, 0, 0, 0)
    return d.getTime()
  }
  if (period === 'week') return nowMs - 7 * 86_400_000
  if (period === 'month') return nowMs - 30 * 86_400_000
  return 0
}

export function inPeriod<T extends { tsMs: number; session: string; repo: string | null }>(rows: readonly T[], period: Period, at: { nowMs: number; session: string; repo: string | null }): T[] {
  const since = periodStart(period, at.nowMs)
  return rows.filter(r => r.tsMs >= since && (period !== 'session' || r.session === at.session) && (period !== 'project' || r.repo === at.repo))
}

// ---- the numbers ----

const median = (xs: number[]): number => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/** The level a turn is judged at: what was sent when CVT was on, what it chose otherwise. */
export const routedLevel = (r: Row): Level | null => (r.mode === 'on' ? lvl(r.sent) : r.chosen)

/**
 * Estimated savings against the user's own level, conservative: only output + thinking tokens scale with the level
 * (OUTPUT_FACTOR); input, cache and the number of steps are taken as equal, though a lower level often takes fewer
 * steps (Phase 3, T3). A turn above the user's level counts as extra cost.
 * The turn ran at `sent`; at the user's level it would have cost out × (f(user) / f(sent) − 1) more.
 */
export function savings(rows: readonly Row[]): { saved: number; extra: number; net: number; baseline: number; turns: number; mode: 'on' | 'none' } {
  let saved = 0
  let extra = 0
  let baseline = 0
  let turns = 0
  let any = false
  for (const r of rows) {
    if (!r.cost || r.chosen === null) continue
    const ran = lvl(r.sent)
    const alt = r.user
    const fr = ran ? OUTPUT_FACTOR[ran] : undefined
    const fa = alt ? OUTPUT_FACTOR[alt] : undefined
    const cost = total(r.cost)
    if (fr === undefined || fa === undefined || r.mode !== 'on') continue
    const out = r.cost.output + r.cost.thinking
    any = true
    // d > 0: the routed level is cheaper than the user's.
    const d = out * (fa / fr - 1)
    baseline += cost + d
    if (d > 0) saved += d
    else extra -= d
    if (d !== 0) turns++
  }
  return { saved, extra, net: saved - extra, baseline, turns, mode: any ? 'on' : 'none' }
}

export type ReportData = {
  period: Period
  turns: number
  sessions: number
  modes: Record<string, number>
  /** Per level: turns at the user's own level, chosen, sent and seen (transcript). */
  levels: Record<string, { user: number; chosen: number; sent: number; seen: number }>
  decided: number
  stay: number | null
  stayWarn: boolean
  costTurns: number
  cost: CostSplit
  tokens: { input: number; cache_read: number; cache_write_5m: number; cache_write_1h: number; cache_write_unknown: number; output: number; thinking: number }
  perLevel: { level: string; n: number; median: number; mean: number; medianSteps: number }[]
  hiddenLevels: number
  perSource: { source: string; n: number }[]
  savings: ReturnType<typeof savings>
  under: Row[]
  over: Row[]
  routable: number
  undecided: number
  seenMismatch: number
  seenKnown: number
  askedAgainAfterLowered: { sent: number; would: number }
  signals: { signal: string; n: number; lowered: number; wouldLower: number }[]
  neutralTurns: number
  labels: number
  classifier: {
    runs: number; medianMs: number | null; p90Ms: number | null; costUsd: number; kinds: Record<string, number>; types: Record<string, number>
    /** Of the runs: replies that did not parse, answers past the soft deadline (late), turns the breaker skipped. */
    parseErrors: number; late: number; breaker: number
  }
  renewal: RenewalStats
}

export type RenewalStats = {
  prepared: number
  offers: number
  asked: number
  accepts: number
  declines: number
  cancels: number
  renewals: number
  auto: number
  avgBefore: number | null
  avgAfter: number | null
  avgNoteTokens: number | null
  noteCost: number
  pings: number
  pingCost: number
  /** Estimated saving of the renewals whose new sessions are in the period, net of the note, the handoff turn and
   * the re-read tax (the new session reading its start back in). */
  saved: number
  savedRequests: number
  /** The new-session start the tax and the cut were computed with, tokens. */
  startEstimate: number
}

const avg = (xs: number[]) => (xs.length ? Math.round(sum(xs) / xs.length) : null)

/**
 * Renewal and keep-warm numbers from the period's `renewal` and `keepwarm` lines. The saving is conservative: a
 * renewed session soon reads its start back in (CLAUDE.md, design notes: measured 60–114k, `startEstimate`), so each
 * of its main-loop requests re-reads (context before − max(context after, start)) fewer tokens, priced as cache reads;
 * the note's fork, the handoff turn and that re-read tax (the start above the handoff turn's context, written once to
 * the 1 h cache) are taken off. A cache miss avoided by keep-warm is not counted.
 */
export function renewalStats(events: readonly LogLine[], rows: readonly Row[], startEstimate = 85_000): RenewalStats {
  const ev = (e: string) => events.filter(l => l.kind === 'renewal' && l.event === e)
  const pickups = ev('pickup')
  const notes = ev('note')
  const pings = events.filter(l => l.kind === 'keepwarm')
  let saved = 0
  let savedRequests = 0
  for (const p of pickups) {
    const after = p.context_after ?? 0
    const start = Math.max(after, startEstimate)
    const cut = (p.context_before ?? 0) - start
    if (!p.renewal_id || cut <= 0) continue
    const mine = rows.filter(r => r.renewalId === p.renewal_id)
    const price = PRICES[family(mine[0]?.model)] ?? PRICES.opus
    saved -= ((start - after) * price.input * 2) / 1e6
    for (const r of mine) {
      if (r.source === 'handoff') {
        saved -= r.cost ? total(r.cost) : 0
        continue
      }
      saved += (r.steps * cut * (PRICES[family(r.model)] ?? PRICES.opus).cache_read) / 1e6
      savedRequests += r.steps
    }
    saved -= notes.filter(n => n.renewal_id === p.renewal_id).reduce((a, n) => a + (n.cost_usd ?? 0), 0)
  }
  return {
    prepared: ev('prepare').length, offers: ev('offer').length, asked: ev('offer').filter(l => l.asked).length,
    accepts: ev('accept').length, declines: ev('decline').length, cancels: ev('cancel').length, renewals: ev('switch').length,
    auto: ev('auto').length,
    avgBefore: avg(pickups.map(p => p.context_before ?? 0).filter(x => x > 0)), avgAfter: avg(pickups.map(p => p.context_after ?? 0).filter(x => x > 0)),
    avgNoteTokens: avg(notes.map(n => n.note_tokens ?? 0).filter(x => x > 0)),
    noteCost: sum(notes.map(n => n.cost_usd ?? 0)) + sum(ev('cancel').map(n => n.cost_usd ?? 0)),
    pings: pings.length, pingCost: sum(pings.map(p => p.cost_usd ?? 0)), saved, savedRequests, startEstimate,
  }
}

export function computeReport(rows: readonly Row[], ledger: readonly LedgerLine[], labels: readonly LabelLine[], period: Period, events: readonly LogLine[] = [], startEstimate = 85_000): ReportData {
  const levels: ReportData['levels'] = {}
  const bump = (l: unknown, k: 'user' | 'chosen' | 'sent' | 'seen') => {
    const key = lvl(l)
    if (!key) return
    levels[key] ??= { user: 0, chosen: 0, sent: 0, seen: 0 }
    levels[key][k]++
  }
  const modes: Record<string, number> = {}
  for (const r of rows) {
    modes[r.mode] = (modes[r.mode] ?? 0) + 1
    bump(r.user, 'user')
    bump(r.chosen, 'chosen')
    bump(r.sent, 'sent')
    bump(r.seen, 'seen')
  }
  // Only routed (classified) turns: a skipped one (a slash command, a handoff, a prompt the person did not type) runs
  // at the user's level by rule and would make CVT look passive.
  const decided = rows.filter(r => r.chosen !== null && r.user !== null && r.skip === null)
  const stay = decided.length ? decided.filter(r => r.chosen === r.user).length / decided.length : null

  const priced = rows.filter(r => r.cost && r.usage)
  const cost: CostSplit = { input: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, output: 0, thinking: 0 }
  const tokens = { input: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0, cache_write_unknown: 0, output: 0, thinking: 0 }
  for (const r of priced) {
    for (const k of Object.keys(cost) as (keyof CostSplit)[]) cost[k] += r.cost![k]
    const u = r.usage!
    tokens.input += u.input
    tokens.cache_read += u.cache_read
    if (u.cache_write_5m == null && u.cache_write_1h == null) tokens.cache_write_unknown += u.cache_write
    else {
      tokens.cache_write_5m += u.cache_write_5m ?? 0
      tokens.cache_write_1h += u.cache_write_1h ?? 0
    }
    tokens.thinking += u.thinking ?? 0
    tokens.output += u.output - (u.thinking ?? 0)
  }
  const perLevelAll = LEVELS.map(level => {
    const g = priced.filter(r => lvl(r.sent) === level)
    const costs = g.map(r => total(r.cost!))
    return { level, n: g.length, median: median(costs), mean: g.length ? sum(costs) / g.length : 0, medianSteps: median(g.map(r => r.steps)) }
  }).filter(g => g.n > 0)
  const perLevel = perLevelAll.filter(g => g.n >= MIN_GROUP)

  const srcCount = new Map<string, number>()
  for (const r of rows) srcCount.set(r.source, (srcCount.get(r.source) ?? 0) + 1)

  const under: Row[] = []
  const over: Row[] = []
  for (const r of priced) {
    const l = routedLevel(r)
    if (!l || r.skip) continue
    const c = total(r.cost!)
    if ((l === 'low' || l === 'medium') && (r.steps >= UNDER.steps || c >= UNDER.cost || (r.durationMs ?? 0) >= UNDER.ms)) under.push(r)
    if ((l === 'high' || l === 'xhigh') && r.steps <= OVER.steps && r.usage!.output <= OVER.output) over.push(r)
  }

  const routable = rows.filter(r => r.skip === null && r.mode !== 'off' && !['ultrathink', 'max', 'no-effort', 'off'].includes(r.source))
  const seenKnown = rows.filter(r => r.seen !== null && r.sent !== null)

  const sig = new Map<string, { n: number; lowered: number; wouldLower: number }>()
  for (const l of ledger) {
    for (const [k, v] of Object.entries(l.signals) as [Signal, number][]) {
      const g = sig.get(k) ?? { n: 0, lowered: 0, wouldLower: 0 }
      g.n += v
      if (l.lowered) g.lowered += v
      if (l.would_lower) g.wouldLower += v
      sig.set(k, g)
    }
  }
  const cls = rows.map(r => r.classifyMs).filter((x): x is number => typeof x === 'number')
  const tally = (pick: (r: Row) => string | null) => {
    const m: Record<string, number> = {}
    for (const r of rows) {
      const k = pick(r)
      if (k) m[k] = (m[k] ?? 0) + 1
    }
    return m
  }

  return {
    period, turns: rows.length, sessions: new Set(rows.map(r => r.session)).size, modes, levels,
    decided: decided.length, stay, stayWarn: stay !== null && decided.length >= MIN_GROUP && stay > STAY_WARN,
    costTurns: priced.length, cost, tokens, perLevel, hiddenLevels: perLevelAll.length - perLevel.length,
    perSource: [...srcCount].map(([source, n]) => ({ source, n })).sort((a, b) => b.n - a.n),
    savings: savings(rows), under, over,
    routable: routable.length, undecided: routable.filter(r => r.source === 'error-fallback').length,
    seenMismatch: seenKnown.filter(r => r.seen !== r.sent).length, seenKnown: seenKnown.length,
    askedAgainAfterLowered: {
      sent: rows.filter(r => r.askedAgain && r.prevLowered === 'sent').length,
      would: rows.filter(r => r.askedAgain && r.prevLowered === 'would').length,
    },
    signals: [...sig].map(([signal, g]) => ({ signal, ...g })).sort((a, b) => b.n - a.n),
    neutralTurns: ledger.filter(l => l.neutral).length,
    labels: labels.length,
    classifier: {
      runs: cls.length, medianMs: cls.length ? median(cls) : null, p90Ms: cls.length ? [...cls].sort((a, b) => a - b)[Math.min(cls.length - 1, Math.round(0.9 * (cls.length - 1)))] : null,
      costUsd: sum(rows.map(r => r.clsCost ?? 0)), kinds: tally(r => r.clsKind), types: tally(r => r.clsType),
      parseErrors: rows.filter(r => r.clsKind === 'error' && (r.clsReason ?? '').startsWith('parse:')).length,
      late: rows.filter(r => r.clsKind === 'late').length,
      breaker: rows.filter(r => r.rules.includes('breaker')).length,
    },
    renewal: renewalStats(events, rows, startEstimate),
  }
}

// ---- markdown ----

const usd = (x: number) => (x >= 1 ? `$${x.toFixed(2)}` : `$${x.toFixed(4)}`)
const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')
const num = (x: number) => x.toLocaleString('en-US')
const short = (r: Row) => `${r.ts.slice(0, 16).replace('T', ' ')} · ${r.session.slice(0, 8)} · \`${r.turnId.slice(0, 12)}\``
const clip = (t: string, n = 60) => (t.length > n ? `${t.slice(0, n)}…` : t).replace(/[|\n\r`]/g, ' ')

export function renderReport(d: ReportData): string {
  const out: string[] = []
  const modes = Object.entries(d.modes).map(([m, n]) => `${m} ${n}`).join(', ') || '—'
  out.push(`## CVT report: ${d.period}`, '', `${d.turns} turns in ${d.sessions} session(s); mode: ${modes}.`)
  if (d.turns === 0) {
    out.push('', 'No turns logged in this period.')
    return out.join('\n')
  }

  out.push('', '### Level distribution', '', '| Level | Your level | CVT chose | Sent | Seen (transcript) |', '|---|---|---|---|---|')
  for (const l of LEVELS) {
    const g = d.levels[l]
    if (g) out.push(`| ${l} | ${g.user} | ${g.chosen} | ${g.sent} | ${g.seen} |`)
  }
  if (d.stay === null) out.push('', 'Stay-at-your-level ratio: — (no decided turns).')
  else if (d.decided < MIN_GROUP) out.push('', `Stay-at-your-level ratio: hidden (${d.decided} decided turns; at least ${MIN_GROUP} needed).`)
  else {
    out.push('', `Stay-at-your-level ratio: **${Math.round(d.stay * 100)}%** of ${d.decided} routed turns (skipped ones left out; target: at most 60%, i.e. at least 40% at another level).`)
    if (d.stayWarn) out.push('', `> ⚠ CVT is passive: more than ${Math.round(STAY_WARN * 100)}% of turns stay at your own level.`)
  }
  out.push('', `Sources: ${d.perSource.map(s => `${s.source} ${s.n}`).join(', ')}.`)
  if (d.seenKnown) out.push(`Sent vs seen (transcript): ${d.seenMismatch} mismatch(es) in ${d.seenKnown} turns.`)

  const c = d.cost
  const all = total(c)
  out.push('', '### Cost by token type', '', 'List price; quality not measured.', '',
    '| Token type | Tokens | Cost | Share |', '|---|---|---|---|',
    `| input | ${num(d.tokens.input)} | ${usd(c.input)} | ${pct(c.input, all)} |`,
    `| cache read | ${num(d.tokens.cache_read)} | ${usd(c.cache_read)} | ${pct(c.cache_read, all)} |`,
    `| cache write 5m | ${num(d.tokens.cache_write_5m)} | ${usd(c.cache_write_5m)} | ${pct(c.cache_write_5m, all)} |`,
    `| cache write 1h${d.tokens.cache_write_unknown ? ' (+ TTL unknown, priced as 1h)' : ''} | ${num(d.tokens.cache_write_1h + d.tokens.cache_write_unknown)} | ${usd(c.cache_write_1h)} | ${pct(c.cache_write_1h, all)} |`,
    `| output (visible) | ${num(d.tokens.output)} | ${usd(c.output)} | ${pct(c.output, all)} |`,
    `| thinking | ${num(d.tokens.thinking)} | ${usd(c.thinking)} | ${pct(c.thinking, all)} |`,
    `| **total** | | **${usd(all)}** | ${d.costTurns} turns with usage |`)
  if (d.perLevel.length) {
    out.push('', '| Sent level | Turns | Median cost | Mean cost | Median requests |', '|---|---|---|---|---|')
    for (const g of d.perLevel) out.push(`| ${g.level} | ${g.n} | ${usd(g.median)} | ${usd(g.mean)} | ${g.medianSteps} |`)
  }
  if (d.hiddenLevels) out.push('', `${d.hiddenLevels} level group(s) hidden (fewer than ${MIN_GROUP} turns).`)

  const s = d.savings
  out.push('', '### Estimated savings vs your own level', '')
  if (s.mode === 'none') out.push('No priced, decided turns yet.')
  else {
    out.push(`CVT saved: **${usd(s.net)}** net (${usd(s.saved)} lower, ${usd(s.extra)} extra for raised turns) over ${s.turns} turns at another level; ${pct(s.net, s.baseline)} of ${usd(s.baseline)}.`,
      '', `How: conservative. Only output and thinking tokens are scaled by level (Phase 3 medians, relative to high: low ${OUTPUT_FACTOR.low}, medium ${OUTPUT_FACTOR.medium}, xhigh ${OUTPUT_FACTOR.xhigh}; **unvalidated**: measured on one hard question, not checked on real work); input, cache and the number of requests are taken as unchanged, though a lower level often needs fewer requests. Turns above your level count against the savings.`)
  }

  out.push('', '### Suspicious decisions', '')
  const list = (title: string, rs: Row[]) => {
    out.push(`${title}: ${rs.length}`)
    for (const r of rs.slice(0, 8)) {
      out.push(`- ${short(r)} · ${routedLevel(r)} (your level ${r.user ?? '—'}) · ${r.steps} req · ${usd(total(r.cost!))} · "${clip(r.text)}"`)
    }
  }
  list(`Underrouted (low/medium with ≥ ${UNDER.steps} requests, ≥ ${usd(UNDER.cost)} or ≥ ${UNDER.ms / 60000} min)`, d.under)
  list(`Overrouted (high/xhigh with ${OVER.steps} request and ≤ ${OVER.output} output tokens)`, d.over)
  out.push(`Asked again after a lowered turn: ${d.askedAgainAfterLowered.sent} (sent lower); ${d.askedAgainAfterLowered.would} after a turn CVT would have lowered (you sent a higher level).`)

  out.push('', '### Error ledger', '')
  if (!d.signals.length) out.push('No signals.')
  else {
    out.push('| Signal | Count | In lowered turns | In would-lower turns |', '|---|---|---|---|')
    for (const g of d.signals) out.push(`| ${g.signal} | ${g.n} | ${g.lowered} | ${g.wouldLower} |`)
  }
  out.push('', `Neutral turns (interrupted, API error): ${d.neutralTurns}. Labels: ${d.labels}.`)

  const rn = d.renewal
  out.push('', '### Session renewal and keep-warm', '')
  if (!rn.prepared && !rn.renewals && !rn.pings && !rn.accepts) out.push('No renewal or keep-warm activity in this period.')
  else {
    const tok = (x: number | null) => (x === null ? '—' : `${num(Math.round(x / 1000))}k`)
    out.push(`Notes prepared: ${rn.prepared}; offers: ${rn.offers} (${rn.asked} shown as a question); accepted: ${rn.accepts}; declined or ignored: ${rn.declines}; cancelled: ${rn.cancels}; renewals: ${rn.renewals} (${rn.auto} automatic).`,
      `Context before → after a renewal (average): ${tok(rn.avgBefore)} → ${tok(rn.avgAfter)}; note size: ${rn.avgNoteTokens === null ? '—' : `~${num(rn.avgNoteTokens)} tokens`}; note forks: ${usd(rn.noteCost)}.`,
      `Keep-warm pings: ${rn.pings} (${usd(rn.pingCost)}).`,
      `Estimated saving from renewal: **${usd(rn.saved)}** net over ${rn.savedRequests} requests of renewed sessions (each re-reads the cut context fewer times, priced as cache reads; the note, the handoff turn and a re-read tax for the new session's start of ~${num(Math.round(rn.startEstimate / 1000))}k are taken off).`)
  }

  out.push('', '### Health', '', `Undecided turn rate: ${d.undecided} of ${d.routable} routable turns (${pct(d.undecided, d.routable)}).`,
    d.classifier.runs
      ? `Classifier: ${d.classifier.runs} runs, median ${d.classifier.medianMs} ms, p90 ${d.classifier.p90Ms} ms, ${usd(d.classifier.costUsd)} (list price); ${Object.entries(d.classifier.kinds).map(([k, n]) => `${k} ${n}`).join(', ')}. Parse errors: ${d.classifier.parseErrors} (${pct(d.classifier.parseErrors, d.classifier.runs)}); past the soft deadline: ${d.classifier.late} (${pct(d.classifier.late, d.classifier.runs)}); skipped by the breaker: ${d.classifier.breaker}. Types: ${Object.entries(d.classifier.types).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ') || '—'}.`
      : 'Classifier: no runs in this period (no routed message reached it: acks, pins, the fixed rule, or skipped prompts).')
  return out.join('\n')
}

// ---- explain ----

const WHY: Record<string, string> = {
  'fixed-rule': 'the interim fixed rule chose it (the plugin option fixedLevel; the classifier is off while it is set)',
  'user-level': 'your own level: no classification was needed (a starting ack after a question or offer) or none ran',
  classifier: 'the classifier chose it (then the safety rules: the low whitelist, floors, at most one level down)',
  belirsiz: 'the classifier was unsure or named two levels: the higher one, never below your own level',
  pin: 'your /cvt pin set it',
  '/effort': 'your /effort choice (or a change of the session level between turns) pinned it',
  '!düşün': 'your !düşün / !think asked for at least high',
  ack: 'an acknowledgement keeps the previous level',
  'error-fallback': 'the decision did not finish (an error or no answer), so your own level ran (fail-open)',
  skip: 'CVT does not route this kind of prompt (a slash command, a hidden prompt, or one you did not type)',
  ultrathink: 'the message contains ultrathink, so CVT left the turn alone',
  max: 'the session is at max, which CVT never touches',
  off: 'CVT was off',
  'no-effort': 'the request carried no named effort level, so CVT left it alone',
}

/** The last decisions with their reasons, newest first, for "why did CVT choose low here?". */
export function explain(rows: readonly Row[], n: number): string {
  const last = [...rows].sort((a, b) => b.tsMs - a.tsMs).slice(0, n)
  if (!last.length) return 'CVT has logged no turns in this session yet.'
  return last
    .map(r => {
      const cost = r.cost ? `, ${usd(total(r.cost))}` : ''
      const lines = [
        `- ${r.ts.slice(0, 19).replace('T', ' ')} · \`${r.turnId}\` · "${clip(r.text, 80)}"`,
        `  sent ${r.sent ?? '—'}, chose ${r.chosen ?? '—'}, your level ${r.user ?? '—'}, seen ${r.seen ?? '—'}, mode ${r.mode}`,
        `  why: ${WHY[r.source] ?? r.reason} [${r.reason}]; ${r.steps} request(s)${cost}${r.prevFailed ? '; the previous turn had ended in failure' : ''}${r.askedAgain ? `; this message asked again (${r.askedAgain})` : ''}`,
      ]
      return lines.join('\n')
    })
    .join('\n')
}

// ---- export ----

const CSV_FIELDS = [
  'ts', 'session', 'turnId', 'repo', 'mode', 'model', 'user', 'chosen', 'sent', 'seen', 'source', 'reason', 'skip', 'steps',
  'input', 'cache_read', 'cache_write', 'cache_write_5m', 'cache_write_1h', 'output', 'thinking', 'cost_usd', 'duration_ms',
  'failed', 'prev_failed', 'asked_again', 'prev_lowered', 'lowered', 'would_lower', 'classify_ms', 'cls_kind', 'cls_type', 'text',
] as const

function flat(r: Row): Record<(typeof CSV_FIELDS)[number], unknown> {
  const u = r.usage
  return {
    ts: r.ts, session: r.session, turnId: r.turnId, repo: r.repo, mode: r.mode, model: r.model, user: r.user, chosen: r.chosen,
    sent: r.sent, seen: r.seen, source: r.source, reason: r.reason, skip: r.skip, steps: r.steps,
    input: u?.input, cache_read: u?.cache_read, cache_write: u?.cache_write, cache_write_5m: u?.cache_write_5m, cache_write_1h: u?.cache_write_1h,
    output: u?.output, thinking: u?.thinking, cost_usd: r.cost ? Number(total(r.cost).toFixed(6)) : null, duration_ms: r.durationMs,
    failed: r.failed, prev_failed: r.prevFailed, asked_again: r.askedAgain, prev_lowered: r.prevLowered, lowered: r.lowered,
    would_lower: r.wouldLower, classify_ms: r.classifyMs, cls_kind: r.clsKind, cls_type: r.clsType, text: r.text,
  }
}

/** A CSV cell: quoted where needed; a leading = + - @ is defused so a spreadsheet does not run it. */
function cell(v: unknown): string {
  if (v === null || v === undefined) return ''
  let s = String(v)
  if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: readonly Row[]): string {
  return `${[CSV_FIELDS.join(','), ...rows.map(r => { const f = flat(r); return CSV_FIELDS.map(k => cell(f[k])).join(',') })].join('\n')}\n`
}

export function toJson(rows: readonly Row[], data: ReportData): string {
  const { under, over, ...summary } = data
  return `${JSON.stringify({ schema: 1, period: data.period, summary: { ...summary, under: under.map(r => r.turnId), over: over.map(r => r.turnId) }, turns: rows.map(flat) }, null, 2)}\n`
}
