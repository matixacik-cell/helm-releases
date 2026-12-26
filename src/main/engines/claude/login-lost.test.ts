/**
 * `claude auth status` reads only what is saved on this computer, so a login that was cancelled elsewhere still counts
 * as connected. The first message then gets a clear "log in again", not the server's own words. Fake children.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createClaudeEngine } from './index'
import { EventLog, FakeChild, fakeSpawner } from './test-helpers'

it.each([
  ['Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has been revoked."}}', { message: 'Claude needs you to log in again.', loginAgain: 'claude' }],
  ['Invalid API key · Please run /login', { message: 'Claude needs you to log in again.', loginAgain: 'claude' }],
  ['API Error: 529 Overloaded', { message: 'API Error: 529 Overloaded' }]
])('%s', async (result, error) => {
  const projectDir = mkdtempSync(join(tmpdir(), 'helm-claude-login-lost-'))
  const child = new FakeChild()
  const write = child.stdin.write.bind(child.stdin)
  child.stdin.write = ((chunk: string, ...rest: []) => {
    const ok = write(chunk, ...rest)
    if (chunk.includes('"type":"user"')) void child.play([JSON.stringify({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, session_id: 's1', result, usage: {}, modelUsage: {} })])
    return ok
  }) as typeof child.stdin.write
  const engine = createClaudeEngine({ spawn: fakeSpawner([child]).spawn, claudePath: '/fake/claude', sourceEnv: {}, stopGraceMs: 20, exitFlushMs: 20, interruptTimeoutMs: 50 })
  const log = new EventLog()
  const chat = await engine.startChat({ chatId: 'c1', projectDir, access: 'full' }, log.emit)
  await chat.send({ text: 'hello' })
  expect(log.of('error')).toEqual([{ type: 'error', chatId: 'c1', ...error }])
  rmSync(projectDir, { recursive: true, force: true })
})
