// CVT's files: plain JSON / JSONL under the state dir (`$CVT_STATE_DIR`, else `~/.claude/cvt`), local only.
//   settings.json        { schema, version, updated, overrides, set_by, effective }: what /cvt and cvt_settings
//                        changed, and who set each key (bolder values count only when a /cvt command set them)
//   log/<session>.jsonl  one line per main turn (schema v2), per subagent and per settings change
//   ledger.jsonl         the error ledger: one line per turn with deterministic signals (counts, no text)
//   labels.jsonl         /cvt label: a person's level for a turn (ids and levels, no text)
//   exports/             /cvt export writes here and nowhere else
//   pilot/<date>.jsonl   only with pilotCapture on: the classifier's input, deleted after 7 days
//   handoff/<session>.md the session's latest prepared handoff note (Phase 5b; masked; overwritten per session;
//                        deleted after 7 days)
//   carry.json           what the last renewal carries into the new session (level, flags, chain, the standing
//                        instructions and decisions, masked; never the previous turn's tail or user message)
//   lessons.jsonl        personal lessons (Phase 6): one line per lesson or forget, masked text ≤ 200, append-only
//   profile.jsonl        project profile (0.5.1, Phase 7, logged only): per project, one line per first use of a skill or
//                        tool per UTC day and one line per session; names only, append-only (hooks/profile.ts)
//   teach.jsonl          teach mode (0.6.0): one line per confirmed teach turn (type, proposed and chosen level; no
//                        text), append-only
//   hafiza.md            teach mode (0.6.0): the readable memory (teach rules, lessons, acceptance rate; no message
//                        text), rewritten after a teach turn or a lesson change
// Every call here may fail; callers treat a failure as "nothing stored" and go on (fail-open). Several Claude Code processes share these files: lines are appended (never read back to be
// rewritten), settings.json and carry.json are re-read and merged right before each write, and a file over the 4 MiB
// read cap is read from its tail.
import type { EngineInterface } from 'claude-code'

import type { LogLine, Settings, SettingsOverrides } from '../types'
import { parseLog } from './policy'
import type { SetBy } from './policy'
import { parseProfile } from './profile'
import type { ProfileEntry } from './profile'

export const SCHEMA = 1
export const VERSION = '0.6.11'
/** $.fs.read refuses more than 4 MiB; a bigger transcript is read from its tail. */
const READ_MAX = 4_000_000
/** How long the pilot's classifier inputs are kept. */
export const PILOT_DAYS = 7

export async function stateDir($: EngineInterface): Promise<string> {
  const custom = (await $.env.get('CVT_STATE_DIR'))?.trim()
  if (custom) return custom.replace(/\/+$/, '')
  const home = (await $.env.get('HOME'))?.trim()
  if (!home) throw new Error('neither CVT_STATE_DIR nor HOME is set')
  return `${home}/.claude/cvt`
}

export const iso = (ms: number): string => new Date(ms).toISOString()
export const baseName = (p: string): string | null => p.replace(/\/+$/, '').split('/').pop() || null

/** A file's last READ_MAX bytes (`tail`: $.fs.read refuses more than 4 MiB). */
async function tail($: EngineInterface, path: string): Promise<string> {
  const r = await $.process.run(['tail', '-c', String(READ_MAX), path], { timeoutMs: 5000 })
  if (r.exitCode !== 0) throw new Error(`tail failed (${r.exitCode})`)
  return r.stdout
}

/** A file's text; over the read cap, its last READ_MAX bytes from the first whole line. */
async function readText($: EngineInterface, path: string): Promise<string> {
  if (!(await $.fs.exists(path))) return ''
  const st = await $.fs.stat(path).catch(() => null)
  if (!st || st.size <= READ_MAX) return await $.fs.read(path)
  const t = await tail($, path)
  return t.slice(t.indexOf('\n') + 1)
}

/** 0.8.0: overrides for one project folder (the key), over the general ones; only `mode` and `teach` are read. */
export type ProjectLayers = Record<string, { overrides: SettingsOverrides; setBy: SetBy }>
export type SettingsFile = { overrides: SettingsOverrides; setBy: SetBy; projects: ProjectLayers }

