/** Comparing the guard's TypeScript rules with the Rust port (native/helm-tools/src/guard.rs). Tests only. */
import type { ShellContext, ShellVerdict } from './rules'

/** A copy of the context that remembers what the rules asked, and the request that replays those answers in Rust. */
export function replayRequest(command: string, ctx: ShellContext, dialect: string): { recorded: ShellContext; request: () => Record<string, unknown> } {
  const files: Record<string, string | null> = {}
  const real: Record<string, string | null> = {}
  const recorded: ShellContext = {
    ...ctx,
    ...(ctx.readFile
      ? {
          readFile: (p: string) => {
            const r = ctx.readFile!(p)
            files[p] = r
            return r
          }
        }
      : {}),
    ...(ctx.realpath
      ? {
          realpath: (p: string) => {
            try {
              const r = ctx.realpath!(p)
              real[p] = r
              return r
            } catch (err) {
              real[p] = null
              throw err
            }
          }
        }
      : {})
  }
  return {
    recorded,
    request: () => ({ command, dialect, cwd: ctx.cwd, workspace: ctx.workspace, home: ctx.home, tempDirs: ctx.tempDirs, platform: ctx.platform ?? '', cwdUnknown: !!ctx.cwdUnknown, hasReadFile: !!ctx.readFile, hasRealpath: !!ctx.realpath, files, real })
  }
}

/** Null when the two agree; otherwise what differs. */
export function sameVerdict(ts: ShellVerdict, rust: Record<string, unknown>): string | null {
  if (rust.miss) return `Rust asked what TypeScript did not: ${JSON.stringify(rust.miss)}`
  if (rust.kind === 'unsure') return `Rust was not sure (${String(rust.why)})`
  if (ts.kind !== rust.kind) return `TypeScript ${JSON.stringify(ts)}, Rust ${JSON.stringify(rust)}`
  if (ts.kind === 'refuse' && ts.reason !== rust.reason) return `reason: ${ts.reason} / ${String(rust.reason)}`
  if (ts.kind === 'ask' && (ts.title !== rust.title || ts.detail !== rust.detail)) return `card: ${JSON.stringify(ts)} / ${JSON.stringify(rust)}`
  return null
}
