// Deterministic signals for the error ledger (DESIGN §4 "Hata defteri"): pure functions, no `$`, no I/O.
// They read prompt and tool text in memory only; what is stored is counts and a message type, never text.
//
// The test / build failure patterns (a subset, with the zero-count and success guards) are adapted from
// claude-effort-guard (hooks/detect.mjs: SUMMARY_PATTERNS, LINE_START_PATTERNS, ZERO_COUNT, SUCCESS_MARKERS),
// Copyright (c) 2026 Stefano Chieli, MIT License; see THIRD_PARTY.md.
import type { Level, MsgType, Signal, Struggle } from '../types'
import { isAck, wordsOf } from './text'

// ---- the prompt ----

/**
 * A whole word or phrase: JS `\b` is ASCII-only and never sees a boundary next to ı, ş, ç, ğ, ö or ü ("olmadı"),
 * so CVT's patterns use letter lookarounds (with the `u` flag) instead.
 */
export const wordRe = (alternatives: readonly string[], flags = 'iu'): RegExp =>
  new RegExp(`(?<!\\p{L})(?:${alternatives.join('|')})(?!\\p{L})`, flags)

/** `re` on the text as written and lower-cased the Turkish way: under `/iu`, "İ" does not fold to "i" ("İstersen"). */
export const testTr = (re: RegExp, t: string): boolean => re.test(t) || re.test(t.toLocaleLowerCase('tr'))

/**
 * Explicit feedback that the last turn was not enough (strong: a lesson in Phase 6, under the rules of 0.4.1). A bare
 * "beğenmedim" is not enough: it counts only with "tekrar", "yeniden" or "vites" (else it is weak feedback).
 */