export async function readSettingsFile($: EngineInterface): Promise<SettingsFile> {
  const text = await readText($, `${await stateDir($)}/settings.json`)
  if (!text.trim()) return { overrides: {}, setBy: {}, projects: {} }
  const parsed = JSON.parse(text) as { overrides?: unknown; set_by?: unknown; projects?: unknown }
  const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
  const projects: ProjectLayers = {}
  for (const [k, v] of Object.entries(obj(parsed.projects) as Record<string, { overrides?: unknown; set_by?: unknown }>)) {
    projects[k] = { overrides: obj(obj(v).overrides) as SettingsOverrides, setBy: obj(obj(v).set_by) as SetBy }
  }
  return { overrides: obj(parsed.overrides) as SettingsOverrides, setBy: obj(parsed.set_by) as SetBy, projects }
}

let settingsChain: Promise<unknown> = Promise.resolve()

/**
 * Writes settings.json key by key: the file is re-read right before the write, only the keys of `patch` change
 * (each recorded in `set_by` with `by` and the time), every other key stays as the file has it. `effective` is
 * recomputed from the merged overrides. Resolves the file as written. With `project` (0.8.0) the patch goes into that
 * project's layer and the general overrides stay; the layers are always written back as they are.
 */
export function writeSettingsPatch($: EngineInterface, patch: SettingsOverrides, by: string, effectiveOf: (o: SettingsOverrides) => Settings, project: string | null = null): Promise<SettingsFile> {
  const run = settingsChain.then(async () => {
    const disk = await readSettingsFile($).catch(() => ({ overrides: {}, setBy: {}, projects: {} }) as SettingsFile)
    const ts = iso(await $.clock.now())
    const stamp = (old: SetBy): SetBy => ({ ...old, ...Object.fromEntries(Object.keys(patch).map(k => [k, { by, ts }])) })
    const projects: ProjectLayers = { ...disk.projects }
    if (project) projects[project] = { overrides: { ...projects[project]?.overrides, ...patch }, setBy: stamp(projects[project]?.setBy ?? {}) }
    const overrides = project ? disk.overrides : { ...disk.overrides, ...patch }
    const setBy = project ? disk.setBy : stamp(disk.setBy)
    const layers = Object.fromEntries(Object.entries(projects).map(([k, v]) => [k, { overrides: v.overrides, set_by: v.setBy }]))
    const body = { schema: SCHEMA, version: VERSION, updated: ts, overrides, set_by: setBy, effective: effectiveOf(overrides), ...(Object.keys(layers).length ? { projects: layers } : {}) }
    await $.fs.write(`${await stateDir($)}/settings.json`, `${JSON.stringify(body, null, 2)}\n`)
    return { overrides, setBy, projects }
  })
  settingsChain = run.catch(() => undefined)
  return run
}

let chain: Promise<unknown> = Promise.resolve()

/**
 * Appends `text` to a file without reading it back: `cat >>` (O_APPEND, so lines from several processes do not
 * overwrite each other). Where no process can run, the file is read and rewritten, up to the read cap.
 */
async function appendText($: EngineInterface, path: string, text: string): Promise<void> {
  const r = await $.process
    .run(['/bin/sh', '-c', 'mkdir -p -- "$(dirname -- "$1")" && cat >> "$1"', 'cvt-append', path], { stdin: text, timeoutMs: 5000 })
    .catch(() => null)
  if (r?.exitCode === 0) return
  const st = (await $.fs.exists(path)) ? await $.fs.stat(path) : null
  if (st && st.size + text.length > READ_MAX) throw new Error('the file is over the read cap; the line is dropped')
  await $.fs.write(path, `${st ? await $.fs.read(path) : ''}${text}`)
}

/** Appends one JSON line to `<stateDir>/<rel>`, in order; resolves false when it could not. */
function appendLine($: EngineInterface, rel: () => Promise<string>, line: unknown): Promise<boolean> {
  const run = chain.then(async () => {
    await appendText($, await rel(), `${JSON.stringify(line)}\n`)
    return true
  })
  chain = run.catch(() => false)
  return run.catch(() => false)
}

/** Appends one line to this session's log, in order; resolves false when it could not. */
export function appendLog($: EngineInterface, line: LogLine): Promise<boolean> {
  return appendLine($, async () => `${await stateDir($)}/log/${line.session}.jsonl`, line)
}

/** CVT's append-only state files (`autodown.jsonl`: 0.5.0, automatic down learning; `profile.jsonl`: 0.5.1;
 * `teach.jsonl`: 0.6.0, teach mode; `judged.jsonl`: 0.9.0, `/cvt learn`). */
type StateFile = 'ledger.jsonl' | 'labels.jsonl' | 'lessons.jsonl' | 'autodown.jsonl' | 'profile.jsonl' | 'teach.jsonl' | 'judged.jsonl'

