/**
 * Subscriptions whose official program speaks ACP (the Agent Client Protocol, JSON-RPC on
 * stdio): Google's Antigravity CLI (`agy acp`), GitHub's Copilot CLI (`copilot --acp`) and
 * Moonshot's Kimi Code CLI (`kimi acp`, its docs: www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html).
 * Verified on agy 1.5.23 and copilot 1.0.109 (initialize + session/new without a sign-in).
 *
 * Google AI was Gemini CLI until Google shut Gemini CLI off for personal Google accounts
 * (2026-06-18: "This client is no longer supported for Gemini Code Assist for individuals.
 * Please migrate to the Antigravity suite of products"). Antigravity CLI is its replacement;
 * Helm no longer uses Gemini CLI anywhere (a Gemini API key runs on Pi, never on either).
 *
 * Sign-in is always the program's own:
 * - Antigravity: ACP `authenticate {methodId: "oauth-personal"}` ("Log in with Google"): the
 *   program opens Google's page itself and keeps its own login (the OS keychain).
 *   Disconnect = ACP `logout` (it advertises `auth.logout`).
 * - Copilot: `copilot login` (its browser flow); Disconnect = ACP `logout`.
 * - Kimi: `kimi login` (a code in the browser); Disconnect = ACP `logout`. The program can also hold API keys of
 *   other makers: Helm lists and picks only its membership models (`modelPrefix`), so a chat never bills one of those.
 * Helm never reads a token. "Connected as" comes from the program's own notes only.
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SubscriptionId, SubscriptionModel } from '@shared/subscriptions'
import { prettyModelName } from '@shared/subscriptions'
import { IS_WIN, PLATFORM, childPath, envGet, launchCommand, realFs, windowsBaseEnv, type FsProbe, type Launcher, type Platform } from '../platform'
import { RpcChild, type RpcOptions } from './jsonrpc'

type Env = Record<string, string | undefined>
export type AcpSubscription = Extract<SubscriptionId, 'gemini' | 'copilot' | 'kimi'>

export interface AcpProgram {
  launcher: Launcher
  helmOwned: boolean
}

export interface AcpDef {
  id: AcpSubscription
  /** Progress lines ("Gemini CLI"). */
  name: string
  /** The flag that starts its ACP server. */
  acpArgs: string[]
  /** Env names Helm never passes (a key or token there would beat the subscription login). */
  strip: string[]
  /** Its own config folder env, when it has one (tests point it at a scratch folder). */
  homeEnv?: string
  /** Switches it always runs with. */
  setEnv?: Record<string, string>
  /** Only models with this prefix run on the plan; the program may list others. */
  modelPrefix?: string
  /** How it signs in. */
  login: { kind: 'acp'; methodId: string } | { kind: 'command'; args: string[] }
  /** How Helm's Disconnect signs it out. */
  logout: 'acp' | 'none'
  /** Where Helm's own copy comes from: the vendor's npm package, or the vendor's release manifest. */
  install: NpmSource | ManifestSource | VersionsSource
  /** The user's own install, when Helm has none. */
  find: (env: Env, platform: Platform, fs: FsProbe) => Launcher | null
  /** "Connected as <account>": the program's own account note (or its session/new answer), never a token. */
  account: (env: Env, session?: unknown) => string | null
  /** The plan the program names in its session/new answer, when it does. */
  plan?: (session: unknown) => string | null
}

/** The official npm package (Copilot CLI): Helm's own copy is unpacked into <dir>/package. */
export interface NpmSource {
  kind: 'npm'
  latestOf: string
  tarball: (v: string, platform: Platform, arch: string) => { pkg: string; version: string } | null
  check: (pkgDir: string, platform: Platform) => Launcher | null
}

/**
 * The vendor's own release manifest (Antigravity CLI): `{version, url, sha512}` per platform, the
 * same one Google's install.sh reads. One native program, checked against the manifest's sha512.
 */
export interface ManifestSource {
  kind: 'manifest'
  /** The manifest of this computer ("…/manifests/darwin_arm64.json"); null = no build for it. */
  manifest: (platform: Platform, arch: string) => string | null
  /** The program's file name in Helm's folder ("agy", "agy.exe"). */
  bin: (platform: Platform) => string
  /** The file inside a .tar.gz download ("antigravity"); a plain download is the program itself. */
  archiveEntry: string
}

