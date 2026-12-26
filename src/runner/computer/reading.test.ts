/**
 * A dot reading a long page on its own computer, with a real Chromium (headless, a scratch profile):
 * the user's dot read a cinema's program a screen at a time, slowly. Now it opens the
 * page without waiting for a slow tracker, reads all of it in one step, scrolls a whole screen and
 * looks through small JPEGs. Timings of the whole task: scripts/bench-dot-reading.mjs.
 *
 * Needs a Chromium: HELM_TEST_CHROMIUM, or Playwright's (`npx playwright-core install chromium`).
 * Without one these tests are skipped.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DotComputer } from './computer'

function findChromium(): string | null {
  if (process.env.HELM_TEST_CHROMIUM) return existsSync(process.env.HELM_TEST_CHROMIUM) ? process.env.HELM_TEST_CHROMIUM : null
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), 'Library', 'Caches', 'ms-playwright')
  try {
    for (const d of readdirSync(base).filter((n) => /^chromium-\d+$/.test(n)).sort().reverse()) {
      for (const p of [
        join(base, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        join(base, d, 'chrome-linux64', 'chrome')
      ])
        if (existsSync(p)) return p
    }
  } catch {
    // none
  }
  return null
}

const CHROMIUM = findChromium()
const TRACKER_MS = 4000

/** A hundred films, the last one with the latest showing, and a tracker pixel that takes 4 s (the load event waits for it). */
function program(): string {
  const films = Array.from({ length: 100 }, (_, i) =>
    `<article style="height:300px"><h2>Film number ${i}</h2><p>A long night in a small town, in a new restoration with an introduction by the director.</p><a href="/book?${i}">19:${String(i % 60).padStart(2, '0')}</a></article>`)
  return `<!doctype html><title>What's on</title><body style="margin:0;font:16px sans-serif">${films.join('')}
    <article><h2>Midnight Lanterns</h2><a href="/book?last">23:45</a></article><img src="/pixel.gif" width="1" height="1" alt=""></body>`
}

describe.skipIf(!CHROMIUM)('a dot reads a long page fast (real Chromium)', () => {
  let site: Server
  let url = ''
  let dir = ''
  let computer: DotComputer

  beforeAll(async () => {
    site = createServer((req, res) => {
      if (req.url === '/pixel.gif') {
        setTimeout(() => res.writeHead(200, { 'content-type': 'image/gif' }).end(Buffer.from('R0lGODlhAQABAAAAACw=', 'base64')), TRACKER_MS)
        return
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(program())
    })
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', r))
    url = `http://127.0.0.1:${(site.address() as { port: number }).port}/whats-on`
    dir = mkdtempSync(join(tmpdir(), 'helm-dot-reading-'))
    computer = new DotComputer({ dotId: 'reader', profile: join(dir, 'profile'), chromium: CHROMIUM!, width: 1440, height: 900, log: () => undefined })
  }, 30_000)

  afterAll(async () => {
    computer?.stop()
    site?.close()
    await new Promise((r) => setTimeout(r, 300))
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('opens the page without waiting for a slow tracker, then reads all of it in one step', async () => {
    await computer.ensure()
    const started = Date.now()
    await computer.run({ name: 'navigate', url })
    expect(Date.now() - started).toBeLessThan(TRACKER_MS - 1000)
    const text = (await computer.run({ name: 'page_text' })) as { text: string; next: number | null; total: number }
    expect(text.next).toBeNull()
    expect(text.total).toBeGreaterThan(8000)
    expect(text.text).toContain('Film number 0')
    expect(text.text).toContain('Midnight Lanterns')
    expect(text.text).toContain('23:45')
  }, 30_000)

  it('scrolls a whole screen at a time, and a scroll can bring its picture along (a small JPEG)', async () => {
    const s = (await computer.run({ name: 'scroll', direction: 'down', screenshot: true })) as { scrollY: number; viewHeight: number; imageBase64: string; mimeType: string; width: number }
    expect(s.scrollY).toBeGreaterThanOrEqual(Math.round(s.viewHeight * 0.85))
    expect(s.mimeType).toBe('image/jpeg')
    expect(s.width).toBeLessThanOrEqual(1280)
    expect(Buffer.from(s.imageBase64, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8')
  }, 30_000)

  it('screenshots are small JPEGs of what is on screen', async () => {
    const shot = (await computer.run({ name: 'screenshot' })) as { imageBase64: string; mimeType: string; width: number; height: number }
    expect(shot).toMatchObject({ mimeType: 'image/jpeg', width: 1280, height: 800 })
    expect(Buffer.from(shot.imageBase64, 'base64').length).toBeLessThan(200_000)
  }, 30_000)

  it('a click still works as before (the latest showing)', async () => {
    const r = (await computer.run({ name: 'click', target: { text: '23:45' } })) as { navigated: boolean; url: string }
    expect(r.navigated).toBe(true)
    expect(r.url).toMatch(/\/book\?last$/)
  }, 30_000)
})
