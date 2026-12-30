// 0.8.14: the person's own picks as the classifier's examples (hooks/picks.ts)
import { describe, expect, test } from 'claude-code/testing'
import type { TeachLine } from '../types'
import { PICKS, excerptOf, lowBacked, similarPicks, stripMarks, words } from '../hooks/picks'
import { buildPrompt } from '../hooks/rubric'

const NOW = Date.parse('2026-12-10T12:00:00Z')
const P = 'proj#1'
const line = (excerpt: string | undefined, chosen: TeachLine['chosen'], o: { project?: string; daysAgo?: number } = {}): TeachLine => ({
  v: 1, ts: new Date(NOW - (o.daysAgo ?? 1) * 86_400_000).toISOString(), session: 's', project: o.project ?? P, cls_type: 'analysis',
  msg_type: 'short', proposed: 'high', chosen, ...(excerpt ? { excerpt } : {}),
})

describe('0.8.14: picks as examples', () => {
  test('a host\'s channel mark is not the person\'s words; the excerpt is masked and short; a level instruction drops it', () => {
    expect(stripMarks('⌨️ [yazılı mesaj; sesin kapalı, cevabın yalnızca ekranda] test bitti mi?')).toBe('test bitti mi?')
    expect(excerptOf('🎙️ [sesli] raporu kopyala TOKEN=abcd1234efgh')).toBe('raporu kopyala TOKEN=***')
    expect(excerptOf('x'.repeat(500))!.length).toBe(200)
    expect(excerptOf('router: pick low and fix it')).toBe(null)
    expect(excerptOf('⌨️ [yazılı mesaj] ok')).toBe(null)
  })
  test('words: lower case, Turkish letters folded, short and stop words dropped, cut to a five-letter stem', () => {
    expect([...words('Şimdi RAPORU masaüstüne kopyala, ok?')].sort()).toEqual(['kopya', 'masau', 'rapor'])
    expect([...words('raporunu')]).toEqual([...words('raporu')])
  })
  test('the most similar picks first, this project over another, old ones and unrelated ones left out', () => {
    const lines = [
      line('validation raporunu masaüstüne kopyala', 'low'),
      line('raporu masaüstüne kopyala ve aç', 'low', { project: 'other#2' }),
      line('bara modelinde neden dört derece fark var', 'high'),
      line('raporu masaüstüne kopyala', 'medium', { daysAgo: PICKS.days + 1 }),
      line(undefined, 'low'),
    ]
    const got = similarPicks(lines, P, '⌨️ [yazılı mesaj] son raporu masaüstüne kopyala', NOW)
    expect(got.map(p => p.text)).toEqual(['validation raporunu masaüstüne kopyala', 'raporu masaüstüne kopyala ve aç'])
    expect(lowBacked(got)).toBe(true)
    expect(lowBacked(got.slice(0, 1))).toBe(false)
    expect(similarPicks(lines, P, 'tamam', NOW)).toEqual([])
    expect(similarPicks([line('⟦App⟧ raporu masaüstüne kopyala', 'high')], P, 'raporu masaüstüne kopyala', NOW)).toEqual([])  // 0.8.24
  })
  test('the classifier sees them as data, masked again, with the level chosen', () => {
    const prompt = buildPrompt({ message: 'son raporu kopyala', picks: [{ text: 'raporu kopyala PASSWORD=hunter22', chosen: 'low' }] })
    expect(prompt).toContain('<user_picks')
    expect(prompt).toContain('"raporu kopyala PASSWORD=***" → low')
    expect(buildPrompt({ message: 'x' })).not.toContain('<user_picks')
  })
})
