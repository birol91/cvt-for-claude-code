// Phase 5b runtime: session renewal through a handoff note, and keep-warm. Wires renewal.ts (pure) to the engine.
//
// The flow (research/prototype T13, T13b): when the offer conditions hold and the cache is warm, the note is prepared
// with $.model.fork at `high` (no turn is added to the main thread); an explicit approval (/cvt devir; a typed "devir"
// or the band's button while an offer is open) or, in `on` with the person's standing permission, CVT itself
// switches: $.command.run('clear'), then $.prompt.submit with the note framed as data. A message or any other turn
// while the note is prepared, offered or approved cancels (it runs in the old session); one typed during the switch is
// held and delivered after the new session's handoff turn. No new renewal until the person's first message there
// (pickup_hold). SDK sessions (an SDK app, `-p`) do not renew unless `renewalSdk` is on: such a host renews itself.
// Only `on` acts: in `off` there is no fork, toast, band button, clear or submit, and a typed "devir" is an ordinary message.
//
// State is module memory: the process outlives a /clear (a session.start that follows one mid-switch continues the
// switch). What the new session needs after a process restart (an SDK host app) is in `carry.json` in
// the state folder. Every entry point is fail-open: an error is reported once and the session goes on as if CVT were
// not there. The tick never waits on a fork: preparing and pinging run detached, each under a timeout.
import type { EngineInterface } from 'claude-code'

import type { Decision, Level, LogLine, RenewalMode, Settings, TurnUsage } from '../types'
import { ROUTABLE, isUserOrigin } from './policy'
import { periodStart } from './report'
import * as R from './renewal'
import { persist, report, safely, setView, settingsNow, syncOverrides, withTimeout } from './state'
import { appendLog, deleteCarry, iso, readCarry, readLogs, sessionTranscript, writeCarry, writeHandoff } from './store'
import { costSplit, total } from './usage'

type Note = {
  text: string
  tokens: number
  context: number
  oldSession: string
  renewalId: string
  path: string | null
  preparedAt: number
  cut: string[]
  verified: string[]
  /** The standing instructions the note carries (CVT's list with the verified quotes added). */
  standing: string[]
  costUsd: number | null
}

type From = { id: string; start: number | null; before: number; oldSession: string; auto: boolean; chainDepth: number; noteTokens: number }

const fresh = () => ({
  machine: R.IDLE,
  /** A preparation's generation: a fork result for an older one is dropped. */
  gen: 0,
  /** This renewal runs on the standing permission (no question). */
  auto: false,
  /** 0.8.7: the save turn's level, named on approval (`/cvt renew <level>` or MANUAL's answer); null: R.SAVE_EFFORT. */
  saveLevel: null as Level | null,
  /** 0.8.8: CVT sent the new session's first message itself (renewalLoad set), at this level (null: R.SAVE_EFFORT). */
  autoLoad: false,
  loadLevel: null as Level | null,
  /** 0.8.9: the save turn started early, while the note was still in work ('running'), and has ended ('done'). */
  early: 'none' as 'none' | 'running' | 'done',
  /** 0.6.6: the offer is past the daily or the chain cap ('daily-cap' | 'task-cap'): it asks, and says so. */
  overCap: null as string | null,
  /** 0.6.8: the frame waiting for the person's first message in the new session (sent before it, one turn). */
  pendingFrame: null as string | null,
  /** 0.6.8: the next turn carries the frame (pickupPending), and this turn does (pickupTurn: its end is the pickup). */
  pickupPending: false,
  pickupTurn: false,
  renewalId: null as string | null,
  note: null as Note | null,
  noteStale: false,
  queue: [] as string[],
  /** Held messages submitted after the handoff turn, in order: their turns are the person's. */
  held: [] as string[],
  pickupHold: false,
  expectHandoff: false,
  carry: null as R.Carry | null,
  /** The renewal this session came from. */
  from: null as From | null,
  /** Routed (user) turns since the renewal: the carried level's window. */
  userTurnsSince: 0,
  nextOfferAt: 0,
  prepRetryAt: 0,
  decisions: [] as Decision[],
  /** The person's own prompts in this session, whole, memory only: what a quoted instruction is checked against. */
  userTexts: [] as string[],
  /** Checked quotes carried from earlier sessions of the chain (also checked against). */
  quotes: [] as string[],
  /** The standing instructions CVT carries: the carried ones and those in the person's own messages here. */
  standing: [] as string[],
  last: null as R.LastTurn | null,
  /** 0.8.11: the person's last prompt and its answer (CVT's own turns, the save turn included, are not counted). */
  lastReal: null as R.LastExchange | null,
  context: 0,
  lastLevel: null as Level | number | null,
  userLevel: null as Level | null,
  turn: 0,
  /** The main thread's cache: the last write's TTL and time, the last sleep CVT saw, the pings so far. */
  warm: { ttl: null as '1h' | '5m' | null, lastWrite: 0, sleptAt: 0, pings: 0 },
  askedTool: false,
})

/** Everything about the running session; `bg`, the clock and the timer outlive a /clear. */
let rs = fresh()
// 0.8.16: `monitors` maps a Monitor's task id to its expiry (ms); the session is untracked (`unknown`) only after a cron,
// a scheduled wakeup or a Monitor whose start CVT could not read
// 0.8.19 (seen live, 2026-12-18: "4 background job(s) still running" with none running): `shells` maps a main-thread
// background command's task id to its expiry and name. The plain counter before it drifted: it counted subagents' own
// background commands and background agents, was lowered by any notice (twice for a stopped job, not at all for a notice
// read inside a running turn) and never expired. Background agents are not counted here: the engine's agent list says
// whether one runs (agentsBusy).
let bg = { unknown: false, monitors: new Map<string, number>(), shells: new Map<string, { until: number; at: number; what: string }>() }
/** When the person was last told of background commands not seen to end; a second /cvt renew within SHELL_OVERRIDE_MS passes. */
let shellAsk = 0
const SHELL_OVERRIDE_MS = 120_000
/** A background command's own limit when the call names none (the engine's default, 30 min) and the margin after it. */
const SHELL_DEFAULT_MS = 1_800_000
const SHELL_MARGIN_MS = 60_000
let lastActivity = 0
let lastUser = 0
let lastTick = 0
let turnRunning = false
let ticking = false
/** Note forks in flight (a stale one may still run), and whether a ping runs: both detached from the tick. */
let preparing = 0
let pinging = false
/** An SDK session (an SDK app, `-p`): renewal is off there unless `renewalSdk` (the host renews itself). */
let sdk = false
/**
 * 0.8.4: the host says it follows a renewal itself ($CVT_HOST_RENEWAL=1, set by an SDK host app): CVT renews its
 * SDK sessions as in a terminal. The offer reaches the host as the toast it is (an SDK host gets it as a `ui_toast`
 * system message); the host shows it and answers with /cvt renew, /cvt renew no or /cvt renew always. (A question
 * CVT asks itself outside a turn does not reach an SDK host: seen live, 2026-12-05.)
 */
let hostRenewal = false
let timer: { cancel: () => void } | null = null
let counts: { at: number; renewals: number; questions: number } | null = null
/** The classifier's view of the last turn and user message (register.tsx sets it): what a renewal carries. */
let tailNow: Pick<R.Carry, 'tail' | 'prevUser'> = { tail: null, prevUser: null }

export const TICK_MS = 10_000
/** The person's prompts kept for the quote check, characters. */
const USER_TEXT_MAX = 400_000
/** How long a detached note fork and a keep-warm ping may run before CVT gives up on them. */
// 0.6.7 (test 1, 2026-12-02): 90 s → 240 s; the fuller 0.6.4 note (~6k tokens) at ~300k context timed out every time.
export const PREPARE_TIMEOUT_MS = 240_000
export const PING_TIMEOUT_MS = 30_000

/** The renewal mode in force: an SDK session's is off unless `renewalSdk` (keep-warm is not affected). */
export const renewalMode = (s: Settings): RenewalMode => (sdk && !s.renewalSdk && !hostRenewal ? 'off' : s.renewal)