export function appendState($: EngineInterface, file: StateFile, line: unknown): Promise<boolean> {
  return appendLine($, async () => `${await stateDir($)}/${file}`, line)
}

export async function readLog($: EngineInterface, session: string): Promise<LogLine[]> {
  return parseLog(await readText($, `${await stateDir($)}/log/${session}.jsonl`))
}

/** Every log line in files changed since `sinceMs` (all of them for 0). */
export async function readLogs($: EngineInterface, sinceMs: number): Promise<LogLine[]> {
  const dir = `${await stateDir($)}/log`
  if (!(await $.fs.exists(dir))) return []
  const out: LogLine[] = []
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !f.name.endsWith('.jsonl') || f.mtimeMs < sinceMs) continue
    out.push(...parseLog(await readText($, `${dir}/${f.name}`)))
  }
  return out
}

/** The JSON lines of a state file; a line that does not parse is skipped. */
export async function readState<T>($: EngineInterface, file: StateFile): Promise<T[]> {
  const out: T[] = []
  for (const line of (await readText($, `${await stateDir($)}/${file}`)).split('\n')) {
    if (!line.trim()) continue
    try {
      out.push(JSON.parse(line) as T)
    } catch {
      // not a record
    }
  }
  return out
}

/** The project profile's history (`profile.jsonl`); an invalid line is skipped. */
export async function readProfile($: EngineInterface): Promise<ProfileEntry[]> {
  return parseProfile(await readText($, `${await stateDir($)}/profile.jsonl`))
}

/** Writes `<stateDir>/hafiza.md`, the readable memory (0.6.0; lessons.memoryText). */
export async function writeMemory($: EngineInterface, text: string): Promise<void> {
  await $.fs.write(`${await stateDir($)}/hafiza.md`, text)
}

const EXPORT_NAME = /^cvt-[a-z]+-\d{8}-\d{6}\.(csv|json)$/

/** Writes an export into `<stateDir>/exports/` and nowhere else; `name` is CVT's own, checked again here. */
export async function writeExport($: EngineInterface, name: string, text: string): Promise<string> {
  if (!EXPORT_NAME.test(name)) throw new Error(`not an export file name: ${name}`)
  const path = `${await stateDir($)}/exports/${name}`
  await $.fs.write(path, text)
  return path
}

const PILOT_NAME = /^\d{4}-\d{2}-\d{2}\.jsonl$/

/** Pilot only: appends the classifier's input to `pilot/<date>.jsonl`. */
export function appendPilot($: EngineInterface, date: string, line: unknown): Promise<boolean> {
  return appendLine($, async () => `${await stateDir($)}/pilot/${date}.jsonl`, line)
}

/**
 * Deletes one of CVT's own files. The mods API has no file delete, so `rm` runs on exactly that file; where it fails
 * the file is emptied instead.
 */
async function remove($: EngineInterface, path: string): Promise<void> {
  try {
    const r = await $.process.run(['rm', '-f', '--', path], { timeoutMs: 5000 })
    if (r.exitCode !== 0) throw new Error(r.stderr)
  } catch {
    await $.fs.write(path, '')
  }
}

/** Deletes the files of `<stateDir>/<sub>` that `old` picks (a checked name, an age); resolves how many. */
async function cleanOld($: EngineInterface, sub: string, old: (f: { name: string; mtimeMs: number }) => boolean): Promise<number> {
  const dir = `${await stateDir($)}/${sub}`
  if (!(await $.fs.exists(dir))) return 0
  let n = 0
  for (const f of await $.fs.list(dir)) {
    if (f.kind !== 'file' || !old(f)) continue
    await remove($, `${dir}/${f.name}`)
    n++
  }
  return n
}

/** Deletes pilot files older than PILOT_DAYS (by the date in the name). */
export function cleanPilot($: EngineInterface, nowMs: number): Promise<number> {
  return cleanOld($, 'pilot', f => PILOT_NAME.test(f.name) && nowMs - Date.parse(f.name.slice(0, 10)) > PILOT_DAYS * 86_400_000)
}

/** Claude Code's project folder name for a directory: every character but a letter or digit becomes `-`. */
export const projectSlug = (dir: string): string => dir.replace(/[^a-zA-Z0-9]/g, '-')

