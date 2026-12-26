import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { AppMaps, systemMap } from './find-map'

const dir = mkdtempSync(join(tmpdir(), 'helm-maps-'))
afterEach(() => { for (const f of readdirSync(dir)) rmSync(join(dir, f)) })
const sounds = { name: 'Sounds', rows: [['switch', 'Chime']] as [string, string][] }

it('keeps what it learned for the same version only', () => {
  new AppMaps(dir).learn('com.example.chat', '2.1', [sounds])
  expect(new AppMaps(dir).get('com.example.chat', '2.1')).toEqual([sounds])
  expect(new AppMaps(dir).get('com.example.chat', '2.2')).toEqual([])
  expect(new AppMaps(dir).get('com.example.chat')).toEqual([])
  expect(statSync(join(dir, 'com.example.chat.json')).mode & 0o777).toBe(0o600)
})

it('replaces a section that was read again and keeps the others', () => {
  const maps = new AppMaps(dir)
  maps.learn('com.example.chat', '2.1', [sounds, { name: 'Data', rows: [['switch', 'Backup']] }])
  maps.learn('com.example.chat', '2.1', [{ name: 'Sounds', rows: [['slider', 'Volume']], open: 'nothing to keep' }])
  expect(JSON.parse(readFileSync(join(dir, 'com.example.chat.json'), 'utf8')).parts).toEqual([
    { name: 'Data', rows: [['switch', 'Backup']] }, { name: 'Sounds', rows: [['slider', 'Volume']] }])
})

it('starts again from a broken file, and writes nowhere else', () => {
  writeFileSync(join(dir, 'com.example.chat.json'), '{"version":"2.1","parts":[{"name":7}]}')
  expect(new AppMaps(dir).get('com.example.chat', '2.1')).toEqual([])
  new AppMaps(dir).learn('../outside', '1', [sounds])
  expect(readdirSync(dir)).toEqual(['com.example.chat.json'])
})

it('takes the links of Windows Settings as they are', () => {
  expect(systemMap([{ id: 'ms-settings:mousetouchpad', name: 'Mouse', rows: [['Mouse pointer speed', '']] }], [])).toEqual([
    { name: 'Mouse', open: 'ms-settings:mousetouchpad', rows: [['setting', 'Mouse pointer speed', 'ms-settings:mousetouchpad']] }
  ])
})

it('gives every part of System Settings its direct link', () => {
  const map = systemMap([
    { id: 'com.apple.Battery-Settings.extension', name: 'PowerPreferences', rows: [['Low Power Mode', 'currentSource']] },
    { id: 'com.apple.Screen-Time-Settings.extension', name: 'Screen Time', rows: [['App limits', 'path=app-limits']] },
    { id: 'com.apple.Mouse-Settings.extension', name: 'Mouse', rows: [] }
  ], [{ name: 'Mouse', rows: [['slider', 'Tracking speed']] }])
  expect(map).toEqual([
    { name: 'Battery', open: 'x-apple.systempreferences:com.apple.Battery-Settings.extension', rows: [['setting', 'Low Power Mode', 'x-apple.systempreferences:com.apple.Battery-Settings.extension?currentSource']] },
    { name: 'Screen Time', open: 'x-apple.systempreferences:com.apple.Screen-Time-Settings.extension', rows: [['setting', 'App limits', 'x-apple.systempreferences:com.apple.Screen-Time-Settings.extension?path=app-limits']] },
    { name: 'Mouse', open: 'x-apple.systempreferences:com.apple.Mouse-Settings.extension', rows: [['slider', 'Tracking speed']] }
  ])
})