/** Renewal and keep-warm act (fork, toast, button, clear, submit) only in `on`. */
export const acts = (s: Settings): boolean => s.mode === 'on'

async function log($: EngineInterface, line: Omit<LogLine, 'v' | 'ts' | 'session'> & { session?: string }): Promise<void> {
  await safely($, 'log write', async () => {
    const session = line.session ?? (await $.session.id())
    await appendLog($, { v: 2, ts: iso(await $.clock.now()), ...line, session } as LogLine)
  }, undefined)
}

async function view($: EngineInterface): Promise<void> {
  await safely($, 'renewal view', async () => {
    const s = await settingsNow($)
    await setView($, {
      phase: rs.machine.phase, context: rs.context, noteTokens: rs.note?.tokens ?? null, standing: s.renewalStanding,
      asked: rs.machine.phase === 'preparing' && !rs.machine.approved,
      over: acts(s) && renewalMode(s) !== 'off' && rs.context >= s.renewalThreshold,
    })
  }, undefined)
}

function step(ev: R.MEvent, now: number): R.MAction {
  const t = R.transition(rs.machine, ev, now)
  rs.machine = t.m
  return t.action
}

const forkCost = (r: unknown): { usage: Record<string, number> | null; cost: number | null } => {
  const u = (r as { usage?: Record<string, number> }).usage
  if (!u) return { usage: null, cost: null }
  const usage = {
    input: u.input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, cache_write: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0,
  }
  return { usage, cost: Number(total(costSplit(usage, (r as { model?: string }).model ?? null)).toFixed(6)) }
}

/** Keeps one of the person's own prompts for the quote check (the oldest go past USER_TEXT_MAX); notes its standing instructions. */
function keepUserText(text: string) {
  rs.userTexts.push(text)
  while (rs.userTexts.reduce((n, t) => n + t.length, 0) > USER_TEXT_MAX && rs.userTexts.length > 1) rs.userTexts.shift()
  rs.standing = R.addStanding(rs.standing, R.detectStanding(text))
}

/** Takes one of the person's own prompts: kept for the quote check, its standing instructions and decisions noted. */
async function takeUserText($: EngineInterface, text: string) {
  keepUserText(text)
  await addDecisions($, R.detectDecisions(text, 'user'), 'user')
}

// ---- the session's life ----

/**
 * session.start: a new process, a resumed session, or a host's session.start after a /clear. One that comes while
 * CVT's own switch runs (or right after it, a fresh carry for this session) continues the switch: its queue, the
 * expected handoff turn and the carry stay. Otherwise the session starts over: a carry another process wrote for this
 * folder is taken, and the person's own prompts in this session's transcript (a resume, a restart) are read back for
 * the quote check. Resolves true when it continued a switch (register.tsx then keeps the person's pin).
 */
export async function sessionStart($: EngineInterface): Promise<boolean> {
  const now = await $.clock.now()
  const id = await safely($, 'session id', () => $.session.id(), '')
  const root = await safely($, 'root', () => $.session.root(), null as string | null)
  sdk = (await safely($, 'entrypoint', async () => (await $.env.get('CLAUDE_CODE_ENTRYPOINT')) ?? '', '')).startsWith('sdk')
  hostRenewal = (await safely($, 'host renewal', async () => (await $.env.get('CVT_HOST_RENEWAL')) ?? '', '')) === '1'
  const c = rs.carry
  const continuing = rs.machine.phase === 'switching' || (c !== null && c.newSession === id && now - c.ts <= R.CARRY_FRESH_MS && c.root === root)
  if (continuing) {
    await log($, { kind: 'renewal', event: 'session-start', renewal_id: rs.from?.id ?? rs.renewalId, why: `continue:${rs.machine.phase}` })
    if (!timer) startTimer($)
    return true
  }
  rs = fresh()
  bg = { unknown: false, monitors: new Map(), shells: new Map() }
  shellAsk = 0
  turnRunning = ticking = pinging = false
  preparing = 0
  counts = null
  lastActivity = lastUser = lastTick = now
  await safely($, 'carry read', async () => {
    const disk = await readCarry<R.DiskCarry>($)
    if (!disk) return
    // Past its life it is deleted unread; a fresh one for another folder or session is left to its owner.
    if (disk.v !== 1 || !(now - disk.ts <= R.CARRY_FRESH_MS)) return void (await deleteCarry($))
    if (disk.newSession !== null || disk.root !== root || disk.oldSession === id) return
    // Re-read right before taking it: another process may have taken this carry, or written a newer one. Taking it
    // deletes it (what it held now lives in this process's memory). A carry CVT did not switch into itself (newSession
    // null: a host's, Phase 9) brings its levels and flags only: no quote or decision text is taken from a file CVT
    // cannot verify (0.4.5). CVT's own switch keeps them in memory (adopt in doSwitch).
    const cur = await readCarry<R.DiskCarry>($).catch(() => null)
    if (!cur || cur.renewalId !== disk.renewalId || cur.newSession !== null) return
    await deleteCarry($)
    adopt({ ...cur, quotes: [], decisions: [], tail: null, prevUser: null }, id)
  }, undefined)
  await safely($, 'transcript seed', async () => {
    const text = await sessionTranscript($)
    if (!text) return
    for (const t of R.userTextsFromTranscript(text)) keepUserText(t)
  }, undefined)
  startTimer($)
  return false
}

function startTimer($: EngineInterface) {
  timer?.cancel()
  timer = $.clock.every(TICK_MS, () => void tick($))
}

function adopt(c: R.Carry, newSession: string) {
  rs.carry = { ...c, newSession }
  rs.from = { id: c.renewalId, start: null, before: 0, oldSession: c.oldSession, auto: false, chainDepth: c.chainDepth, noteTokens: 0 }
  rs.decisions = (c.decisions ?? []).map(d => ({ ...d, carried: true }))
  rs.quotes = [...(c.quotes ?? [])]
  rs.standing = R.addStanding([], c.quotes ?? [])
  rs.pickupHold = true
}

/** session.end: our own /clear goes on in the switch; any other end (a person's /clear) starts the session over. */
export async function sessionEnd($: EngineInterface, e: { reason: string }): Promise<void> {
  if (rs.machine.phase === 'switching') return
  const now = await $.clock.now()
  if (rs.machine.phase !== 'idle' && rs.machine.phase !== 'done') {
    await log($, { kind: 'renewal', event: 'cancel', renewal_id: rs.renewalId, why: `session-end:${e.reason}` })
  }
  rs = fresh()
  lastActivity = now
}

// ---- events from register.tsx ----

/** An offer the person can answer: offered, or a note being prepared for one (not yet approved). */
const offerOpen = () => rs.machine.phase === 'offered' || (rs.machine.phase === 'preparing' && !rs.machine.approved)

/**
 * Every submitted prompt. Answers `{ drop }` when CVT takes it: a typed "devir" approves an open offer (with no offer
 * it is an ordinary message); a message during the switch is held for the new session. A message while the note is
 * prepared, offered or approved cancels the switch.
 */
