/**
 * OpenAI's official Codex program (`codex`), for the ChatGPT subscription.
 *
 * - Found: HELM_CODEX_PATH (tests: a fake .mjs), the Codex inside the ChatGPT desktop app
 *   (Mac, when new enough: it is kept up to date by ChatGPT and usually already signed in),
 *   Helm's own copy in <userData>/clis/codex, then the user's own install (Homebrew, OpenAI's
 *   install script, npm global, PATH). Only Helm's own copy is ever updated or removed.
 * - Installed (Connect, when missing): OpenAI's own npm package for this computer
 *   (`@openai/codex@<version>-<platform>`, what `npm install -g @openai/codex` fetches),
 *   downloaded from the npm registry into Helm's app-data folder. No admin rights, no npm.
 * - Signed in with the program's OWN `codex login` (it opens OpenAI's page in the browser)
 *   and `codex logout`. Helm never reads or passes the login token.
 * - Status, the account email and the model list come from `codex app-server`
 *   (`account/read`, `model/list`), the documented way to run Codex inside an app.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SubscriptionModel, SubscriptionState } from '@shared/subscriptions'
import { SUBSCRIPTIONS, fastTierFrom, prettyModelName } from '@shared/subscriptions'
import { IS_WIN, PLATFORM, childPath, envGet, launchCommand, prependPath, realFs, runQuiet, windowsBaseEnv, type FsProbe, type Launcher, type Platform } from '../platform'
import { installFromNpm, type InstallProgress } from './install'
import { RpcChild } from './jsonrpc'

type Env = Record<string, string | undefined>

/** The npm platform suffix and Rust target of this computer, or null when Codex has no build for it. */
export function codexTarget(platform: Platform = PLATFORM, arch: string = process.arch): { npm: string; triple: string } | null {
  const a = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : null
  if (!a) return null
  if (platform === 'darwin') return { npm: `darwin-${a}`, triple: a === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin' }
  if (platform === 'win32') return { npm: `win32-${a}`, triple: a === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc' }
  if (platform === 'linux') return { npm: `linux-${a}`, triple: a === 'arm64' ? 'aarch64-unknown-linux-musl' : 'x86_64-unknown-linux-musl' }
  return null
}

/** Inside an unpacked platform package: the binary and its helper folder (rg). */
export function codexInPackage(pkgDir: string, platform: Platform = PLATFORM, fs: FsProbe = realFs, arch: string = process.arch): { bin: string; pathDir: string } | null {
  const t = codexTarget(platform, arch)
  if (!t) return null
  const root = join(pkgDir, 'vendor', t.triple)
  const bin = join(root, 'bin', platform === 'win32' ? 'codex.exe' : 'codex')
  // Older layouts kept the binary at vendor/<triple>/codex/codex.
  const old = join(root, 'codex', platform === 'win32' ? 'codex.exe' : 'codex')
  const found = fs.isFile(bin) ? bin : fs.isFile(old) ? old : null
  return found ? { bin: found, pathDir: join(root, 'codex-path') } : null
}

export interface CodexProgram {
  launcher: Launcher
  /** A folder to put first on the child's PATH (Codex's own rg), when there is one. */
  pathDir?: string
  /** Helm's own copy (Disconnect may offer to remove it). Never true for ChatGPT's copy. */
  helmOwned: boolean
  /** Where it came from, in plain words for the Settings card ("Using Codex from the ChatGPT app"). */
  where?: string
}

/**
 * The oldest Codex whose `codex app-server` has what Helm uses (thread/turn events, account/read,
 * model/list): the shapes in engines/cli were generated from 0.167.2.
 */
export const MIN_CODEX = '0.167.0'

export const WHERE_CHATGPT_APP = 'Using Codex from the ChatGPT app'
export const WHERE_HELM_COPY = 'Using Tinihero’s own copy of Codex'
export const WHERE_USER_COPY = 'Using the Codex installed on this computer'

/** "0.169.0-alpha.11.1" >= "0.167.0"? Only the three numbers count; unreadable = false. */
export function codexAtLeast(version: string, min: string = MIN_CODEX): boolean {
  const n = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())?.slice(1).map(Number)
  const a = n(version)
  const b = n(min)
  if (!a || !b) return false
  for (let i = 0; i < 3; i++) if (a[i]! !== b[i]!) return a[i]! > b[i]!
  return true
}

/**
 * The ChatGPT desktop app's own Codex (Mac): ChatGPT.app/Contents/Resources/codex-cli, laid out
 * as `codex-package.json` (version, entrypoint "bin/codex", pathDir "codex-path"). Checked in
 * /Applications and ~/Applications; HELM_CHATGPT_APPS (paths split by ':', empty = none) replaces
 * that list in tests (hidden runs look nowhere else). Read only: Helm never writes inside ChatGPT.app.
 * Windows: not looked for (the ChatGPT app's own Codex there was not confirmed on a real PC).
 */
export function chatgptAppCodex(
  env: Env = process.env,
  platform: Platform = PLATFORM,
  fs: FsProbe = realFs
): { found: CodexProgram | null; tooOld?: { version: string; app: string } } {
  if (platform !== 'darwin') return { found: null }
  const home = envGet(env, 'HOME') || homedir()
  const forced = envGet(env, 'HELM_CHATGPT_APPS')
  // Hidden test runs never run the user's real ChatGPT app's Codex: only a scratch app named here.
  const hidden = envGet(env, 'HELM_HIDDEN') === '1'
  const apps = forced !== undefined ? forced.split(':').filter(Boolean) : hidden ? [] : ['/Applications/ChatGPT.app', join(home, 'Applications', 'ChatGPT.app')]
  let tooOld: { version: string; app: string } | undefined
  for (const app of apps) {
    const dir = join(app, 'Contents', 'Resources', 'codex-cli')
    let pkg: { version?: unknown; entrypoint?: unknown; pathDir?: unknown } = {}
    try {
      const raw = fs.read(join(dir, 'codex-package.json'))
      if (raw) pkg = JSON.parse(raw) as typeof pkg
    } catch {
      // no readable package file: fall back to the usual names
    }
    const entry = typeof pkg.entrypoint === 'string' && !pkg.entrypoint.includes('..') ? pkg.entrypoint : 'bin/codex'
    const bin = join(dir, entry)
    if (!fs.isFile(bin)) continue
    const version = typeof pkg.version === 'string' ? pkg.version : ''
    // A version we can read and that is too old: skip it (an unreadable one is a newer layout).
    if (version && !codexAtLeast(version)) {
      tooOld ??= { version, app }
      continue
    }
    const pathDir = typeof pkg.pathDir === 'string' && !pkg.pathDir.includes('..') ? join(dir, pkg.pathDir) : join(dir, 'codex-path')
    return { found: { launcher: { kind: 'exe', path: bin }, pathDir, helmOwned: false, where: WHERE_CHATGPT_APP } }
  }
  return { found: null, ...(tooOld ? { tooOld } : {}) }
}

/** Why the ChatGPT app's Codex was passed over, in plain words (null = it was not). */
export function chatgptTooOldLine(tooOld: { version: string } | undefined): string | null {
  if (!tooOld) return null
  return `The Codex inside your ChatGPT app is version ${tooOld.version}, too old for Tinihero (it needs ${MIN_CODEX} or newer). Update the ChatGPT app, or Connect downloads a newer Codex for Tinihero.`
}

/** Where Helm keeps its own copy. */
export function helmCodexDir(userData: string): string {
  return join(userData, 'clis', 'codex')
}

/**
 * Find Codex. HELM_CODEX_PATH wins (tests); then the ChatGPT app's own copy when it is new
 * enough (the user already has it, ChatGPT keeps it updated and it shares the ~/.codex sign-in,
 * so nothing is downloaded); then Helm's copy; then the user's.
 */
export function findCodex(userData: string, env: Env = process.env, platform: Platform = PLATFORM, fs: FsProbe = realFs): CodexProgram | null {
  const forced = envGet(env, 'HELM_CODEX_PATH')
  if (forced) return { launcher: /\.(c|m)?js$/i.test(forced) ? { kind: 'node', path: forced } : { kind: 'exe', path: forced }, helmOwned: false }
  const app = chatgptAppCodex(env, platform, fs).found
  if (app) return app
  const own = codexInPackage(join(helmCodexDir(userData), 'package'), platform, fs)
  if (own) return { launcher: { kind: 'exe', path: own.bin }, pathDir: own.pathDir, helmOwned: true, where: WHERE_HELM_COPY }
  const home = (platform === 'win32' ? envGet(env, 'USERPROFILE') : envGet(env, 'HOME')) || homedir()
  const exe = platform === 'win32' ? 'codex.exe' : 'codex'
  const direct =
    platform === 'win32'
      ? [join(envGet(env, 'LOCALAPPDATA') ?? join(home, 'AppData', 'Local'), 'Programs', 'OpenAI', 'Codex', 'bin', exe)]
      : [join(home, '.local', 'bin', exe), '/opt/homebrew/bin/codex', '/usr/local/bin/codex']
  const user = (path: string, pathDir?: string): CodexProgram => ({ launcher: { kind: 'exe', path }, ...(pathDir ? { pathDir } : {}), helmOwned: false, where: WHERE_USER_COPY })
  for (const p of direct) if (fs.isFile(p)) return user(p)
  // npm global: the platform package next to the launcher (skip the JS launcher, run the binary).
  const npmRoots =
    platform === 'win32'
      ? [join(envGet(env, 'APPDATA') ?? join(home, 'AppData', 'Roaming'), 'npm', 'node_modules')]
      : ['/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules', join(home, '.npm-global', 'lib', 'node_modules')]
  const t = codexTarget(platform)
  for (const root of npmRoots) {
    if (!t) break
    for (const pkg of [join(root, '@openai', 'codex', 'node_modules', '@openai', `codex-${t.npm}`), join(root, '@openai', `codex-${t.npm}`)]) {
      const c = codexInPackage(pkg, platform, fs)
      if (c) return user(c.bin, c.pathDir)
    }
  }
  for (const dir of (envGet(env, 'PATH') ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    if (fs.isFile(join(dir, exe))) return user(join(dir, exe))
  }
  return null
}

/**
 * The environment Codex runs with: the basics of this platform, PATH, and CODEX_HOME when
 * the user set one. Never an OpenAI key: a key would make Codex bill the API instead of the
 * ChatGPT plan.
 */
export function codexEnv(source: Env, program: CodexProgram | null, nodeRunner?: string): Record<string, string> {
  const env: Record<string, string> = IS_WIN ? windowsBaseEnv(source) : {}
  for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TERM', 'CODEX_HOME', 'SSL_CERT_FILE', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY']) {
    const v = envGet(source, k)
    if (v) env[k] = v
  }
  let path = childPath(source as NodeJS.ProcessEnv)
  if (program?.pathDir) path = prependPath(path, program.pathDir)
  env.PATH = path
  env.NO_COLOR = '1'
  // Tests: a fake Codex is a .mjs run on Helm's own Electron as Node.
  if (program?.launcher.kind === 'node' && nodeRunner) env.ELECTRON_RUN_AS_NODE = '1'
  // Tests may point the fake at its script of events.
  for (const k of Object.keys(source)) if (k.startsWith('HELM_FAKE_CODEX_') && source[k]) env[k] = source[k]!
  return env
}

