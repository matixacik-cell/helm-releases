import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { normalizeSettings } from '@shared/settings'
import { BuddyPicture } from './buddy-picture'

const icon = fileURLToPath(new URL('../../build/icon.png', import.meta.url))
const svg = fileURLToPath(new URL('../../build/icon.svg', import.meta.url))
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-buddy-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it('offers the supported pictures, copies the chosen bytes and removes only the local copy', async () => {
  const buddy = new BuddyPicture(dir, '')
  const source = join(dir, 'original.PNG')
  copyFileSync(icon, source)
  const picked = await buddy.choose(async (extensions) => {
    expect(extensions).toEqual(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'])
    return source
  })
  expect(picked?.url).toBe('data:image/png;base64,' + readFileSync(icon, 'base64'))
  expect(await buddy.load()).toBeNull()
  expect(await buddy.finish(picked!.id, true)).toBe('buddy.png')
  unlinkSync(source)
  expect(await new BuddyPicture(dir, 'buddy.png').load()).toBe(picked?.url)
  const next = await buddy.choose(async () => svg)
  await buddy.finish(next!.id, true)
  expect(existsSync(join(dir, 'buddy.png'))).toBe(false)
  expect(await buddy.load()).toBe('data:image/svg+xml;base64,' + readFileSync(svg, 'base64'))
  await buddy.remove()
  expect(await new BuddyPicture(dir, '').load()).toBeNull()
  expect(existsSync(svg)).toBe(true)
})

it('finds a drop-in on startup without allowing another path or a symlink', async () => {
  expect(normalizeSettings({ appearance: { buddyPicture: icon } }).appearance.buddyPicture).toBe('')
  const path = join(dir, 'buddy.png')
  symlinkSync(icon, path)
  expect(await new BuddyPicture(dir, '').load()).toBeNull()
  unlinkSync(path)
  copyFileSync(icon, path)
  const buddy = new BuddyPicture(dir, '')
  expect(buddy.current).toBe('buddy.png')
  expect(await buddy.load()).toBe('data:image/png;base64,' + readFileSync(icon, 'base64'))
  await buddy.remove()
  expect(existsSync(path)).toBe(false)
})

it('keeps the previous picture on cancel, unreadable, oversized and failed decode', async () => {
  copyFileSync(icon, join(dir, 'buddy.png'))
  const buddy = new BuddyPicture(dir, '')
  const before = await buddy.load()
  const file = join(dir, 'bad.png')
  expect(await buddy.choose(async () => undefined)).toBeNull()
  await expect(buddy.choose(async () => file)).rejects.toThrow()
  writeFileSync(file, 'broken')
  const bad = await buddy.choose(async () => file)
  await buddy.finish(bad!.id, false)
  await expect(buddy.finish(bad!.id, true)).rejects.toThrow()
  truncateSync(file, 10 * 1024 * 1024 + 1)
  await expect(buddy.choose(async () => file)).rejects.toThrow()
  expect(await buddy.load()).toBe(before)
})
