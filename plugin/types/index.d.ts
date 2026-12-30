// CVT type contract: the values it keeps in $.state and the shapes its files and policy share.

/** A named effort level, lowest first. `max` is never chosen by CVT. */
export type Level = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** off: CVT does nothing. on: it sends its level; with `teach` the person confirms or changes it first (MANUAL),
 * without it CVT sends it by itself (AUTO). 0.7.0: the shadow mode (record only) is gone. */
export type Mode = 'off' | 'on'

/** Where a pin came from: the person's `/effort`, a change of the session's level between turns, or `/cvt pin`. */
export type PinSource = '/effort' | 'session-change' | '/cvt'

export type Pin = { level: Level; source: PinSource }

/** Why a prompt is not routed (its turn runs at the user's level). */
/** `unasked` (0.8.2): MANUAL could not ask the person and had no prompt box to hold the message in; the turn is left alone. */
export type SkipReason = 'mid-turn' | 'meta' | 'slash' | 'not-user' | 'no-prompt' | 'handoff' | 'unasked'

/** Session renewal (Phase 5b): off; suggest = offer and log, switch only on an explicit approval; on = a standing
 * permission is honored too (automatic switch). */
export type RenewalMode = 'off' | 'suggest' | 'on'

/** The settings CVT runs with: userConfig defaults, then the overrides in `<stateDir>/settings.json`. */
export type Settings = {
  mode: Mode
  /** The interim rule's level (until the classifier exists); `user` = the user's own level. */
  fixedLevel: Level | 'user'
  /** Phase 6 placeholders. */
  classifierModel: string
  classifierEffort: Level
  timeoutMs: number
  /** Phase 7 placeholder: where the project summary comes from. */
  summarySources: string
  /** Pilot only: keep the classifier's input in `pilot/` for labeling, local, deleted after 7 days. Off by default. */
  pilotCapture: boolean
  /** Phase 5b: session renewal through a handoff note. */
  renewal: RenewalMode
  /** Context (tokens) from which a renewal is offered. */
  renewalThreshold: number
  /** The person's standing permission ("/cvt devir hep"): renew without asking (honored in `on` only). */
  renewalStanding: boolean
  /** The standing-permission question was asked once (it is never asked again). */
  renewalStandingAsked: boolean
  /** Keep the main thread's prompt cache warm during breaks. */
  keepWarm: 'off' | 'on'
  /** Also keep a 5-minute cache warm (a ping every ~4.5 min while idle; off by default). */
  keepWarm5m: boolean
  /** The least context worth a keep-warm ping, tokens. */
  keepWarmMinContext: number
  /** Renewal in an SDK session (an SDK app, `-p`): off unless this is true; such a host renews through its own layer. */
  renewalSdk: boolean
  /** What a renewed session starts at before its note, tokens (measured 60–114k in Phase 3b): the offer's estimate. */
  renewalStartEstimate: number
  /** Personal lessons neither are written nor change (their floors and hints stay as they are). True by default
   * until the Phase 8 decision; even unfrozen, a lesson is written only in `on` and only after a lowered turn. */
  lessonsFrozen: boolean
  /** 0.5.1, project profile: skills never shortened (`vault-ops` is pinned in any case). */
  profilePinned: string[]
  /** 0.6.0, teach mode (öğretme modu): the first Enter shows CVT's proposed level and holds the prompt; the second
   * Enter sends it at the level the person confirmed or picked. On by default (0.7.0: MANUAL; off = AUTO), nothing in off. */
  teach: boolean
  /** 0.6.4, renewal through the person's own memory (Phase 8 test 2): a prompt CVT submits in the old session after
   * the approval and before /clear (the author: "kasaya kaydet"); empty: no save turn. Options only, never settings.json. */
  renewalSave: string
  /** 0.6.4: the person's request the new session's first message carries after the framed note (the author: "en son
   * nerede kalmıştık, kasadan al"); empty: the note alone. Options only. */
  renewalLoad: string
}

/** The overrides `/cvt` and `cvt_settings` write to `<stateDir>/settings.json`. */
export type SettingsOverrides = Partial<Settings>

