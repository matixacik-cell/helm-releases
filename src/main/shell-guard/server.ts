/**
 * The local endpoint both brains ask before a shell command runs (rules.ts has the rules):
 * - Claude: a PreToolUse HTTP hook in Helm's own --settings (a hook's deny wins over bypassPermissions).
 * - Pi: Helm's bundled helm-guard.js extension (`tool_call`), loaded first with --extension.
 * Same shape as Work together's lock endpoint (together/locks.ts): 127.0.0.1, random port, random token
 * in the path. An answer may wait while Helm's own "asks first" card is on screen: the request is held
 * open until the user answers, the asker goes away (the card comes off the screen) or GUARD_WAIT_MS passes
 * (the brain is told the truth: asked, no answer). Askers use plain http, never fetch: a fetch gives up
 * after 300 s without an answer (Node's default, and Pi sets the same on every fetch in its process),
 * which used to end a waiting card in "could not check" (docs/HANDOFF-honest-waits.md).
 *
 * The cage (a hidden test run of a REAL model on the fake Mac): only helm-computer / helm-plan (Pi) or the
 * computer tool (Claude) get through, and Pi's extension treats "could not ask" as a refusal.
 */
import { randomBytes } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { listenLocal, type LocalSocket } from '../local-socket'
import { DENIED_MESSAGE, type GuardAccess, type GuardHookRunner } from '@shared/engine'
import { GUARD_ASKER_GAVE_UP, GUARD_DOWN, GUARD_NO_CHECK, guardNoAnswer } from '@shared/waits'
import { CLAUDE_COMPUTER_TOOL } from '@shared/computer'
import { judgeDotCommand, judgeDotTool } from '@shared/dot-gate'
import { canonWindowsPath, nativeWindowsPath } from './dialects'
import { CAGE_REFUSAL, cageAllows, judgeShell, type ShellContext } from './rules'

export type GuardDecision = { allow: true } | { allow: false; reason: string }

export interface GuardCard {
  title: string
  detail: string
}

export interface ShellGuardOptions {
  /** The task's own folder. */
  workspaceOf: (chatId: string) => string | undefined
  accessOf: (chatId: string) => 'full' | 'ask'
  /**
   * Helm's "asks first" card: true = allowed; false or a string (the reason the brain is told) = denied.
   * `gone` fires when nobody waits for the answer any more: take the card down.
   */
  ask: (chatId: string, card: GuardCard, gone?: AbortSignal) => Promise<boolean | string>
  /** How long a card waits for the user's answer (default GUARD_WAIT_MS; tests shorten it). */
  waitMs?: number
  /**
   * A dot's chat (shared/dots.ts): every tool call comes here, and sending an email or a message,
   * posting publicly and spending money always wait for the user's Allow / Deny (shared/dot-gate.ts),
   * even on Bypass permissions, every time (never remembered).
   */
  isDot?: (chatId: string) => boolean
  /** A hidden test run of a real model: see above. */
  cage?: boolean
  /** Tests: temp folders count as outside (their scratch files live in one). */
  noTempExemption?: boolean
  platform?: NodeJS.Platform
}

export const GUARD_EXTENSION_FILE = 'helm-guard.js'

/**
 * How long Helm's card waits for the user's answer. Under the hour every asker allows itself (Pi's extension,
 * Claude's hook and its 3600 s hook timeout), so the answer that ends a wait is always Helm's own true one.
 */
export const GUARD_WAIT_MS = 55 * 60_000
/** The longest an asker holds its request open. */
export const GUARD_ASKER_WAIT_MS = 3_600_000

/**
 * Pi extension (plain JS): ask Helm before a command runs. In the cage every tool asks. Only Helm's
 * explicit yes lets a command through: no address, no connection, an HTTP error or an unreadable
 * answer all mean no. The wait is long because an answer can sit behind a card on screen, and it is
 * a plain http request because fetch cannot wait that long (see the top of this file).
 */
