/**
 * Helm's settings file (`<userData>/settings.json`): read with defaults filled
 * in, written atomically. Validation lives in src/shared/settings.ts.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { readProjectServers } from './connectors/config'
import { normalizeSettings, RETIRED_SETTINGS, type HelmSettings } from '@shared/settings'

export function loadSettings(file: string): HelmSettings {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    raw = undefined
  }
  const s = normalizeSettings(withTestLayout(raw))
  // One migration at startup, never at launch. An unavailable definition gets no approval later.
  const projects = Object.entries(s.connectors.projects)
  if (projects.length && !s.connectors.projectPins) {
    const projectPins: Record<string, Record<string, string>> = {}
    for (const [dir, names] of projects) {
      const { servers } = readProjectServers(dir)
      projectPins[dir] = Object.fromEntries(servers.flatMap(({ name, fingerprint }) =>
        fingerprint && names.includes(name) ? [[name, fingerprint]] : []))
    }
    // Preserve unrecognized settings and the original layout during the upgrade.
    const original = raw as { connectors: Record<string, unknown> }
    try {
      writeSettings(file, { ...original, connectors: { ...original.connectors, projectPins } })
      s.connectors.projectPins = projectPins
    } catch {
      // Without a durable baseline no project program can be trusted.
      s.connectors.projectPins = {}
    }
  }
  // Every start is on a chat: Heroes open from the sidebar, never by themselves.
  return { ...s, appearance: { ...s.appearance, desktopMode: 'code' } }
}

/**
 * Hidden test runs (HELM_HIDDEN) whose profile never picked a layout keep the Classic sidebar the
 * older e2e scripts were written against; `HELM_TEST_LAYOUT=codex` tests the Codex layout (the
 * real default). A layout saved in the profile always wins.
 */
export function withTestLayout(raw: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (env.HELM_HIDDEN !== '1') return raw
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const a = o.appearance && typeof o.appearance === 'object' ? (o.appearance as Record<string, unknown>) : {}
  if (a.layout !== undefined) return raw
  return { ...o, appearance: { ...a, layout: env.HELM_TEST_LAYOUT === 'codex' ? 'codex' : 'classic' } }
}

/**
 * Hidden test runs may set at how many tokens a chat compacts itself (HELM_AUTO_COMPACT_TOKENS, 0 = never), for the
 * window only: it is never saved.
 */
export function withTestCompact(s: HelmSettings, env: NodeJS.ProcessEnv = process.env): HelmSettings {
  const tokens = Number(env.HELM_AUTO_COMPACT_TOKENS || NaN)
  return env.HELM_HIDDEN === '1' && tokens >= 0 ? { ...s, general: { ...s.general, autoCompactTokens: tokens } } : s
}

type Saved = Record<string, unknown>

/** What older versions wrote (a Roblox mode, choices Settings no longer offers): no longer read, and never thrown away. */
function withOlder(file: string, clean: HelmSettings): Saved {
  const out = { ...clean } as unknown as Saved
  try {
    const old = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Saved | undefined>
    if (old.roblox !== undefined) out.roblox = old.roblox
    for (const [part, keys] of Object.entries(RETIRED_SETTINGS)) {
      for (const key of keys) if (old[part]?.[key] !== undefined) out[part] = { ...(out[part] as Saved), [key]: old[part][key] }
    }
  } catch {
    // No file yet, or a broken one: nothing to keep.
  }
  return out
}

function writeSettings(file: string, settings: Saved): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`)
  renameSync(tmp, file)
}

export function saveSettings(file: string, settings: unknown): HelmSettings {
  const clean = normalizeSettings(settings)
  writeSettings(file, withOlder(file, clean))
  return clean
}