/** Command + args to run Codex with `args`. */
export function codexCommand(program: CodexProgram, args: string[], nodeRunner: string): { command: string; args: string[]; env: Record<string, string> } {
  return launchCommand(program.launcher, args, nodeRunner)
}

/** Start `codex app-server` and say hello. The caller kills it. */
export async function openAppServer(
  program: CodexProgram,
  env: Record<string, string>,
  nodeRunner: string,
  handlers: Pick<import('./jsonrpc').RpcOptions, 'onNotification' | 'onRequest' | 'onExit' | 'cwd'> = {},
  version = '0.0.0'
): Promise<RpcChild> {
  const c = codexCommand(program, ['app-server'], nodeRunner)
  const rpc = new RpcChild({ command: c.command, args: c.args, env: { ...env, ...c.env }, ...handlers })
  try {
    await rpc.request('initialize', { clientInfo: { name: 'helm', title: 'Tinihero', version }, capabilities: null }, 20_000)
  } catch (e) {
    rpc.kill()
    throw e
  }
  rpc.notify('initialized')
  return rpc
}

/**
 * Codex's model/list -> its models in Codex's own order (newest first), friendly names, hidden
 * ones left out. Models Codex itself calls older ("Previous generation", "Legacy") go after the
 * current ones, so the newest stay at the top. Helm's built-in list only gives names and
 * hints for ids it knows: a model Codex adds later still comes first, with no Helm update.
 */
