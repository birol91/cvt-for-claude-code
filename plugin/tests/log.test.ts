// Phase 5 pure tests: privacy, the ledger's signals, usage, report math, export rendering.
import { describe, expect, test } from 'claude-code/testing'

import type { LedgerLine, LogLine, TurnUsage } from '../types'
import { parseCommand } from '../hooks/policy'
import { excerpt, redact } from '../hooks/privacy'
import { MIN_GROUP, computeReport, explain, normalize, renderReport, savings, sourceOf, toCsv } from '../hooks/report'
import type { Row } from '../hooks/report'
import { feedbackOf, newTurnTools, observeTool, outputFailure, sameQuestion, turnSignals } from '../hooks/signals'
import { costSplit, total, transcriptTurn, turnUsage } from '../hooks/usage'

describe('privacy', () => {
  test('masks tokens, keys, passwords and URL credentials', () => {
    // fake keys are written with a '~' after their prefix and joined at run time, so no file holds a key-shaped string
    // (a host's secret scanning would block a push of the test file)
    const t = redact('use sk-~ant-api03-abcdefghijk and gh~p_abcdefghijklmnopqrstuvwxyz0123 with API_KEY=hunter2 at https://bob:pa55@example.com, password: s3cret, şifre: gizli123, Authorization: Bearer abc.def'.replace(/~/g, ''))
    for (const secret of ['sk-ant-api03', 'ghp_abc', 'hunter2', 'pa55', 's3cret', 'gizli123', 'abc.def']) expect(t.includes(secret)).toBe(false)
    expect(t).toContain('API_KEY=***')
    expect(t).toContain('https://***@example.com')
  })
  test('more key shapes: OpenAI project keys, Stripe, Hugging Face, PyPI, GitHub, Slack, AWS', () => {
    const keys = [
      'sk-~proj-AbCdEf0123456789_xyz-QRST', 'sk_~live_51HabcdefGHIJKLmnop', 'rk_~live_51HabcdefGHIJKLmnop', 'sk_~test_51HabcdefGHIJ',
      'hf~_abcdefghijklmnopqrstuvwxyzABCD', 'pypi~-AgEIcHlwaS5vcmcCJGFiY2RlZmdo', 'gh~p_abcdefghijklmnopqrstuvwxyz0123', 'gh~o_abcdefghijklmnopqrstuvwxyz0123',
      'github~_pat_11ABCDEFG0123456789_abcdefghijk', 'xo~xb-1234567890-abcdefghij', 'xo~xp-1234567890-abcdefghij', 'xo~xa-2-abcdefghij', 'xo~xs-1234567890-abcdef',
      'AK~IAABCDEFGHIJKLMNOP',
    ].map(k => k.replace('~', ''))
    for (const k of keys) {
      const t = redact(`use ${k} now`)
      expect(t).toBe('use *** now')
    }
    expect(redact('the hf_ prefix and sk_live_ alone are words')).toBe('the hf_ prefix and sk_live_ alone are words')
  })
  test('keeps ordinary text; cuts to 200 after masking, so a secret on the line is masked whole', () => {
    expect(redact('fix the token issue in the parser')).toBe('fix the token issue in the parser')
    const long = `${'a'.repeat(190)} sk-${'ant'}-api03-SECRETSECRETSECRET and more`
    const e = excerpt(long)
    expect(e.length <= 200).toBe(true)
    expect(e.includes('sk-ant')).toBe(false)
    expect(e.includes('SECRET')).toBe(false)
    expect(excerpt('x'.repeat(5000)).length).toBe(200)
  })
})

