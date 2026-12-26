/**
 * Loads Helm's own `.env` (gitignored) into process.env before the first health
 * check. Only Helm's known keys are taken; values are never logged or sent to
 * the renderer. Electron-free, unit-tested.
 *
 * Where Helm looks (first file that has a key wins; a value already in the
 * environment wins over every file):
 *   1. $HELM_ENV_FILE                                (tests / e2e)
 *   2. <userData>/.env  = ~/Library/Application Support/Helm/.env   (the packaged app)
 *   3. <repo root>/.env                              (dev only: `npm run dev`)
 */

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { PROVIDER_ENV_KEYS } from '@shared/providers'

/**
 * The only keys Helm reads from .env. HELM_TOGETHER_URL / HELM_TOGETHER_KEY = Work together's
 * Supabase project URL + publishable key (public by design; a packaged app has them baked in).
 */
// Consume the speech key immediately in main before launching any child process.
export function takeVoiceKeys(env: NodeJS.ProcessEnv) {
  const speechKey = env.ELEVENLABS_API_KEY?.trim()
  delete env.ELEVENLABS_API_KEY
  return speechKey ? { speechKey } : undefined
}

/** The private gate's address and key: main keeps them, so no child process inherits them. */
export type GateEnv = Partial<Record<'DEEPSEEK_GATE_TOKEN' | 'DEEPSEEK_GATE_URL', string | undefined>>
export function takeGateKeys(env: Record<string, string | undefined>): GateEnv {
  const { DEEPSEEK_GATE_TOKEN, DEEPSEEK_GATE_URL } = env
  delete env.DEEPSEEK_GATE_TOKEN
  delete env.DEEPSEEK_GATE_URL
  return { DEEPSEEK_GATE_TOKEN, DEEPSEEK_GATE_URL }
}

export const HELM_ENV_KEYS = ['DEEPSEEK_GATE_TOKEN', 'DEEPSEEK_GATE_URL', 'HELM_LIVE_PILOT', 'HELM_EYES_PC', 'ELEVENLABS_API_KEY', 'HELM_TOGETHER_URL', 'HELM_TOGETHER_KEY'] as const

/** KEY=value lines; `export ` prefix, quotes, blank lines and # comments allowed. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    let value = (m[2] ?? '').trim()
    const q = value[0]
    if ((q === '"' || q === "'") && value.length >= 2 && value.endsWith(q)) {
      value = value.slice(1, -1)
    } else {
      value = value.replace(/\s+#.*$/, '')
    }
    out[m[1]!] = value
  }
  return out
}

export interface EnvLocations {
  /** $HELM_ENV_FILE */
  explicit?: string | undefined
  /** app.getPath('userData') */
  userData: string
  /** app.getAppPath() (the repo root in dev) */
  appPath: string
  /** app.isPackaged */
  packaged: boolean
}

export function envFileCandidates(loc: EnvLocations): string[] {
  const list: string[] = []
  if (loc.explicit) list.push(loc.explicit)
  list.push(join(loc.userData, '.env'))
  if (!loc.packaged) list.push(join(loc.appPath, '.env'))
  return [...new Set(list)]
}

export interface EnvLoadResult {
  /** Files that existed and were read. */
  files: string[]
  /** Key NAMES that were set from a file (never values). */
  keys: string[]
}

export function loadHelmEnv(
  candidates: readonly string[],
  target: Record<string, string | undefined> = process.env,
  read: (path: string) => string | undefined = readQuiet
): EnvLoadResult {
  const files: string[] = []
  const keys: string[] = []
  for (const file of candidates) {
    const text = read(file)
    if (text === undefined) continue
    files.push(file)
    const parsed = parseEnvFile(text)
    for (const key of HELM_ENV_KEYS) {
      const value = parsed[key]
      if (value === undefined || value === '') continue
      if (target[key] !== undefined && target[key] !== '') continue
      target[key] = value
      keys.push(key)
    }
  }
  return { files, keys }
}

function readQuiet(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * Set (or with value '' remove) one KEY in an .env file, keeping every other line
 * as it was. The file is created with owner-only permissions. Values are written
 * plain; anything with spaces or # is quoted. Never logs the value.
 */
/**
 * The user's provider API keys (OPENAI_API_KEY, ...) from Helm's own .env files ONLY.
 * They are NOT put into process.env (so git, hooks and other children never see
 * them) and a key in the shell's environment is ignored on purpose: Helm only
 * uses keys the user gave Helm. First file with a value wins.
 */
export function readProviderKeys(candidates: readonly string[], read: (path: string) => string | undefined = readQuiet): Record<string, string> {
  const out: Record<string, string> = {}
  for (const file of candidates) {
    const text = read(file)
    if (text === undefined) continue
    const parsed = parseEnvFile(text)
    for (const key of PROVIDER_ENV_KEYS) {
      const v = parsed[key]
      if (v && out[key] === undefined) out[key] = v
    }
  }
  return out
}

/** One value of one .env file (undefined = not there). */
export function readEnvKey(file: string, key: HelmEnvKey): string | undefined {
  return parseEnvFile(readQuiet(file) ?? '')[key]?.trim() || undefined
}

export type HelmEnvKey = (typeof HELM_ENV_KEYS)[number] | (typeof PROVIDER_ENV_KEYS)[number]

export function setEnvKey(file: string, key: HelmEnvKey, value: string): void {
  const clean = value.replace(/[\r\n]/g, '').trim()
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    // new file
  }
  const lines = text ? text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n') : []
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
  const kept = lines.filter((l) => !re.test(l))
  if (clean) kept.push(`${key}=${/[\s#"']/.test(clean) ? JSON.stringify(clean) : clean}`)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, kept.length ? `${kept.join('\n')}\n` : '', { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {
    // Windows: the file sits in the user's own AppData (only they can read it)
  }
}