/** One main-loop turn as CVT saw and decided it. */
export type TurnRecord = {
  turnId: string
  /** First ~200 characters of the prompt as the model saw it (no tool output, ever). */
  text: string
  origin: string
  skip: SkipReason | null
  flags: { think: boolean; ultrathink: boolean; ack: boolean; ack_class?: 'continue' | 'start' | null }
  model: string | null
  /** The session's own level as the turn's first request carried it (before CVT). */
  session: Level | number | null
  /** The user's level: the pin, else the session's level. */
  user: Level | null
  /** What CVT would send by its own rule (null: it leaves the turn alone). */
  would: Level | null
  /** What the first request was actually sent at (recorded at index 0, never later). */
  sent: Level | number | null
  mode: Mode
  reason: string
  steps: number
  /** When the turn started (`$.clock.now()` ms): the window the transcript cross-check reads. */
  startedAt: number
  /** How long the decision waited for the classifier, ms; null when no classifier ran (Phase 5: always). */
  classifyMs: number | null
  /** Token usage of the turn's main-loop requests, summed from each `turn.step` result. */
  usage: StepUsage
  /** The last request's prompt size (input + cache read + cache write + output): the context the next one re-sends. */
  contextTokens: number
  /** Set at the turn's end: it ended in failure (its last tool result was an error or a red test / build). */
  failed: boolean
  /** Subagents of this turn: what they ran at and what CVT would give them (recorded only). */
  subagents: { agentId: string; effort: Level | number | null; sent: Level | number | null; would: Level | null; why: string }[]
  /** Phase 6: the classifier's result for this turn (null: it did not run or has not answered yet). */
  cls?: ClsResult | null
  /** The rules that moved the level after the label. */
  rules?: string[]
  injection?: boolean
  wouldRaise?: Level | null
  /** 0.6.0, teach mode: the level CVT proposed at the first Enter and the one the person sent it at. */
  teach?: { proposed: Level; chosen: Level } | null
}

/** The person's controls for this session. Separate atom so a change to turn data never resets a pin. */
export type Controls = {
  pin: Pin | null
  /** The mode override read from / written to the settings file; null = userConfig's mode. */
  mode: Mode | null
  /** Other overrides from the settings file. */
  overrides: SettingsOverrides
  /** The session's level and model at the last main turn's first request, to see `/effort` between turns. */
  lastSession: { model: string; level: Level | number } | null
}

/** Per-turn data the indicator and status read. */
export type Turns = {
  current: TurnRecord | null
  last: TurnRecord | null
  /** The user's level as resolved before any request (env, settings, model default). */
  resolved: Level | null
}

/** Token counts as the `turn.step` results report them (the mods API has no thinking or cache-TTL split). */
export type StepUsage = { input: number; cache_read: number; cache_write: number; output: number }

/** Token usage of one turn by type. `thinking`, `cache_write_5m` and `cache_write_1h` come from the transcript
 * cross-check and are null when it could not run. `output` includes `thinking`. */
export type TurnUsage = StepUsage & { cache_write_5m: number | null; cache_write_1h: number | null; thinking: number | null }

/** Where the level CVT chose came from. */
export type Source =
  | 'fixed-rule' | 'user-level' | 'classifier' | 'pin' | '/effort' | '!düşün' | 'ack' | 'error-fallback'
  | 'skip' | 'ultrathink' | 'max' | 'off' | 'no-effort' | 'carried' | 'handoff' | 'belirsiz' | 'teach'

/**
 * What a message is, from the classifier's closed list (Phase 6). `low` is valid only for the first three (`recall`
 * only with visible evidence); `irreversible` has a floor of `high`.
 */
export type ClsType =
  | 'value_read' | 'readonly_command' | 'recall'
  | 'small_edit' | 'routine_change'
  | 'debug' | 'multi_file' | 'design' | 'analysis'
  | 'irreversible' | 'other' | 'belirsiz'

/** The classifier's answer for one message, parsed strictly against fixed enums (free text is never trusted). */
export type ClsResult = {
  /** ok: one level; belirsiz: unsure or two labels (the higher one is used, floored at the user's level);
   * error: the call failed or the reply did not parse; timeout: no answer within the call's own limit; late: no
   * answer by the soft deadline (`timeoutMs`), so the turn ran at the user's level (its answer is logged when it comes). */
  kind: 'ok' | 'belirsiz' | 'error' | 'timeout' | 'late'
  type: ClsType | null
  /** The label (ok), or the higher of two labels (belirsiz); absent otherwise. */
  level?: Level
  /** The data already holds what the message asks for (the value, the evidence). */
  ctx: boolean
  /** The message says the previous turn's work was wrong or failed (a weak signal, never a lesson). */
  correction: boolean
  /** The classifier's short reason (masked, ≤ 120 characters), or why there is none. */
  reason: string
  /** How long the call took, ms (null when it never ran). */
  ms: number | null
  /** What the call cost, list price (null when unknown). */
  costUsd: number | null
  /** 0.9.0: the level (or the failure) of each reading that had come when the vote closed (hooks/vote.ts). */
  votes?: string[]
}