export async function onPrompt($: EngineInterface, e: { text?: string; turnId?: string; origin?: { kind?: string; name?: string; asUser?: true }; command?: unknown; isMeta?: true }): Promise<{ drop?: string }> {
  const now = await $.clock.now()
  const kind = e.origin?.kind ?? ''
  if (kind === 'sdk') sdk = true
  if (kind === 'task-notification') {
    // 0.8.16: a Monitor's notice names its task: an event (no <status>) closes nothing, its end notice closes the Monitor
    const text = e.text ?? ''
    const id = /<task-id>([\w-]+)<\/task-id>/.exec(text)?.[1]
    // 0.8.19: an end notice (it carries a <status>) closes the command of that id, once; a notice of another task
    // (a subagent's, an agent's) closes nothing
    if (id !== undefined && /<status>/.test(text)) { bg.monitors.delete(id); bg.shells.delete(id) }
  }
  if (kind === 'scheduled-trigger') bg.unknown = true
  if (!isUserOrigin(e.origin) || e.isMeta) return {}
  lastActivity = lastUser = now
  // A slash command (/cvt devir among them) neither cancels a renewal nor ends the pickup hold.
  if (e.command) return {}
  const text = e.text ?? ''
  if (e.turnId === undefined && R.isApprovalText(text) && offerOpen()) {
    const s = await settingsNow($)
    if (acts(s) && renewalMode(s) !== 'off') {
      // 0.6.8 (seen live): the engine puts a dropped draft back in the box; the approval word must not stay there and
      // lead the person's next message. Cleared from a timer, once the engine has put it back, only if it is still it.
      $.clock.after(150, () => void safely($, 'clear devir', async () => {
        const box = await $.prompt.read()
        if (box.text.trim().toLocaleLowerCase('tr') === text.trim().toLocaleLowerCase('tr')) await $.prompt.fill({ text: '', mode: 'replace' })
      }, undefined))
      return { drop: await approve($, 'typed') }
    }
  }
  rs.pickupHold = false
  const phase = rs.machine.phase
  if ((phase === 'preparing' || phase === 'offered' || phase === 'approved') && rs.early !== 'running') {
    await stale($, 'user-message', now)
  } else if (phase === 'switching' || phase === 'saving' || rs.early === 'running') {
    // 0.8.9: during the early save too, a message waits for the new session (it does not cancel the renewal)
    if (rs.early !== 'running') step('user-message', now)
    rs.queue.push(text)
    await log($, { kind: 'renewal', event: 'queue', renewal_id: rs.renewalId })
    return { drop: 'CVT: the session is being renewed; your message will be sent in the new session right after the handoff note.' }
  }
  await takeUserText($, text)
  return {}
}

/** Something happened over a prepared, offered or approved note: it is stale; an offer counts as declined. */
async function stale($: EngineInterface, why: string, now: number) {
  const phase = rs.machine.phase
  const action = step('user-message', now)
  rs.noteStale = true
  await log($, { kind: 'renewal', event: action === 'decline' ? 'decline' : 'cancel', renewal_id: rs.renewalId, why, context_before: rs.context })
  if (phase === 'preparing') rs.prepRetryAt = rs.context + R.PREP_RETRY_STEP
  await view($)
}

/** Adds decisions to the running list and logs each new one; resolves how many were new. */
async function addDecisions($: EngineInterface, texts: string[], from: Decision['from']): Promise<number> {
  if (!texts.length) return 0
  const ts = iso(await $.clock.now())
  const next = R.addDecisions(rs.decisions, texts, { ts, turn: rs.turn + (from === 'model' ? 0 : 1), from })
  const added = next.filter(d => !rs.decisions.includes(d))
  rs.decisions = next
  for (const d of added) await log($, { kind: 'decision', text: d.text, turn: d.turn, from: d.from })
  return added.length
}

/**
 * turn.start of the main loop: `handoff` for the renewal's handoff turn (CVT's framed note; not classified), `held`
 * for a message the person typed during the switch and CVT delivered after it (theirs: it ends the pickup hold), else
 * null. Any other turn over a prepared, offered or approved note (a cron, a task notification, a command) makes it
 * stale.
 */
/** 0.6.8: the frame to put before the person's message now being sent (once), or null. */
export function takeFramePrefix(): string | null {
  const f = rs.pendingFrame
  if (f === null) return null
  rs.pendingFrame = null
  rs.pickupPending = true
  return f
}

/** 0.6.8: the old session is saving itself now. */
export const savingNow = (): boolean => rs.machine.phase === 'saving' || rs.early === 'running'
/** 0.8.7: the save turn's level: the one named on approval, else R.SAVE_EFFORT. */
export const saveEffort = (): Level => rs.saveLevel ?? R.SAVE_EFFORT
/** 0.8.7: the turn now running carries the handoff note (the new session's first message). */
export const pickupNow = (): boolean => rs.pickupTurn
/** 0.8.8: CVT sent the new session's first message itself (renewalLoad); `level`: the one MANUAL's answer named. */
export const autoLoadNow = (): { level: Level | null } | null => (rs.pickupTurn && rs.autoLoad ? { level: rs.loadLevel } : null)

/**
 * 0.8.7 (the author): MANUAL asks the save turn's level when a renewal is approved without one. Not in an SDK session (its
 * host shows no question from outside a turn; it names the level itself, `/cvt renew <level>`). No answer: null.
 */
async function askSaveLevel($: EngineInterface, question = 'CVT: which effort level for the save turn (Before renewing)?'): Promise<Level | null> {
  if (sdk) return null
  const options = ['high', ...ROUTABLE.filter(l => l !== 'high')]
  const asked = $.ui.ask(question, { options, header: 'CVT' }).then(a => a, () => null)
  const answer = await withTimeout($, asked, R.SAVE_ASK_MS, null)
  const a = typeof answer === 'string' ? answer.trim().toLowerCase() : ''
  return ROUTABLE.find(l => a === l || a.startsWith(`${l} `)) ?? null
}

export async function turnStart($: EngineInterface, text: string): Promise<'handoff' | 'held' | null> {
  turnRunning = true
  rs.askedTool = false
  if (rs.pickupPending) {
    rs.pickupPending = false
    rs.pickupTurn = true
  }
  if (rs.expectHandoff) {
    rs.expectHandoff = false
    if (R.isFrame(text)) return 'handoff'
  }
  const held = rs.held[0]
  if (held !== undefined && text.endsWith(held)) {
    rs.held.shift()
    rs.pickupHold = false
    lastUser = await $.clock.now()
    await takeUserText($, held)
    return 'held'
  }
  const phase = rs.machine.phase
  // 0.8.9: the early save turn (CVT's own, while the note is in work) does not make the note stale
  if ((phase === 'preparing' || phase === 'offered' || phase === 'approved') && rs.early !== 'running') await stale($, 'turn', await $.clock.now())
  return null
}

/** Any activity of the model or the person (a request, a tool, a subagent's turn). */
export async function activity($: EngineInterface): Promise<void> {
  lastActivity = await $.clock.now()
}

/** tool.call: CVT's own ledger of background work, the only "idle" evidence it has (T14). */
export function toolCall(e: { tool: unknown; agentId?: string; run_in_background?: unknown }): void {
  const tool = String(e.tool)
  if (tool === 'CronCreate' || tool === 'ScheduleWakeup') bg.unknown = true  // a Monitor: monitorStarted, from its result
  if (tool === 'KillShell' || tool === 'KillBash' || tool === 'TaskStop') {
    const i = e as Record<string, unknown>
    const id = [i.task_id, i.shell_id, i.bash_id].find(x => typeof x === 'string')
    if (typeof id === 'string') { bg.shells.delete(id); bg.monitors.delete(id) }
  }
  if (tool === 'AskUserQuestion' && e.agentId === undefined) rs.askedTool = true
}

/**
 * 0.8.16 (the author, seen live: two Monitors at 18:35 that ended by 18:50 kept CVT from offering for the rest of the session):
 * a Monitor's result names its task and its expiry ("Monitor started (task bclafse1v, expires in 20m …)"). CVT holds it
 * open until its end notice or that expiry (a minute's margin); a result it cannot read still marks the session untracked.
 */
