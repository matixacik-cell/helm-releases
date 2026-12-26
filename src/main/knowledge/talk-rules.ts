/**
 * The rules for saving to a knowledge base by talking (knowledge_add /
 * `helm-knowledge add`): where a spoken path points, and what is never saved.
 * The person's own Add files button does not go through here.
 */
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { within } from './store'

type PathApi = typeof posix
const platformPath = (): PathApi => (process.platform === 'win32' ? win32 : posix)

/** Absolute, `~`, or relative to the chat's folder. Windows backslash paths work on Windows. */
export function resolveTalkPath(raw: string, dir: string | undefined, home = homedir(), path: PathApi = platformPath()): string {
  const s = raw.trim().replace(/^(["'])(.*)\1$/, '$2')
  if (s === '~') return home
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(home, s.slice(2))
  if (path.isAbsolute(s)) return path.normalize(s)
  return path.resolve(dir ?? home, s)
}

/** `.env*`, `*.vars`, keys and certificates, `credentials*`, `secrets*`, `client_secret*.json`, service-account JSON, databases. */
const SECRET_NAME = [/^\.env/i, /\.vars$/i, /\.(?:pem|key|p12|pfx)$/i, /^id_(?:rsa|ed25519)/i, /^\.?credentials/i, /^\.?secrets/i, /^client[-_]?secret.*\.json$/i, /service[-_]?account.*\.json$/i, /\.(?:sqlite3?|db3?|mdb|accdb|kdbx?)(?:-wal|-shm|-journal)?$/i]
const SECRET_FOLDERS = new Set(['.ssh', '.aws', '.gnupg'])

export const SECRET_REFUSAL = 'Tinihero never saves secrets like keys, passwords or databases to a knowledge base'

function isSecretPath(file: string): boolean {
  const parts = file.split(/[\\/]+/).filter(Boolean)
  const name = parts.at(-1) ?? ''
  if (SECRET_NAME.some((re) => re.test(name))) return true
  return parts.some((p, i) => SECRET_FOLDERS.has(p.toLowerCase()) || (p.toLowerCase() === 'library' && parts[i + 1]?.toLowerCase() === 'keychains'))
}

/** Why this file or folder may not be saved, or undefined. Follows links, so a link named notes.txt cannot hide a key. */
export function secretRefusal(file: string, blockedRoots: readonly string[]): string | undefined {
  let real = file
  try {
    real = realpathSync(file)
  } catch {
    // does not exist: the add itself reports "not found"
  }
  for (const p of real === file ? [file] : [file, real]) {
    if (isSecretPath(p) || blockedRoots.some((root) => within(root, p))) return SECRET_REFUSAL
  }
  return undefined
}
