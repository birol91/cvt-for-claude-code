// Prompt text helpers kept for Phase 6 (the classifier): the input cut and the acknowledgement parser (two classes).
//
// Adapted from claude-auto-effort (hooks/policy.ts: middleCut, isAcks, ACKS),
// Copyright (c) 2026 Chris Vaillancourt, MIT License; see THIRD_PARTY.md.
// Changes: Turkish acknowledgement words, Turkish lower-casing, continue and starting classes; the code-block
// summary is Phase 6's.

/** The classifier's input limit, in characters (DESIGN §3.2, Phase 6). */
export const INPUT_MAX_CHARS = 4000

/** Continue / thanks: the work goes on as it was; the previous level is kept. */
const CONTINUE = new Set([
  // English (from claude-auto-effort)
  'yes', 'y', 'ok', 'okay', 'k', 'sure', 'yep', 'yeah', 'go on', 'continue', 'sounds good', 'lgtm', 'thanks', 'thank you',
  // Turkish
  'tamam', 'tamamdır', 'tamamdir', 'evet', 'devam', 'devam et', 'devam edelim', 'olur', 'peki', 'okey', 'oldu',
  'aynen', 'güzel', 'harika', 'süper', 'teşekkürler', 'teşekkür ederim', 'sağ ol', 'sağol', 'eyvallah',
])
/** Starting: the person sets off what was offered or asked; never kept at a lower previous level. */
const START = new Set([
  'go', 'go ahead', 'proceed', 'do it', 'please do',
  'yap', 'yapalım', 'başla', 'hadi', 'onayla', 'onaylıyorum', 'onay',
])

export const wordsOf = (text: string): string[] => text.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean)

/** The two kinds of acknowledgement (DESIGN §4 "Öğrenme"; the advisors' review of Phase 5b). */
export type AckClass = 'continue' | 'start'

/**
 * The prompt's acknowledgement class when it is acknowledgement phrases and nothing else ("evet, devam et"), else
 * null. One starting phrase makes the whole message a starting one ("tamam, yap").
 */
export function ackClass(text: string): AckClass | null {
  const words = wordsOf(text)
  if (words.length === 0 || words.length > 8) return null
  // best[i]: the class of the words before i when they segment into phrases (start over continue), null when not.
  const best: (AckClass | null)[] = ['continue']
  for (let i = 1; i <= words.length; i++) {
    best[i] = null
    for (let n = 1; n <= 3 && n <= i; n++) {
      const before = best[i - n]
      if (before === null) continue
      const phrase = words.slice(i - n, i).join(' ')
      const cls: AckClass | null = START.has(phrase) ? 'start' : CONTINUE.has(phrase) ? 'continue' : null
      if (cls === null) continue
      const joined: AckClass = cls === 'start' || before === 'start' ? 'start' : 'continue'
      if (best[i] !== 'start') best[i] = joined
    }
  }
  return best[words.length] ?? null
}

/** True when the prompt is acknowledgement phrases and nothing else, of either class. */
export function isAck(text: string): boolean {
  return ackClass(text) !== null
}

const ORDINAL = '(?:birinci|ikinci|üçüncü|dördüncü|beşinci|ilk|sonuncu|first|second|third|fourth|fifth|last)'
/** The Turkish suffixes an ordinal takes as a pick, and only these (0.4.5): "ikincisi", "ilki", "ilkini", "ikinciyi",
 * "ikincisiyle"; not "ilke", "ilkin", "lastik". */
const ORD_SUFFIX = '(?:s?[ıiuü](?:n[ıiuü]|yl[ae])?|y[ıiuü]|yl[ae])?'
/** One listed option by number or letter: "2", "2.", "2'yi", "b)", "B'yi". */
const NUM = "(?:\\d{1,2}(?:[.)]|['’]?\\p{L}{1,4})?|[a-e](?:[.)]|['’]\\p{L}{1,4})?)"
const LEAD = "^(?:(?:option|seçenek|şık|the|go\\s+with|let'?s\\s+(?:do|go\\s+with))\\s+)?"
const TRAIL = '(?:\\s+(?:seçenek\\p{L}*|şık\\p{L}*|option|one|seç\\p{L}*|yap\\p{L}*|olsun|ile|devam(?:\\s+et)?|please|lütfen))*$'
/** A pick by number or letter, one or several ("1 ve 2", "a, b"): a pick only after an option list or with an option
 * word ("option 2", "2. seçenek"); after any other question "10" is an answer (0.4.5). */
const PICK_NUM = new RegExp(`${LEAD}${NUM}(?:\\s*(?:,|&|\\s(?:ve|and))\\s*${NUM})*${TRAIL}`, 'u')
const OPTION_WORD = /^(?:option|seçenek|şık)\s|\s(?:seçenek|şık|option)(?!\p{L})/u
/** A pick by ordinal ("ikincisi", "the second one") or of several ("ikisi de", "hepsi", "both", "all of them"). */
const PICK_WORD = new RegExp(
  `${LEAD}(?:${ORDINAL}${ORD_SUFFIX}|(?:her\\s+)?ikisi(?:ni)?(?:\\s+de)?|hepsi(?:ni)?|both(?:\\s+of\\s+them)?|all\\s+of\\s+them)${TRAIL}`,
  'u',
)

/**
 * The reply picks one or several of the options the assistant offered ("ikincisi", "2. seçenek", "option 2", "hepsi";
 * a bare "2" or "B" only when `listed`, after an answer that listed options), or opens with an acknowledgement and
 * adds an instruction ("evet, testleri de ekle", "tamam ama X yapma"; not "peki …", which opens a question). Read only
 * after an answer that asked, offered or listed options (0.4.2). A bare acknowledgement is not one: `ackClass` has it.
 */
export function picksOption(text: string, listed: boolean): boolean {
  const t = text.trim().toLocaleLowerCase('tr').replace(/[\s.!,;:]+$/u, '')
  if (PICK_WORD.test(t) || (PICK_NUM.test(t) && (listed || OPTION_WORD.test(t)))) return true
  if (ackClass(text) !== null) return false
  const words = wordsOf(text)
  for (let n = 1; n <= 3 && n < words.length; n++) {
    const lead = words.slice(0, n).join(' ')
    if (lead !== 'peki' && (CONTINUE.has(lead) || START.has(lead))) return true
  }
  return false
}

const omitted = (n: number) => `\n[… ${n} chars omitted …]\n`
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff

/**
 * Cuts the middle out of `t` to fit `max`, keeping two thirds of the room from the head and one third from the
 * tail, so a task written after a long paste survives. Neither cut splits a surrogate pair.
 */
export function middleCut(t: string, max = INPUT_MAX_CHARS): string {
  if (t.length <= max) return t
  let markerLen = 0
  let head = 0
  let tail = 0
  for (let pass = 0; pass < 10; pass++) {
    const kept = Math.max(0, max - markerLen)
    head = Math.ceil((kept * 2) / 3)
    tail = kept - head
    if (head > 0 && isHigh(t.charCodeAt(head - 1))) head--
    if (tail > 0 && isLow(t.charCodeAt(t.length - tail))) tail--
    const len = omitted(t.length - head - tail).length
    if (len === markerLen) break
    markerLen = len
  }
  return `${t.slice(0, head)}${omitted(t.length - head - tail)}${t.slice(t.length - tail)}`
}
