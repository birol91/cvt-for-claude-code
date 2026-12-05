// Token usage: the per-step counts the mods API gives, the transcript cross-check that adds what it does not
// (thinking tokens, the cache write's 5 min / 1 h split, the level the request was seen at), and list prices.
// Pure: register.ts reads the transcript (this session's own, nothing else) and passes its text in.
import type { Level, StepUsage, TurnUsage } from '../types'

export const noUsage = (): StepUsage => ({ input: 0, cache_read: 0, cache_write: 0, output: 0 })

export function addStep(u: StepUsage, s: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number } | null | undefined): StepUsage {
  if (!s) return u
  return {
    input: u.input + (s.input_tokens || 0),
    cache_read: u.cache_read + (s.cache_read_input_tokens || 0),
    cache_write: u.cache_write + (s.cache_creation_input_tokens || 0),
    output: u.output + (s.output_tokens || 0),
  }
}

export type TranscriptTurn = {
  requests: number
  /** The `effort` of the turn's first request, as the transcript recorded it. */
  seen: Level | number | null
  thinking: number
  cache_write_5m: number
  cache_write_1h: number
  output: number
}

/**
 * The main-loop requests a transcript holds between `fromMs` and `toMs` (a turn's window, with a small margin).
 * A response is written in several rows under one `message.id`: the row with the most output tokens is kept
 * (as in research/transcript-analysis). Only usage, `effort` and timestamps are read; no content.
 */
export function transcriptTurn(text: string, fromMs: number, toMs: number): TranscriptTurn | null {
  const byId = new Map<string, { t: number; effort: unknown; u: Record<string, unknown> }>()
  for (const line of text.split('\n')) {
    if (!line.includes('"type":"assistant"')) continue
    let r: Record<string, unknown>
    try {
      r = JSON.parse(line)
    } catch {
      continue // the first line of a tail read is cut
    }
    if (r.type !== 'assistant' || r.isSidechain) continue
    const t = Date.parse(String(r.timestamp))
    if (!(t >= fromMs && t <= toMs)) continue
    const m = (r.message ?? {}) as Record<string, unknown>
    const u = m.usage as Record<string, unknown> | undefined
    if (!u || m.model === '<synthetic>') continue
    const id = String(m.id ?? r.requestId ?? r.uuid)
    const old = byId.get(id)
    if (old && Number(old.u.output_tokens ?? 0) >= Number(u.output_tokens ?? 0)) continue
    byId.set(id, { t: old ? Math.min(old.t, t) : t, effort: r.effort, u })
  }
  if (byId.size === 0) return null
  const rows = [...byId.values()].sort((a, b) => a.t - b.t)
  const out: TranscriptTurn = { requests: rows.length, seen: null, thinking: 0, cache_write_5m: 0, cache_write_1h: 0, output: 0 }
  const e = rows[0]?.effort
  out.seen = typeof e === 'string' || typeof e === 'number' ? (e as Level | number) : null
  for (const { u } of rows) {
    const cc = (u.cache_creation ?? {}) as Record<string, unknown>
    out.cache_write_5m += Number(cc.ephemeral_5m_input_tokens ?? 0)
    out.cache_write_1h += Number(cc.ephemeral_1h_input_tokens ?? 0)
    out.thinking += Number(((u.output_tokens_details ?? {}) as Record<string, unknown>).thinking_tokens ?? 0)
    out.output += Number(u.output_tokens ?? 0)
  }
  return out
}

/** The turn's usage line: the step counts, plus the transcript's split when it covered the turn. */
export function turnUsage(steps: StepUsage, steps_n: number, tr: TranscriptTurn | null): { usage: TurnUsage; xcheck: 'ok' | 'mismatch' | 'partial' | 'n/a' } {
  if (!tr) return { usage: { ...steps, cache_write_5m: null, cache_write_1h: null, thinking: null }, xcheck: 'n/a' }
  const xcheck = tr.requests < steps_n ? 'partial' : Math.abs(tr.output - steps.output) <= Math.max(5, steps.output * 0.02) ? 'ok' : 'mismatch'
  return { usage: { ...steps, cache_write_5m: tr.cache_write_5m, cache_write_1h: tr.cache_write_1h, thinking: tr.thinking }, xcheck }
}

// ---- list prices ----

/** $ per million tokens: input, output, cache read (research/transcript-analysis). Cache write: 5 min 1.25×, 1 h 2× input. */
export const PRICES: Record<string, { input: number; output: number; cache_read: number }> = {
  opus: { input: 4.0, output: 20.0, cache_read: 0.2 },
  sonnet: { input: 2.0, output: 10.0, cache_read: 0.1 },
  haiku: { input: 0.1, output: 0.5, cache_read: 0.01 },
}

export const family = (model: string | null | undefined): string => {
  const m = (model ?? '').toLowerCase()
  return m.includes('haiku') ? 'haiku' : m.includes('sonnet') ? 'sonnet' : 'opus'
}

export type CostSplit = { input: number; cache_read: number; cache_write_5m: number; cache_write_1h: number; output: number; thinking: number }

/**
 * List-price cost of one turn by token type. A cache write whose TTL is unknown is priced as 1 h (the dearer one,
 * Claude Code's main-loop default); output without a known thinking count is all "output".
 */
export function costSplit(u: Partial<TurnUsage>, model: string | null | undefined): CostSplit {
  const p = PRICES[family(model)] ?? PRICES.opus
  const w5 = u.cache_write_5m ?? 0
  const w1 = u.cache_write_5m == null && u.cache_write_1h == null ? (u.cache_write ?? 0) : (u.cache_write_1h ?? 0)
  const think = u.thinking ?? 0
  const m = 1e6
  return {
    input: ((u.input ?? 0) * p.input) / m,
    cache_read: ((u.cache_read ?? 0) * p.cache_read) / m,
    cache_write_5m: (w5 * p.input * 1.25) / m,
    cache_write_1h: (w1 * p.input * 2) / m,
    output: (Math.max((u.output ?? 0) - think, 0) * p.output) / m,
    thinking: (think * p.output) / m,
  }
}

export const total = (c: CostSplit): number => c.input + c.cache_read + c.cache_write_5m + c.cache_write_1h + c.output + c.thinking
