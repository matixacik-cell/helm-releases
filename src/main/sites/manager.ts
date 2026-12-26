/**
 * Runs and tracks dev servers: one per site folder. Start picks a free port,
 * installs packages first if node_modules is missing, streams the log, waits until
 * the page answers, and reports Running on localhost:PORT. Every server Helm
 * starts (the user's clicks and the AI's) is killed on quit: no leftover servers.
 * Electron-free (unit-tested with real child processes).
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SiteInfo, SiteLogLine, SiteRun } from '../../shared/sites'
import { IS_WIN, childPath, killTree, spawnGroupOptions, windowsBaseEnv } from '../platform'
import { devCommand, installCommand, stripAnsi, urlInLog } from './command'
import { detectSite, siteKey } from './detect'
import { DEFAULT_PORT, lanAddress, pickPort } from './ports'
import { startStaticServer } from './static-server'

const MAX_LOG = 2000
/** Log lines wait this long and go to the window together: a chatty dev server costs one message per frame. */
const LOG_FRAME_MS = 16
const START_TIMEOUT_MS = 120_000
const INSTALL_TIMEOUT_MS = 15 * 60_000

export interface SitesManagerOptions {
  emit?: (run: SiteRun) => void
  emitLog?: (id: string, lines: SiteLogLine[]) => void
  /** This site is not running, or stops now (called before its server is gone). */
  onDown?: (id: string) => void
  /** Test seams. */
  spawn?: (command: string, args: string[], opts: SpawnOptions) => ChildProcess
  env?: NodeJS.ProcessEnv
  lan?: () => string | null
  startTimeoutMs?: number
  /** First port to try instead of the framework's usual one (tests). */
  basePort?: number
}

interface Entry {
  run: SiteRun
  site: SiteInfo
  child?: ChildProcess
  server?: Server
  log: SiteLogLine[]
  seq: number
  /** Set when Helm itself stops it (so the exit is not a failure). */
  stopping?: boolean
  /** Resolves when the process (or static server) is gone. */
  gone?: Promise<void>
  /** Bumped per start: a late event from an old run is ignored. */
  gen: number
  /** Output not looked at yet (the next frame's batch). */
  waiting: { stream: SiteLogLine['stream']; raw: string }[]
  frame?: ReturnType<typeof setTimeout>
  /** Looks for the address the dev server printed, while it is still starting. */
  onLine?: (line: string) => void
}

/** The PATH a dev server needs: Homebrew + the user's Node version manager's node, or Windows' own PATH. */
export function devPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = childPath(env)
  if (IS_WIN) return base
  const extra: string[] = []
  const home = env.HOME || homedir()
  const nvm = join(home, '.nvm', 'versions', 'node')
  try {
    const versions = readdirSync(nvm).filter((v) => /^v\d/.test(v))
    versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    if (versions[0]) extra.push(join(nvm, versions[0], 'bin'))
  } catch {
    // no nvm
  }
  for (const d of [join(home, '.volta', 'bin'), join(home, '.bun', 'bin'), join(home, 'Library', 'pnpm'), join(home, '.local', 'bin')]) {
    if (existsSync(d)) extra.push(d)
  }
  return [...base.split(':'), ...extra].join(':')
}

/** A clean env for a dev server: no keys from Helm's own env, no Electron flags. */
export function devEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  if (IS_WIN) Object.assign(env, windowsBaseEnv(source))
  for (const k of ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'SHELL']) {
    const v = source[k]
    if (v) env[k] = v
  }
  env.PATH = devPath(source)
  env.FORCE_COLOR = '0'
  return env
}