const MONITOR_STARTED = /Monitor started \(task ([\w-]+), expires in (\d+)\s*m/
export async function monitorStarted($: EngineInterface, text: string): Promise<void> {
  const m = MONITOR_STARTED.exec(text)
  if (m === null) { bg.unknown = true; return }
  bg.monitors.set(m[1], (await $.clock.now()) + (Number(m[2]) + 1) * 60_000)
}

/**
 * 0.8.19: a main-thread background command started (Bash `run_in_background`): its result names the task
 * ("Command running in background with ID: b1…"). It stays open until its end notice, a stop of that id, or its own
 * time limit plus a margin; with an unreadable result it is still held, under a name of CVT's own, until that limit.
 */
let unnamed = 0
export async function shellStarted($: EngineInterface, e: { timeout?: unknown; description?: unknown; command?: unknown }, text: string): Promise<void> {
  const now = await $.clock.now()
  const id = /running in background with ID: ([\w-]+)/.exec(text)?.[1] ?? `?${++unnamed}`
  const limit = typeof e.timeout === 'number' && e.timeout > 0 ? e.timeout : SHELL_DEFAULT_MS
  const what = String(typeof e.description === 'string' && e.description ? e.description : e.command ?? '').replace(/\s+/g, ' ').slice(0, 60)
  bg.shells.set(id, { until: now + limit + SHELL_MARGIN_MS, at: now, what })
}

/** The background commands still open at `now` (the expired ones dropped). */
function openShells(now: number): number {
  for (const [id, s] of bg.shells) if (now >= s.until) bg.shells.delete(id)
  return bg.shells.size
}

/** An untracked background job: a cron, a wakeup, an unreadable Monitor, or a Monitor not yet ended nor expired. */
function untracked(now: number): boolean {
  for (const [id, until] of bg.monitors) if (now >= until) bg.monitors.delete(id)
  return bg.unknown || bg.monitors.size > 0
}

/** register.tsx: the last turn's tail and user message as the classifier saw them (masked), for the next carry. */
export function setTail(t: Pick<R.Carry, 'tail' | 'prevUser'>): void {
  tailNow = t
}

/** The old session's tail and last user message, while the carry lasts (the new session's first classifier inputs). */
export function carriedTail(): Pick<R.Carry, 'tail' | 'prevUser'> | null {
  return rs.carry && rs.userTurnsSince < R.CARRY_TURNS ? { tail: rs.carry.tail ?? null, prevUser: rs.carry.prevUser ?? null } : null
}

/** The carry for the main turn starting now (only while it lasts). */
export function carryNow(): ReturnType<typeof R.carryFor> {
  return R.carryFor(rs.carry, rs.userTurnsSince)
}

export const renewalOf = (): string | null => rs.from?.id ?? null

/** Background jobs CVT saw start and not end (`run_in_background`), for the classifier's state line. */
export const openJobs = (): number => bg.shells.size

/** The "süren iş" flag: the last turn showed red signals or asked again (the handoff note's deterministic field). */
const ongoing = (): boolean => (rs.last?.red ?? 0) > 0 || rs.last?.askedAgain != null

/** Evidence of running work for a status question: an open or untracked background job, or the ongoing flag (0.4.2). */
export const workRunning = (): boolean => bg.shells.size > 0 || bg.unknown || bg.monitors.size > 0 || ongoing()

/** The last main turn's answer ended with a question or an offer to the person (a starting ack then gets their level). */
export const lastAnswerAsked = (): boolean => rs.last !== null && (rs.last.askedTool || R.endsWithQuestion(rs.last.answer))

/** The last main turn's answer ended with options to pick from (0.4.2: only a pick's floor reads it). */
export const lastAnswerListed = (): boolean => rs.last !== null && R.endsWithOptions(rs.last.answer)

/** turn.complete of the main loop. */
export async function turnEnd($: EngineInterface, t: {
  skip: string | null; prompt?: string; answer: string; end: string; failed: boolean; red: number; askedAgain: string | null
  context: number; sent: Level | number | null; user: Level | null; usage: TurnUsage | null
}): Promise<void> {
  const now = await $.clock.now()
  turnRunning = false
  lastActivity = now
  rs.turn++
  if (t.context > 0) rs.context = t.context
  rs.warm.lastWrite = now
  rs.warm.ttl = R.ttlOf(t.usage?.cache_write_5m ?? null, t.usage?.cache_write_1h ?? null, rs.warm.ttl)
  if (t.sent !== null) rs.lastLevel = t.sent
  if (t.user !== null) rs.userLevel = t.user
  rs.last = { answer: t.answer, failed: t.failed, end: t.end, red: t.red, askedAgain: t.askedAgain, askedTool: rs.askedTool }
  if ((t.skip === null || t.skip === 'unasked') && t.answer.trim()) rs.lastReal = { prompt: t.prompt ?? '', answer: t.answer }
  if (t.skip === null && rs.carry) rs.userTurnsSince++
  await addDecisions($, R.detectDecisions(t.answer, 'model'), 'model')
  if ((t.skip === 'handoff' || rs.pickupTurn) && rs.from) {
    rs.pickupTurn = false
    rs.autoLoad = false
    // The start is the pickup turn's end, the person's first message included. 0.6.10 measured it at the first request
    // instead; test 2 (3rd stage) then renewed after nearly every message of a phase whose every message reads a 2 MB
    // file (the work's own size), and that phase ran 35 min slower: 0.6.11 measures at the end again.
    await pickupDone($, t.context)
  }
  // 0.8.9: the early save turn ended; the switch follows the note (at once if the note is already there)
  if (rs.early === 'running') {
    rs.early = 'done'
    await log($, { kind: 'renewal', event: 'saved', renewal_id: rs.renewalId, context_before: t.context, why: 'early' })
    if (rs.machine.phase === 'approved') scheduleSwitch($)
  }
  // 0.6.4: the save turn (renewalSave) ended; a person's message meanwhile waited in the queue. Now the switch.
  else if (rs.machine.phase === 'saving') {
    await log($, { kind: 'renewal', event: 'saved', renewal_id: rs.renewalId, context_before: t.context })
    scheduleSwitch($)
  }
  await view($)
  // 0.7.1: the offer's conditions are looked at right after the settle, not at the next 10 s tick.
  $.clock.after(R.IDLE_MS + 50, () => void tick($))
}

async function pickupDone($: EngineInterface, after: number) {
  const now = await $.clock.now()
  const from = rs.from!
  from.start = after
  // Picked up: carry.json has served (this process holds the carry in memory).
  await safely($, 'carry delete', async () => {
    const disk = await readCarry<R.DiskCarry>($).catch(() => null)
    if (disk && disk.renewalId === from.id) await deleteCarry($)
  }, undefined)
  await log($, {
    kind: 'renewal', event: 'pickup', renewal_id: from.id, context_before: from.before, context_after: after, note_tokens: from.noteTokens,
    old_session: from.oldSession, new_session: await $.session.id(), why: from.auto ? 'auto' : 'approved',
  })
  if (!acts(await settingsNow($))) {
    // CVT left `on` during the switch: no toast.
  } else if (from.auto) {
    const text = R.silentNote(from.before, after, from.oldSession)
    await safely($, 'silent note', async () => $.ui.toast(text, { timeoutMs: 15_000 }), undefined)
  } else {
    await askStanding($, from.id)
  }
  step('pickup-done', now)
  const queued = rs.queue.splice(0)
  if (queued.length) $.clock.after(50, () => void deliver($, queued))
}

/** After the first real (approved) renewal, and only once ever: "Böyle durumlarda hep yenileyeyim mi?" (a question). */
async function askStanding($: EngineInterface, renewalId: string) {
  const s = await settingsNow($)
  if (s.renewalStanding || s.renewalStandingAsked) return
  const { questions } = await todayCounts($)
  if (questions >= R.QUESTION_BUDGET) return
  await safely($, 'standing question', async () => $.ui.toast(R.STANDING_QUESTION, { timeoutMs: 30_000 }), undefined)
  await persist($, { renewalStandingAsked: true }, 'cvt')
  await log($, { kind: 'renewal', event: 'ask-standing', renewal_id: renewalId, asked: true })
}

async function deliver($: EngineInterface, texts: string[]) {
  rs.held.push(...texts)
  for (const text of texts) await safely($, 'queued message', () => $.prompt.submit({ text, asUser: true }), undefined)
}

// ---- the person's commands ----

/** Whether a subagent runs; null when the list cannot be read. */
function agentsBusy($: EngineInterface): Promise<boolean | null> {
  return safely($, 'agents', async () => (await $.agent.list()).some(a => !['completed', 'failed', 'killed'].includes(a.status)), null)
}

/**
 * Why a switch may not run now (a subagent, background work CVT cannot follow), or null. 0.8.15 (the author): the person's
 * own approval (`mine`) goes past work CVT cannot follow (a Monitor, a cron, a wakeup, which may long be over): it
 * renews with a warning; CVT's own offers still wait.
 */
async function busy($: EngineInterface, mine = false): Promise<string | null> {
  const now = await $.clock.now()
  if (untracked(now) && !mine) return 'CVT: this session has a background job I cannot track (Monitor, cron or a scheduled wakeup); clearing could cut it off. No renewal in this session.'
  // 0.8.19: CVT may have missed a command's end notice. The person is told which commands it means; asked again within
  // two minutes, it renews (with a warning). CVT's own offers wait until the commands end or reach their time limit.
  if (openShells(now) > 0 && !(mine && now - shellAsk <= SHELL_OVERRIDE_MS)) {
    if (mine) shellAsk = now
    const list = [...bg.shells.values()].slice(0, 3).map(s => `"${s.what}" (started ${Math.max(1, Math.round((now - s.at) / 60_000))} min ago)`).join(', ')
    return `CVT: ${bg.shells.size} background command(s) I have not seen end: ${list}. Clearing would cut off one that still runs.${mine ? ' If they are over, run /cvt renew again within 2 minutes to renew anyway.' : ''}`
  }
  const agents = await agentsBusy($)
  if (agents === null) return 'CVT: I could not read the subagent state; a subagent may be running. Run /cvt renew again in a moment.'
  if (agents) return 'CVT: a subagent is running; clearing would cut it off. Run /cvt renew again when it finishes.'
  return null
}

/**
 * 0.8.16: a session resumed in a new process (a host restarted it) has had no turn end here, so its context reads 0 though
 * the conversation is long; the person's /cvt renew then takes the engine's own count, when its Messages row shows a
 * conversation. 0 when the engine does not answer.
 */
async function resumedContext($: EngineInterface): Promise<number> {
  type B = { totalTokens?: number; categories?: { name: string; tokens: number }[] }
  try {
    const call = $.session.usage({ breakdown: 'summary' } as never) as Promise<{ context?: { breakdown?: B } } | undefined>
    const b = (await withTimeout($, call, 3000, undefined))?.context?.breakdown
    const messages = b?.categories?.find(c => c.name === 'Messages')?.tokens ?? 0
    return messages > 0 && typeof b?.totalTokens === 'number' ? b.totalTokens : 0
  } catch {
    return 0
  }
}

/** /cvt devir, a typed "devir" over an offer, the band's button: approve the prepared note, or prepare it and switch. */
export async function approve($: EngineInterface, by: string, level?: Level): Promise<string> {
  const s = await settingsNow($)
  if (s.mode === 'off' || s.renewal === 'off') return 'CVT: renewal is off (renewal: off, or CVT off). To turn it on: /cvt renewal suggest'
  if (renewalMode(s) === 'off') return 'CVT: this is an SDK session (a host app or -p); the host renews by itself (cvt_handoff, carry.json). For CVT to do it, turn the renewalSdk setting on.'
  if (turnRunning) return 'CVT: a turn is running; run /cvt renew again when it ends.'
  const phase = rs.machine.phase
  if (phase === 'switching' || phase === 'approved' || phase === 'saving') return 'CVT: the switch is already under way.'
  if (phase === 'done' || rs.pickupHold) return 'CVT: this session was just renewed; send a message first before another renewal (pickup_hold).'
  if (rs.context === 0) rs.context = await resumedContext($)
  if (rs.context === 0) return 'CVT: nothing to renew (no turn has ended in this session yet).'
  const why = await busy($, true)
  if (why) return why
  const stale = bg.shells.size ? `CVT: renewing with ${bg.shells.size} background command(s) not seen to end, because you asked; one still running would be cut off.\n` : ''
  const warn = stale + (untracked(await $.clock.now()) ? 'CVT: a Monitor, cron or scheduled wakeup started in this session may still run; renewing because you asked, the clear may cut it off.\n' : '')
  // 0.8.7: the save turn's level: named, else asked in MANUAL (high when unanswered), else high
  rs.saveLevel = level ?? (s.renewalSave && s.teach ? await askSaveLevel($) : null)
  const now = await $.clock.now()
  const action = step('approve', now)
  await log($, { kind: 'renewal', event: 'accept', renewal_id: rs.renewalId, why: by, context_before: rs.context, note_tokens: rs.note?.tokens ?? null })
  if (action === 'switch') {
    scheduleSwitch($)
    await view($)
    return `${warn}CVT: renewal approved; the switch is starting (context ${R.kTok(rs.context)}). The old session comes back with /resume ${rs.note?.oldSession ?? ''}.`
  }
  if (action === 'prepare') {
    const gen = begin(now)
    $.clock.after(10, () => void prepareDetached($, gen))
    await saveEarly($, s)
    await view($)
    return `${warn}CVT: preparing the handoff note (~15–30 s); the switch happens by itself when it is ready. If you send a message meanwhile, the switch is cancelled and the message runs in this session.`
  }
  await saveEarly($, s)
  return `${warn}CVT: preparing the handoff note; the switch happens by itself when it is ready.`
}

/** 0.8.22: how often and how far apart the early save is tried again when its submit fails (the engine's check refuses one made inside the command). */
const EARLY_SAVE_TRIES = 10
const EARLY_SAVE_RETRY_MS = 250

/**
 * 0.8.9 (the author): approved while the note is still in work, the save turn (renewalSave) starts at once instead of after
 * the note: the old session saves itself while the fork writes the note, and the switch follows when both are done.
 */
async function saveEarly($: EngineInterface, s: Settings) {
  if (!s.renewalSave || rs.machine.phase !== 'preparing' || !rs.machine.approved || rs.early !== 'none') return
  rs.early = 'running'
  const id = rs.renewalId
  await log($, { kind: 'renewal', event: 'save', renewal_id: id, context_before: rs.context, why: 'early' })
  // From a timer, as the switch: a prompt submitted inside the command's own hook is refused. 0.8.22 (seen live,
  // 2026-12-21: "called from a command.run hook", the command was still running 120 ms on, it had a new note to start on
  // a busy Mac): a submit that fails is tried again a little later, up to EARLY_SAVE_TRIES times (2.5 s), before the
  // save waits for the note as before.
  const attempt = (n: number) => $.clock.after(n === 0 ? 20 : EARLY_SAVE_RETRY_MS, () => void safely($, 'early save', async () => {
    if (rs.early !== 'running' || rs.renewalId !== id) return  // the renewal ended or changed meanwhile
    try {
      await $.prompt.submit({ text: s.renewalSave })
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err)
      if (n + 1 < EARLY_SAVE_TRIES) return void attempt(n + 1)
      rs.early = 'none'  // the save could not start: it runs after the note, as before
      await log($, { kind: 'renewal', event: 'error', renewal_id: id, why: `save:${why}` })
      if (rs.machine.phase === 'approved') scheduleSwitch($)  // the note got ready meanwhile and waited for this save
    }
  }, undefined))
  attempt(0)
}