/**
 * Where this session's own transcript is: `<config dir>/projects/<slug of the session folder>/<session id>.jsonl`.
 * The mods API does not say (the classic hooks that carry `transcript_path` are passed over for user-tier plugins),
 * so the folder is derived from the session's directory (as given and resolved); failing that, the project folders
 * are looked through for a file of exactly this session's name. No other file is opened. Null when not found.
 */
export async function findTranscript($: EngineInterface, session: string, dirs: readonly string[]): Promise<string | null> {
  const config = (await $.env.get('CLAUDE_CONFIG_DIR'))?.trim() || `${(await $.env.get('HOME'))?.trim() ?? ''}/.claude`
  const projects = `${config.replace(/\/+$/, '')}/projects`
  const file = `${session}.jsonl`
  const slugs = new Set<string>()
  for (const d of dirs) {
    slugs.add(projectSlug(d))
    const real = await $.fs.stat(d, { resolve: true }).then(s => s.realPath, () => undefined)
    if (real) slugs.add(projectSlug(real))
  }
  for (const slug of slugs) if (await $.fs.exists(`${projects}/${slug}/${file}`)) return `${projects}/${slug}/${file}`
  if (!(await $.fs.exists(projects))) return null
  for (const d of await $.fs.list(projects)) {
    if (d.kind === 'dir' && (await $.fs.exists(`${projects}/${d.name}/${file}`))) return `${projects}/${d.name}/${file}`
  }
  return null
}

/**
 * This session's transcript, whole, or its last 4 MB when it is bigger (`tail`: $.fs.read refuses more than
 * 4 MiB). Only the session's own transcript is ever passed here (register.ts checks the file name).
 */
export async function readTranscript($: EngineInterface, path: string): Promise<string> {
  const st = await $.fs.stat(path)
  return st.size <= READ_MAX ? await $.fs.read(path) : tail($, path)
}

/** This session's own transcript (the file named after it, nothing else), or null when it is not found. */
export async function sessionTranscript($: EngineInterface): Promise<string | null> {
  const session = await $.session.id()
  const path = await findTranscript($, session, [await $.session.root(), await $.session.cwd()])
  if (!path || baseName(path) !== `${session}.jsonl`) return null
  return readTranscript($, path)
}

/** 32-bit FNV-1a of a text, 8 hex digits: a short, stable id for a local path (never the path itself). */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * The repository the session is in, as the log names it: its name and a hash of its git common dir (so two repos
 * with the same name do not mix, and a worktree counts with its main repository); outside git, the folder's.
 */
export async function repoIdentity($: EngineInterface): Promise<string | null> {
  const repo = await $.session.repo().catch(() => null)
  const root = repo?.root ?? (await $.session.root())
  const name = baseName(root)
  if (!name) return null
  const r = await $.process.run(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, timeoutMs: 5000 }).catch(() => null)
  const common = r?.exitCode === 0 && r.stdout.trim() ? r.stdout.trim() : root
  return `${name}#${fnv1a(common)}`
}

const SESSION_NAME = /^[A-Za-z0-9-]{1,80}$/
const HANDOFF_NAME = /^[A-Za-z0-9-]{1,80}\.md$/
/** How long a prepared handoff note is kept. */
export const HANDOFF_DAYS = 7

/** Deletes handoff notes older than HANDOFF_DAYS (by mtime). */
export function cleanHandoff($: EngineInterface, nowMs: number): Promise<number> {
  return cleanOld($, 'handoff', f => HANDOFF_NAME.test(f.name) && nowMs - f.mtimeMs > HANDOFF_DAYS * 86_400_000)
}

/** Writes a session's prepared handoff note to `<stateDir>/handoff/<session>.md` (only there); returns the path. */
export async function writeHandoff($: EngineInterface, session: string, text: string): Promise<string> {
  if (!SESSION_NAME.test(session)) throw new Error('not a session id')
  const path = `${await stateDir($)}/handoff/${session}.md`
  await $.fs.write(path, text)
  return path
}

/** Deletes carry.json (after its pickup, or once older than its 10-minute life). */
export async function deleteCarry($: EngineInterface): Promise<void> {
  const path = `${await stateDir($)}/carry.json`
  if (await $.fs.exists(path)) await remove($, path)
}

export async function writeCarry($: EngineInterface, carry: unknown): Promise<void> {
  await $.fs.write(`${await stateDir($)}/carry.json`, `${JSON.stringify(carry, null, 2)}\n`)
}

export async function readCarry<T>($: EngineInterface): Promise<T | null> {
  const text = await readText($, `${await stateDir($)}/carry.json`)
  return text.trim() ? (JSON.parse(text) as T) : null
}
