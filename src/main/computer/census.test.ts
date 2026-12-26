import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { InProcessHelper } from './helper'
import { writeCensus } from './census'

it('only calls census and persists numbers, flags, source and app names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'helm-census-'))
  try {
    const handle = vi.fn(async () => ({ ok: true, result: {
      text: 'private', scanMs: 1, indexMs: 2, accessibility: true,
      apps: [{ name: '/private/Discord', found: true, source: 'windows', windows: 1, title: 'private',
        beforeControls: 0, afterControls: 45, webAreas: 2, emptyWebAreas: 1, askMs: 12, readMs: 'private', afterText: true, textMode: true },
        { name: 'Chrome', refused: true, found: true, source: 'list' },
        { name: 'Missing', found: false, source: 'private', error: 'private' }]
    } }))
    await writeCensus(new InProcessHelper({ handle, abortGen: 0, onEvent() {} }), dir)
    expect(handle).toHaveBeenCalledTimes(1)
    expect(handle).toHaveBeenCalledWith(expect.objectContaining({ cmd: 'census' }), expect.anything())
    const file = readFileSync(join(dir, 'computer-census.json'), 'utf8')
    expect(file).not.toContain('private')
    expect(JSON.parse(file).apps).toMatchObject([
      { name: 'Discord', found: true, source: 'windows', beforeControls: 0, afterControls: 45, webAreas: 2, emptyWebAreas: 1, askMs: 12 },
      { name: 'Chrome', refused: true, found: true, source: 'list' },
      { name: 'Missing', found: false, source: 'none' }
    ])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
