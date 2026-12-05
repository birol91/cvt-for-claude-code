// Phase 7 project profile, LOGGED ONLY (2026-12-01): pure functions, no `$`. The wiring is in
// research/phase7/profile/WIRING.md. Nothing here changes what the model sees: it computes what a profile WOULD do
// and builds the log lines that say so.
//
// Rules (the author's decision, 2026-12-01):
// - per project, a listed skill not used in the last 30 days would get its description cut to one line (name kept);
// - a built-in tool of the fixed candidate list, in front and not used in the last 30 days, would be deferred
//   (ToolSearch still loads it mid-session; measured cache-safe). Core tools are never touched: only candidates are;
// - `vault-ops` and every skill in the `profilePinned` setting are never shortened;
// - a project with fewer than 5 earlier sessions is never touched;
// - a use is recorded at once and counts from the next session (the decision is made once at session start).
//
// History file `profile.jsonl` (state dir, append-only), one line per first use of a skill or tool per project per
// UTC day, plus one `session` line per session start (to count sessions; `name` is the session id):
//   {"v":1,"ts":"…","project":"<repo identity>","kind":"skill"|"tool"|"session","name":"…"}
// Names only: no paths, no message text.

export type ProfileKind = 'skill' | 'tool' | 'session'
export type ProfileEntry = { v: 1; ts: string; project: string; kind: ProfileKind; name: string }

export const WINDOW_DAYS = 30
export const MIN_SESSIONS = 5
/** Built-in tools a profile may defer (Phase 7: heavy in front, rarely used). Nothing else is ever deferred. */
export const DEFER_CANDIDATES: readonly string[] = [
  'Artifact', 'Workflow', 'ScheduleWakeup', 'ReportFindings', 'ListAgents', 'ShareOnboardingGuide', 'SendFeedback', 'AskUserQuestion',
]
/** Always pinned, whatever `profilePinned` says (CLAUDE.md triggers it by name). */
export const ALWAYS_PINNED = 'vault-ops'
/** Measured chars per token (Phase 7 regression): tool JSON, other text. */
const CPT_TOOL = 2.69
const CPT_TEXT = 2.66
const DAY_MS = 86_400_000

const KINDS = new Set<ProfileKind>(['skill', 'tool', 'session'])

/** The valid lines of `profile.jsonl`; any other line is skipped. */
export function parseProfile(text: string): ProfileEntry[] {
  const out: ProfileEntry[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line) as Partial<ProfileEntry>
      if (r.v === 1 && typeof r.ts === 'string' && !Number.isNaN(Date.parse(r.ts)) && typeof r.project === 'string' && r.project
        && typeof r.kind === 'string' && KINDS.has(r.kind) && typeof r.name === 'string' && r.name) {
        out.push({ v: 1, ts: r.ts, project: r.project, kind: r.kind, name: r.name })
      }
    } catch {
      // not a record
    }
  }
  return out
}

/** `plugin:skill` and `skill` are the same skill (matching on the last part keeps more skills full, never fewer). */
export const skillKey = (name: string): string => name.slice(name.lastIndexOf(':') + 1)
const keyOf = (kind: ProfileKind, name: string): string => (kind === 'skill' ? skillKey(name) : name)

/**
 * The line to append for a use, or null when this project already has one for it today (UTC) in `history` (the file
 * as read at session start plus the lines this process appended since). Two processes may both append one: harmless.
 */
export function useLine(history: readonly ProfileEntry[], project: string, kind: 'skill' | 'tool', name: string, nowMs: number): ProfileEntry | null {
  const ts = new Date(nowMs).toISOString()
  const day = ts.slice(0, 10)
  const k = keyOf(kind, name)
  if (history.some(h => h.project === project && h.kind === kind && h.ts.slice(0, 10) === day && keyOf(h.kind, h.name) === k)) return null
  return { v: 1, ts, project, kind, name }
}

/** The line that counts a session (written once per session start). */
export const sessionLine = (project: string, session: string, nowMs: number): ProfileEntry =>
  ({ v: 1, ts: new Date(nowMs).toISOString(), project, kind: 'session', name: session })

export type SkillListed = { name: string; tokens?: number }
export type FrontTool = { name: string; description?: string }

export type ProfileDecision = {
  reason: 'profile' | 'unknown-project' | 'no-project'
  /** Earlier sessions of this project (this one not counted). */
  sessions_seen: number
  would_shorten: string[]
  would_defer: string[]
  /** Listed skills and candidate tools kept full because they were used in the window (pinned ones not here). */
  kept: { skills: string[]; tools: string[] }
  /** Listed skills kept full because they are pinned. */
  pinned: string[]
  /** Estimated tokens per request the profile would save; null when no size was known. */
  est_tokens: number | null
}

export type ProfileInput = {
  history: readonly ProfileEntry[]
  nowMs: number
  project: string | null
  /** This session's id: its own `session` line, if already written, is not counted. */
  session: string
  /** The session's skill listing (the breakdown's `skills.skillFrontmatter`); empty when unknown. */
  skills: readonly SkillListed[]
  /** Built-in tools in front this session (seen through `tool.describe`, not deferred). */
  front: readonly FrontTool[]
  /** The `profilePinned` setting; `vault-ops` is pinned in any case. */
  pinned: readonly string[]
}