/**
 * The vendor's release server (Kimi Code CLI), as its own install script reads it: `<base>/latest` = the version,
 * `<base>/binaries/<version>/manifest.json` = every computer's file name and sha256, beside the files themselves.
 */
export interface VersionsSource {
  kind: 'versions'
  base: string
  /** This computer's name in the manifest ("darwin-arm64"); null = no build for it. */
  platform: (platform: Platform, arch: string) => string | null
  bin: (platform: Platform) => string
}

const homeOf = (env: Env) => (IS_WIN ? envGet(env, 'USERPROFILE') : envGet(env, 'HOME')) || homedir()
const npmRoots = (env: Env, platform: Platform) =>
  platform === 'win32'
    ? [join(envGet(env, 'APPDATA') ?? join(homeOf(env), 'AppData', 'Roaming'), 'npm', 'node_modules')]
    : ['/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules', join(homeOf(env), '.npm-global', 'lib', 'node_modules')]
const onPath = (env: Env, platform: Platform, fs: FsProbe, names: string[]): string | null => {
  for (const dir of (envGet(env, 'PATH') ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean))
    for (const n of names) if (fs.isFile(join(dir, n))) return join(dir, n)
  return null
}
/** "darwin-arm64", "win32-x64": Copilot's packages and Kimi's manifest both say it like this. */
export const nodePlatform = (platform: Platform, arch: string) => {
  const a = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null
  const p = platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'win32' : platform === 'linux' ? 'linux' : null
  return a && p ? `${p}-${a}` : null
}

/** Google's release server for Antigravity CLI (what its install.sh / install.ps1 read). */
export const AGY_RELEASES = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app'

/** The manifest name of this computer ("darwin_arm64", "windows_amd64"); null = no build. */
export function agyPlatform(platform: Platform, arch: string): string | null {
  const a = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : null
  const p = platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : platform === 'linux' ? 'linux' : null
  return a && p ? `${p}_${a}` : null
}

/** The first email-shaped string anywhere in a small JSON value (the program's account note). */
export function emailIn(v: unknown, depth = 0): string | null {
  if (typeof v === 'string') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()) ? v.trim() : null
  if (!v || typeof v !== 'object' || depth > 4) return null
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    const e = emailIn(x, depth + 1)
    if (e) return e
  }
  return null
}