/** Something answers HTTP on this port (any status counts: the server is up). */
export function probe(port: number, timeoutMs = 1500): Promise<boolean> {
  const one = (host: string) =>
    new Promise<boolean>((resolve) => {
      const req = request({ host, port, path: '/', method: 'HEAD', timeout: timeoutMs }, (res) => {
        res.resume()
        resolve(true)
      })
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
      req.on('error', () => resolve(false))
      req.end()
    })
  // Vite on "localhost" may listen on ::1 only.
  return Promise.all([one('127.0.0.1'), one('::1')]).then(([a, b]) => a || b)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class SitesManager {
  private readonly entries = new Map<string, Entry>()
  private readonly opts: SitesManagerOptions

  constructor(opts: SitesManagerOptions = {}) {
    this.opts = opts
  }

  runs(): SiteRun[] {
    return [...this.entries.values()].map((e) => ({ ...e.run }))
  }

  run(idOrDir: string): SiteRun | null {
    const e = this.entries.get(this.key(idOrDir))
    return e ? { ...e.run } : null
  }

  site(id: string): SiteInfo | null {
    return this.entries.get(id)?.site ?? null
  }

  /** The site running on this port (null = none, or it is being stopped). */
  siteOn(port: number): string | null {
    for (const [id, e] of this.entries) if (e.run.status === 'running' && !e.stopping && e.run.port === port) return id
    return null
  }

  /** A site id, or any path to its folder. */
  private key(idOrDir: string): string {
    return this.entries.has(idOrDir) ? idOrDir : siteKey(idOrDir)
  }

  logs(idOrDir: string, since = 0): SiteLogLine[] {
    const entry = this.entries.get(this.key(idOrDir))
    if (entry) this.flushLog(entry)
    return (entry?.log ?? []).filter((l) => l.seq > since)
  }

  /** Detect the folder, then start it. */
  async startDir(dir: string, opts: { phone?: boolean; by?: 'user' | 'ai' } = {}): Promise<SiteRun> {
    const site = await detectSite(dir)
    if (!site) throw new Error(`There is no website in ${dir} (no package.json dev script and no index.html).`)
    return this.start(site, opts)
  }

  /**
   * Start (or keep) a site. Already running the same way = returns at once.
   * Phone preview on a server that only listens on this Mac restarts it on the Wi-Fi.
   */
  async start(site: SiteInfo, opts: { phone?: boolean; by?: 'user' | 'ai' } = {}): Promise<SiteRun> {
    const phone = opts.phone === true
    const prev = this.entries.get(site.id)
    if (prev && (prev.run.status === 'running' || prev.run.status === 'starting' || prev.run.status === 'installing')) {
      if (!phone || prev.run.phone) return this.waitReady(site.id)
      await this.stop(site.id)
    }
    const entry: Entry = {
      site,
      run: { id: site.id, status: 'starting', phone, by: opts.by ?? 'user', startedAt: Date.now() },
      log: prev?.log ?? [],
      seq: prev?.seq ?? 0,
      gen: (prev?.gen ?? 0) + 1,
      waiting: []
    }
    if (prev) this.flushLog(prev)
    this.entries.set(site.id, entry)
    const gen = entry.gen
    const live = () => this.entries.get(site.id) === entry && entry.gen === gen && !entry.stopping
    try {
      if (site.needsInstall && site.script) {
        this.update(entry, { status: 'installing' })
        await this.install(entry)
        if (!live()) return this.snapshot(entry)
        site.needsInstall = false
      }
      const taken = new Set(this.runs().flatMap((r) => (r.port && r.id !== site.id ? [r.port] : [])))
      const port = await pickPort(this.opts.basePort ?? DEFAULT_PORT[site.framework], taken)
      if (!live()) return this.snapshot(entry)
      const lan = phone ? ((this.opts.lan ?? lanAddress)() ?? undefined) : undefined
      this.update(entry, { status: 'starting', port, url: `http://localhost:${port}/`, ...(lan ? { lanUrl: `http://${lan}:${port}/` } : {}) })
      if (site.framework === 'static') {
        this.logLine(entry, 'helm', `Serving ${site.dir} on port ${port}${phone ? ' (this Mac and the Wi-Fi)' : ''}`)
        entry.server = await startStaticServer(site.dir, port, phone ? '0.0.0.0' : '127.0.0.1', (l) => this.logLine(entry, 'out', l))
        entry.gone = new Promise((r) => entry.server?.once('close', () => r()))
      } else {
        this.spawnDev(entry, port, phone)
      }
      await this.untilAnswering(entry, gen)
    } catch (err) {
      if (live()) {
        const msg = err instanceof Error ? err.message : String(err)
        this.logLine(entry, 'helm', msg)
        this.update(entry, { status: 'failed', error: msg })
        await this.kill(entry)
      }
    }
    return this.snapshot(entry)
  }

  async stop(idOrDir: string): Promise<void> {
    const id = this.key(idOrDir)
    const entry = this.entries.get(id)
    if (!entry) return
    entry.stopping = true
    this.opts.onDown?.(id)
    await this.kill(entry)
    if (this.entries.get(id) === entry) {
      this.logLine(entry, 'helm', 'Stopped.')
      this.update(entry, { status: 'stopped', error: undefined, startedAt: undefined })
    }
  }

  /** Quit / tests: stop every server Helm started, and wait for them to be gone. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)))
  }

  /** Synchronous last resort (process exit): kill every child group right now. */
  killAllNow(): void {
    for (const e of this.entries.values()) {
      if (e.child?.pid && e.child.exitCode === null) killTree(e.child.pid, 'SIGKILL', () => e.child?.kill('SIGKILL'))
      e.server?.closeAllConnections()
      e.server?.close()
    }
  }

  /** Pids of running dev server processes (tests). */
  pids(): number[] {
    return [...this.entries.values()].flatMap((e) => (e.child?.pid && e.child.exitCode === null && e.child.signalCode === null ? [e.child.pid] : []))
  }

  // ---------------------------------------------------------------------------

  private snapshot(entry: Entry): SiteRun {
    return { ...entry.run }
  }

  private async waitReady(id: string): Promise<SiteRun> {
    for (let i = 0; i < 1200; i++) {
      const e = this.entries.get(id)
      if (!e || (e.run.status !== 'starting' && e.run.status !== 'installing')) break
      await sleep(100)
    }
    return this.run(id) ?? { id, status: 'stopped', phone: false, by: 'user' }
  }

  private update(entry: Entry, patch: Partial<SiteRun>): void {
    const next = { ...entry.run, ...patch }
    for (const k of Object.keys(next) as (keyof SiteRun)[]) if (next[k] === undefined) delete next[k]
    entry.run = next
    if (next.status !== 'running') this.opts.onDown?.(next.id)
    if (this.entries.get(entry.run.id) === entry) this.opts.emit?.({ ...next })
  }

  /** A line of Helm's own: what the dev server printed before it comes first. */
  private logLine(entry: Entry, stream: SiteLogLine['stream'], text: string): void {
    this.queueLog(entry, stream, text)
    this.flushLog(entry)
  }

  private queueLog(entry: Entry, stream: SiteLogLine['stream'], raw: string): void {
    entry.waiting.push({ stream, raw })
    if (entry.frame !== undefined) return
    entry.frame = setTimeout(() => this.flushLog(entry), LOG_FRAME_MS)
    entry.frame.unref?.()
  }

  /** Everything waiting: cleaned, kept, and sent to the window as one message. */
  private flushLog(entry: Entry): void {
    if (entry.frame !== undefined) clearTimeout(entry.frame)
    entry.frame = undefined
    if (entry.waiting.length === 0) return
    const waiting = entry.waiting
    entry.waiting = []
    const lines: SiteLogLine[] = []
    // The address only matters until the server is up: after that the lines are not searched at all.
    const looking = entry.onLine && entry.run.status === 'starting' ? entry.onLine : undefined
    for (const { stream, raw } of waiting) {
      for (const part of raw.split('\n')) {
        const t = stripAnsi(part).trimEnd()
        if (!t) continue
        lines.push({ seq: ++entry.seq, stream, text: t.length > 2000 ? t.slice(0, 2000) + '…' : t })
      }
      looking?.(raw)
    }
    if (!lines.length) return
    // Not push(...lines): a big enough batch overflows the call stack.
    for (const l of lines) entry.log.push(l)
    if (entry.log.length > MAX_LOG) entry.log.splice(0, entry.log.length - MAX_LOG)
    this.opts.emitLog?.(entry.run.id, lines)
  }

  private spawnOpts(cwd: string, extraEnv: Record<string, string>): SpawnOptions {
    return {
      cwd,
      env: { ...devEnv(this.opts.env), ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
      ...spawnGroupOptions(),
      // npm.cmd & co. need a shell on Windows (Node refuses to spawn .cmd files directly).
      shell: IS_WIN
    }
  }

  private pipe(entry: Entry, child: ChildProcess, onLine?: (l: string) => void): void {
    if (onLine) entry.onLine = onLine
    const feed = (stream: 'out' | 'err') => {
      let buf = ''
      return (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        const parts = buf.split('\n')
        buf = parts.pop() ?? ''
        for (const p of parts) this.queueLog(entry, stream, p)
        if (buf.length > 8000) {
          this.queueLog(entry, stream, buf)
          buf = ''
        }
      }
    }
    child.stdout?.on('data', feed('out'))
    child.stderr?.on('data', feed('err'))
  }

  private install(entry: Entry): Promise<void> {
    const pm = entry.site.packageManager ?? 'npm'
    const { command, args } = installCommand(pm)
    this.logLine(entry, 'helm', `node_modules is missing: running ${pm} install first…`)
    const child = (this.opts.spawn ?? spawn)(command, args, this.spawnOpts(entry.site.dir, {}))
    entry.child = child
    entry.gone = new Promise((r) => child.once('close', () => r()))
    this.pipe(entry, child)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Installing packages took more than 15 minutes.')), INSTALL_TIMEOUT_MS)
      child.once('error', (err) => {
        clearTimeout(timer)
        reject(new Error(err.message.includes('ENOENT') ? `${pm} is not installed on this computer, so the site's packages could not be installed.` : err.message))
      })
      child.once('close', (code) => {
        clearTimeout(timer)
        entry.child = undefined
        if (entry.stopping) return resolve()
        if (code === 0) resolve()
        else reject(new Error(`${pm} install failed (exit code ${code}). See the log.`))
      })
    })
  }

  private spawnDev(entry: Entry, port: number, phone: boolean): void {
    const cmd = devCommand(entry.site, port, phone)
    this.logLine(entry, 'helm', `$ ${cmd.command} ${cmd.args.join(' ')}`)
    const child = (this.opts.spawn ?? spawn)(cmd.command, cmd.args, this.spawnOpts(entry.site.dir, cmd.env))
    entry.child = child
    entry.gone = new Promise((r) => child.once('close', () => r()))
    const gen = entry.gen
    this.pipe(entry, child, (line) => {
      // The server picked another port than asked (some ignore PORT): follow what it printed.
      const hit = urlInLog(line)
      if (hit && hit.port !== entry.run.port && entry.run.status === 'starting') {
        void probe(hit.port).then((up) => {
          if (up && entry.gen === gen && entry.run.status === 'starting') {
            const lan = entry.run.lanUrl ? entry.run.lanUrl.replace(/:\d+\/$/, `:${hit.port}/`) : undefined
            this.update(entry, { port: hit.port, url: `http://localhost:${hit.port}/`, ...(lan ? { lanUrl: lan } : {}) })
          }
        })
      }
    })
    child.once('error', (err) => {
      if (entry.gen !== gen || entry.stopping) return
      const pm = entry.site.packageManager ?? 'npm'
      const msg = err.message.includes('ENOENT') ? `${pm} is not installed on this computer (Node.js is needed to run this site).` : err.message
      this.logLine(entry, 'helm', msg)
      this.update(entry, { status: 'failed', error: msg })
    })
    child.once('close', (code, signal) => {
      if (entry.gen !== gen || entry.stopping) return
      entry.child = undefined
      const msg = `The dev server stopped by itself (${signal ? `signal ${signal}` : `exit code ${code}`}). See the log.`
      this.logLine(entry, 'helm', msg)
      this.update(entry, { status: 'failed', error: msg })
    })
  }

  private async untilAnswering(entry: Entry, gen: number): Promise<void> {
    const t0 = Date.now()
    const limit = this.opts.startTimeoutMs ?? START_TIMEOUT_MS
    for (;;) {
      if (entry.gen !== gen || entry.stopping || entry.run.status === 'failed') return
      const port = entry.run.port
      if (port && (await probe(port))) {
        if (entry.gen !== gen || entry.stopping || (entry.run.status as string) === 'failed') return
        this.logLine(entry, 'helm', `Running on ${entry.run.url}`)
        this.update(entry, { status: 'running', error: undefined })
        return
      }
      if (Date.now() - t0 > limit) throw new Error(`The site did not answer within ${Math.round(limit / 1000)} seconds. See the log.`)
      await sleep(300)
    }
  }

  private async kill(entry: Entry): Promise<void> {
    const child = entry.child
    if (child && child.exitCode === null && child.signalCode === null) {
      killTree(child.pid, 'SIGTERM', () => child.kill('SIGTERM'))
      const forced = setTimeout(() => killTree(child.pid, 'SIGKILL', () => child.kill('SIGKILL')), 3000)
      await Promise.race([entry.gone, sleep(6000)])
      clearTimeout(forced)
    }
    entry.child = undefined
    const server = entry.server
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
      entry.server = undefined
    }
  }
}
