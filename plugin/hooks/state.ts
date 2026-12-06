// What register.tsx and renew.ts share: the state atoms, the settings in force, the status line, and the fail-open
// wrapper. (A hooks module passes `$` only to plugin functions it imports, never through a callback.)
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Controls, RenewalView, Settings, SettingsOverrides, TeachView, Turns } from '../types'
import { DEFAULTS, effectiveSettings, indicatorLine, mergeOverrides, modeName, trustOverrides } from './policy'
import { appendLog, iso, readSettingsFile, writeSettingsPatch } from './store'

export const INITIAL_CONTROLS: Controls = { pin: null, mode: null, overrides: {}, lastSession: null }
export const INITIAL_TURNS: Turns = { current: null, last: null, resolved: null }
export const INITIAL_RENEWAL: RenewalView = { phase: 'idle', context: 0, noteTokens: null, standing: false, asked: false, over: false }
export const INITIAL_TEACH: TeachView = { held: null }
// Change a shape tag when that atom's fields change: a value an older version stored then reads as the initial.
const controlsAtom = atom({ plugin: 'cvt', key: 'controls' } as const, INITIAL_CONTROLS, { shape: 'controls-1' })
const turnsAtom = atom({ plugin: 'cvt', key: 'turns' } as const, INITIAL_TURNS, { shape: 'turns-4' })
const renewalAtom = atom({ plugin: 'cvt', key: 'renewal' } as const, INITIAL_RENEWAL, { shape: 'renewal-2' })
const teachAtom = atom({ plugin: 'cvt', key: 'teach' } as const, INITIAL_TEACH, { shape: 'teach-1' })

/** The settings from the plugin options (register.tsx sets them); the overrides in settings.json go over them. */
export let base: Settings = DEFAULTS
export function setBase(s: Settings): void {
  base = s
}

const reported = new Set<string>()

export function report($: EngineInterface, where: string, err: unknown) {
  if (reported.has(where)) return
  reported.add(where)
  try {
    $.ui.log(`cvt: ${where} failed (${err instanceof Error ? err.message : String(err)}); the request goes out unchanged`)
  } catch {
    // nothing more to do
  }
}

/** Runs `fn`; on any error reports once and resolves `fallback` (the fail-open wrapper). */
export async function safely<T>($: EngineInterface, where: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    report($, where, err)
    return fallback
  }
}

export async function settingsNow($: EngineInterface): Promise<Settings> {
  return effectiveSettings(base, await read($, controlsAtom))
}

export async function refreshStatus($: EngineInterface) {
  await safely($, 'status line', async () => {
    const c = await read($, controlsAtom)
    const t = await read($, turnsAtom)
    const r = await read($, renewalAtom)
    const held = (await read($, teachAtom)).held
    const s = effectiveSettings(base, c)
    const rec = t.current?.sent != null ? t.current : t.last
    // An offer is shown only in `on` (one left from `on` is not shown in `off`). 0.7.1: the question shows while the
    // note is prepared, and past the threshold a standing hint says how to renew at any time.
    const offered = s.mode !== 'on' ? ''
      : r.phase === 'offered' ? ' · handoff ready: /cvt renew'
      : r.asked ? ' · renew? type "renew" (preparing the note)'
      : r.phase === 'idle' && r.over ? ` · context ${Math.round(r.context / 1000)}k: /cvt renew` : ''
    // 0.6.0, teach mode: a held prompt shows the level it would be sent at.
    const line = held ? `CVT ▸ ${held.chosen} (awaiting confirmation)` : `${indicatorLine(modeName(s), rec, t.resolved, c.pin)}${offered}`
    $.ui.status(s.mode === 'off' ? undefined : line)
  }, undefined)
}

/**
 * 0.8.0: settings for one project. settings.json may hold `projects: { "<folder>": { overrides, set_by } }`; the
 * entry for this session's project folder (or the nearest folder above it) goes over the general overrides, for
 * `mode` and `teach` only, under the same trust rule (a bolder value counts only when a /cvt command set it). A /cvt
 * change of a key the project's entry holds is written into that entry, so what the person types still takes effect.
 */
let projectRoot: string | null = null
export function setProjectRoot(root: string | null): void {
  projectRoot = root
}
const PROJECT_KEYS: readonly (keyof Settings)[] = ['mode', 'teach']
let layer: { key: string; keys: Set<string> } | null = null
const layerKey = (projects: Record<string, unknown>): string | null =>
  projectRoot === null ? null
    : Object.keys(projects).filter(k => k && (projectRoot === k || projectRoot!.startsWith(`${k.replace(/\/+$/, '')}/`))).sort((a, b) => b.length - a.length)[0] ?? null