export const ACP_DEFS: Record<AcpSubscription, AcpDef> = {
  gemini: {
    id: 'gemini',
    name: 'Antigravity CLI',
    // Telemetry off: Helm's chats are the user's, not usage data for Google's dashboards.
    acpArgs: ['acp', '--disable-telemetry'],
    // A key or project here would make agy use that instead of the plan's Google login.
    strip: [
      'GEMINI_API_KEY',
      'GOOGLE_API_KEY',
      'GOOGLE_GEMINI_BASE_URL',
      'AGY_ADC_AUTH',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'GOOGLE_CLOUD_PROJECT',
      'GOOGLE_CLOUD_LOCATION',
      'GOOGLE_CLOUD_QUOTA_PROJECT',
      'GOOGLE_GENAI_USE_VERTEXAI',
      'GOOGLE_GENAI_USE_GCA'
    ],
    login: { kind: 'acp', methodId: 'oauth-personal' },
    logout: 'acp',
    install: {
      kind: 'manifest',
      manifest: (platform, arch) => {
        const key = agyPlatform(platform, arch)
        return key ? `${AGY_RELEASES}/manifests/${key}.json` : null
      },
      bin: (platform) => (platform === 'win32' ? 'agy.exe' : 'agy'),
      archiveEntry: 'antigravity'
    },
    find: (env, platform, fs) => {
      const home = homeOf(env)
      if (platform === 'win32') {
        const local = envGet(env, 'LOCALAPPDATA') ?? join(home, 'AppData', 'Local')
        for (const p of [join(home, '.local', 'bin', 'agy.exe'), join(local, 'Programs', 'Antigravity CLI', 'agy.exe'), join(local, 'Microsoft', 'WinGet', 'Links', 'agy.exe')]) if (fs.isFile(p)) return { kind: 'exe', path: p }
        const p = onPath(env, platform, fs, ['agy.exe'])
        return p ? { kind: 'exe', path: p } : null
      }
      // Google's install.sh puts it in ~/.local/bin; Homebrew's cask in its bin folder.
      for (const p of [join(home, '.local', 'bin', 'agy'), '/opt/homebrew/bin/agy', '/usr/local/bin/agy']) if (fs.isFile(p)) return { kind: 'exe', path: p }
      const p = onPath(env, platform, fs, ['agy'])
      return p ? { kind: 'exe', path: p } : null
    },
    // agy keeps its login in the OS keychain and has no "which account" file: the account is
    // whatever email its session/new answer names (its `_meta`), when it names one.
    account: (_env, session) => emailIn((session as { _meta?: unknown } | undefined)?._meta),
    plan: (session) => {
      const t = ((session as { _meta?: { antigravity?: { tier?: unknown } } } | undefined)?._meta?.antigravity?.tier ?? null) as unknown
      const name = typeof t === 'string' ? t : t && typeof t === 'object' ? (t as { name?: unknown; displayName?: unknown }).displayName ?? (t as { name?: unknown }).name : null
      return typeof name === 'string' && name.trim() ? name.trim() : null
    }
  },
  copilot: {
    id: 'copilot',
    name: 'Copilot CLI',
    acpArgs: ['--acp', '--no-auto-update'],
    strip: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_ALLOW_ALL'],
    homeEnv: 'COPILOT_HOME',
    login: { kind: 'command', args: ['login'] },
    logout: 'acp',
    install: {
      kind: 'npm',
      latestOf: '@github/copilot',
      // The program for this computer is its own package ("@github/copilot-darwin-arm64").
      tarball: (v, platform, arch) => {
        const p = nodePlatform(platform, arch)
        return p ? { pkg: `@github/copilot-${p}`, version: v } : null
      },
      check: (pkg, platform) => {
        const bin = join(pkg, platform === 'win32' ? 'copilot.exe' : 'copilot')
        return realFs.isFile(bin) ? { kind: 'exe', path: bin } : null
      }
    },
    find: (env, platform, fs) => {
      const home = homeOf(env)
      const exe = platform === 'win32' ? 'copilot.exe' : 'copilot'
      const direct = platform === 'win32' ? [] : [join(home, '.local', 'bin', 'copilot'), '/opt/homebrew/bin/copilot', '/usr/local/bin/copilot']
      for (const p of direct) if (fs.isFile(p)) return { kind: 'exe', path: p }
      const plat = nodePlatform(platform, process.arch)
      for (const root of npmRoots(env, platform)) {
        if (!plat) break
        for (const pkg of [join(root, '@github', 'copilot', 'node_modules', '@github', `copilot-${plat}`), join(root, '@github', `copilot-${plat}`)]) {
          if (fs.isFile(join(pkg, exe))) return { kind: 'exe', path: join(pkg, exe) }
        }
      }
      const p = onPath(env, platform, fs, [exe])
      return p ? { kind: 'exe', path: p } : null
    },
    account: (env) => {
      // Copilot's own config names the signed-in GitHub user (the token is in the keychain).
      try {
        const dir = envGet(env, 'COPILOT_HOME') ?? join(homeOf(env), '.copilot')
        const j = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) as Record<string, unknown>
        const u = (j.last_logged_in_user ?? j.lastLoggedInUser) as { login?: unknown } | undefined
        return typeof u?.login === 'string' && u.login ? u.login : null
      } catch {
        return null
      }
    }
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi Code CLI',
    acpArgs: ['acp'],
    // A key here would make it use that instead of the membership.
    strip: ['KIMI_API_KEY', 'MOONSHOT_API_KEY'],
    homeEnv: 'KIMI_CODE_HOME',
    // Helm's copy is swapped by Helm only, sends no usage data, and never runs work nobody is watching.
    setEnv: { KIMI_CODE_NO_AUTO_UPDATE: '1', KIMI_DISABLE_TELEMETRY: '1', KIMI_DISABLE_CRON: '1' },
    modelPrefix: 'kimi-code/',
    login: { kind: 'command', args: ['login'] },
    logout: 'acp',
    install: { kind: 'versions', base: 'https://code.kimi.ai/kimi-code', platform: nodePlatform, bin: (platform) => (platform === 'win32' ? 'kimi.exe' : 'kimi') },
    // Its own installer's folder only: a `kimi` elsewhere on PATH may be the retired Python program.
    find: (env, platform, fs) => {
      const p = join(envGet(env, 'KIMI_CODE_HOME') ?? join(homeOf(env), '.kimi-code'), 'bin', platform === 'win32' ? 'kimi.exe' : 'kimi')
      return fs.isFile(p) ? { kind: 'exe', path: p } : null
    },
    // It names no account over ACP.
    account: () => null
  }
}