describe('signals', () => {
  test('explicit feedback, weak feedback, none', () => {
    expect(feedbackOf('vites yükselt lütfen')).toBe('feedback')
    expect(feedbackOf('daha derin düşün')).toBe('feedback')
    expect(feedbackOf('beğenmedim, tekrar')).toBe('feedback')
    expect(feedbackOf('beğenmedim, yeniden yap')).toBe('feedback')
    // 0.4.1: a bare "beğenmedim" is weak feedback only; `!düşün` alone is explicit, with new content an override (think).
    expect(feedbackOf('beğenmedim')).toBe('weak')
    expect(feedbackOf('!düşün')).toBe('feedback')
    expect(feedbackOf('!düşün neden?')).toBe('think')
    expect(feedbackOf('!düşün vites yükselt')).toBe('feedback')
    expect(feedbackOf('olmadı, tekrar dene')).toBe('weak')
    expect(feedbackOf('testleri çalıştır')).toBe(null)
  })
  test('Turkish words next to ı, ş, ç, ğ, ö, ü are whole words (no ASCII \\b)', () => {
    for (const t of ['olmadı', 'Olmadı.', 'OLMADI!', 'hâlâ olmadı', 'yanlış', 'hatalı', 'emin misin?', 'bir daha bak', 'öyle değil', 'Hayır, öyle değil', 'İstediğim bu değil, olmadı']) {
      expect(feedbackOf(t)).toBe('weak')
    }
    for (const t of ['olmadıkça bekle', 'yanlışlıkla sildim, geri al', 'hatalıyı bul', 'emin misiniz demeyelim']) expect(feedbackOf(t)).toBe(null)
  })
  test('weak feedback only in a short message (12 words or fewer); "hayır," at the start counts', () => {
    expect(feedbackOf('hayır, B yi seç')).toBe('weak')
    expect(feedbackOf('hayır bunu değil')).toBe(null)
    expect(feedbackOf('Bu fonksiyon hatalı girdi verildiğinde ne döndürüyor, yanlış bir değer mi yoksa bir istisna mı fırlatıyor?')).toBe(null)
    expect(feedbackOf('parser yanlış sonucu neden döndürüyor')).toBe('weak')
    // 0.4.1: explicit feedback counts in a message of 12 words or fewer, or when it opens a longer one.
    expect(feedbackOf(`${'uzun bir açıklama '.repeat(10)} vites yükselt`)).toBe(null)
    expect(feedbackOf(`Vites yükselt: ${'uzun bir açıklama '.repeat(10)}`)).toBe('feedback')
    expect(feedbackOf(`"daha derin düşün" ${'ve şunu da yap '.repeat(5)}`)).toBe('feedback')
    expect(feedbackOf(`Beğenmedim, tekrar yap; ${'şu ayrıntıları da ekle '.repeat(4)}`)).toBe('feedback')
    expect(feedbackOf(`README'ye vites yükselt komutunu anlatan bir bölüm ekle ve örnekleri güncelle lütfen tamam mı`)).toBe(null)
  })
  test('the same question, asked again', () => {
    expect(sameQuestion('neden test kırıldı acaba?', 'Neden test kırıldı acaba')).toBe(true)
    expect(sameQuestion('neden test kırıldı acaba?', 'README dosyasını güncelle')).toBe(false)
    expect(sameQuestion('What is 2+2? Answer with the number only.', 'What is 12*12? Answer with the number only.')).toBe(false)
    expect(sameQuestion('please check why the parser test fails on windows today', 'please check why the parser test fails on windows again')).toBe(false)
    expect(sameQuestion('please check why the parser test fails on windows today again', 'please check why the parser test fails on windows today')).toBe(true)
  })
  test('red tests and build errors only in a test or build command output', () => {
    expect(outputFailure('npm test', 'Tests: 2 failed, 5 passed, 7 total', false)).toEqual({ test: true, build: false })
    expect(outputFailure('npx tsc -p .', 'src/a.ts(3,1): error TS2304: Cannot find name', true)).toEqual({ test: false, build: true })
    expect(outputFailure('pytest -q', '0 failed, 12 passed', false).test).toBe(false)
    expect(outputFailure('cat notes.txt', 'FAIL everything\nerror TS2304', false)).toEqual({ test: false, build: false })
  })
  test('struggle: Bash error, the same command again, a failed edit, re-reads reset by an edit', () => {
    const t = newTurnTools()
    const failed = new Set<string>()
    const bash = (command: string, isError: boolean, text = '') => {
      const f = observeTool(t, failed, { tool: 'Bash', input: { command }, isError, text })
      if (f) failed.add(f)
    }
    bash('make  test', true, 'Exit code 2')
    bash('make test', true, 'Exit code 2')
    observeTool(t, failed, { tool: 'Edit', input: { file_path: '/w/a.ts' }, isError: true, text: 'String not found' })
    observeTool(t, failed, { tool: 'Read', input: { file_path: '/w/b.ts' }, isError: false, text: '' })
    observeTool(t, failed, { tool: 'Read', input: { file_path: '/w/b.ts' }, isError: false, text: '' })
    observeTool(t, failed, { tool: 'Edit', input: { file_path: '/w/b.ts' }, isError: false, text: '' })
    observeTool(t, failed, { tool: 'Read', input: { file_path: '/w/b.ts' }, isError: false, text: '' })
    expect(t.struggle).toEqual({ bash_error: 2, test_fail: 0, build_fail: 0, edit_fail: 1, repeat_fail: 1, read_loop: 1 })
    expect([...t.edited]).toEqual(['/w/b.ts'])
    expect(t.lastFailed).toBe(false)
  })
  test('neutral turns drop struggle; fail after a lowered turn; redo at a higher level', () => {
    const struggle = { bash_error: 1, test_fail: 1, build_fail: 0, edit_fail: 0, repeat_fail: 0, read_loop: 0 }
    const base = { feedback: null, repeat: false, higherThanLast: false, lowered: true, reEdits: 1, struggle, neutral: false }
    expect(turnSignals(base)).toEqual({ bash_error: 1, test_fail: 1, re_edit: 1, fail_after_lowered: 2 })
    expect(turnSignals({ ...base, neutral: true })).toEqual({})
    expect(turnSignals({ ...base, struggle: { ...struggle, bash_error: 0, test_fail: 0 }, reEdits: 0, feedback: 'feedback', higherThanLast: true })).toEqual({ feedback: 1, redo_higher: 1 })
  })
})