/** /cvt devir hep | off | hayır | durum. */
export async function devir($: EngineInterface, action: 'approve' | 'standing' | 'revoke' | 'decline' | 'status', byUser: boolean, by: string, level?: Level): Promise<string> {
  if (action === 'status') return statusLines(await settingsNow($))
  if (!byUser) return 'CVT refused: only your own /cvt renew approves or changes a renewal.'
  if (action === 'approve') return approve($, by, level)
  if (action === 'standing') {
    await persist($, { renewalStanding: true, renewalStandingAsked: true }, by)
    await log($, { kind: 'renewal', event: 'standing', why: 'granted' })
    const s = await settingsNow($)
    const now = !acts(s)
      ? 'Saved; but CVT is off: a renewal happens only while CVT is on.'
      : s.renewal === 'on'
      ? 'From now on I renew at a task boundary without asking and leave a quiet note.'
      : 'Saved; but renewal is set to suggest: the automatic switch applies only with renewal: on; for now I still ask.'
    const extra = offerOpen() ? `\n${await approve($, by)}` : ''
    return `CVT: standing permission given. ${now} To take it back: /cvt renew off${extra}`
  }
  if (action === 'revoke') {
    await persist($, { renewalStanding: false, renewalStandingAsked: true }, by)
    await log($, { kind: 'renewal', event: 'standing', why: 'revoked' })
    return 'CVT: standing permission taken back; I ask before every renewal.'
  }
  const phase = rs.machine.phase
  if (phase !== 'offered' && phase !== 'preparing') return 'CVT: there is no offer to decline.'
  const now = await $.clock.now()
  step('decline', now)
  rs.noteStale = true
  rs.nextOfferAt = rs.context + R.DECLINE_STEP
  await log($, { kind: 'renewal', event: 'decline', renewal_id: rs.renewalId, why: by, context_before: rs.context })
  await view($)
  return `CVT: fine, not now. I will not offer again until the context reaches ${R.kTok(rs.nextOfferAt)}; /cvt renew whenever you like.`
}

