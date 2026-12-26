import { describe, expect, it } from 'vitest'
import { PROGRAM_WAIT_MS, ProgramMissingError, isSpawnMissing, pauseBefore, whenProgramThere } from './program-wait'

/** A fake clock: sleeping only adds up the time. */
function clock() {
  const slept: number[] = []
  return { slept, sleep: async (ms: number) => void slept.push(ms), total: () => slept.reduce((a, b) => a + b, 0) }
}

describe('whenProgramThere (a program that is updating itself)', () => {
  it('missing, then there: found quietly after a few looks', async () => {
    const c = clock()
    let looks = 0
    const found = await whenProgramThere(() => (++looks < 4 ? null : '/opt/homebrew/bin/claude'), { sleep: c.sleep })
    expect(found).toBe('/opt/homebrew/bin/claude')
    expect(looks).toBe(4)
    expect(c.slept).toEqual([250, 500, 1_000])
  })

  it('a ProgramMissingError counts as missing too', async () => {
    const c = clock()
    let looks = 0
    const found = await whenProgramThere(async () => {
      if (++looks < 3) throw new ProgramMissingError('not there')
      return 'proc'
    }, { sleep: c.sleep })
    expect(found).toBe('proc')
  })

  it('never there: gives up after about 15 seconds with the last miss', async () => {
    const c = clock()
    await expect(whenProgramThere(() => Promise.reject(new ProgramMissingError('Claude Code is not installed')), { sleep: c.sleep })).rejects.toThrow('Claude Code is not installed')
    expect(c.total()).toBe(PROGRAM_WAIT_MS)
    const d = clock()
    expect(await whenProgramThere(() => null, { sleep: d.sleep })).toBeNull()
    expect(d.total()).toBe(PROGRAM_WAIT_MS)
  })

  it('any other error goes straight through (no waiting)', async () => {
    const c = clock()
    await expect(whenProgramThere(() => Promise.reject(new Error('the project folder does not exist')), { sleep: c.sleep })).rejects.toThrow('project folder')
    expect(c.slept).toEqual([])
  })

  it('stops looking once nobody needs it (Stop, chat closed)', async () => {
    const c = clock()
    let wanted = true
    let looks = 0
    const found = await whenProgramThere(() => {
      if (++looks === 2) wanted = false
      return null
    }, { sleep: c.sleep, still: () => wanted })
    expect(found).toBeNull()
    expect(looks).toBe(2)
  })

  it('waitMs 0 = look once', async () => {
    const c = clock()
    expect(await whenProgramThere(() => null, { waitMs: 0, sleep: c.sleep })).toBeNull()
    expect(c.slept).toEqual([])
  })

  it('pauses: 250 ms, 0.5 s, 1 s, then every 2 s', () => {
    expect([0, 1, 2, 3, 4, 9].map(pauseBefore)).toEqual([250, 500, 1_000, 2_000, 2_000, 2_000])
  })

  it('isSpawnMissing: only "no such file"', () => {
    expect(isSpawnMissing(Object.assign(new Error('spawn /opt/homebrew/bin/claude ENOENT'), { code: 'ENOENT' }))).toBe(true)
    expect(isSpawnMissing(Object.assign(new Error('EACCES'), { code: 'EACCES' }))).toBe(false)
    expect(isSpawnMissing(undefined)).toBe(false)
  })
})