describe('usage', () => {
  const row = (id: string, ts: string, out: number, extra: Record<string, unknown> = {}) => JSON.stringify({
    type: 'assistant', timestamp: ts, effort: 'medium', message: { id, model: 'claude-opus-5-5', usage: {
      input_tokens: 3, output_tokens: out, cache_read_input_tokens: 100, cache_creation_input_tokens: 50,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 50 }, output_tokens_details: { thinking_tokens: 7 } } }, ...extra,
  })
  test('transcript: one row per message id with the most output, main loop and the window only', () => {
    const text = [
      'cut line {"type":"assistant"',
      row('m1', '2026-11-30T10:00:01Z', 5), row('m1', '2026-11-30T10:00:02Z', 40),
      row('m2', '2026-11-30T10:00:03Z', 20),
      row('m3', '2026-11-30T10:00:04Z', 99, { isSidechain: true }),
      row('m4', '2026-11-30T11:00:00Z', 99),
    ].join('\n')
    const tr = transcriptTurn(text, Date.parse('2026-11-30T10:00:00Z'), Date.parse('2026-11-30T10:00:10Z'))
    expect(tr).toEqual({ requests: 2, seen: 'medium', thinking: 14, cache_write_5m: 0, cache_write_1h: 100, output: 60 })
    expect(turnUsage({ input: 6, cache_read: 200, cache_write: 100, output: 60 }, 2, tr).xcheck).toBe('ok')
    expect(turnUsage({ input: 6, cache_read: 200, cache_write: 100, output: 60 }, 3, tr).xcheck).toBe('partial')
    expect(turnUsage({ input: 6, cache_read: 200, cache_write: 100, output: 60 }, 2, null)).toEqual({ usage: { input: 6, cache_read: 200, cache_write: 100, output: 60, cache_write_5m: null, cache_write_1h: null, thinking: null }, xcheck: 'n/a' })
  })
  test('list price by token type; an unknown cache TTL is priced as 1 h', () => {
    const c = costSplit({ input: 1e6, cache_read: 1e6, cache_write: 1e6, output: 1e6, thinking: 2.5e5, cache_write_5m: null, cache_write_1h: null }, 'claude-opus-5-5')
    expect(c).toEqual({ input: 4, cache_read: 0.2, cache_write_5m: 0, cache_write_1h: 8, output: 15, thinking: 5 })
    expect(total(costSplit({ input: 0, cache_read: 0, cache_write: 1e6, output: 0, cache_write_5m: 1e6, cache_write_1h: 0, thinking: 0 }, 'claude-sonnet-5-5'))).toBe(2.5)
  })
})