/**
 * 0.8.3: CVT is installed for particular project folders and this session runs in none of them (a host added such a
 * project as an extra working folder, and Claude Code loaded the plugin here too: seen live in an SDK host app, 2026-12-05).
 * CVT then stays off in this session, in memory only: nothing is written, and it holds over what the file says.
 */
let foreign = false
export async function setForeign($: EngineInterface, v: boolean): Promise<void> {
  foreign = v
  if (v) await update($, controlsAtom, c => ({ ...c, overrides: { ...c.overrides, mode: 'off' }, mode: 'off' }))
}

/** The settings keys this process changed itself: for them a revocation in memory is never undone by the file. */
const own = new Set<string>()
const warned = new Set<string>()
let lastSync = Number.NEGATIVE_INFINITY

/**
 * Saves a change to settings.json key by key (the file re-read right before the write, only these keys changed,
 * each recorded with who set it) and mirrors it in the controls atom.
 */
export async function saveOverrides($: EngineInterface, patch: SettingsOverrides, by: string): Promise<void> {
  for (const k of Object.keys(patch)) own.add(k)
  await update($, controlsAtom, cur => {
    const overrides = { ...cur.overrides, ...patch }
    return { ...cur, overrides, mode: overrides.mode ?? null }
  })
  const effectiveOf = (o: SettingsOverrides) => effectiveSettings(base, { ...INITIAL_CONTROLS, overrides: o, mode: o.mode ?? null })
  const l = layer
  const mine = Object.fromEntries(Object.entries(patch).filter(([k]) => l?.keys.has(k))) as SettingsOverrides
  const general = Object.fromEntries(Object.entries(patch).filter(([k]) => !l?.keys.has(k))) as SettingsOverrides
  if (Object.keys(general).length) await safely($, 'settings write', () => writeSettingsPatch($, general, by, effectiveOf), undefined)
  if (l && Object.keys(mine).length) await safely($, 'settings write', () => writeSettingsPatch($, mine, by, effectiveOf, l.key), undefined)
}

/**
 * Takes in what other processes (or the person by hand) wrote to settings.json: `mode: on`, `renewal: on` and
 * `renewalStanding: true` only when a /cvt command set them (else ignored, with a warning); where this process changed
 * a key itself the more cautious value wins. At most every `minGapMs`.
 */
export async function syncOverrides($: EngineInterface, minGapMs = 0): Promise<void> {
  const now = await $.clock.now()
  if (now - lastSync < minGapMs) return
  lastSync = now
  const disk = await readSettingsFile($)
  const general = trustOverrides(disk.overrides, disk.setBy)
  const key = layerKey(disk.projects)
  const own_ = key ? disk.projects[key] : null
  const picked = Object.fromEntries(Object.entries(own_?.overrides ?? {}).filter(([k]) => (PROJECT_KEYS as readonly string[]).includes(k))) as SettingsOverrides
  const project = trustOverrides(picked, own_?.setBy ?? {})
  layer = key ? { key, keys: new Set(Object.keys(project.overrides)) } : null
  const t = { overrides: { ...general.overrides, ...project.overrides }, ignored: [...general.ignored, ...project.ignored] }
  for (const i of t.ignored) {
    if (warned.has(i)) continue
    warned.add(i)
    $.ui.log(`cvt: settings.json ${i} ignored: no /cvt command set it (a hand edit or another writer); use /cvt to change it`)
    await safely($, 'log write', async () => {
      await appendLog($, { v: 2, ts: iso(now), kind: 'settings', session: await $.session.id(), change: {}, by: 'settings.json', why: `ignored ${i}` })
    }, undefined)
  }
  await update($, controlsAtom, c => {
    const overrides = mergeOverrides(c.overrides, own, t.overrides)
    if (foreign) overrides.mode = 'off'
    return { ...c, overrides, mode: overrides.mode ?? null }
  })
}

/** Writes a change the person made through /cvt devir (the standing permission) to settings.json, and logs it. */
export async function persist($: EngineInterface, patch: Partial<Settings>, by = '/cvt devir') {
  await saveOverrides($, patch, by)
  await safely($, 'log write', async () => {
    await appendLog($, { v: 1, ts: iso(await $.clock.now()), kind: 'settings', session: await $.session.id(), change: { ...patch }, by })
  }, undefined)
}

/** `p`, or `fallback` once `ms` pass on CVT's clock (the work itself is not stopped; its late result is dropped). */
export function withTimeout<T>($: EngineInterface, p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise(resolve => {
    let done = false
    const finish = (v: T) => {
      if (done) return
      done = true
      timer.cancel()
      resolve(v)
    }
    const timer = $.clock.after(ms, () => finish(fallback))
    p.then(finish, () => finish(fallback))
  })
}

/** The renewal as the band and the status line show it. */
export async function setView($: EngineInterface, v: RenewalView) {
  await update($, renewalAtom, () => v)
  await refreshStatus($)
}
