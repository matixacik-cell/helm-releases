/** The local socket or named pipe in front of a control server, with real clients. */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listenLocal, localSocketEnv, socketPath, type LocalSocket } from './local-socket'
import { ControlServer } from './browser/control-server'
import { callBrowser } from './browser/bin/lib.mjs'
import { socketFetch } from './browser/bin/local-http.mjs'
import { callKnowledge } from './knowledge/bin/lib.mjs'

const exe = join(process.cwd(), 'native', 'helm-tools', 'target', 'release', process.platform === 'win32' ? 'helm-tools.exe' : 'helm-tools')

let server: Server | undefined
let door: LocalSocket | null = null
afterEach(() => {
  door?.close()
  door = null
  server?.closeAllConnections()
  server?.close()
  server = undefined
})

async function start(answer: (url: string, host: string | undefined) => unknown = () => ({ ok: true, result: { text: 'hi' } })): Promise<{ url: string; socket: string; seen: { n: number } }> {
  const seen = { n: 0 }
  server = createServer((req, res) => {
    seen.n++
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(answer(req.url ?? '', req.headers.host)))
  })
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()))
  door = await listenLocal(server, 'browser')
  expect(door).not.toBeNull()
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, socket: door!.path, seen }
}

describe('where a socket goes', () => {
  it('a named pipe with a random name on Windows', () => {
    const a = socketPath('sites', 'win32') as string
    expect(a).toMatch(/^\\\\\.\\pipe\\helm-\d+-[0-9a-f]{16}-sites$/)
    expect(socketPath('sites', 'win32')).not.toBe(a)
  })
  it.skipIf(process.platform === 'win32')('a private folder, short enough for macOS', () => {
    const p = socketPath('computer', 'darwin') as string
    expect(Buffer.byteLength(p)).toBeLessThanOrEqual(103)
    expect(p.endsWith('computer.sock')).toBe(true)
  })
})

describe('the same server through the socket', () => {
  it('reaches the HTTP server with the Host it would have had on the port', async () => {
    let host: string | undefined
    const { url, socket } = await start((_u, h) => {
      host = h
      return { ok: true, result: 1 }
    })
    const res = await socketFetch(socket)(`${url}/v1/command`, { method: 'POST', body: '{}' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, result: 1 })
    expect(host).toBe(new URL(url).host)
  })
  it('a real control server keeps its checks on the socket', async () => {
    const control = new ControlServer({ run: async () => 'done' })
    const info = await control.start()
    try {
      const env = localSocketEnv('browser')
      const socket = env.HELM_BROWSER_SOCKET as string
      expect(socket).toBeTruthy()
      const raw = (path: string, headers: Record<string, string>) =>
        new Promise<number>((resolve, reject) => {
          // Its own connection each time: the shared agent would hand over one kept from the test before, whose
          // server sat on this same socket path and is gone.
          const req = request({ socketPath: socket, path, method: 'GET', headers, setHost: false, agent: false }, (r) => {
            r.resume()
            resolve(r.statusCode ?? 0)
          })
          req.on('error', reject)
          req.end()
        })
      const host = new URL(info.url).host
      expect(await raw('/v1/health', { host, authorization: `Bearer ${info.token}` })).toBe(200)
      expect(await raw('/v1/health', { host })).toBe(401)
      expect(await raw('/v1/health', { host: 'evil.example', authorization: `Bearer ${info.token}` })).toBe(403)
    } finally {
      await control.stop()
    }
    expect(localSocketEnv('browser')).toEqual({})
  })
  it('the tools use it', async () => {
    const { url, socket, seen } = await start()
    const conn = { url, token: 't', chat: 'c', socket }
    await callKnowledge(conn, 'list')
    await callBrowser(conn, 'x')
    expect(seen.n).toBe(2)
  })
})

describe('when the socket cannot be opened', () => {
  it('the tools use the port', async () => {
    const { url, seen } = await start()
    const gone = process.platform === 'win32' ? '\\\\.\\pipe\\helm-no-such-pipe' : '/tmp/helm-no-such/x.sock'
    const conn = { url, token: 't', chat: 'c', socket: gone }
    await callKnowledge(conn, 'list')
    await callBrowser(conn, 'x')
    expect(seen.n).toBe(2)
  })
})

describe.skipIf(!existsSync(exe))('helm-tools', () => {
  // Not spawnSync: the server under test lives on this thread.
  const run = (args: string[], env: Record<string, string> = {}, input = '') =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const c = spawn(exe, args, { env: { ...process.env, ...env }, windowsHide: true })
      let stdout = ''
      let stderr = ''
      c.stdout.on('data', (d) => (stdout += d))
      c.stderr.on('data', (d) => (stderr += d))
      c.on('error', reject)
      c.on('close', (status) => resolve({ status, stdout, stderr }))
      c.stdin.end(input)
    })
  it('talks over the socket', async () => {
    const { url, socket, seen } = await start(() => ({ ok: true, result: { text: 'over the socket' } }))
    const r = await run(['knowledge', 'list'], { HELM_KNOWLEDGE_URL: 'http://127.0.0.1:1', HELM_KNOWLEDGE_TOKEN: 't', HELM_KNOWLEDGE_CHAT: 'c', HELM_KNOWLEDGE_SOCKET: socket })
    void url
    expect(r.stderr).toBe('')
    expect(r.stdout).toContain('over the socket')
    expect(seen.n).toBe(1)
  })
  it('the guard hook too, and it still fails closed', async () => {
    const { socket, seen } = await start(() => ({ hookSpecificOutput: { permissionDecision: 'deny' } }))
    const ok = await run(['guard-hook', 'http://127.0.0.1:1/t/claude/c', '--socket', socket], {}, '{}')
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout).hookSpecificOutput.permissionDecision).toBe('deny')
    expect(seen.n).toBe(1)
    const gone = process.platform === 'win32' ? '\\\\.\\pipe\\helm-gone' : '/tmp/helm-gone.sock'
    const none = await run(['guard-hook', 'http://127.0.0.1:1/t/claude/c', '--socket', gone], {}, '{}')
    expect(none.status).toBe(2)
  })
  it('falls back to the port when the socket is gone', async () => {
    const { url, seen } = await start(() => ({ ok: true, result: { text: 'by the port' } }))
    const gone = process.platform === 'win32' ? '\\\\.\\pipe\\helm-gone' : '/tmp/helm-gone.sock'
    const r = await run(['knowledge', 'list'], { HELM_KNOWLEDGE_URL: url, HELM_KNOWLEDGE_TOKEN: 't', HELM_KNOWLEDGE_CHAT: 'c', HELM_KNOWLEDGE_SOCKET: gone })
    expect(r.stdout).toContain('by the port')
    expect(seen.n).toBe(1)
  })
})