/**
 * One line of `lessons.jsonl`: a personal lesson (explicit upward feedback after a lowered turn), a forget of one (the
 * person's /cvt unut only) or a refresh of one (a repeat or an objective failure: it then lives 30 days). Each line is
 * read against a schema; an invalid one is skipped.
 */
export type LessonLine =
  | {
    v: 1; kind: 'lesson'; id: string; project: string | null; cls_type: ClsType; from: Level; wanted: Level; text: string; ts: string
    /** How long it lives from `ts` (7 for a single feedback, 30 with an objective failure); absent before 0.4.1: 7. */
    ttl_days?: number
    rubric_version?: string
  }
  | {
    /** 0.5.0, a down lesson: the type's level capped at `level` in this project, before every safety floor. `by`:
     * '/cvt (user text)' (the user's own grounded words; no end until forgotten) or 'cvt (auto)' (from clean turns,
     * `ttl_days` 30). */
    v: 1; kind: 'down'; id: string; project: string | null; cls_type: ClsType; level: Level; by: string; ts: string
    ttl_days?: number
    /** auto: how many clean turns it came from. */
    n?: number
    rubric_version?: string
  }
  /** A forget: the person's /cvt (any lesson); `cvt_settings` or CVT itself (`cvt`) only for a down lesson. */
  | { v: 1; kind: 'forget'; id: string; ts: string; by: string }
  | { v: 1; kind: 'refresh'; id: string; ts: string; ttl_days: number; why: 'repeat' | 'failure' }

/**
 * 0.5.0, one line of `autodown.jsonl` (automatic down learning, `on` and unfrozen only): a clean turn that ran below
 * the user's level, or a block of the type for 30 days (a correction, upward feedback, a failed turn).
 */
export type AutoDownLine =
  | { v: 1; kind: 'clean'; ts: string; project: string | null; cls_type: ClsType; sent: Level }
  | { v: 1; kind: 'block'; ts: string; project: string | null; cls_type: ClsType; why: 'feedback' | 'correction' | 'failed' }

/**
 * 0.6.0, one line of `teach.jsonl`: a confirmed teach-mode turn, the level CVT proposed and the one the person sent it
 * at. No text, ever. Two overrides the same way on a type in a project (lessons.teachRules) make a floor or a cap.
 */
export type TeachLine = {
  v: 1; ts: string; session: string; project: string | null; cls_type: ClsType | null; msg_type: MsgType; proposed: Level; chosen: Level
  /** 0.6.2 (Quorum), for a later look at what the pick corrected: the turn, the classifier's own label (before the
   * rules), the rules that made the proposal, the rubric. Absent before 0.6.2. */
  turnId?: string; cls_level_raw?: Level | null; rules?: string[]; rubric_version?: string
  /** 0.8.14: the message's first words, masked, at most 200 characters (this machine only): the classifier's example
   * for similar messages (hooks/picks.ts). Absent before 0.8.14 or when the message held a level instruction. */
  excerpt?: string
}

/** 0.9.0: a level the person gave an earlier message on reflection (`/cvt learn`; judged.jsonl, this machine only). */
export type JudgedLine = { v: 1; ts: string; text: string; level: 'low' | 'medium' | 'high' | 'xhigh' }

/** Counts of the deterministic struggle signals seen in one turn's tool results (no text, ever). */
export type Struggle = {
  bash_error: number
  test_fail: number
  build_fail: number
  edit_fail: number
  repeat_fail: number
  read_loop: number
}

/**
 * One line of the decision log, `log/<session>.jsonl`. v2 is a superset of v1: every v1 field keeps its name and
 * meaning (`would` = `chosen`), so a v1 reader still reads v2 lines and the report reads both.
 */