/**
 * Helm's own copies: <userData>/clis/<folder>. Google AI's folder is "antigravity": the old
 * "gemini" folder held Gemini CLI, which Helm no longer runs (Connect removes it).
 */
export function helmAcpDir(userData: string, id: AcpSubscription): string {
  return join(userData, 'clis', id === 'gemini' ? 'antigravity' : id)
}

/** Helm's own copy of the program, when it is there. */
export function helmOwnProgram(def: AcpDef, userData: string, platform: Platform = PLATFORM): Launcher | null {
  const dir = helmAcpDir(userData, def.id)
  if (def.install.kind === 'npm') return def.install.check(join(dir, 'package'), platform)
  const bin = join(dir, def.install.bin(platform))
  return realFs.isFile(bin) ? { kind: 'exe', path: bin } : null
}

/** Find the program: HELM_<ID>_PATH (tests), Helm's own copy, then the user's. */
export function findAcpProgram(def: AcpDef, userData: string, env: Env = process.env, platform: Platform = PLATFORM, fs: FsProbe = realFs): AcpProgram | null {
  const forced = envGet(env, `HELM_${def.id.toUpperCase()}_PATH`)
  if (forced) return { launcher: /\.(c|m)?js$/i.test(forced) ? { kind: 'node', path: forced } : { kind: 'exe', path: forced }, helmOwned: false }
  const own = helmOwnProgram(def, userData, platform)
  if (own) return { launcher: own, helmOwned: true }
  const user = def.find(env, platform, fs)
  return user ? { launcher: user, helmOwned: false } : null
}

/** The environment the program runs with: platform basics + PATH, never a key or token of another login. */
export function acpEnv(def: AcpDef, source: Env): Record<string, string> {
  const env: Record<string, string> = IS_WIN ? windowsBaseEnv(source) : {}
  for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TERM', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', ...(def.homeEnv ? [def.homeEnv] : [])]) {
    const v = envGet(source, k)
    if (v) env[k] = v
  }
  for (const k of def.strip) delete env[k]
  env.PATH = childPath(source as NodeJS.ProcessEnv)
  env.NO_COLOR = '1'
  Object.assign(env, def.setEnv)
  for (const k of Object.keys(source)) if (k.startsWith('HELM_FAKE_ACP_') && source[k]) env[k] = source[k]!
  return env
}

export function acpCommand(program: AcpProgram, args: string[], nodeRunner: string): { command: string; args: string[]; env: Record<string, string> } {
  return launchCommand(program.launcher, args, nodeRunner)
}