const U = (output: number, thinking: number | null = null): TurnUsage => ({ input: 10, cache_read: 1000, cache_write: 0, output, cache_write_5m: 0, cache_write_1h: 0, thinking })
let k = 0
const line = (o: Partial<LogLine>): LogLine => ({
  v: 2, ts: '2026-11-30T10:00:00.000Z', kind: 'turn', session: 's1', turnId: `t${++k}`, mode: 'on', model: 'claude-opus-5-5',
  user: 'high', would: 'high', chosen: 'high', sent: 'high', reason: 'user-level', skip: null, steps: 1, text: 'x', usage: U(1000), ...o,
})
const rows = (ls: LogLine[]) => ls.map(normalize).filter((r): r is Row => r !== null)

describe('report', () => {
  test('reads v1 and v2 lines alike', () => {
    const v1 = normalize({ v: 1, ts: '2026-11-30T09:00:00.000Z', kind: 'turn', session: 's0', turnId: 'old', mode: 'on', user: 'high', would: 'low', sent: 'high', reason: 'fixed-rule', steps: 2, text: 'a' })
    expect(v1).toMatchObject({ chosen: 'low', source: 'fixed-rule', usage: null, cost: null, wouldLower: true, lowered: false })
    expect(normalize({ v: 2, ts: 'x', kind: 'settings', session: 's' })).toBe(null)
    expect(sourceOf('pin/effort')).toBe('/effort')
    expect(sourceOf('fixed-rule+think')).toBe('!düşün')
    expect(sourceOf('pending')).toBe('error-fallback')
    expect(sourceOf('fixed-rule+start')).toBe('fixed-rule')
    expect(sourceOf('carried+floor+think')).toBe('!düşün')
    expect(sourceOf('ack')).toBe('ack')
  })
  test('the stay-at-your-level ratio counts routed turns only; the savings text says the factors are unvalidated', () => {
    const rs = rows([...Array(5)].map(() => line({ sent: 'low', chosen: 'low', would: 'low' })).concat([...Array(10)].map(() => line({ skip: 'slash', reason: 'skip:slash' }))))
    const d = computeReport(rs, [], [], 'week')
    expect([d.decided, d.stay]).toEqual([5, 0])
    expect(renderReport(d)).toContain('**unvalidated**')
  })
  test('distribution and the stay-at-your-level warning above 70%', () => {
    // 7 of 10 at the user's level: exactly 70%, no warning.
    const seven = rows([...Array(7)].map(() => line({})).concat([...Array(3)].map(() => line({ would: 'medium', chosen: 'medium', reason: 'fixed-rule' }))))
    const d = computeReport(seven, [], [], 'week')
    expect(d.levels.high).toEqual({ user: 10, chosen: 7, sent: 10, seen: 0 })
    expect(d.levels.medium.chosen).toBe(3)
    expect(d.stay).toBe(0.7)
    expect(d.stayWarn).toBe(false)
    const eight = rows([...Array(8)].map(() => line({})).concat([...Array(2)].map(() => line({ chosen: 'low', would: 'low' }))))
    const e = computeReport(eight, [], [], 'week')
    expect(e.stayWarn).toBe(true)
    expect(renderReport(e)).toContain('CVT is passive')
    // Too few decided turns: no ratio, no warning.
    const few = computeReport(rows([line({}), line({})]), [], [], 'today')
    expect(few.stayWarn).toBe(false)
    expect(renderReport(few)).toContain('Stay-at-your-level ratio: hidden')
  })
  test('small groups are hidden from the per-level cost table', () => {
    const rs = rows([...Array(MIN_GROUP)].map(() => line({})).concat([line({ sent: 'medium', user: 'medium', chosen: 'medium', would: 'medium' })]))
    const d = computeReport(rs, [], [], 'week')
    expect(d.perLevel.map(g => g.level)).toEqual(['high'])
    expect(d.hiddenLevels).toBe(1)
    expect(renderReport(d)).toContain('1 level group(s) hidden')
  })
  test('savings: conservative, output and thinking only', () => {
    // Ran at medium below the user's high. Output 1e6 tokens of Opus = $20; at high it would have cost 20 × (1/0.7 − 1) ≈ $8.57 more.
    const lowered = rows([line({ sent: 'medium', chosen: 'medium', would: 'medium', usage: U(1e6) })])
    const on = savings(lowered)
    expect(on.mode).toBe('on')
    expect(Math.round(on.saved * 100) / 100).toBe(8.57)
    expect(on.extra).toBe(0)
    // A raised turn counts against: ran at xhigh above the user's high, 20 × (1 − 1/1.19) extra.
    const up = savings(rows([line({ sent: 'xhigh', chosen: 'xhigh', would: 'xhigh', usage: U(1e6) })]))
    expect(Math.round(up.net * 100) / 100).toBe(-3.19)
    // 0.7.0 (no shadow): a turn the person sent at their own level saves nothing, whatever CVT chose.
    expect(savings(rows([line({ chosen: 'low', would: 'low', usage: U(1e6) })])).net).toBe(0)
    expect(renderReport(computeReport(lowered, [], [], 'week'))).toContain('CVT saved')
  })
  test('suspicious decisions, undecided rate, asked again, ledger counts', () => {
    const rs = rows([
      line({ sent: 'low', chosen: 'low', would: 'low', steps: 20, usage: U(5000) }),
      line({ steps: 1, usage: U(50) }),
      line({ reason: 'pending', chosen: null, would: null }),
      line({ asked_again: 'feedback', prev_lowered: 'would' }),
      line({ skip: 'slash', reason: 'skip:slash' }),
    ])
    const ledger: LedgerLine[] = [{ v: 1, ts: 'x', session: 's1', turnId: 't1', repo: null, msg_type: 'short', mode: 'on', user: 'high', sent: 'high', chosen: 'low', lowered: false, would_lower: true, neutral: false, signals: { bash_error: 2, feedback: 1 }, rubric_version: 'none' }]
    const d = computeReport(rs, ledger, [], 'week')
    expect(d.under.length).toBe(1)
    expect(d.over.length).toBe(1)
    expect(d.routable).toBe(4)
    expect(d.undecided).toBe(1)
    expect(d.askedAgainAfterLowered).toEqual({ sent: 0, would: 1 })
    expect(d.signals.find(g => g.signal === 'bash_error')).toEqual({ signal: 'bash_error', n: 2, lowered: 0, wouldLower: 2 })
    const md = renderReport(d)
    expect(md).toContain('List price; quality not measured')
    expect(md).toContain('Undecided turn rate: 1 of 4')
    expect(md).toContain('Classifier: no runs in this period')
  })
  test('explain names the reason; CSV defuses formulas and quotes', () => {
    const rs = rows([line({ chosen: 'low', would: 'low', reason: 'fixed-rule', text: '=HYPERLINK("x"), then more' })])
    expect(explain(rs, 5)).toContain('interim fixed rule')
    const csv = toCsv(rs)
    expect(csv.split('\n')[0].startsWith('ts,session,turnId')).toBe(true)
    expect(csv).toContain(`"'=HYPERLINK(""x""), then more"`)
  })
})

describe('commands (Phase 5)', () => {
  test('report, explain, label, export parse; an export takes no path', () => {
    expect(parseCommand('report')).toEqual({ kind: 'report', period: 'week' })
    expect(parseCommand('rapor bugün')).toEqual({ kind: 'report', period: 'today' })
    expect(parseCommand('explain 3')).toEqual({ kind: 'explain', count: 3 })
    expect(parseCommand('explain 99').kind).toBe('help')
    expect(parseCommand('label medium')).toEqual({ kind: 'label', level: 'medium' })
    expect(parseCommand('label max').kind).toBe('help')
    expect(parseCommand('export csv')).toEqual({ kind: 'export', format: 'csv', period: 'week' })
    expect(parseCommand('export json month')).toEqual({ kind: 'export', format: 'json', period: 'month' })
    expect(parseCommand('export csv ../../etc/passwd').kind).toBe('help')
    expect(parseCommand('export csv /tmp/x.csv').kind).toBe('help')
    expect(parseCommand('export xml').kind).toBe('help')
  })
})
