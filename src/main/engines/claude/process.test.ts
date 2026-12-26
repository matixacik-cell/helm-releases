/**
 * Real child processes (a stand-in shell script, never the real claude):
 * dispose must leave no process behind, even one that ignores SIGTERM and
 * has started a command of its own.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createClaudeEngine } from './index'
import { EventLog } from './test-helpers'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'helm-claude-proc-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

it('dispose kills the CLI and the command it was running (no orphans)', async () => {
  const script = join(dir, 'stubborn-claude.sh')
  writeFileSync(
    script,
    `#!/bin/sh\ntrap '' TERM\nsleep 60 &\necho "$$ $!" > "${dir}/pids"\nwait\n`
  )
  chmodSync(script, 0o755)
  const engine = createClaudeEngine({ claudePath: script, sourceEnv: { HOME: dir }, stopGraceMs: 100 })
  const log = new EventLog()
  const chat = await engine.startChat({ chatId: 'p1', projectDir: dir, access: 'full' }, log.emit)
  const sending = chat.send({ text: 'hi' })

  const pidFile = join(dir, 'pids')
  const ready = () => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim().includes(' ')
  for (let i = 0; i < 1000 && !ready(); i++) await new Promise((r) => setTimeout(r, 10))
  const [cliPid, sleepPid] = readFileSync(pidFile, 'utf8').trim().split(' ').map(Number) as [number, number]
  expect(alive(cliPid)).toBe(true)
  expect(alive(sleepPid)).toBe(true)

  await chat.dispose()
  await sending
  await new Promise((r) => setTimeout(r, 50))
  expect(alive(cliPid)).toBe(false)
  expect(alive(sleepPid)).toBe(false)
  expect(log.of('turn-done').map((e) => e.reason)).toEqual(['cancelled'])
}, 20_000)
