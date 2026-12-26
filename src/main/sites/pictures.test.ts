import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SitePicture } from '../../shared/sites'
import { changedAt, detectSite, findSites } from './detect'
import { mayLoad, SitePictures, type TakePicture } from './pictures'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'helm-site-pictures-test-')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))

const at = (file: string, ms: number) => utimesSync(file, new Date(ms), new Date(ms))
function site(name: string, files: Record<string, string>, ms = 1_000_000_000_000): string {
  const dir = join(root, name)
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
    at(join(dir, rel), ms)
  }
  return dir
}
function setup(take: TakePicture, runs: Record<string, string> = {}) {
  const sent: SitePicture[] = []
  let now = 1
  const dir = join(root, 'cache')
  const make = () => new SitePictures({ dir, take, runningUrl: (id) => runs[id] ?? null, emit: (p) => sent.push(p), now: () => now })
  return { sent, dir, make, runs, tick: (ms: number) => { now += ms } }
}

describe('when a site last changed', () => {
  it('is its newest own file: never packages, builds, hidden files or logs', async () => {
    const dir = site('a', { 'index.html': 'x', 'css/site.css': 'x' })
    at(join(dir, 'css/site.css'), 1_500_000_000_000)
    for (const noise of ['node_modules/p/i.js', 'dist/i.js', '.DS_Store', 'dev.log']) site('a', { [noise]: 'x' }, 1_700_000_000_000)
    expect(await changedAt(dir)).toBe(1_500_000_000_000)
    expect((await findSites([dir]))[0]?.updatedAt).toBe(1_500_000_000_000)
  })
})

describe('site pictures', () => {
  it('takes a plain HTML site from its own files, keeps it, and takes it again only when the site changed', async () => {
    const dir = site('html', { 'index.html': '<h1>one</h1>' })
    const seen: string[] = []
    const take = vi.fn(async (url: string) => { seen.push(await (await fetch(url)).text()); return Buffer.from(`shot ${seen.length}`) })
    const s = setup(take)
    const pictures = s.make()
    expect(await pictures.get(dir)).toBeNull()
    await vi.waitFor(() => expect(s.sent).toHaveLength(1))
    expect(seen[0]).toContain('one')
    // The next Helm finds it on disk.
    const next = s.make()
    expect((await next.get(dir))?.src).toBe(s.sent[0]!.src)
    expect(take).toHaveBeenCalledTimes(1)
    writeFileSync(join(dir, 'index.html'), '<h1>two</h1>')
    expect((await next.get(dir))?.src).toBe(s.sent[0]!.src)
    await vi.waitFor(() => expect(s.sent).toHaveLength(2))
    expect(seen[1]).toContain('two')
    expect(readdirSync(s.dir)).toHaveLength(1)
    // The address it was served at is gone.
    await expect(fetch(take.mock.calls[0]![0])).rejects.toThrow()
  })

  it('photographs a dev server only while it runs, and never starts one', async () => {
    const dir = site('vite', { 'package.json': JSON.stringify({ name: 'v', scripts: { dev: 'vite' }, devDependencies: { vite: '8' } }) })
    const take = vi.fn(async () => Buffer.from('x'))
    const s = setup(take)
    const pictures = s.make()
    await pictures.get(dir)
    expect(take).not.toHaveBeenCalled()
    s.runs[(await detectSite(dir))!.id] = 'http://localhost:5173/'
    await pictures.get(dir)
    await vi.waitFor(() => expect(s.sent).toHaveLength(1))
    expect(take).toHaveBeenCalledWith('http://localhost:5173/', expect.anything())
  })

  it('takes one at a time, and leaves a site that fails alone for a while', async () => {
    let open = 0
    let most = 0
    const take = vi.fn(async () => {
      most = Math.max(most, ++open)
      await new Promise((r) => setTimeout(r, 10))
      open--
      return null
    })
    const s = setup(take)
    const pictures = s.make()
    const dirs = ['a', 'b', 'c'].map((name) => site(name, { 'index.html': name }))
    await Promise.all(dirs.map((d) => pictures.get(d)))
    await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(3))
    await vi.waitFor(() => expect(open).toBe(0))
    expect(most).toBe(1)
    await new Promise((r) => setTimeout(r, 20))
    await pictures.get(dirs[0]!)
    await new Promise((r) => setTimeout(r, 20))
    expect(take).toHaveBeenCalledTimes(3)
    s.tick(61_000)
    await pictures.get(dirs[0]!)
    await vi.waitFor(() => expect(take).toHaveBeenCalledTimes(4))
    expect(s.sent).toHaveLength(0)
  })
})

describe('what a photographed page may load', () => {
  it('its own address only', () => {
    const host = '127.0.0.1:4100'
    for (const ok of ['http://127.0.0.1:4100/a.css', 'ws://127.0.0.1:4100/', 'data:image/png;base64,AA', 'blob:http://127.0.0.1:4100/x']) expect(mayLoad(ok, host)).toBe(true)
    for (const no of ['http://127.0.0.1:4101/', 'https://fonts.example.com/a.css', 'file:///etc/hosts', 'nonsense']) expect(mayLoad(no, host)).toBe(false)
  })
})
