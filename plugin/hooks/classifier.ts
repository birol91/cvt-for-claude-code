// The classifier (Phase 6): Haiku 5.5 at `low` effort chooses a message's type and level once, before the message
// reaches the model. One `$.model.complete` call on the session's own client; the prompt and the parser are
// rubric.ts's (the offline evaluation uses the same). Never throws: a failed call, a reply that does not parse or a
// timeout comes back as `error` / `timeout`, and the user's level applies (policy.decideTurn). The call itself runs
// up to CLS_HARD_TIMEOUT_MS; the turn waits only until the soft deadline (`timeoutMs`, in `on`), so an answer after it
// is still logged (`late`).
import type { EngineInterface } from 'claude-code'

import type { ClsResult, Settings } from '../types'
import { buildPrompt, parseReply, systemPrompt } from './rubric'
import type { ClsInput } from './rubric'
import { costSplit, total } from './usage'

/** The reply's token cap: one JSON line (~40 tokens) with room for a model that thinks a little. */
export const CLS_MAX_TOKENS = 400
/** The call's own limit, ms: well past the soft deadline, so a late answer is still seen and logged. */
export const CLS_HARD_TIMEOUT_MS = 15_000

const failed = (kind: 'error' | 'timeout', reason: string, ms: number | null, costUsd: number | null = null): ClsResult => ({
  kind, type: null, ctx: false, correction: false, reason, ms, costUsd,
})

/** The result of a reply's text, parsed strictly (exported for the tests and the evaluation harness). */
export function resultOf(text: string, ms: number | null, costUsd: number | null): ClsResult {
  const p = parseReply(text)
  if (!p.ok) return failed('error', `parse:${p.why}`, ms, costUsd)
  const levels = p.levels
  const base = { type: p.type, ctx: p.ctx, correction: p.correction, reason: p.reason, ms, costUsd }
  if (levels === 'belirsiz' || p.type === 'belirsiz') return { kind: 'belirsiz', ...base, ...(levels !== 'belirsiz' ? { level: levels[levels.length - 1] } : {}) }
  if (levels.length === 2) return { kind: 'belirsiz', ...base, level: levels[1] }
  return { kind: 'ok', ...base, level: levels[0] }
}

/** The placeholder for an answer that missed the soft deadline: the turn runs at the user's level. */
export const lateResult = (deadlineMs: number): ClsResult => ({ kind: 'late', type: null, ctx: false, correction: false, reason: 'late', ms: deadlineMs, costUsd: null })

/**
 * Classifies one message. CLS_HARD_TIMEOUT_MS bounds the call itself (it resolves `timeout` then); a caller in `on`
 * waits only until the soft deadline. The rubric is marked for the prompt cache (read back within 5 minutes).
 * `reading`: another system prompt and message (0.9.0, hooks/vote.ts).
 */
export async function classify($: EngineInterface, input: ClsInput, settings: Settings, signal: AbortSignal, reading?: { system: string; prompt: string }): Promise<ClsResult> {
  const t0 = await $.clock.now()
  try {
    const r = await $.model.complete(
      {
        model: settings.classifierModel,
        system: [{ text: reading?.system ?? systemPrompt(), cache: true }],
        prompt: reading?.prompt ?? buildPrompt(input),
        effort: settings.classifierEffort === 'max' ? 'high' : settings.classifierEffort,
        maxTokens: CLS_MAX_TOKENS,
        timeoutMs: Math.max(CLS_HARD_TIMEOUT_MS, settings.timeoutMs),
      },
      { signal },
    )
    const ms = (await $.clock.now()) - t0
    const u = r.usage
    const cost = u
      ? Number(total(costSplit({ input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_write: u.cache_creation_input_tokens, cache_write_5m: u.cache_creation_input_tokens, cache_write_1h: 0, output: u.output_tokens }, settings.classifierModel)).toFixed(6))
      : null
    if (!r.isAnswered) return failed(r.reason === 'aborted' ? 'timeout' : 'error', `call:${r.reason}`, ms, cost)
    return resultOf(r.text, ms, cost)
  } catch (err) {
    return failed('error', `call:${err instanceof Error ? err.name : 'error'}`, (await $.clock.now().catch(() => t0)) - t0)
  }
}