/** /cvt karar <text> adds one; /cvt karar lists them. */
export async function karar($: EngineInterface, text: string, byUser: boolean): Promise<string> {
  if (!text) return R.decisionsBlock(rs.decisions, Number.POSITIVE_INFINITY)
  if (!byUser) return 'CVT refused: only your own /cvt decision adds a decision.'
  const t = R.detectDecisions(`Karar: ${text}`, 'user')
  if (!t.length) return 'CVT: the decision is empty, too short or a question.'
  return (await addDecisions($, t, '/cvt')) > 0
    ? `CVT: decision added (${rs.decisions.length} in all). It goes into the handoff note as it is.`
    : 'CVT: this decision is already in the list.'
}

// ---- preparing, offering, switching ----

function begin(now: number): number {
  rs.renewalId = `r-${iso(now).replace(/[-:]/g, '').slice(0, 15)}-${Math.floor(now % 1000).toString().padStart(3, '0')}`
  rs.note = null
  rs.noteStale = false
  rs.early = 'none'
  return ++rs.gen
}

async function gitInfo($: EngineInterface): Promise<R.GitInfo | null> {
  return safely($, 'git', async () => {
    const repo = await $.session.repo().catch(() => null)
    if (!repo?.root) return null
    const root = await $.session.root()
    const run = (argv: string[]) => $.process.run(argv, { cwd: root, timeoutMs: 5000 })
    const branch = await run(['git', 'symbolic-ref', '--quiet', '--short', 'HEAD'])
    const head = await run(['git', 'rev-parse', '--short', 'HEAD'])
    const status = await run(['git', '--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'])
    if (status.exitCode !== 0) return null
    return {
      branch: branch.exitCode === 0 ? branch.stdout.trim() || null : null,
      head: head.exitCode === 0 ? head.stdout.trim() || null : null,
      ...R.parseGitStatus(status.stdout),
    }
  }, null)
}

/** Runs a preparation detached, under PREPARE_TIMEOUT_MS: on timeout it is given up and its late fork dropped. */
async function prepareDetached($: EngineInterface, gen: number) {
  preparing++
  try {
    const done = await withTimeout($, runPrepare($, gen).then(() => true), PREPARE_TIMEOUT_MS, false)
    if (!done && gen === rs.gen && rs.machine.phase === 'preparing') {
      rs.gen++
      rs.prepRetryAt = rs.context + R.PREP_RETRY_STEP
      step('note-failed', await $.clock.now())
      await log($, { kind: 'renewal', event: 'error', renewal_id: rs.renewalId, why: 'fork:timeout' })
      await view($)
    }
  } catch (err) {
    report($, 'prepare', err)
  } finally {
    preparing = Math.max(0, preparing - 1)
  }
}

/** Forks the note (high, no turn on the main thread) and moves to offered, or switches when approved. */
async function runPrepare($: EngineInterface, gen: number) {
  const old = await $.session.id()
  const context = rs.context
  // CVT turned off since this was scheduled: no paid fork.
  if (!acts(await settingsNow($))) return void (await dropForMode($))
  await log($, { kind: 'renewal', event: 'prepare', renewal_id: rs.renewalId, context_before: context, why: rs.machine.approved ? (rs.auto ? 'auto' : 'approved') : 'offer' })
  await view($)
  const r = await $.model.fork({ prompt: R.NOTE_PROMPT, effort: 'high' }).catch((err: unknown) => ({ isAnswered: false as const, reason: String(err) }))
  const now = await $.clock.now()
  rs.warm.lastWrite = Math.max(rs.warm.lastWrite, now)
  const { cost } = forkCost(r)
  if (gen !== rs.gen || rs.machine.phase !== 'preparing') {
    await log($, { kind: 'renewal', event: 'cancel', renewal_id: rs.renewalId, why: 'stale-note', cost_usd: cost, session: old })
    return
  }
  const text = r.isAnswered && 'text' in r && typeof r.text === 'string' ? r.text : ''
  if (!text.trim()) {
    // A failed fork is not retried before the context grows (each try is paid).
    rs.prepRetryAt = rs.context + R.PREP_RETRY_STEP
    step('note-failed', now)
    await log($, { kind: 'renewal', event: 'error', renewal_id: rs.renewalId, why: `fork:${'reason' in r ? String(r.reason) : 'empty'}`, cost_usd: cost })
    await view($)
    return
  }
  const det: R.Det = {
    renewalId: rs.renewalId!, oldSession: old, ts: iso(now), context, git: await gitInfo($), lastLevel: rs.lastLevel,
    userLevel: rs.userLevel, prevFailed: rs.last?.failed ?? false, ongoing: ongoing(),
  }
  const users = [...rs.userTexts, ...rs.quotes]
  const built = R.buildNote({ model: text, det, decisions: rs.decisions, standing: rs.standing, isUsers: q => R.isUsersQuote(q, users) })
  const path = await safely($, 'handoff write', () => writeHandoff($, old, built.text), null)
  rs.note = {
    text: built.text, tokens: built.tokens, context, oldSession: old, renewalId: rs.renewalId!, path, preparedAt: now, cut: built.cut,
    verified: built.verified, standing: built.standing, costUsd: cost,
  }
  const action = step('note-ready', now)
  await log($, { kind: 'renewal', event: 'note', renewal_id: rs.renewalId, context_before: context, note_tokens: built.tokens, note_path: path, cost_usd: cost, why: built.cut.length ? `cut:${built.cut.join(',')}` : null })
  // The question went out when the note started (ask); CVT turned off meanwhile: nothing stays open.
  if (action === 'offer' && !acts(await settingsNow($))) await dropForMode($)
  else if (action === 'switch') scheduleSwitch($)
  await view($)
}

async function todayCounts($: EngineInterface): Promise<{ renewals: number; questions: number }> {
  const now = await $.clock.now()
  if (counts && now - counts.at < 60_000) return counts
  const lines = await safely($, 'log read', () => readLogs($, periodStart('today', now)), [] as LogLine[])
  const today = lines.filter(l => l.kind === 'renewal' && Date.parse(l.ts) >= periodStart('today', now))
  counts = {
    at: now, renewals: today.filter(l => l.event === 'switch').length,
    // 0.6.10: the one-time "hep yenileyeyim mi?" question is not an offer and does not use the budget
    questions: today.filter(l => l.event === 'offer' && l.asked).length,
  }
  return counts
}

/**
 * The question (0.7.1): asked when the note starts, not when it is ready, so it does not need a long silence; "devir"
 * typed meanwhile approves and the switch follows the note. One question per offer cycle: ignored or declined (a
 * message over it), the next waits for +100k; the status line then keeps a hint (/cvt devir renews at any time).
 */