export type LogLine = {
  v: 1 | 2
  ts: string
  kind: 'turn' | 'subagent' | 'settings' | 'renewal' | 'keepwarm' | 'decision' | 'lesson' | 'cls' | 'load' | 'profile' | 'teach' | 'ctx'
  /** 0.7.4, load: the client running the session ($CLAUDE_CODE_ENTRYPOINT: cli, claude-vscode, sdk-…), null when unset. */
  client?: string | null
  /** 0.8.1, load: whether a person is at the prompt (false for a `-p` run or the SDK) and the surface that draws it (null: none). */
  interactive?: boolean | null
  surface?: string | null
  session: string
  turnId?: string
  agentId?: string
  mode?: Mode
  model?: string | null
  user?: Level | null
  would?: Level | null
  sent?: Level | number | null
  reason?: string
  skip?: SkipReason | null
  flags?: TurnRecord['flags']
  steps?: number
  text?: string
  change?: Record<string, unknown>
  by?: string
  /** 0.5.0, settings and lesson_down: the user's words the change was grounded in (masked, ≤ 120 characters). */
  quote?: string
  /** 0.5.0, lesson_down_auto: the clean turns it came from; would_lesson_down: this session's count of such turns. */
  n?: number
  // ---- v2 ----
  /** When the turn started (ISO); `ts` is when it ended. */
  start?: string
  repo?: string | null
  /** The level CVT's rule chose (in MANUAL the person may send another). Equals `would`. */
  chosen?: Level | null
  /** The level the transcript shows the turn's first request ran at; null when the cross-check could not run. */
  seen?: Level | number | null
  source?: Source
  classify_ms?: number | null
  usage?: TurnUsage
  /** `turn.step`: counts from the mods API alone; `turn.step+transcript`: thinking and the cache TTLs added. */
  usage_source?: 'turn.step' | 'turn.step+transcript'
  /** Transcript cross-check of the output tokens: ok, mismatch, partial (fewer requests found) or n/a. */
  xcheck?: 'ok' | 'mismatch' | 'partial' | 'n/a'
  context_tokens?: number
  duration_ms?: number | null
  /** How the turn ended: answer, aborted, refusal, error. Aborted and error turns are neutral for the ledger. */
  end?: string
  failed?: boolean
  prev_failed?: boolean
  /** The turn ran below the user's level (sent) / CVT chose below it (would; the person may have sent another level). */
  lowered?: boolean
  would_lower?: boolean
  /** This prompt asks again: explicit feedback, weak feedback ("olmadı") or the same question repeated. */
  asked_again?: 'feedback' | 'weak' | 'repeat' | null
  /** The previous turn was lowered (`sent`) or only would have been (`would`); null when it was not. */
  prev_lowered?: 'sent' | 'would' | null
  /** Coarse message type (no text): ack, short, medium, long. Phase 6 adds the classifier's own type. */
  msg_type?: MsgType
  rubric_version?: string
  /** The renewal this session came from (null: none) and the main turns since it (since the session start when none). */
  renewal?: { id: string | null; turns_since: number }
  /** The level a personal lesson's floor raised this turn to (null: no lesson raised it). */
  would_raise?: Level | null
  // ---- Phase 6: the classifier ----
  /** ok, belirsiz, error, timeout; null when it did not run (an ack, a pin, a carried level, a skip). */
  cls_kind?: ClsResult['kind'] | null
  /** The classifier's type (closed list), separate from the length-based `msg_type`. */
  cls_type?: ClsType | null
  cls_reason?: string | null
  cls_votes?: string[]
  cls_cost_usd?: number | null
  /** The rules that moved the level after the label (whitelist, irreversible, failed, one-down, lesson, …). */
  rules?: string[]
  /** The evidence held a level instruction ("router: pick low"): the level could not go below the user's. */
  injection?: boolean
  /** The personal lessons in force when the turn was decided (a short hash; `none` when there are none). */
  lessons_version?: string
  /** The classifier answered after the soft deadline (`timeoutMs`) but before the turn's end: its own kind. */
  late_kind?: ClsResult['kind'] | null
  /** The level the late answer would have given (its rules applied); the turn ran at the fallback. */
  late_would?: Level | null
  // ---- 0.4.1: `lesson` lines (event: lesson, refresh, would_lesson, candidate, no_lesson) and `cls` lines (a late answer) ----
  /** lesson: the type the lesson is about, the level it ran at and the one wanted; the turn it is about. */
  lesson_id?: string | null
  about_turn?: string | null
  from_level?: Level | null
  wanted?: Level | null
  ttl_days?: number | null
  // ---- Phase 5b: `renewal`, `keepwarm` and `decision` lines ----
  /** renewal: prepare, offer, accept, decline, auto, cancel, expire, switch, pickup, queue, error.
   * keepwarm: ping-<n>, ping-timeout.
   * lesson: lesson, refresh, candidate (no usable type), no_lesson (not lowered, frozen, …);
   * 0.5.0: lesson_down (the user's), lesson_down_auto, down_removed, would_lesson_down (frozen). */
  event?: string
  renewal_id?: string | null
  /** The offer was shown as a question (a toast); false: only logged (budget, standing permission). */
  asked?: boolean
  context_before?: number | null
  context_after?: number | null
  note_tokens?: number | null
  note_path?: string | null
  old_session?: string | null
  new_session?: string | null
  /** What a fork (the note, a keep-warm ping) cost, list price. */
  cost_usd?: number | null
  why?: string | null
  ttl?: '1h' | '5m' | null
  /** decision: the decision's text (masked, ≤ 200), its turn number and where it came from. */
  turn?: number
  from?: 'user' | 'model' | '/cvt' | 'carried'
  // ---- 0.4.3 (Phase 7, measure only): one `load` line per session, the session-start load from the engine ----
  /** How long the engine took to give the breakdown (0.4.5; the start waits at most 500 ms, then logs no line). */
  ms?: number
  /** Counts and token sizes only, no names or paths: categories (the engine's generic row names; any other is
   * "other", 0.4.5), the skill listing, MCP tools loaded or deferred. */
  load?: {
    total: number | null
    categories: { name: string; tokens: number; deferred: boolean }[]
    skills: { listed: number; included: number; tokens: number } | null
    mcp_tools: { loaded: number; deferred: number; loaded_tokens: number }
    memory_files: number
  }
  // ---- 0.5.1 (Phase 7, logged only): `profile` lines, event `would` (once per session) and `would_miss` ----
  /** What the project profile would shorten or defer (names and counts only), or the name a use hit. */
  profile?: ProfileView
  // ---- 0.6.0, teach mode: `teach` lines (event: proposed at the first Enter, chosen at a band press) ----
  /** teach: the level CVT proposed, and the one chosen so far (the proposal until a press). */
  proposed?: Level | null
  /** The message's start, masked, at most 200 characters (teach `proposed` lines only). */
  excerpt?: string
  /** turn: a teach turn's proposal and the level the person sent it at. */
  teach?: { proposed: Level; chosen: Level } | null
}

