/**
 * The tiny slice of a child process the Claude chat needs, so tests can swap
 * in a fake one. The real spawner puts the CLI in its own process group, so a
 * hard stop also takes down any command (Bash) it is running.
 */
import { spawn } from 'node:child_process'
import { killTree, spawnGroupOptions } from '../../platform'
import type { Readable, Writable } from 'node:stream'

export interface ChildLike {
  readonly pid: number | undefined
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable
  /** 'exit' (code, signal) when the process ended; 'error' when it could not start. */
  on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
  on(event: 'error', listener: (err: Error) => void): void
  kill(signal: NodeJS.Signals): void
}

export type SpawnFn = (
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string> }
) => ChildLike

/** Live CLI processes, so they are stopped if Helm itself quits without disposing chats. */
const live = new Set<ChildLike>()
let exitHookInstalled = false

function installExitHook(): void {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.once('exit', () => {
    for (const child of live) child.kill('SIGTERM')
  })
}

export const spawnClaude: SpawnFn = (command, args, options) => {
  const cp = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    // Mac: own process group (a hard stop takes its commands too). Windows: no console window.
    ...spawnGroupOptions()
  })
  const child: ChildLike = {
    get pid() {
      return cp.pid
    },
    stdin: cp.stdin,
    stdout: cp.stdout,
    stderr: cp.stderr,
    on(event: 'exit' | 'error', listener: (...args: any[]) => void) {
      cp.on(event, listener)
    },
    kill(signal) {
      if (cp.exitCode !== null || cp.signalCode !== null) return
      // The whole group / tree (the CLI and anything it started).
      killTree(cp.pid, signal, () => {
        try {
          cp.kill(signal)
        } catch {
          // gone
        }
      })
    }
  }
  live.add(child)
  installExitHook()
  cp.once('exit', () => live.delete(child))
  cp.once('error', () => live.delete(child))
  return child
}