/** What a profile would shorten and defer this session, under the rules at the top of this file. */
export function decideProfile(i: ProfileInput): ProfileDecision {
  const empty = { would_shorten: [], would_defer: [], kept: { skills: [], tools: [] }, pinned: [], est_tokens: null }
  if (!i.project) return { reason: 'no-project', sessions_seen: 0, ...empty }
  const mine = i.history.filter(h => h.project === i.project && Date.parse(h.ts) <= i.nowMs)
  const sessions_seen = new Set(mine.filter(h => h.kind === 'session' && h.name !== i.session).map(h => h.name)).size
  if (sessions_seen < MIN_SESSIONS) return { reason: 'unknown-project', sessions_seen, ...empty }

  const since = i.nowMs - WINDOW_DAYS * DAY_MS
  const used = new Set(mine.filter(h => h.kind !== 'session' && Date.parse(h.ts) >= since).map(h => `${h.kind}:${keyOf(h.kind, h.name)}`))
  const pinnedKeys = new Set([ALWAYS_PINNED, ...i.pinned].map(skillKey))

  const d: ProfileDecision = { reason: 'profile', sessions_seen, would_shorten: [], would_defer: [], kept: { skills: [], tools: [] }, pinned: [], est_tokens: null }
  let est = 0
  let sized = false
  for (const s of i.skills) {
    const k = skillKey(s.name)
    if (pinnedKeys.has(k)) d.pinned.push(s.name)
    else if (used.has(`skill:${k}`)) d.kept.skills.push(s.name)
    else {
      d.would_shorten.push(s.name)
      if (typeof s.tokens === 'number') {
        est += Math.max(0, s.tokens - Math.ceil((s.name.length + 3) / CPT_TEXT))
        sized = true
      }
    }
  }
  for (const t of i.front) {
    if (!DEFER_CANDIDATES.includes(t.name)) continue
    if (used.has(`tool:${t.name}`)) d.kept.tools.push(t.name)
    else {
      d.would_defer.push(t.name)
      if (typeof t.description === 'string') {
        est += Math.round(t.description.length / CPT_TOOL)
        sized = true
      }
    }
  }
  d.est_tokens = sized ? est : null
  return d
}

/** The name in this session's `would` lists that a use hits (a `would_miss`), or null. */
export function missOf(d: ProfileDecision, kind: 'skill' | 'tool', name: string): string | null {
  if (kind === 'tool') return d.would_defer.includes(name) ? name : null
  const k = skillKey(name)
  return d.would_shorten.find(s => skillKey(s) === k) ?? null
}

/** The `profile` object of a log line (the lead adds `kind: 'profile'` and this field to LogLine). */
export type ProfileView =
  | {
    sessions_seen: number
    would_shorten: { count: number; names: string[] }
    would_defer: { count: number; names: string[] }
    kept: { skills: string[]; tools: string[] }
    pinned: string[]
    est_tokens: number | null
    /** Listed skills and in-front built-in tools seen this session (counts). */
    listed: { skills: number; front_tools: number }
  }
  | { category: 'skill' | 'tool'; name: string }

export type ProfileLogLine = {
  v: 1
  ts: string
  kind: 'profile'
  event: 'would' | 'would_miss'
  session: string
  repo: string | null
  mode: 'on'
  why: ProfileDecision['reason'] | null
  turnId?: string
  profile: ProfileView
}

/** The session's one `would` line: counts and names of skills and tools only. */
export function wouldLine(a: { ts: string; session: string; repo: string | null; mode: 'on'; d: ProfileDecision; skills: number; front: number }): ProfileLogLine {
  const { d } = a
  return {
    v: 1, ts: a.ts, kind: 'profile', event: 'would', session: a.session, repo: a.repo, mode: a.mode, why: d.reason,
    profile: {
      sessions_seen: d.sessions_seen,
      would_shorten: { count: d.would_shorten.length, names: [...d.would_shorten] },
      would_defer: { count: d.would_defer.length, names: [...d.would_defer] },
      kept: { skills: [...d.kept.skills], tools: [...d.kept.tools] },
      pinned: [...d.pinned],
      est_tokens: d.est_tokens,
      listed: { skills: a.skills, front_tools: a.front },
    },
  }
}

/** A `would_miss` line: a skill or tool the profile would have shortened or deferred was used (once per name per session). */
export function missLine(a: { ts: string; session: string; repo: string | null; mode: 'on'; turnId?: string; category: 'skill' | 'tool'; name: string }): ProfileLogLine {
  return {
    v: 1, ts: a.ts, kind: 'profile', event: 'would_miss', session: a.session, repo: a.repo, mode: a.mode, why: null,
    ...(a.turnId ? { turnId: a.turnId } : {}),
    profile: { category: a.category, name: a.name },
  }
}