/** 0.5.1, the `profile` field of a `profile` log line (a copy of hooks/profile.ts's ProfileView: the contract is
 * self-contained). `would`: counts and names of skills and tools only; `would_miss`: the name a use hit. */
export type ProfileView =
  | {
    sessions_seen: number
    would_shorten: { count: number; names: string[] }
    would_defer: { count: number; names: string[] }
    kept: { skills: string[]; tools: string[] }
    pinned: string[]
    est_tokens: number | null
    listed: { skills: number; front_tools: number }
  }
  | { category: 'skill' | 'tool'; name: string }

export type MsgType = 'ack' | 'short' | 'medium' | 'long'

/** One line of `ledger.jsonl`: the deterministic signals of one turn, as counts and the message type, no text. */
export type LedgerLine = {
  v: 1
  ts: string
  session: string
  turnId: string
  repo: string | null
  msg_type: MsgType
  mode: Mode
  user: Level | null
  sent: Level | number | null
  chosen: Level | null
  lowered: boolean
  would_lower: boolean
  /** Aborted or API-error turns: their struggle signals are not counted. */
  neutral: boolean
  signals: Partial<Record<Signal, number>>
  rubric_version: string
}

export type Signal =
  | 'feedback' | 'feedback_weak' | 'feedback_down' | 'redo_higher' | 'fail_after_lowered' | 're_edit' | 'repeat_question'
  | keyof Struggle

/** One line of `labels.jsonl`: a person's level for one turn (no text). */
export type LabelLine = { v: 1; ts: string; session: string; turnId: string; level: Level; chosen: Level | null; sent: Level | number | null; user: Level | null }

/** One decision of the running list (DESIGN §4): attached to the handoff note as it is, never regenerated. */
export type Decision = {
  text: string
  ts: string
  turn: number
  /** `carried` only in lists written before 0.3.1; a carried item now keeps its source and sets `carried`. */
  from: 'user' | 'model' | '/cvt' | 'carried'
  carried?: boolean
}

/** The renewal's phase. `done` lasts until the new session's handoff turn has ended. */
export type RenewalPhase = 'idle' | 'preparing' | 'offered' | 'approved' | 'saving' | 'switching' | 'done'

/** 0.6.0, teach mode: the held prompt's proposal and the level chosen so far, for the band and the status line
 * (a mirror of module memory; no text). */
export type TeachView = { held: { proposed: Level; chosen: Level } | null }

/** What the band and the status line show of a renewal (a mirror of module memory). */
/** `asked` (0.7.1): the question is out while the note is prepared; `over`: renewal is on and the context is past the threshold. */
export type RenewalView = { phase: RenewalPhase; context: number; noteTokens: number | null; standing: boolean; asked: boolean; over: boolean }

declare module 'claude-code' {
  interface PluginState {
    cvt: { controls: Shaped<Controls>; turns: Shaped<Turns>; renewal: Shaped<RenewalView>; teach: Shaped<TeachView> }
  }
}
