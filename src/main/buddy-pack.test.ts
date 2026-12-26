import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BuddyPackFolder, heroFolder } from './buddy-pack'

const circle = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#102030"/></svg>'
const manifest = { name: ' ZZ-TEST shapes ', default: 'round', box: [1, 1, 8, 8], colors: { '#102030': 'line', '#FFFFFF': 'glow', red: 'line', '#000000': 'nothing' }, poses: { round: 'round.svg' } }
let profile: string
let dir: string
const discard = (path: string) => rm(path, { recursive: true })
const HERO = join(process.cwd(), 'build', 'hero')
const load = async () => (await new BuddyPackFolder(profile, null, discard).load()).own
const write = (over: object = {}) => writeFileSync(join(dir, 'pack.json'), JSON.stringify({ ...manifest, ...over }))

beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), 'ZZ-TEST-buddy-pack-'))
  dir = join(profile, 'buddy')
  mkdirSync(dir)
  writeFileSync(join(dir, 'round.svg'), circle)
  write()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
  rmSync(profile, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('reads the name, box, known colours and poses', async () => {
  expect(await load()).toEqual({ name: 'ZZ-TEST shapes', default: 'round', box: [1, 1, 8, 8], colors: { '#102030': 'line', '#ffffff': 'glow' }, poses: { round: circle } })
})

it('counts a missing, broken or empty pack as none', async () => {
  write({ box: [0, 0, 0, 8] })
  expect(await load()).toBeNull()
  write({ poses: {} })
  expect(await load()).toBeNull()
  writeFileSync(join(dir, 'pack.json'), '{')
  expect(await load()).toBeNull()
  rmSync(dir, { recursive: true })
  expect(await load()).toBeNull()
})

it('reads only plain SVG files that sit in the folder', async () => {
  const outside = join(profile, 'outside.svg')
  writeFileSync(outside, circle)
  symlinkSync(outside, join(dir, 'link.svg'))
  writeFileSync(join(dir, 'huge.svg'), ' '.repeat(256 * 1024 + 1))
  write({ default: 'gone', poses: { up: '../outside.svg', full: outside, link: 'link.svg', huge: 'huge.svg', page: 'pack.json', gone: 'gone.svg', round: 'round.svg' } })
  const pack = await load()
  expect(Object.keys(pack!.poses)).toEqual(['round'])
  expect(pack!.default).toBe('round')
  rmSync(dir, { recursive: true })
  const elsewhere = join(profile, 'elsewhere')
  mkdirSync(elsewhere)
  symlinkSync(elsewhere, dir)
  expect(await load()).toBeNull()
})

it('removes the folder and nothing else', async () => {
  const picture = join(profile, 'buddy.svg')
  writeFileSync(picture, circle)
  const folder = new BuddyPackFolder(profile, HERO, discard)
  expect((await folder.load()).own).not.toBeNull()
  await folder.remove()
  const after = await folder.load()
  expect(after.own).toBeNull()
  expect(after.hero?.poses.classic).toContain('<svg')
  expect(existsSync(dir)).toBe(false)
  expect(existsSync(picture)).toBe(true)
})

it('finds the hero in the app and in the source folder, and reads every pose of it', async () => {
  expect(heroFolder({ packaged: true, resourcesPath: '/r', appPath: '/a' })).toBe(join('/r', 'hero'))
  const dir = heroFolder({ packaged: false, resourcesPath: '/r', appPath: process.cwd() })
  const { hero } = await new BuddyPackFolder(join(profile, 'fresh'), dir, discard).load()
  const listed = JSON.parse(readFileSync(join(HERO, 'pack.json'), 'utf8')).poses
  expect(Object.keys(hero!.poses)).toEqual(Object.keys(listed))
  expect(readdirSync(HERO).filter((f) => f !== 'pack.json').sort()).toEqual(Object.values(listed).sort())
})

it('reads the hero with the same checks as a pack of your own', async () => {
  const hero = join(profile, 'hero')
  mkdirSync(hero)
  writeFileSync(join(hero, 'round.svg'), circle)
  writeFileSync(join(hero, 'huge.svg'), ' '.repeat(256 * 1024 + 1))
  writeFileSync(join(hero, 'pack.json'), JSON.stringify({ ...manifest, poses: { huge: 'huge.svg', up: '../outside.svg', round: 'round.svg' } }))
  expect(Object.keys((await new BuddyPackFolder(profile, hero, discard).load()).hero!.poses)).toEqual(['round'])
})
