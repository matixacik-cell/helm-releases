import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LiveTrace, timingLog } from './timing'

it('retains the last 2,000 numeric timings and masks an endpoint used as a model name', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'helm-clock-'))
  try {
    const id = randomUUID()
    const trace = new LiveTrace(id, 'https://example.invalid/private', timingLog(dir))
    for (let at = 1; at <= 2003; at++) trace.mark('first_token', 'brain', at)
    await vi.waitFor(async () => {
      const rows = (await readFile(join(dir, 'live-timing.log'), 'utf8')).trim().split('\n')
      expect(rows).toHaveLength(2000)
      expect(rows[0]?.split(' ').slice(0, 5)).toEqual([id, 'brain', 'custom', 'first_token', '4'])
      expect(rows.at(-1)).toContain('first_token 2003 ')
      expect(rows.join(' ')).not.toContain('private')
    })
  } finally { await rm(dir, { recursive: true, force: true }) }
})