async function ask($: EngineInterface, s: Settings) {
  const { questions } = await todayCounts($)
  const asked = questions < R.QUESTION_BUDGET
  rs.nextOfferAt = rs.context + R.DECLINE_STEP
  const text = R.offerText({ context: rs.context, noteTokens: null, startEstimate: s.renewalStartEstimate, oldSession: await $.session.id() }) + R.overCapText(rs.overCap)
  if (asked) {
    counts = counts ? { ...counts, questions: counts.questions + 1 } : null
    await safely($, 'offer toast', async () => $.ui.toast(text, { timeoutMs: 30_000 }), undefined)
  }
  await log($, { kind: 'renewal', event: 'offer', renewal_id: rs.renewalId, asked, context_before: rs.context, why: asked ? (rs.overCap ?? 'asked') : 'question-budget' })
}

function scheduleSwitch($: EngineInterface) {
  // From a timer: a command run inside the hook a turn or a command waits on is refused (and /clear waits for idle).
  // Fail-open (0.4.3): an error outside the switch's own try (the clock, the new session's id) is reported, never left
  // as an unhandled rejection; the machine's timeout then brings the phase back to idle.
  $.clock.after(50, () => void safely($, 'switch', () => doSwitch($), undefined))
}

/** A preparation, an offer or a switch caught after CVT left `on`: cancelled (back to idle), logged, nothing shown. */
async function dropForMode($: EngineInterface) {
  step('abort', await $.clock.now())
  rs.noteStale = true
  await log($, { kind: 'renewal', event: 'cancel', renewal_id: rs.renewalId, why: `mode:${(await settingsNow($)).mode}` })
  await view($)
}

async function doSwitch($: EngineInterface) {
  const s = await settingsNow($)
  if ((rs.machine.phase === 'approved' || rs.machine.phase === 'saving') && !acts(s)) return dropForMode($)
  const now = await $.clock.now()
  // 0.6.4 (Phase 8 test 2, the author: renewal through the vault): with a save prompt the old session first saves itself
  // to the person's own memory, as they did by hand ("kasaya kaydet"); the switch follows when that turn ends.
  if (rs.machine.phase === 'approved' && rs.early === 'running') return  // 0.8.9: the early save ends first
  if (rs.machine.phase === 'approved' && s.renewalSave && rs.note && rs.early !== 'done') {
    step('save', now)
    await log($, { kind: 'renewal', event: 'save', renewal_id: rs.note.renewalId, context_before: rs.note.context })
    try {
      await $.prompt.submit({ text: s.renewalSave })
    } catch (err) {
      await log($, { kind: 'renewal', event: 'error', renewal_id: rs.note.renewalId, why: `save:${err instanceof Error ? err.message : String(err)}` })
      scheduleSwitch($)  // the save could not start: renew without it rather than strand the switch
    }
    await view($)
    return
  }
  const wasSaving = rs.machine.phase === 'saving'
  if (step(wasSaving ? 'saved' : 'begin', now) !== 'begin' || !rs.note) return
  const note = rs.note
  const auto = rs.auto
  const noteText = R.withLast(note.text, rs.lastReal)
  // Messages held while the old session saved itself (0.8.9: early too) go to the new session too.
  if (!wasSaving && rs.early !== 'done') rs.queue = []
  await log($, { kind: 'renewal', event: auto ? 'auto' : 'switch', renewal_id: note.renewalId, context_before: note.context, note_tokens: note.tokens, old_session: note.oldSession })
  if (auto) await log($, { kind: 'renewal', event: 'switch', renewal_id: note.renewalId, context_before: note.context, note_tokens: note.tokens, old_session: note.oldSession, why: 'auto' })
  counts = null
  try {
    await $.command.run({ command: 'clear' })
  } catch (err) {
    report($, 'clear', err)
    step('abort', await $.clock.now())
    await log($, { kind: 'renewal', event: 'error', renewal_id: note.renewalId, why: `clear:${err instanceof Error ? err.message : String(err)}` })
    const held = rs.queue.splice(0)
    if (held.length) $.clock.after(50, () => void deliver($, held))
    await view($)
    return
  }
  const newSession = await $.session.id()
  bg.unknown = false  // 0.8.15: the new session has seen no Monitor, cron or wakeup of its own yet
  bg.monitors.clear()
  bg.shells.clear()  // 0.8.19: nor a background command
  const chainDepth = (rs.from?.chainDepth ?? 0) + 1
  const carry: R.Carry = {
    v: 1, renewalId: note.renewalId, oldSession: note.oldSession, newSession, level: typeof rs.lastLevel === 'string' ? rs.lastLevel : null,
    user: rs.userLevel, prevFailed: rs.last?.failed ?? false, ongoing: (rs.last?.red ?? 0) > 0, chainDepth, ts: now,
    root: await safely($, 'root', () => $.session.root(), null), quotes: note.standing, decisions: rs.decisions,
    tail: tailNow.tail ?? null, prevUser: tailNow.prevUser ?? null,
  }
  const queue = rs.queue
  const machine = rs.machine
  const warm = rs.warm
  rs = fresh()
  rs.machine = machine
  rs.queue = queue
  rs.warm = { ...warm, ttl: null, pings: 0 }
  adopt(carry, newSession)
  rs.from = { id: note.renewalId, start: null, before: note.context, oldSession: note.oldSession, auto, chainDepth, noteTokens: note.tokens }
  rs.expectHandoff = true
  // On disk all but the last turn's tail and user message (the texts checked); deleted after the pickup or after 10 minutes.
  await safely($, 'carry write', () => writeCarry($, R.diskCarry(carry)), undefined)
  for (const d of rs.decisions) await log($, { kind: 'decision', text: d.text, turn: d.turn, from: 'carried' })
  // 0.6.8 (the author): no handoff turn of its own. The frame waits for the person's next message and goes before it, one
  // turn; a message typed during the switch takes it at once.
  const frame = R.frameNote(noteText, note.oldSession, s.renewalLoad, true)
  rs.expectHandoff = false
  const first = rs.queue.shift()
  if (first === undefined && s.renewalLoad) {
    // 0.8.8 (the author): with renewalLoad set the new session starts at once: CVT sends the note and the load request, the
    // answer follows (0.6.8–0.8.7: they waited for the person's next message). MANUAL asks that turn's level.
    rs.loadLevel = s.teach && !auto ? await askSaveLevel($, 'CVT: which effort level for the first message of the new session (New session asks)?') : null
    rs.expectHandoff = true
    rs.pickupPending = true
    rs.autoLoad = true
    try {
      await $.prompt.submit({ text: R.frameNote(noteText, note.oldSession, s.renewalLoad) })
    } catch (err) {
      rs.expectHandoff = rs.pickupPending = rs.autoLoad = false
      rs.pendingFrame = frame
      await log($, { kind: 'renewal', event: 'error', renewal_id: note.renewalId, why: `submit:${err instanceof Error ? err.message : String(err)}` })
    }
  } else if (first === undefined) {
    rs.pendingFrame = frame
  } else {
    rs.held.push(first)
    rs.pickupPending = true
    try {
      await $.prompt.submit({ text: `${frame}${R.FRAME_USER_SEP}${first}`, asUser: true })
    } catch (err) {
      rs.pickupPending = false
      rs.pendingFrame = frame
      await log($, { kind: 'renewal', event: 'error', renewal_id: note.renewalId, why: `submit:${err instanceof Error ? err.message : String(err)}` })
    }
  }
  step('switched', await $.clock.now())
  await view($)
}

// ---- the tick: offers and keep-warm ----

/**
 * Every TICK_MS: the phase timeouts, an offer when every condition holds, a keep-warm ping when one is due. It never
 * waits on a fork (both run detached under a timeout), and it is always released.
 */