export function codexModels(result: unknown): SubscriptionModel[] {
  const data = (result as { data?: unknown })?.data
  if (!Array.isArray(data)) return []
  const known = SUBSCRIPTIONS.find((s) => s.id === 'chatgpt')!.models
  const out: SubscriptionModel[] = []
  for (const m of data as Record<string, unknown>[]) {
    const id = typeof m.id === 'string' ? m.id : typeof m.model === 'string' ? m.model : ''
    if (!id || m.hidden === true) continue
    const k = known.find((x) => x.id === id)
    const display = typeof m.displayName === 'string' && m.displayName ? m.displayName.replace(/-(?=[A-Z][a-z])/g, ' ') : prettyModelName(id)
    const efforts = Array.isArray(m.supportedReasoningEfforts)
      ? m.supportedReasoningEfforts.flatMap((e) => typeof e?.reasoningEffort === 'string' ? [e.reasoningEffort] : [])
      : undefined
    const fast = fastTierFrom(m)
    const desc = typeof m.description === 'string' ? m.description : ''
    const older = desc ? OLDER_RE.test(desc) : !!k?.older
    out.push({
      id, label: k?.label ?? display, hint: older ? 'Older' : (k && !k.older ? k.hint : shortHint(desc)), older,
      ...(efforts ? { efforts } : {}), ...(fast ? { fast } : {})
    })
  }
  // Codex's order (stable), current models before the ones it calls older.
  return [...out.filter((x) => !x.older), ...out.filter((x) => x.older)]
}

