import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_WINDOW, firstWindow, fitWindow, MIN_WINDOW, minimumWindow, parseSavedWindow, readSavedWindow, WINDOW_EDITION, writeSavedWindow } from './window-size'
import { nextZoomLevel, zoomKey } from './window-zoom'

const dirs: string[] = []
const scratch = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'helm-window-'))
  dirs.push(d)
  return join(d, 'window.json')
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const screen = { x: 0, y: 33, width: 1728, height: 1084 }

describe('window size', () => {
  it('opens at 1320 x 800 in the middle, never under 720 x 540', () => {
    expect(DEFAULT_WINDOW).toEqual({ width: 1320, height: 800 })
    expect(MIN_WINDOW).toEqual({ width: 720, height: 540 })
    expect(firstWindow(null, screen)).toEqual({ x: 204, y: 175, width: 1320, height: 800 })
    expect(minimumWindow(screen)).toEqual({ width: 720, height: 540 })
    expect(minimumWindow({ x: 0, y: 0, width: 640, height: 480 })).toEqual({ width: 640, height: 480 })
    expect(firstWindow(null, { x: 0, y: 0, width: 1024, height: 700 })).toEqual({ x: 0, y: 0, width: 1024, height: 700 })
  })

  it('a size from before this version is replaced once, then the user\'s own size is kept', () => {
    const file = scratch()
    expect(readSavedWindow(file)).toBeNull()
    writeFileSync(file, JSON.stringify({ x: 10, y: 40, width: 1430, height: 900 }))
    expect(readSavedWindow(file)).toBeNull()
    expect(firstWindow(readSavedWindow(file), screen)).toMatchObject(DEFAULT_WINDOW)
    writeSavedWindow(file, { x: 120, y: 90, width: 962, height: 835, maximized: false })
    for (let start = 0; start < 2; start++) expect(firstWindow(readSavedWindow(file), screen)).toEqual({ x: 120, y: 90, width: 962, height: 835 })
  })

  it('a broken file, a too small size and a display that went away', () => {
    expect(parseSavedWindow('{')).toBeNull()
    expect(parseSavedWindow('null')).toBeNull()
    expect(parseSavedWindow(JSON.stringify({ edition: WINDOW_EDITION, x: 0, y: 0, width: 'big', height: 1 }))).toBeNull()
    expect(parseSavedWindow(JSON.stringify({ edition: WINDOW_EDITION, x: 1, y: 2, width: 100, height: 100 }))).toEqual({ x: 1, y: 2, width: 720, height: 540, maximized: false })
    expect(fitWindow({ x: 4000, y: -500, width: 900, height: 700 }, screen)).toEqual({ x: 828, y: 33, width: 900, height: 700 })
  })
})

describe('window zoom', () => {
  const key = (over: object) => ({ type: 'keyDown', key: '', code: '', meta: true, control: false, alt: false, ...over })
  it('half a level at a time, three levels at most, 0 is actual size', () => {
    expect(nextZoomLevel(0, 'in')).toBe(0.5)
    expect(nextZoomLevel(3, 'in')).toBe(3)
    expect(nextZoomLevel(-3, 'out')).toBe(-3)
    expect(nextZoomLevel(2, 'reset')).toBe(0)
  })
  it('command plus, minus and zero on the Mac, control on Windows, nothing else', () => {
    expect(zoomKey(key({ key: '=', code: 'Equal' }), true)).toBe('in')
    expect(zoomKey(key({ key: '+', code: 'NumpadAdd' }), true)).toBe('in')
    expect(zoomKey(key({ key: '-', code: 'Minus' }), true)).toBe('out')
    expect(zoomKey(key({ key: '0', code: 'Digit0' }), true)).toBe('reset')
    expect(zoomKey(key({ key: '0', code: 'Digit0' }), false)).toBeNull()
    expect(zoomKey(key({ key: '0', code: 'Digit0', meta: false, control: true }), false)).toBe('reset')
    expect(zoomKey(key({ key: '0', code: 'Digit0', alt: true }), true)).toBeNull()
    expect(zoomKey(key({ key: 'k', code: 'KeyK' }), true)).toBeNull()
  })
})
