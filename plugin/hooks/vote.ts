// 0.9.0 (the author, 2026-12-28): three readings of a message by Haiku at the same time, and the level two of them share.
//   1. the prompt as before, with the up to five most similar picks
//   2. the learned prompt: the person's reliable choices, as many medium as high, and the answers they gave on reflection
//   3. the learned prompt with the reliable choices only
// Chosen in research/learn-r7 (RESULTS.md, "a contest"): on 51 messages the author judged 39 right against 29 for reading 1 alone,
// with the high ones kept; a longer thinking Haiku or any single learned prompt did worse. Until there are enough reliable
// choices (a new person) there is one reading, as before.
import type { EngineInterface } from 'claude-code'

import type { ClsResult, JudgedLine, Level, Settings, TeachLine } from '../types'
import { classify } from './classifier'
import { DEEP_TYPES, buildPrompt, choiceLine, learnedSystem } from './rubric'
import type { ClsInput } from './rubric'

/** The newest choices shown of each level, the least of each before the vote starts, the judged answers kept in view. */
export const VOTE = { each: 60, least: 10, judged: 100, shortest: 12 } as const
/** The vote closes this long before the turn stops waiting, with the readings that have come by then. */
const CLOSE_EARLY_MS = 150
const RANK: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3 }

export type VotingSet = { system: string; judged: string }

/**
 * What the learned readings are shown, or null while there is too little. Reliable is a choice that changed CVT's proposal: a plain
 * Enter may be no choice at all (adding those made the reading worse). High ones are rarer: confirmed highs of hard work fill up.
 */
export function votingSet(lines: readonly TeachLine[], judged: readonly JudgedLine[]): VotingSet | null {
  const known = new Set(judged.map(j => j.text))
  const usable = lines.filter(l => l.excerpt && l.excerpt.length > VOTE.shortest && !l.excerpt.startsWith('⟦') && !known.has(l.excerpt))
  const high = (l: Level) => l === 'high' || l === 'xhigh'
  const down = usable.filter(l => high(l.proposed) && l.chosen === 'medium').slice(-VOTE.each)
  const up = usable.filter(l => !high(l.proposed) && high(l.chosen)).slice(-VOTE.each)
  const solid = usable.filter(l => l.proposed === 'high' && l.chosen === 'high' && (l.cls_type === 'debug' || l.cls_type === 'design' || l.cls_type === 'multi_file'))
  const n = Math.min(down.length, up.length + solid.length)
  if (n < VOTE.least) return null
  const highs = [...up.slice(-n), ...solid.slice(solid.length - Math.max(0, n - up.length))]
  const shown = [...down.slice(-n), ...highs].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0))
  const text = (l: TeachLine) => choiceLine(l.excerpt!, high(l.chosen) ? 'high' : l.chosen)
  const own = judged.slice(-VOTE.judged)
  const more = own.filter(j => j.level === 'medium').length - own.filter(j => high(j.level)).length
  const even = more > 0 ? solid.slice(-more) : []
  return {
    system: learnedSystem(shown.map(text)),
    judged: own.length ? `<my_choices>\n${[...even.map(text), ...own.map(j => choiceLine(j.text, j.level, true))].join('\n')}\n</my_choices>\n\n` : '',
  }
}

/** The level a reading stands for, as decideTurn would take it; null for a failed one. */
export function levelOf(r: ClsResult): Level | null {
  if (r.kind === 'ok') return r.level ?? null
  if (r.kind !== 'belirsiz') return null
  return r.type !== null && DEEP_TYPES.includes(r.type) ? (r.level ?? 'high') : 'medium'
}

/** The reading that stands: the middle one of three levels, the higher of two, the only one; with none, the first failure. */
export function standing(results: readonly ClsResult[]): ClsResult | null {
  const valid = results.filter(r => levelOf(r) !== null).sort((a, b) => RANK[levelOf(a)!] - RANK[levelOf(b)!])
  return valid.length ? valid[Math.floor(valid.length / 2)] : (results[0] ?? null)
}

/** The three readings, resolved as soon as two agree, else with all three, or shortly before `waitMs` with those that came. */
export function classifyVote($: EngineInterface, input: ClsInput, settings: Settings, signal: AbortSignal, set: VotingSet | null, waitMs: number): Promise<ClsResult> {
  if (!set) return classify($, input, settings, signal)
  const plain = buildPrompt({ ...input, picks: [] })
  const readings = [
    classify($, input, settings, signal),
    classify($, input, settings, signal, { system: set.system, prompt: set.judged + plain }),
    classify($, input, settings, signal, { system: set.system, prompt: plain }),
  ]
  return new Promise(resolve => {
    const came: ClsResult[] = []
    let done = false
    let closing = false
    const finish = () => {
      const r = standing(came)
      if (done || !r) return
      done = true
      timer.cancel()
      resolve({
        ...r, ms: Math.max(...came.map(c => c.ms ?? 0)), costUsd: came.some(c => c.costUsd !== null) ? Number(came.reduce((s, c) => s + (c.costUsd ?? 0), 0).toFixed(6)) : null,
        votes: came.map(c => levelOf(c) ?? c.kind),
      })
    }
    const timer = $.clock.after(Math.max(0, waitMs - CLOSE_EARLY_MS), () => {
      closing = true
      if (came.some(c => levelOf(c) !== null)) finish()
    })
    for (const p of readings) {
      void p.then(r => {
        came.push(r)
        const levels = came.map(levelOf).filter(l => l !== null)
        if (came.length === readings.length || (closing && levels.length) || new Set(levels).size < levels.length) finish()
      })
    }
  })
}
