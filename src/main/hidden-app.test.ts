import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
// @ts-expect-error a plain script helper, no types
import { watchMemory } from '../../scripts/lib/memory-watch.mjs'

const scripts = resolve(__dirname, '../../scripts')
const files = readdirSync(scripts, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.mjs'))

describe('the hidden test app', () => {
  it('is started by scripts/lib/hidden-app.mjs everywhere: it limits its frames and its memory', () => {
    const around = files.filter((f) => !f.endsWith('hidden-app.mjs')).filter((f) => {
      const text = readFileSync(join(scripts, f), 'utf8')
      return /_electron/.test(text) && !/_electron\b.*(from|import\()\s*'[./a-z]+\/hidden-app\.mjs'/.test(text)
    })
    expect(around).toEqual([])
  })

  it.runIf(process.platform === 'darwin')('is stopped above its memory limit, and the script says so', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    const watch = watchMemory(child, 5)
    const signal = await new Promise((done) => child.once('exit', (_code, s) => done(s)))
    expect(signal).toBe('SIGKILL')
    expect(watch.stoppedAt).toBeGreaterThan(5)
    expect(said.mock.calls.flat().join()).toMatch(/STOPPED: the hidden test Tinihero used \d+ MB of memory \(the limit is 5\)/)
    said.mockRestore()
  })
})
