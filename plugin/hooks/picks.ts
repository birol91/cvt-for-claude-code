// 0.8.14 (the author): the person's own picks as examples for the classifier. Teach mode keeps a short masked excerpt of each
// confirmed message (teach.jsonl, `excerpt`, this machine only); for a new message the most similar earlier picks go to
// Haiku as data ("this user chose X for messages like this"), so it judges the message's own content with the person's
// habits beside it, lower or higher, instead of a coarse per-type rule. Similarity is local word overlap: no extra call.

import type { ClsType, Level, TeachLine } from '../types'
import { sanitizeLessonText } from './rubric'

/** How many examples, how old at most, the least similarity that counts, and the weight of another project's pick. */
export const PICKS = { k: 5, days: 60, minScore: 0.2, otherProject: 0.7, lowBacked: 2 } as const
export type Pick = { text: string; chosen: Level; type: ClsType | null }

const DAY = 86_400_000
// Words that say nothing about the work (Turkish and English); short words are dropped anyway.
const STOP = new Set(['için', 'bunu', 'şunu', 'olan', 'gibi', 'daha', 'kadar', 'sonra', 'önce', 'neden', 'nasıl', 'yani', 'şimdi',
  'tamam', 'evet', 'hayır', 'lütfen', 'bana', 'bize', 'senin', 'benim', 'bizim', 'onun', 'var', 'yok', 'the', 'and', 'for', 'this',
  'that', 'with', 'what', 'how', 'why', 'please', 'can', 'you', 'are', 'was', 'have', 'has'])

/** A message without a host's channel mark at its start ("⌨️ [yazılı mesaj; …] "): the person's own words only. */
export function stripMarks(text: string): string {
  return text.replace(/^\s*(?:\S{1,3}\s*)?\[[^\]\n]{0,120}\]\s*/u, '').trim()
}

/** The excerpt kept with a pick: the person's words without the channel mark, masked, at most 200 characters; null when
 * empty or holding a level instruction (such text never reaches the classifier). */
export function excerptOf(text: string): string | null {
  const t = sanitizeLessonText(stripMarks(text))
  return t && t.length >= 3 ? t : null
}

const fold = (t: string) => t.toLocaleLowerCase('tr').replace(/[çğıöşü]/g, c => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' }[c] ?? c))
const STOP_FOLDED = new Set([...STOP].map(fold))

/** The words of a text that carry meaning: lower case, Turkish letters folded, at least three letters, no stop words;
 * each cut to its first five letters, a rough stem that lets Turkish suffixes meet ("raporu", "raporunu" → "rapor"). */
export function words(text: string): Set<string> {
  return new Set((fold(text).match(/\p{L}[\p{L}\p{N}_]{2,}/gu) ?? []).filter(w => !STOP_FOLDED.has(w)).map(w => w.slice(0, 5)))
}

const overlap = (a: Set<string>, b: Set<string>): number => {
  if (!a.size || !b.size) return 0
  let n = 0
  for (const w of a) if (b.has(w)) n++
  return n / Math.sqrt(a.size * b.size)
}

/**
 * The person's earlier picks most similar to `message`: over the last PICKS.days, this project's first (another
 * project's count PICKS.otherProject as much), at least PICKS.minScore similar, at most PICKS.k, the newest on a tie.
 * A pick without an excerpt (before 0.8.14) or of an unknown type is left out, and one kept under a host app's note (before 0.8.24).
 */
export function similarPicks(lines: readonly TeachLine[], project: string | null, message: string, nowMs: number): Pick[] {
  const want = words(stripMarks(message))
  if (!want.size) return []
  const scored: { p: Pick; s: number; t: number }[] = []
  for (const l of lines) {
    const t = Date.parse(l.ts) || 0
    if (!l.excerpt || l.excerpt.startsWith('⟦') || t > nowMs || nowMs - t > PICKS.days * DAY) continue
    const s = overlap(want, words(l.excerpt)) * (l.project === project ? 1 : PICKS.otherProject)
    if (s >= PICKS.minScore) scored.push({ p: { text: l.excerpt, chosen: l.chosen, type: l.cls_type }, s, t })
  }
  return scored.sort((a, b) => b.s - a.s || b.t - a.t).slice(0, PICKS.k).map(x => x.p)
}

/** The person chose low for at least PICKS.lowBacked of the similar messages: a low may go where the whitelist would
 * not let it (the low guards for a review, the safety floors still hold). */
export const lowBacked = (picks: readonly Pick[]): boolean => picks.filter(p => p.chosen === 'low').length >= PICKS.lowBacked
