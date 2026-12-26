import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'

/**
 * Wraps the random key of the saved logins with this Mac's Secure Enclave, through the small
 * native/seal program. Not Electron's safeStorage: macOS pins a keychain item to the exact build
 * that made it (proven on a throwaway keychain, even with one certificate for every build), so each
 * update would ask for the keychain password. The chip's key belongs to the Mac, not to a build.
 * Windows: the PC's security chip and the Windows account together (native/helm-tools/src/seal.rs). Without a chip
 * nothing is saved.
 */
export interface Protector {
  /** Really wraps and opens something. Never a guess from the platform. */
  available(): Promise<boolean>
  wrap(secret: Buffer): Promise<Buffer>
  unwrap(wrapped: Buffer): Promise<Buffer>
}

/** Where the program is, and what it needs besides the pipes. */
export interface SealProgram { file: string; args?: string[]; env?: Record<string, string>; timeoutMs?: number }

/** `program`: a path, or a question asked before each use (Windows finds and proves its program first). */
export function sealer(program: string | (() => Promise<SealProgram | undefined>)): Protector {
  // The secret only travels through the pipes, never in an argument.
  const start = (p: SealProgram, command: 'wrap' | 'unwrap', input: Buffer) => new Promise<Buffer>((resolve, reject) => {
    const child = execFile(p.file, [...p.args ?? [], command], { encoding: 'buffer', timeout: p.timeoutMs ?? 5000, killSignal: 'SIGKILL', maxBuffer: 8192, windowsHide: true, env: p.env ?? {} },
      (error, out) => error || !out.length ? reject(Error('Encrypted storage is unavailable.')) : resolve(out))
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(input)
  })
  const run = async (command: 'wrap' | 'unwrap', input: Buffer) => {
    const p = typeof program === 'string' ? { file: program } : await program()
    if (!p) throw Error('Encrypted storage is unavailable.')
    return start(p, command, input)
  }
  let works: Promise<boolean> | undefined
  const check = async () => {
    const probe = randomBytes(32)
    try { return (await run('unwrap', await run('wrap', probe))).equals(probe) } catch { return false }
  }
  return {
    async available() {
      const ok = await (works ??= check())
      if (!ok) works = undefined
      return ok
    },
    wrap: secret => run('wrap', secret),
    unwrap: wrapped => run('unwrap', wrapped)
  }
}
