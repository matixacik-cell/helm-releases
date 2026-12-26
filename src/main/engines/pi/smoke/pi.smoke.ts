/**
 * LIVE smoke run: one real 1-turn DeepSeek chat through the real Pi binary and
 * the configured gateway, in a scratch folder with a temp agent dir (never ~/.pi). Prints
 * every mapped EngineEvent. Needs Tailscale on and DEEPSEEK_GATE_TOKEN in env
 * (the environment only). The token is never printed.
 *
 *   npm run smoke:pi
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { createPiEngine, type PiChat } from '../index'
import { refusal } from '../../../../../scripts/lib/safe-run.mjs'

// The no-real-files rule: a real model with a real shell only ever runs caged; the token comes from the environment.
const refused = refusal({ env: process.env, realModel: true })
if (refused) throw new Error(`REFUSED by the no-real-files rule: ${refused}`)

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...filesUnder(p))
    else out.push(p)
  }
  return out
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

it('live: one DeepSeek turn through Pi', async () => {
  const token = process.env.DEEPSEEK_GATE_TOKEN ?? ''
  expect(token, 'DEEPSEEK_GATE_TOKEN missing (load the env file first)').not.toBe('')
  const hide = (s: string) => s.split(token).join('[TOKEN]')
  const log = (s: string) => console.log(hide(s))

  const piHome = join(homedir(), '.pi')
  const piHomeMtime = existsSync(piHome) ? statSync(piHome).mtimeMs : undefined

  const base = mkdtempSync(join(tmpdir(), 'helm-pi-smoke-'))
  const project = join(base, 'project')
  const agentDir = join(base, 'userData', 'pi-agent')
  mkdirSync(project)
  writeFileSync(join(project, 'index.html'), '<html><body><h1>Hello from the Tinihero smoke test</h1></body></html>\n')
  writeFileSync(join(project, 'CLAUDE.md'), '# Smoke project\nThis folder is a throwaway test.\n')

  const engine = createPiEngine({ agentDir })
  const t0 = Date.now()
  const health = await engine.health()
  log(`health: ${JSON.stringify(health)} (${Date.now() - t0} ms)`)
  expect(health.ok).toBe(true)

  const events: EngineEvent[] = []
  const chat = await engine.startChat(
    { chatId: `smoke-${Date.now()}`, projectDir: project, access: 'full' },
    (e) => {
      events.push(e)
      const t = ((Date.now() - t0) / 1000).toFixed(2)
      log(`${t}s ${JSON.stringify(e)}`)
    }
  )
  const pid = (chat as PiChat).pid
  log(`pi child pid: ${pid}, sessionId: ${chat.sessionId}`)

  await chat.send({
    text: 'Read index.html with the read tool, then tell me the h1 text in under 12 words.'
  })

  await chat.dispose()
  await new Promise((r) => setTimeout(r, 200))
  const stillAlive = pid !== undefined && alive(pid)
  log(`after dispose: pid ${pid} alive=${stillAlive}`)

  // Token must not appear in anything Helm wrote or emitted.
  const written = filesUnder(base)
  const leaks = written.filter((f) => readFileSync(f).includes(token))
  const eventLeak = JSON.stringify(events).includes(token)
  log(`files written under scratch: ${written.length}; files containing the token: ${leaks.length}; events containing token: ${eventLeak}`)
  const piHomeAfter = existsSync(piHome) ? statSync(piHome).mtimeMs : undefined
  log(`~/.pi untouched: ${piHomeMtime === piHomeAfter}`)

  const turnDones = events.filter((e) => e.type === 'turn-done')
  log(
    `summary: ${events.length} events; types=${[...new Set(events.map((e) => e.type))].join(',')}; turn-done=${JSON.stringify(turnDones)}`
  )

  rmSync(base, { recursive: true, force: true })

  expect(turnDones).toHaveLength(1)
  expect(turnDones[0]).toMatchObject({ reason: 'complete' })
  expect(events.some((e) => e.type === 'message-done')).toBe(true)
  expect(events.some((e) => e.type === 'tool-start')).toBe(true)
  expect(stillAlive).toBe(false)
  expect(leaks).toEqual([])
  expect(eventLeak).toBe(false)
  expect(piHomeMtime).toBe(piHomeAfter)
})
