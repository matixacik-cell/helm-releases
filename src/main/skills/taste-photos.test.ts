/**
 * The regression test for the 53-minute freeze: Node's spawnSync with a large `input` can wait forever on
 * this macOS (reproduced with plain `cat`, about 1 call in 3,000), so photos.mjs must never pipe into ffmpeg
 * and must survive an ffmpeg that never ends. A stand-in ffmpeg on PATH never exits; the JPEG must still land.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const script = resolve(__dirname, '../../../skills/taste/scripts/photos.mjs')
const ID = 'm61713103' // a library frame fetched from Commons, no files on disk

describe.skipIf(process.platform === 'win32')('photos.mjs with an ffmpeg that never ends', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-photos-'))
    writeFileSync(join(dir, 'ffmpeg'), '#!/bin/sh\n[ "$1" = "-version" ] && exit 0\necho "$@" >> "$FFMPEG_LOG"\ncat > /dev/null\nexec sleep 600\n')
    chmodSync(join(dir, 'ffmpeg'), 0o755)
    // The downloads are faked: a small but real-looking JPEG, no network.
    writeFileSync(
      join(dir, 'stub.mjs'),
      `globalThis.fetch = async () => { const b = Buffer.alloc(40000, 7); b[0] = 0xff; b[1] = 0xd8; return new Response(b, { status: 200 }) }\n`
    )
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('finishes inside its limit with a usable JPEG, and never pipes', () => {
    const log = join(dir, 'ffmpeg.log')
    const started = Date.now()
    const r = spawnSync(process.execPath, ['--import', join(dir, 'stub.mjs'), script, 'fetch', ID, '--out', join(dir, 'site')], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 40_000,
      killSignal: 'SIGKILL',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TASTE_FFMPEG_TIMEOUT_MS: '1500', FFMPEG_LOG: log }
    })
    expect(r.error, r.stdout + r.stderr).toBeUndefined()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(Date.now() - started).toBeLessThan(35_000)
    const img = join(dir, 'site', 'assets', 'img')
    const jpegs = readdirSync(img).filter((f) => f.endsWith('.jpg'))
    expect(jpegs.length).toBeGreaterThan(0)
    expect(readFileSync(join(img, jpegs[0]!)).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    const calls = readFileSync(log, 'utf8')
    expect(calls).not.toMatch(/pipe:/)
    expect(calls).toMatch(/-nostdin/)
    expect(existsSync(join(img, 'credits.json'))).toBe(true)
  }, 45_000)
})