export const GUARD_EXTENSION_SOURCE = `// Written by Tinihero. Before a shell command runs: keystrokes from the shell are refused, deleting outside the task asks.
import { request } from "node:http";
const URL_ = process.env.HELM_GUARD_URL;
const CAGED = process.env.HELM_GUARD_CAGE === "1";
// A dot's chat: every tool call asks too (sending, posting and spending stop for his OK).
const ALL = process.env.HELM_GUARD_ALL === "1";
const WAIT_MS = ${GUARD_ASKER_WAIT_MS};
const NO_ANSWER = { block: true, reason: ${JSON.stringify(GUARD_NO_CHECK)} };
const GAVE_UP = { block: true, reason: ${JSON.stringify(GUARD_ASKER_GAVE_UP)} };
// Plain http, not fetch: fetch gives up after 300 s with no answer, and Tinihero's card may wait longer.
function ask(body) {
  return new Promise((resolve, reject) => {
    const req = request(URL_, { method: "POST", agent: false, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    const timer = setTimeout(() => req.destroy(Object.assign(new Error("gave up"), { gaveUp: true })), WAIT_MS);
    req.on("error", reject);
    req.on("close", () => clearTimeout(timer));
    req.end(body);
  });
}
export default function (pi) {
  if (!URL_ && CAGED) throw new Error("helm-guard: no guard address");
  pi.on("tool_call", async (event) => {
    if (!CAGED && !ALL && event.toolName !== "bash") return undefined;
    if (!URL_) return NO_ANSWER;
    const input = event.input || {};
    let j;
    try {
      const r = await ask(JSON.stringify({ tool: event.toolName, command: typeof input.command === "string" ? input.command : "", cwd: process.cwd(), ...(ALL ? { input } : {}) }));
      if (!(r.status >= 200 && r.status < 300)) return NO_ANSWER;
      j = JSON.parse(r.text);
    } catch (e) {
      return e && e.gaveUp ? GAVE_UP : NO_ANSWER;
    }
    if (j && j.block === false) return undefined;
    if (j && j.block === true) return { block: true, reason: String(j.reason || "Not allowed.") };
    return NO_ANSWER;
  });
}
`

const MAX_BODY = 1024 * 1024
/** The card's wait ran out (its own value: never mistaken for an answer). */
const NO_ANSWER = Symbol('no answer')

export const GUARD_TOO_LARGE = 'Blocked: this command is too large for Tinihero to check (over 1 MB), so it did not run. Split it into smaller steps.'
export const GUARD_UNREADABLE = 'Blocked: Tinihero could not read this command to check it, so it did not run.'
const MAX_SCRIPT = 256 * 1024

