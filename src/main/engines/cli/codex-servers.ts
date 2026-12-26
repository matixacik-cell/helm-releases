import { statSync } from 'node:fs'
import { join } from 'node:path'
import { openAppServer } from '../../subscriptions/codex'
import type { RpcChild, RpcOptions } from '../../subscriptions/jsonrpc'
import type { CodexLaunch } from './codex-chat'

type Owner = Pick<RpcOptions, 'onNotification' | 'onRequest' | 'onExit'> & {
  detach(unsubscribe?: boolean): Promise<void>
}

export interface CodexServer {
  rpc: RpcChild
  key: string
  owner: Owner
}

function stamp(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  } catch {
    return ''
  }
}

/** Match the entire process environment, account and startup directory. Keep only file metadata. */
export function codexServerKey(launch: CodexLaunch, cwd: string | undefined, account: string | undefined): string {
  const { program, env, nodeRunner } = launch
  const home = env.CODEX_HOME ?? join(env.HOME ?? env.USERPROFILE ?? '', '.codex')
  return JSON.stringify([
    account, cwd, program.launcher, stamp(program.launcher.path), nodeRunner, Object.entries(env).sort(),
    stamp(join(home, 'auth.json')), stamp(join(home, 'config.toml')),
    cwd && stamp(join(cwd, '.codex', 'config.toml'))
  ])
}

/**
 * An idle server can pass to another compatible chat. Each checkout owns the
 * connection exclusively, including its approvals, native workers and Stop.
 * If two chats work at once, each gets a process.
 */
export class CodexServers {
  private readonly idle = new Map<CodexServer, ReturnType<typeof setTimeout>>()
  private readonly servers = new Set<CodexServer>()
  private closed = false

  constructor(private readonly idleMs = 180_000) {}

  async open(launch: CodexLaunch, key: string, cwd: string | undefined, version: string | undefined, owner: Owner): Promise<CodexServer> {
    if (this.closed) throw new Error('Codex is shutting down.')
    for (const server of this.idle.keys()) {
      if (server.key !== key || !server.rpc.alive) continue
      this.claim(server)
      try {
        await server.owner.detach()
        if (server.rpc.alive && !this.closed) {
          server.owner = owner
          return server
        }
      } catch {
        // An older server may lack thread/unsubscribe. Start a clean one.
        server.rpc.kill()
      }
      break
    }

    let server: CodexServer | undefined
    const rpc = await openAppServer(launch.program, launch.env, launch.nodeRunner, {
      ...(cwd ? { cwd } : {}),
      onNotification: (m, p) => server?.owner.onNotification?.(m, p),
      onRequest: (m, p, id) => {
        if (!server?.owner.onRequest) throw new Error('No Codex chat owns this request.')
        return server.owner.onRequest(m, p, id)
      },
      onExit: (code, tail, missing) => {
        if (!server) return
        this.claim(server)
        this.servers.delete(server)
        server.owner.onExit?.(code, tail, missing)
      }
    }, version)
    if (this.closed || !rpc.alive) {
      rpc.kill()
      throw new Error('Codex closed during startup.')
    }
    server = { rpc, key, owner }
    this.servers.add(server)
    return server
  }

  claim(server: CodexServer): void {
    clearTimeout(this.idle.get(server))
    this.idle.delete(server)
  }

  park(server: CodexServer): void {
    if (this.closed || !server.rpc.alive) return
    this.claim(server)
    const oldest = this.idle.size >= 2 ? this.idle.keys().next().value : undefined
    if (oldest) this.evict(oldest)
    const timer = setTimeout(() => this.evict(server), this.idleMs)
    timer.unref?.()
    this.idle.set(server, timer)
  }

  private evict(server: CodexServer): void {
    this.claim(server)
    void server.owner.detach(false).catch(() => undefined)
    server.rpc.kill()
  }

  async dispose(): Promise<void> {
    this.closed = true
    const all = [...this.servers]
    for (const server of all) {
      this.claim(server)
      server.rpc.kill()
    }
    await Promise.all(all.map(({ rpc }) => rpc.exited))
  }
}
