/**
 * A second door into Helm's local control servers: a Unix socket on the Mac, a named pipe on Windows.
 * Nothing else on the computer can reach these by scanning ports. Each socket sits in a private folder
 * (Mac) or has a random name (Windows); the bearer token and the Host check still apply. The 127.0.0.1
 * port stays open behind it, so a tool that cannot use the socket still gets through.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import { createServer, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export type LocalSocketName = 'chats' | 'browser' | 'knowledge' | 'sites' | 'computer' | 'guard'

export interface LocalSocket {
  path: string
  close(): void
}

/** The longest path a Unix socket can have on macOS (sun_path is 104 bytes). */
const MAX_UNIX_PATH = 103

let privateDir: string | undefined
const listening = new Map<LocalSocketName, string>()

function unixDir(name: string): string | null {
  const fits = (dir: string) => Buffer.byteLength(join(dir, `${name}.sock`)) <= MAX_UNIX_PATH
  if (privateDir && fits(privateDir)) return privateDir
  for (const base of [tmpdir(), '/tmp']) {
    try {
      // mkdtemp makes it 0700: only this user can even see the sockets.
      const dir = mkdtempSync(join(base, 'helm-'))
      if (fits(dir)) {
        privateDir = dir
        process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
        return dir
      }
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // next
    }
  }
  return null
}

/** Where this server's socket goes. Null = no usable place: it stays on the port alone. */
export function socketPath(name: LocalSocketName, platform: NodeJS.Platform = process.platform): string | null {
  if (platform === 'win32') return `\\\\.\\pipe\\helm-${process.pid}-${randomBytes(8).toString('hex')}-${name}`
  const dir = unixDir(name)
  return dir ? join(dir, `${name}.sock`) : null
}

/** The same HTTP server, also on a local socket. Null when that could not be set up. */
export async function listenLocal(server: Server, name: LocalSocketName): Promise<LocalSocket | null> {
  const path = socketPath(name)
  if (!path) return null
  const door: NetServer = createServer((connection) => server.emit('connection', connection))
  try {
    await new Promise<void>((resolve, reject) => {
      door.once('error', reject)
      door.listen(path, () => resolve())
    })
  } catch {
    return null
  }
  door.on('error', () => undefined)
  door.unref()
  if (process.platform !== 'win32') {
    try {
      chmodSync(path, 0o600)
    } catch {
      // its folder is private anyway
    }
  }
  listening.set(name, path)
  return {
    path,
    close() {
      if (listening.get(name) === path) listening.delete(name)
      door.close()
    }
  }
}

/** The socket a chat's tools should use, as HELM_<NAME>_SOCKET. Nothing when there is none. */
export function localSocketEnv(name: LocalSocketName): Record<string, string> {
  const path = listening.get(name)
  return path ? { [`HELM_${name.toUpperCase()}_SOCKET`]: path } : {}
}

export const localSocketOf = (name: LocalSocketName): string | undefined => listening.get(name)