const OLDER_RE = /older|previous|legacy/i

function shortHint(desc: string): string {
  const d = desc.replace(/\.$/, '').trim()
  if (!d) return 'From your plan'
  return d.length > 40 ? `${d.slice(0, 39).trimEnd()}…` : d
}

/** account/read -> what Settings shows. */
export function codexAccount(result: unknown): Pick<SubscriptionState, 'connected' | 'account' | 'plan' | 'problem'> {
  const acc = (result as { account?: Record<string, unknown> | null })?.account
  if (!acc) return { connected: false }
  if (acc.type === 'chatgpt')
    return {
      connected: true,
      account: typeof acc.email === 'string' && acc.email ? acc.email : null,
      plan: typeof acc.planType === 'string' && acc.planType !== 'unknown' ? acc.planType : null
    }
  if (acc.type === 'apiKey') return { connected: false, problem: 'Codex is signed in with an API key, not a ChatGPT plan. Disconnect, then connect again.' }
  return { connected: false, problem: 'Codex is signed in another way, not with a ChatGPT plan.' }
}

/** `codex --version` -> "0.167.2". */
export async function codexVersion(program: CodexProgram, env: Record<string, string>, nodeRunner: string): Promise<string | null> {
  const c = codexCommand(program, ['--version'], nodeRunner)
  const r = await runQuiet(c.command, c.args, { env: { ...env, ...c.env }, timeoutMs: 15_000 })
  if (r.failed) return null
  return /(\d+\.\d+\.\d+\S*)/.exec(r.stdout)?.[1] ?? (r.stdout.trim() || null)
}

/* ---------------------------------------------------------------- install */

/** Download OpenAI's Codex package for this computer into <userData>/clis/codex/package. */
export async function installCodex(
  userData: string,
  onProgress: (p: InstallProgress) => void,
  opts: { fetchImpl?: typeof fetch; registry?: string; signal?: AbortSignal } = {}
): Promise<void> {
  const t = codexTarget()
  if (!t) throw new Error('Codex has no version for this computer.')
  await installFromNpm(
    {
      dir: helmCodexDir(userData),
      latestOf: '@openai/codex',
      // The platform build is published as a version of the same package ("0.167.2-darwin-arm64").
      tarball: (v) => ({ pkg: '@openai/codex', version: `${v}-${t.npm}` }),
      check: (pkg) => codexInPackage(pkg)?.bin ?? null,
      name: 'Codex'
    },
    onProgress,
    opts
  )
}