function peek(path: string): string | null {
  try {
    if (statSync(path).size > MAX_SCRIPT) return null
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function tempFolders(): string[] {
  const t = tmpdir()
  let real = t
  try {
    real = realpathSync(t)
  } catch {
    // keep the plain path
  }
  return [...new Set([t, real, '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp'])]
}

export class ShellGuardServer {
  private server: Server | null = null
  private starting: Promise<string> | null = null
  private local: LocalSocket | null = null
  private readonly token = randomBytes(18).toString('base64url')
  /** Commands the user allowed, per chat and folder (see decide). */
  private readonly allowed = new Set<string>()
  private url = ''

  constructor(private readonly o: ShellGuardOptions) {}

  get cage(): boolean {
    return !!this.o.cage
  }

  /** The answer for one tool call. */
  async decide(q: { engine: 'claude' | 'pi'; chatId: string; tool: string; command: string; cwd?: string; input?: unknown }, gone?: AbortSignal): Promise<GuardDecision> {
    if (this.o.cage) {
      const ok = q.engine === 'pi' ? q.tool === 'bash' && cageAllows(q.command) : q.tool === CLAUDE_COMPUTER_TOOL
      return ok ? { allow: true } : { allow: false, reason: CAGE_REFUSAL }
    }
    if (this.o.isDot?.(q.chatId)) {
      const shell = q.tool === 'bash' || q.tool === 'Bash'
      const card = shell ? (q.command ? judgeDotCommand(q.command) : null) : judgeDotTool(q.tool, q.input)
      if (card) {
        const answer = await this.waitForAnswer(q.chatId, { title: card.title, detail: card.detail }, gone)
        if (answer === NO_ANSWER) return { allow: false, reason: guardNoAnswer(card.title, this.waitMs) }
        if (answer !== true) return { allow: false, reason: typeof answer === 'string' ? answer : DENIED_MESSAGE }
        // Allowed: a shell command still goes through the normal rules below; a tool runs.
        if (!shell) return { allow: true }
      }
    }
    if ((q.tool !== 'bash' && q.tool !== 'Bash') || !q.command) return { allow: true }
    const workspace = this.o.workspaceOf(q.chatId) ?? q.cwd ?? homedir()
    const v = judgeShell(q.command, this.context(q.cwd ?? workspace, workspace))
    if (v.kind === 'allow') return { allow: true }
    if (v.kind === 'refuse') return { allow: false, reason: v.reason }
    // Bypass never asks; on "Ask for approval" the engine shows its own card for every command. Only a Hero's chat asks here.
    if (!this.o.isDot?.(q.chatId) || this.o.accessOf(q.chatId) === 'ask') return { allow: true }
    // The user allowed this exact command here once already: the same command in the same chat and folder does not ask again.
    const key = JSON.stringify([q.chatId, q.cwd ?? workspace, q.command])
    if (this.allowed.has(key)) return { allow: true }
    const answer = await this.waitForAnswer(q.chatId, { title: v.title, detail: v.detail }, gone)
    if (answer === NO_ANSWER) return { allow: false, reason: guardNoAnswer(v.title, this.waitMs) }
    if (answer !== true) return { allow: false, reason: typeof answer === 'string' ? answer : DENIED_MESSAGE }
    if (this.allowed.size >= 2000) this.allowed.clear()
    this.allowed.add(key)
    return { allow: true }
  }

  private get waitMs(): number {
    return this.o.waitMs && this.o.waitMs > 0 ? this.o.waitMs : GUARD_WAIT_MS
  }

  /**
   * The user's answer to the card (true, or false / a reason string for a Deny), or NO_ANSWER when the wait ran out.
   * The card never outlives its asker: when the wait ends, or the asking side has gone away (`gone`), the card
   * is taken off the screen, so nobody can click a card that no command is waiting behind.
   */
  private waitForAnswer(chatId: string, card: GuardCard, gone?: AbortSignal): Promise<boolean | string | typeof NO_ANSWER> {
    if (gone?.aborted) return Promise.resolve(false)
    const close = new AbortController()
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const end = (a: boolean | string | typeof NO_ANSWER): void => {
        clearTimeout(timer)
        gone?.removeEventListener('abort', onGone)
        resolve(a)
        close.abort()
      }
      const onGone = (): void => end(false)
      timer = setTimeout(() => end(NO_ANSWER), this.waitMs)
      // A waiting card never keeps a process open by itself.
      timer.unref?.()
      gone?.addEventListener('abort', onGone, { once: true })
      this.o.ask(chatId, card, close.signal).then(end, () => end(false))
    })
  }

  /**
   * What helm-tools needs to run these rules by itself for this chat (its hook, --judge): the same folders
   * `context` works out. Undefined = it must ask here: the cage, or a chat with no folder yet.
   */
  judgeContext(chatId: string): string | undefined {
    if (this.o.cage || this.o.isDot?.(chatId)) return undefined
    const workspace = this.o.workspaceOf(chatId)
    if (!workspace) return undefined
    const c = this.context(workspace, workspace)
    return Buffer.from(JSON.stringify({ workspace: c.workspace, home: c.home, tempDirs: c.tempDirs })).toString('base64')
  }

  /** What the rules need to know. On Windows the paths are in Git Bash's form (dialects.ts). */
  private context(cwd: string, workspace: string): ShellContext {
    if ((this.o.platform ?? process.platform) !== 'win32') {
      return { cwd, workspace, home: homedir(), tempDirs: this.o.noTempExemption ? [] : tempFolders(), readFile: peek, realpath: realpathSync }
    }
    const canon = (p: string) => canonWindowsPath(p) ?? p
    return {
      platform: 'win32',
      cwd: canon(cwd),
      workspace: canon(workspace),
      home: canon(homedir()),
      // /tmp is Git Bash's own name for the temp folder.
      tempDirs: this.o.noTempExemption ? [] : [canon(tmpdir()), '/tmp'],
      readFile: (p) => {
        const native = nativeWindowsPath(p)
        return native ? peek(native) : null
      },
      realpath: (p) => {
        const native = nativeWindowsPath(p)
        if (!native) throw new Error('no Windows path')
        return canon(realpathSync(native))
      }
    }
  }

  /** Both the desktop and the Heroes runner retry a failed startup when a chat needs the guard. */
  async access(runner: GuardHookRunner): Promise<GuardAccess> {
    const url = await this.start()
    return {
      url,
      runner: runner.native && this.socket ? { ...runner, socket: this.socket } : runner,
      judge: (chatId) => this.judgeContext(chatId),
      ...(this.cage ? { cage: true } : {})
    }
  }

  /** The running guard's address. A failed start rejects with GUARD_DOWN, and the next call tries again. */
  start(): Promise<string> {
    if (this.server) return Promise.resolve(this.url)
    this.starting ??= this.listen()
      .catch((err: unknown) => {
        throw new Error(GUARD_DOWN, { cause: err })
      })
      .finally(() => { this.starting = null })
    return this.starting
  }

  private async listen(): Promise<string> {
    const server = createServer((req, res) => {
      const [token, engine, chat] = (req.url ?? '').split('?')[0]!.split('/').filter(Boolean)
      if (req.method !== 'POST' || token !== this.token || (engine !== 'claude' && engine !== 'pi') || !chat) {
        res.writeHead(404).end()
        return
      }
      let size = 0
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => {
        size += c.length
        if (size <= MAX_BODY) chunks.push(c)
      })
      // The asker went away before its answer (its process ended, it gave up): the card must not stay up.
      const gone = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) gone.abort()
      })
      req.on('end', () => {
        void this.answer(engine, chat, size > MAX_BODY ? null : Buffer.concat(chunks).toString('utf8'), gone.signal).then((d) => {
          if (res.destroyed) return
          res.writeHead(200, { 'content-type': 'application/json' })
          if (engine === 'pi') res.end(JSON.stringify(d.allow ? { block: false } : { block: true, reason: d.reason }))
          else res.end(JSON.stringify(d.allow ? {} : { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: d.reason } }))
        })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => resolve())
    })
    server.unref()
    const addr = server.address()
    try {
      if (!addr || typeof addr === 'string' || !addr.port) throw new Error('Missing local port')
      this.local = await listenLocal(server, 'guard')
    } catch (error) {
      server.close()
      throw error
    }
    this.url = `http://127.0.0.1:${addr.port}/${this.token}`
    this.server = server
    return this.url
  }

  /** Fails closed: `raw` null (over the size limit), bad JSON or any error while judging means no. */
  private async answer(engine: 'claude' | 'pi', chat: string, raw: string | null, gone?: AbortSignal): Promise<GuardDecision> {
    if (raw === null) return { allow: false, reason: this.o.cage ? CAGE_REFUSAL : GUARD_TOO_LARGE }
    try {
      const body = JSON.parse(raw) as Record<string, unknown>
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object')
      const input = (body.tool_input ?? {}) as Record<string, unknown>
      const tool = String((engine === 'claude' ? body.tool_name : body.tool) ?? '')
      const command = String((engine === 'claude' ? input.command : body.command) ?? '')
      const cwd = typeof body.cwd === 'string' ? body.cwd : undefined
      // A tool's own arguments (Claude always sends them; Pi's extension does in a dot's chat).
      const args = engine === 'claude' ? input : ((body.input ?? {}) as Record<string, unknown>)
      return await this.decide({ engine, chatId: decodeURIComponent(chat), tool, command, input: args, ...(cwd ? { cwd } : {}) }, gone)
    } catch {
      return { allow: false, reason: this.o.cage ? CAGE_REFUSAL : GUARD_UNREADABLE }
    }
  }

  /** Where Claude's native hook can reach this server without the network stack. */
  get socket(): string | undefined {
    return this.local?.path
  }

  stop(): void {
    this.local?.close()
    this.local = null
    this.server?.close()
    this.server = null
  }
}