const FEEDBACK = /(?<!\p{L})(?:vites\s*(?:yükselt|artır|arttır)|daha\s+(?:derin|çok|iyi)\s+düşün|think\s+(?:harder|deeper|more)|try\s+again\s+(?:harder|deeper))/iu
const DISLIKE = /(?<!\p{L})beğenmedim(?!\p{L})/iu
const DISLIKE_WITH = /(?<!\p{L})(?:tekrar|yeniden|vites)(?!\p{L})/iu
/** Weak feedback: free text such as "olmadı" (DESIGN §4: low weight; never a lesson on its own). */
const WEAK = wordRe([
  'olmad[ıi]', 'tekrar\\s+(?:yap|dene)', 'yeniden\\s+(?:yap|dene)', 'yanlış', 'hatal[ıi]', 'çalışmıyor', 'emin\\s+misin',
  'bir\\s+daha\\s+bak', 'öyle\\s+değil', "doesn'?t\\s+work", "didn'?t\\s+work", 'still\\s+(?:broken|failing|wrong)',
  "that'?s\\s+wrong", 'try\\s+again', 'beğenmedim',
])
const STARTS_NO = /^\s*hay[ıi]r\s*,/iu
/** Weak feedback, and explicit feedback not at the start, count only in a short message (12 words or fewer). */
export const WEAK_MAX_WORDS = 12
/** The punctuation an explicit feedback phrase may follow and still open the message. */
const OPENING = /^[\s"'“‘(«*_>-]*/u

/** Whether explicit feedback is in `text`: anywhere in a short message, only at its start in a longer one. */
function explicit(text: string, short: boolean): boolean {
  const t = text.replace(OPENING, '')
  const m = FEEDBACK.exec(t) ?? FEEDBACK.exec(t.toLocaleLowerCase('tr'))
  const dislike = (DISLIKE.exec(t) ?? DISLIKE.exec(t.toLocaleLowerCase('tr'))) && testTr(DISLIKE_WITH, t)
  if (short) return m !== null || !!dislike
  return m?.index === 0 || (!!dislike && /^beğenmedim/iu.test(t.toLocaleLowerCase('tr')))
}

const THINK_MARK = /^\s*!(?:düşün|dusun|think)(?=$|[\s:,.;!-])[\s:,.;-]*/iu

/**
 * The prompt's feedback on the previous turn, from the person's own text (with its `!düşün` marker, if any):
 * - `feedback`: explicit ("vites yükselt", "daha derin düşün", "beğenmedim, tekrar") in a message of 12 words or
 *   fewer, or opening a longer one; a bare `!düşün` (nothing after the marker) too;
 * - `think`: `!düşün` followed by new content: an override for this turn, not feedback on the last one (it counts as
 *   feedback only when the classifier says the message is a correction);
 * - `weak`: "olmadı", "yanlış", a bare "beğenmedim", … in a short message; else null.
 */
export function feedbackOf(text: string): 'feedback' | 'think' | 'weak' | null {
  const mark = THINK_MARK.exec(text)
  const rest = mark ? text.slice(mark[0].length) : text
  const short = rest.trim().split(/\s+/).filter(Boolean).length <= WEAK_MAX_WORDS
  if (mark && rest.trim() === '') return 'feedback'
  if (explicit(rest, short)) return 'feedback'
  if (mark) return 'think'
  if (!short) return null
  return testTr(WEAK, rest) || STARTS_NO.test(rest) ? 'weak' : null
}

/** A status question about running work ("ne durumda?", "ne durumdayız?", "bitti mi?", "test geçti mi?", "ne kadar kaldı?",
 * "how's it going?", "still running?", "status?"). */
const STATUS = wordRe([
  'ne\\s+durumda(?:y[ıi]z|s[ıi]n(?:[ıi]z)?|lar)?', 'durum(?:u)?\\s+ne(?:dir)?', 'nasıl\\s+gidiyor', 'ne\\s+aşamada', 'nerede\\s+kaldı', 'bitti\\s*mi', 'bitmedi\\s*mi',
  'tamamlandı\\s*mı', 'geçti\\s*mi', 'hazır\\s*mı', 'sürüyor\\s*mu', 'çalışıyor\\s*mu',
  "how['’]?s\\s+it\\s+going", 'how\\s+is\\s+it\\s+going', 'is\\s+it\\s+(?:done|finished|ready|still\\s+running)', 'are\\s+(?:you|we)\\s+done',
  'done\\s+yet', 'did\\s+(?:it|they|the\\s+tests?)\\s+pass', 'any\\s+(?:update|progress|news)', "what['’]?s\\s+the\\s+(?:status|progress)",
  'status\\s+update',
  // 0.4.5
  'devam\\s+ediyor\\s*mu', 'bitmiş\\s*mi', 'bitirdin\\s*mi', 'ne\\s+kadar\\s+kald[ıi]', 'sonu[çc]\\s+ne\\s+oldu', 'still\\s+running',
  'finished\\s*\\?', 'any\\s+luck',
])
const STATUS_ONLY = /^\s*(?:status|durum)\s*[?.!]*\s*$/iu
/** A status question is short: at most this many words. */
export const STATUS_MAX_WORDS = 10

/** True for a short status question (0.4.2: with evidence of running work it gets at least medium). */
export function isStatusQuestion(text: string): boolean {
  const n = text.trim().split(/\s+/).filter(Boolean).length
  return n > 0 && n <= STATUS_MAX_WORDS && (STATUS_ONLY.test(text) || testTr(STATUS, text))
}

/** Coarse message type, as in the transcript analysis: acknowledgement, short (≤100), medium (≤400), long. */
export function messageKind(text: string): MsgType {
  if (isAck(text)) return 'ack'
  const n = text.trim().length
  return n <= 100 ? 'short' : n <= 400 ? 'medium' : 'long'
}

const words = (t: string) => new Set(wordsOf(t))

/**
 * True when two prompts ask the same thing: the same words (any order, case and punctuation aside), or for longer
 * prompts (8 words or more) a word overlap (Jaccard) of at least 0.85. Short prompts must match exactly, since
 * "what is 2+2" and "what is 12*12" share all but one word.
 */
export function sameQuestion(a: string, b: string): boolean {
  const x = words(a)
  const y = words(b)
  let both = 0
  for (const w of x) if (y.has(w)) both++
  if (x.size === 0 || y.size === 0) return false
  if (x.size < 8 || y.size < 8) return both === x.size && both === y.size
  return both / (x.size + y.size - both) >= 0.85
}

// ---- tool results ----

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g
const TAIL_CHARS = 4000
const TEST_COMMAND = /\b(pytest|py\.test|jest|vitest|mocha|rspec|phpunit|go\s+test|cargo\s+test|dotnet\s+test|(npm|pnpm|yarn|bun)\s+(run\s+)?test|bun\s+test|plugin\s+test|tox|ctest|unittest)\b/
const BUILD_COMMAND = /\b(tsc|make|cmake|cargo\s+(build|check)|go\s+build|gradlew?|mvnw?|dotnet\s+build|(npm|pnpm|yarn|bun)\s+(run\s+)?(build|typecheck|check)|swift\s+build|xcodebuild|gcc|clang)\b/
const TEST_FAIL = [
  /\d+\s+failing/i,
  /tests?:\s*\d+\s*failed/i,
  /^[\s=\-│|]*(?:(?:Test Suites?|Test Files|Tests?|Specs?)\s*:?\s+)?[1-9]\d*\s+(?:failed|fail)\b/im,
  /\b[1-9]\d*\s+of\s+\d+\s+failed\b/i,
  /There are test failures/,
  /Tests run:.*(?:Failures|Errors):\s*[1-9]/,
  /test result: FAILED/,
  /^\s*(?:--- )?(?:FAIL|FAILED)\b/m,
  /^\s*(?:E\s+)?(?:\w+\.)*AssertionError\b/m,
]
const BUILD_FAIL = [
  /\berror TS\d+:/,
  /^error: could not compile\b|^error\[E\d+\]/m,
  /\berror CS\d+:/,
  /BUILD FAILURE|^BUILD FAILED\b|^FAILURE: Build failed/m,
  /\[ERROR\]\s+COMPILATION ERROR/,
  /^Failed to compile\b/m,
  /^make(?:\[\d+\])?: \*\*\*/m,
  /\bSyntaxError\b/,
]
const ZERO_COUNT = /\b0\s+(?:failed|failing|failures?)\b|\b(?:failed|failures?):\s*0\b|\bno failures\b/gi
const SUCCESS = [/\bBUILD SUCCESS(?:FUL)?\b/, /^\s*[1-9]\d*\s+passing\b/m, /^Tests:\s+(?:\d+\s+(?:skipped|todo),\s+)?[1-9]\d*\s+passed,\s+\d+\s+total/m]

/**
 * What a Bash result says about tests and builds: a red test or a build error in its output, also when the exit
 * code was swallowed (`npm test || true`). Only a test or build command's output (or a failed command's) is read,
 * and only its tail, where a runner prints its summary: `cat` of a file that says FAIL counts for nothing.
 */
export function outputFailure(command: string, text: string, isError: boolean): { test: boolean; build: boolean } {
  const isTest = TEST_COMMAND.test(command)
  if (!isTest && !BUILD_COMMAND.test(command) && !isError) return { test: false, build: false }
  const tail = text.slice(-TAIL_CHARS).replace(ANSI, '').replace(ZERO_COUNT, '')
  const build = BUILD_FAIL.some(re => re.test(tail))
  const test = !build && isTest && !SUCCESS.some(re => re.test(tail)) && TEST_FAIL.some(re => re.test(tail))
  return { test, build }
}

export const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** The file a tool call names (`file_path`, or a notebook's `notebook_path`), or null. */
export const pathOf = (input: Record<string, unknown>): string | null =>
  typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null

export const noStruggle = (): Struggle => ({ bash_error: 0, test_fail: 0, build_fail: 0, edit_fail: 0, repeat_fail: 0, read_loop: 0 })

/** What one main turn's tool results showed, kept in memory while the turn runs (paths and commands never leave it). */
export type TurnTools = {
  struggle: Struggle
  /** Files edited this turn. */
  edited: Set<string>
  /** Read keys (path + range) since that file last changed, for the re-read count. */
  reads: Map<string, number>
  /** Whether the turn's last tool result was a failure. */
  lastFailed: boolean
}

export const newTurnTools = (): TurnTools => ({ struggle: noStruggle(), edited: new Set(), reads: new Map(), lastFailed: false })

/**
 * Takes one tool result of the main loop into `t`. `failedBefore` holds the commands that failed in this turn and
 * the last two (normalized), so the same command failing again counts.
 */
export function observeTool(t: TurnTools, failedBefore: Set<string>, call: { tool: string; input: Record<string, unknown>; isError: boolean; text: string }): string | null {
  const { tool, input, isError, text } = call
  const path = pathOf(input)
  let failed = isError
  let failedCommand: string | null = null
  if (tool === 'Bash') {
    const command = typeof input.command === 'string' ? input.command : ''
    const f = outputFailure(command, text, isError)
    if (f.test) t.struggle.test_fail++
    if (f.build) t.struggle.build_fail++
    if (isError) t.struggle.bash_error++
    failed = isError || f.test || f.build
    if (failed) {
      failedCommand = command.trim().replace(/\s+/g, ' ')
      if (failedBefore.has(failedCommand)) t.struggle.repeat_fail++
    }
  } else if (EDIT_TOOLS.has(tool)) {
    if (isError) t.struggle.edit_fail++
    else if (path) {
      t.edited.add(path)
      for (const k of [...t.reads.keys()]) if (k.startsWith(`${path}\u0000`)) t.reads.delete(k)
    }
  } else if (tool === 'Read' && path && !isError) {
    const key = `${path}\u0000${String(input.offset ?? '')}\u0000${String(input.limit ?? '')}`
    const n = (t.reads.get(key) ?? 0) + 1
    t.reads.set(key, n)
    if (n > 1) t.struggle.read_loop++
  }
  t.lastFailed = failed
  return failedCommand
}

// ---- the ledger line's signals ----

const RANK: Record<string, number> = { low: 0, medium: 1, high: 2, xhigh: 3, max: 4 }
export const below = (a: Level | number | null | undefined, b: Level | number | null | undefined): boolean =>
  typeof a === 'string' && typeof b === 'string' && a in RANK && b in RANK && RANK[a] < RANK[b]

/**
 * One turn's signals as counts. `neutral` (aborted, API error) drops the struggle counts: such a turn says nothing
 * about the level. Explicit feedback is about the previous turn and counts anyway.
 */
export function turnSignals(a: {
  feedback: 'feedback' | 'weak' | null
  repeat: boolean
  higherThanLast: boolean
  /** This turn or the one before it ran below the user's level (sent, not CVT's would). */
  lowered: boolean
  reEdits: number
  struggle: Struggle
  neutral: boolean
}): Partial<Record<Signal, number>> {
  const s: Partial<Record<Signal, number>> = {}
  if (a.feedback === 'feedback') s.feedback = 1
  if (a.feedback === 'weak') s.feedback_weak = 1
  if (a.repeat) s.repeat_question = 1
  if (a.higherThanLast && (a.feedback || a.repeat)) s.redo_higher = 1
  if (!a.neutral) {
    for (const [k, v] of Object.entries(a.struggle) as [keyof Struggle, number][]) if (v > 0) s[k] = v
    if (a.reEdits > 0) s.re_edit = a.reEdits
    const red = a.struggle.test_fail + a.struggle.build_fail + a.struggle.bash_error
    if (a.lowered && red > 0) s.fail_after_lowered = red
  }
  return s
}