export async function tick($: EngineInterface): Promise<void> {
  if (ticking) return
  ticking = true
  try {
    const now = await $.clock.now()
    const prevTick = lastTick || now
    lastTick = now
    if (now - prevTick > R.SLEEP_GAP_MS) rs.warm.sleptAt = now
    await safely($, 'settings sync', () => syncOverrides($, 30_000), undefined)
    const s = await settingsNow($)
    const before = rs.machine.phase
    // 0.8.12: while the early save turn runs, the approved phase waits for it under the save's own limit (5 min), not
    // its 30 s (seen live at 840k: the save ran two minutes and the renewal expired under it)
    const saveRuns = rs.early === 'running' && before === 'approved' && now - rs.machine.since < R.TIMEOUTS.saving
    const timedOut = saveRuns ? 'none' : step('tick', now)
    // A handoff turn that never came must not take the next real message for itself.
    if (rs.machine.phase === 'idle' && (before === 'switching' || before === 'done')) rs.expectHandoff = false
    if (timedOut === 'expire') {
      rs.noteStale = true
      await log($, { kind: 'renewal', event: 'expire', renewal_id: rs.renewalId, why: 'timeout' })
      if (rs.queue.length) {
        const held = rs.queue.splice(0)
        $.clock.after(50, () => void deliver($, held))
      }
      await view($)
    }
    const base = {
      renewal: renewalMode(s), cvtOff: s.mode === 'off', threshold: s.renewalThreshold, phase: rs.machine.phase, pickupHold: rs.pickupHold,
      now, lastActivity, context: rs.context, turnRunning, bgOpen: openShells(now), bgUnknown: untracked(now), boundary: R.taskBoundary(rs.last),
      renewalsToday: 0, chainDepth: rs.from?.chainDepth ?? 0, start: rs.from?.start ?? null, prepRetryAt: rs.prepRetryAt,
      nextOfferAt: rs.nextOfferAt,
      cold: R.cacheCheck({ now, lastWrite: rs.warm.lastWrite, ttl: rs.warm.ttl, sleptAt: rs.warm.sleptAt }),
    }
    // Cheap guards first; today's counts (cached) next; the agents list only when an offer could really be made.
    // 0.6.6 (the author): past the daily or the chain cap CVT still offers, as a question ("limite geldin, yine de?").
    const pass = (why: string | null) => why === null || why === 'daily-cap' || why === 'task-cap'
    if (preparing === 0 && pass(R.offerCheck({ ...base, agentsBusy: false }))) {
      const today = await todayCounts($)
      const renewals = today.renewals
      const questions = today.questions
      const capWhy = R.offerCheck({ ...base, agentsBusy: false, renewalsToday: renewals })
      const overCap = capWhy === 'daily-cap' || capWhy === 'task-cap' ? capWhy : null
      // Over a cap it is always a question, standing permission or not.
      const auto = s.renewal === 'on' && s.renewalStanding && !overCap
      // 0.6.8: unattended, it waits for a longer silence (the person is away, not reading the last answer)
      const tooSoon = auto && now - lastActivity < R.AUTO_IDLE_MS
      // An offer that could not be asked (the day's questions are used) is not prepared: its fork would be wasted.
      if (!tooSoon && (auto || questions < R.QUESTION_BUDGET) && pass(capWhy)) {
        if (pass(R.offerCheck({ ...base, agentsBusy: await agentsBusy($), renewalsToday: renewals }))) {
          rs.overCap = overCap
          if (step(auto ? 'approve' : 'prepare', now) === 'prepare') {
            rs.auto = auto
            const gen = begin(now)
            if (!auto) await ask($, s)
            void prepareDetached($, gen)
          }
        }
      }
    }
    const why = R.warmCheck({
      keepWarm: s.keepWarm, allow5m: s.keepWarm5m, minContext: s.keepWarmMinContext, cvtOff: s.mode === 'off', ttl: rs.warm.ttl,
      now, lastWrite: rs.warm.lastWrite, lastTick: prevTick, idleSince: lastUser, context: rs.context, turnRunning, phase: rs.machine.phase,
    })
    if (why === null && !pinging) void pingDetached($, now)
  } catch (err) {
    report($, 'tick', err)
  } finally {
    ticking = false
  }
}

/** A keep-warm ping, detached from the tick, under PING_TIMEOUT_MS. */
async function pingDetached($: EngineInterface, now: number) {
  pinging = true
  try {
    const done = await withTimeout($, ping($, now).then(() => true), PING_TIMEOUT_MS, false)
    if (!done) {
      rs.warm.ttl = null
      await log($, { kind: 'keepwarm', ttl: null, context_before: rs.context, why: 'timeout', event: 'ping-timeout' })
    }
  } catch (err) {
    report($, 'keep-warm', err)
  } finally {
    pinging = false
  }
}

async function ping($: EngineInterface, now: number) {
  const ttl = rs.warm.ttl
  const r = await $.model.fork({ prompt: R.PING_PROMPT, effort: 'low' }).catch((err: unknown) => ({ isAnswered: false as const, reason: String(err) }))
  const { usage, cost } = forkCost(r)
  const ok = r.isAnswered === true
  rs.warm.pings++
  if (ok) rs.warm.lastWrite = await $.clock.now()
  else rs.warm.ttl = null
  await log($, {
    kind: 'keepwarm', ttl, context_before: rs.context, cost_usd: cost, why: ok ? null : String('reason' in r ? r.reason : 'no-answer'),
    usage: usage ? { ...usage, cache_write_5m: null, cache_write_1h: null, thinking: null } : undefined, event: `ping-${rs.warm.pings}`,
    duration_ms: (await $.clock.now()) - now,
  })
}

// ---- what the person and a host app read ----

export function statusLines(s: Settings): string {
  const m = rs.machine
  const note = rs.note
  const floor = R.offerFloor({ threshold: s.renewalThreshold, start: rs.from?.start ?? null, nextOfferAt: rs.nextOfferAt, prepRetryAt: rs.prepRetryAt })
  const mode = renewalMode(s)
  const lines = [
    `Renewal: ${mode}${mode !== s.renewal ? ` (SDK session; setting ${s.renewal}, renewalSdk off)` : ''}; threshold ${R.kTok(s.renewalThreshold)}; context ${R.kTok(rs.context)}; next offer from ${R.kTok(floor)}; phase ${m.phase}${note ? ` (note ~${R.kTok(note.tokens)} tokens${rs.noteStale ? ', stale' : ''})` : ''}`,
    `  standing permission: ${s.renewalStanding ? (s.renewal === 'on' ? 'yes' : 'yes (honored only in renewal: on)') : 'no'}; pickup_hold: ${rs.pickupHold ? 'yes' : 'no'}; background jobs: ${bg.shells.size}${bg.unknown || bg.monitors.size ? ' + untracked (Monitor/cron)' : ''}; decisions: ${rs.decisions.length}; standing instructions: ${rs.standing.length}`,
  ]
  if (rs.from) lines.push(`  this session came from renewal ${rs.from.id} (old session ${rs.from.oldSession}; ${R.kTok(rs.from.before)} → ${rs.from.start === null ? '…' : R.kTok(rs.from.start)})`)
  lines.push(`Keep-warm: ${s.keepWarm}${s.keepWarm5m ? ' (5 min too)' : ''}; last write TTL ${rs.warm.ttl ?? 'unknown'}; pings ${rs.warm.pings}`)
  return lines.join('\n')
}

/** cvt_handoff: the prepared note and its status (read-only), for the model and for a host that renews itself. */
export function handoffInfo(): string {
  const note = rs.note
  const head = {
    phase: rs.machine.phase, renewal_id: rs.renewalId, context: rs.context, pickup_hold: rs.pickupHold,
    note_tokens: note?.tokens ?? null, prepared_at: note ? iso(note.preparedAt) : null, stale: note ? rs.noteStale : null,
    old_session: note?.oldSession ?? null, note_path: note?.path ?? null, cut_sections: note?.cut ?? [],
  }
  return `${JSON.stringify(head, null, 2)}\n\n${note ? R.frameNote(R.withLast(note.text, rs.lastReal), note.oldSession) : '(no handoff note prepared in this session)'}`
}