/** Start the program's ACP server and say hello (protocol 1; Helm reads and writes files through the program's own tools). */
export async function openAcp(
  def: AcpDef,
  program: AcpProgram,
  env: Record<string, string>,
  nodeRunner: string,
  handlers: Pick<RpcOptions, 'onNotification' | 'onRequest' | 'onExit' | 'onStderr' | 'cwd'> = {}
): Promise<{ rpc: RpcChild; init: Record<string, unknown> }> {
  const c = acpCommand(program, def.acpArgs, nodeRunner)
  const rpc = new RpcChild({ command: c.command, args: c.args, env: { ...env, ...c.env }, jsonrpc: true, ...handlers })
  try {
    const init = await rpc.request<Record<string, unknown>>('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000)
    return { rpc, init }
  } catch (e) {
    rpc.kill()
    throw e
  }
}

/** One choice of an ACP session config option (`{value, name, description}`). */
interface ConfigChoice {
  value?: unknown
  name?: unknown
  description?: unknown
}

/**
 * One of the session's ACP "session config options" by category ("model", "thought_level",
 * "mode"). agy 1.5.23 really answers (signed in):
 * `configOptions: [{ id: "model", category: "model", type: "select", currentValue, options: [{ value, name }] },
 * { id: "thought_level", ... values low|medium|high|xhigh }, { id: "mode", ... default|accept-edits|auto|plan }]`.
 * Options may be flat or in groups (`[{ group, name, options: [...] }]`).
 */
export function acpConfigOption(result: unknown, category: string): { id: string; choices: ConfigChoice[]; currentValue?: unknown } | undefined {
  const list = (result as { configOptions?: unknown } | undefined)?.configOptions
  if (!Array.isArray(list)) return undefined
  const opt = (list as Record<string, unknown>[]).find((o) => o?.category === category) ?? (list as Record<string, unknown>[]).find((o) => o?.id === category)
  if (!opt || typeof opt.id !== 'string') return undefined
  const choices: ConfigChoice[] = []
  for (const x of Array.isArray(opt.options) ? (opt.options as Record<string, unknown>[]) : []) {
    if (Array.isArray(x?.options)) choices.push(...(x.options as ConfigChoice[]))
    else if (x) choices.push(x as ConfigChoice)
  }
  return { id: opt.id, choices, currentValue: opt.currentValue }
}

/** The session's Model picker (see acpConfigOption). */
export function acpModelOption(result: unknown): { id: string; choices: ConfigChoice[] } | undefined {
  return acpConfigOption(result, 'model')
}

const EFFORT_LADDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * Helm's effort (low|medium|high|xhigh|max) -> the session's Thinking level choice: the same
 * value when the program has it, else the nearest one it has (agy has no "max": its top is xhigh).
 */
export function acpEffortChoice(result: unknown, effort: string | undefined): { configId: string; value: string } | undefined {
  const opt = effort ? acpConfigOption(result, 'thought_level') : undefined
  if (!opt || !effort) return undefined
  const have = opt.choices.map((c) => c.value).filter((v): v is string => typeof v === 'string')
  const ladder = EFFORT_LADDER
  if (have.includes(effort)) return { configId: opt.id, value: effort }
  const want = ladder.indexOf(effort)
  if (want < 0) return undefined
  const ranked = have.map((v) => ({ v, i: ladder.indexOf(v) })).filter((x) => x.i >= 0)
  const below = ranked.filter((x) => x.i <= want).sort((a, b) => b.i - a.i)[0]
  const pick = below ?? ranked.sort((a, b) => a.i - b.i)[0]
  return pick ? { configId: opt.id, value: pick.v } : undefined
}

const shortHint = (desc: string) => (desc ? (desc.length > 40 ? `${desc.slice(0, 39).trimEnd()}…` : desc) : 'From your plan')

/**
 * session/new's model list -> the plan's models (newest first as the program lists them): the
 * `model` config option when there is one (Antigravity: base models; its `models` list repeats
 * each one per thinking level, "Gemini 4 Hydrogen (High)", which Helm's effort row covers),
 * else the classic `models.availableModels` (Copilot). Each carries the session's thinking levels
 * (none listed = none to set: no level is ever sent then, see acpEffortChoice).
 * `prefix`: only the plan's own models (AcpDef.modelPrefix).
 */
export function acpModels(result: unknown, prefix = ''): SubscriptionModel[] {
  const m = (result as { models?: { availableModels?: unknown } } | undefined)?.models
  const list = Array.isArray(m?.availableModels) ? (m!.availableModels as Record<string, unknown>[]) : []
  const out: SubscriptionModel[] = []
  const seen = new Set<string>()
  const levels = acpConfigOption(result, 'thought_level')?.choices.map((c) => c.value).filter((v): v is string => typeof v === 'string' && EFFORT_LADDER.includes(v)) ?? []
  const add = (id: string, name: unknown, description: unknown) => {
    if (!id || !id.startsWith(prefix) || /^auto/i.test(id) || seen.has(id)) return
    seen.add(id)
    const desc = typeof description === 'string' ? description.replace(/\.$/, '') : ''
    out.push({ id, label: typeof name === 'string' && name ? name : prettyModelName(id.slice(prefix.length)), hint: shortHint(desc), efforts: levels })
  }
  for (const c of acpModelOption(result)?.choices ?? []) add(typeof c.value === 'string' ? c.value : '', c.name, c.description)
  if (!out.length) for (const x of list) add(typeof x.modelId === 'string' ? x.modelId : '', x.name, x.description)
  return out
}
