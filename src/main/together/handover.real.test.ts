/**
 * The short-code handover against the REAL Supabase project (skipped unless asked), logging what crosses
 * each socket: event names only, never a code, a key or a room's name.
 *
 *   HELM_TOGETHER_REAL=1 HELM_TOGETHER_URL=... HELM_TOGETHER_KEY=... node scripts/safe-run.mjs npx vitest run --config config/vitest.config.mts src/main/together/handover.real.test.ts
 *
 * Knobs: HELM_HANDOVER_SCENARIOS=fresh,settled,restart,link, HELM_HANDOVER_RUNS, HELM_HANDOVER_ASK_MS,
 * HELM_HANDOVER_SETTLE_MS, HELM_HANDOVER_VERBOSE=1 (every message), HELM_HANDOVER_LOG=<file>.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { WebSocketFactory, WebSocketLike } from './realtime'
import { TogetherService } from './service'

const url = process.env.HELM_TOGETHER_URL ?? ''
const key = process.env.HELM_TOGETHER_KEY ?? ''
const out = (line: string) => (process.env.HELM_HANDOVER_LOG ? appendFileSync(process.env.HELM_HANDOVER_LOG, `${line}\n`) : console.log(line))
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

interface Line {
  at: number
  who: string
  dir: '>' | '<'
  room: string
  event: string
  detail: string
}

function logged(who: string, lines: Line[], t0: number): WebSocketFactory {
  const note = (dir: '>' | '<', raw: unknown) => {
    let m: { topic?: string; event?: string; payload?: Record<string, unknown>; ref?: unknown; join_ref?: unknown }
    try {
      m = JSON.parse(String(raw))
    } catch {
      return
    }
    const t = m.topic ?? ''
    const room = t === 'phoenix' ? 'phoenix' : t.startsWith('realtime:helm-short-') ? 'short' : t.startsWith('realtime:helm-') ? 'room' : 'other'
    if (room === 'phoenix') return
    const p = m.payload ?? {}
    const response = p.response as Record<string, unknown> | undefined
    const reason = typeof response?.reason === 'string' ? ` reason=${response.reason}` : ''
    const name = typeof p.event === 'string' ? ` ${p.event}` : ''
    const status = typeof p.status === 'string' ? ` ${p.status}` : ''
    lines.push({ at: Date.now() - t0, who, dir, room, event: m.event ?? '?', detail: `${name}${status}${reason} ref=${m.ref ?? '-'} join=${m.join_ref ?? '-'}` })
  }
  return (u) => {
    const ws = new WebSocket(u) as unknown as WebSocketLike
    const wrap: WebSocketLike = {
      get readyState() {
        return ws.readyState
      },
      send: (d) => {
        note('>', d)
        ws.send(d)
      },
      close: (c, r) => ws.close(c, r),
      get onopen() {
        return ws.onopen
      },
      set onopen(f) {
        ws.onopen = f
      },
      get onclose() {
        return ws.onclose
      },
      set onclose(f) {
        ws.onclose = f
      },
      get onerror() {
        return ws.onerror
      },
      set onerror(f) {
        ws.onerror = f
      },
      get onmessage() {
        return ws.onmessage
      },
      set onmessage(f) {
        ws.onmessage = f ? (ev) => (note('<', ev.data), f(ev)) : null
      }
    }
    return wrap
  }
}

const SCENARIOS = (process.env.HELM_HANDOVER_SCENARIOS ?? 'fresh').split(',')
const RUNS = Number(process.env.HELM_HANDOVER_RUNS ?? 1)
const ASK_MS = Number(process.env.HELM_HANDOVER_ASK_MS ?? 20_000)
const SETTLE_MS = Number(process.env.HELM_HANDOVER_SETTLE_MS ?? 3000)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function makeRepo(dir: string, name: string): string {
  const remote = join(dir, `${name}.git`)
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  const repo = join(dir, 'morgan', name)
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Morgan')
  git(repo, 'config', 'user.email', 'morgan@example.com')
  writeFileSync(join(repo, 'a.txt'), 'hi\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'first')
  git(repo, 'remote', 'add', 'origin', remote)
  return repo
}

async function once(scenario: string, verbose: boolean): Promise<boolean> {
  const dir = mkdtempSync(join(tmpdir(), 'helm-handover-real-'))
  const lines: Line[] = []
  const t0 = Date.now()
  const service = (who: string, name: string) =>
    new TogetherService({
      dataDir: join(dir, `${who}-data`),
      projectsDir: () => join(dir, `${who}-home`, 'Projects'),
      realtime: { url, key },
      name: () => name,
      chats: { requestOf: () => undefined },
      push: () => undefined,
      syncIntervalMs: 60_000,
      askMs: ASK_MS,
      socketFactory: logged(who, lines, t0)
    })
  let A = service('owner', 'Morgan')
  const B = service('joiner', 'Parker')
  let joined = false
  let outcome = ''
  try {
    await A.start()
    await B.start()
    if (scenario === 'settled') {
      // The socket is already up (another shared project): the probe's join is acknowledged before it leaves.
      await A.share({ workspace: makeRepo(dir, 'other') })
      await sleep(1500)
    }
    const share = await A.share({ workspace: makeRepo(dir, 'site') })
    if (scenario === 'restart') {
      await sleep(500)
      await A.stop()
      A = service('owner', 'Morgan')
      await A.start()
    }
    await sleep(SETTLE_MS)
    const askAt = Date.now() - t0
    outcome = await B.join({ code: scenario === 'link' ? share.link : share.code }).then(
      () => ((joined = true), `JOINED after ${Date.now() - t0 - askAt} ms`),
      (e: Error) => `FAILED after ${Date.now() - t0 - askAt} ms: ${e.message.slice(0, 80)}`
    )
  } finally {
    const owner = lines.filter((l) => l.who === 'owner' && l.room === 'short')
    const joins = owner.filter((l) => l.dir === '>' && l.event === 'phx_join').length
    const leaves = owner.filter((l) => l.dir === '>' && l.event === 'phx_leave').length
    const closes = owner.filter((l) => l.dir === '<' && l.event === 'phx_close').length
    const asks = owner.filter((l) => l.dir === '<' && l.detail.startsWith(' ask')).length
    const answers = owner.filter((l) => l.dir === '>' && l.detail.startsWith(' answer')).length
    out(`[${scenario}] ${outcome} | owner short-room: joins=${joins} leaves=${leaves} closes=${closes} asks-heard=${asks} answers-sent=${answers}`)
    if (verbose) for (const l of lines) out(`${String(l.at).padStart(6)} ${l.who.padEnd(6)} ${l.dir} ${l.room.padEnd(5)} ${l.event}${l.detail}`)
    await A.stop()
    await B.stop()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  return joined
}

describe.skipIf(process.env.HELM_TOGETHER_REAL !== '1')('Short-code handover over the REAL channel', () => {
  for (const scenario of SCENARIOS) {
    it(`${scenario}: owner shares, a friend joins with the short code (${RUNS}x)`, async () => {
      let ok = 0
      for (let i = 0; i < RUNS; i++) if (await once(scenario, process.env.HELM_HANDOVER_VERBOSE === '1')) ok++
      out(`[${scenario}] ${ok}/${RUNS} joined`)
      expect(ok).toBe(RUNS)
    }, 40_000 * RUNS)
  }
})
