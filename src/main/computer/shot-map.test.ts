import { describe, expect, it } from 'vitest'
import { inShot, isFrame, resized, shotFor, shotToScreen, type ShotGeometry } from './shot-map'

/**
 * A real Chrome window: the window was 1536x1006 points at 169,33 on
 * the user's 1728x1117 Retina display, and Helm's screenshot of it was 1280x838 pixels. The AI aimed in the picture;
 * the numbers went to the helper as screen points.
 */
const chrome: ShotGeometry = { frame: [169, 33, 1536, 1006], width: 1280, height: 838, window: 4711, app: 'com.google.chrome', label: 'Google Chrome · Home - Library', at: 1 }
/** Where things were in that picture (pixels): left, top, right, bottom. */
const HOME_LINK = [11, 165, 240, 205]
const EVENTS_LINK = [11, 205, 240, 245]
const PLANETS = [277, 237, 1253, 281]
const WORD = [270, 300, 517, 368]
/** The picture pixel a screen point shows. */
const inPicture = (p: { x: number; y: number }) => ({ x: ((p.x - 169) * 1280) / 1536, y: ((p.y - 33) * 838) / 1006 })
const within = (p: { x: number; y: number }, r: number[]) => p.x >= r[0]! && p.x <= r[2]! && p.y >= r[1]! && p.y <= r[3]!

describe('a spot in a screenshot becomes the same spot on screen', () => {
  it('the bug, with the user\'s numbers: taken as screen points, the two aims land on the sidebar links the user saw light up', () => {
    // Aimed at the "Planéty" row; the hover went to "Home".
    expect(within(inPicture({ x: 336, y: 258 }), HOME_LINK)).toBe(true)
    // Aimed at the Word attachment; the hover went to "Events".
    expect(within(inPicture({ x: 354, y: 326 }), EVENTS_LINK)).toBe(true)
  })
  it('mapped: both land exactly where the AI aimed', () => {
    const a = shotToScreen(chrome, 336, 258)
    expect(a).toEqual({ x: 572.2, y: 342.7 })
    expect(within(inPicture(a), PLANETS)).toBe(true)
    // To a tenth of a point: under a tenth of a picture pixel off.
    expect(Math.abs(inPicture(a).x - 336)).toBeLessThan(0.1)
    expect(Math.abs(inPicture(a).y - 258)).toBeLessThan(0.1)
    const b = shotToScreen(chrome, 354, 326)
    expect(b).toEqual({ x: 593.8, y: 424.4 })
    expect(within(inPicture(b), WORD)).toBe(true)
  })
  it('the corners of the picture are the corners of the window', () => {
    expect(shotToScreen(chrome, 0, 0)).toEqual({ x: 169, y: 33 })
    expect(shotToScreen(chrome, 1280, 838)).toEqual({ x: 169 + 1536, y: 33 + 1006 })
  })
  it('a window no wider than the picture is not scaled, only moved', () => {
    const small: ShotGeometry = { frame: [400, 120, 900, 600], width: 900, height: 600, label: 'Notes', at: 1 }
    expect(shotToScreen(small, 10, 20)).toEqual({ x: 410, y: 140 })
  })
  it('the whole screen: the user\'s 1728x1117 display photographed 1280 wide', () => {
    const screen: ShotGeometry = { frame: [0, 0, 1728, 1117], width: 1280, height: 828, label: 'Screen', at: 1 }
    expect(shotToScreen(screen, 640, 414)).toEqual({ x: 864, y: 558.5 })
  })
  it('a second display left of the main one has negative screen points', () => {
    const left: ShotGeometry = { frame: [-1920, 0, 1920, 1080], width: 1280, height: 720, label: 'Screen', at: 1 }
    expect(shotToScreen(left, 640, 360)).toEqual({ x: -960, y: 540 })
  })
  it('the window moved since the picture: the click follows it', () => {
    expect(shotToScreen(chrome, 336, 258, [69, 133, 1536, 1006])).toEqual({ x: 472.2, y: 442.7 })
  })
  it('a resized window is noticed (the picture no longer fits)', () => {
    expect(resized(chrome.frame, [169, 33, 1536, 1006])).toBe(false)
    expect(resized(chrome.frame, [10, 10, 1537, 1005])).toBe(false)
    expect(resized(chrome.frame, [169, 33, 1200, 1006])).toBe(true)
  })
  it('a spot outside the picture is caught (a model on another ruler)', () => {
    expect(inShot(chrome, 1280, 838)).toBe(true)
    expect(inShot(chrome, 1500, 400)).toBe(false)
    expect(inShot(chrome, 100, -40)).toBe(false)
  })
  it('only a helper that says where the picture was taken can be mapped', () => {
    expect(isFrame([169, 33, 1536, 1006])).toBe(true)
    expect(isFrame(undefined)).toBe(false)
    expect(isFrame([0, 0, 0, 0])).toBe(false)
    expect(isFrame([1, 2, 3])).toBe(false)
  })
})

describe('which screenshot a click refers to', () => {
  const notes: ShotGeometry = { frame: [0, 0, 800, 600], width: 800, height: 600, app: 'com.apple.notes', label: 'Notes', at: 5 }
  const screen: ShotGeometry = { frame: [0, 0, 1728, 1117], width: 1280, height: 828, label: 'Screen', at: 9 }
  it('the batch names an app: the newest picture of that app or of the whole screen', () => {
    expect(shotFor([chrome, notes], { bundleId: 'com.google.Chrome', name: 'Google Chrome' })).toBe(chrome)
    expect(shotFor([chrome, notes, screen], { bundleId: 'com.google.Chrome' })).toBe(screen)
    expect(shotFor([{ ...chrome, at: 20 }, screen], { name: 'com.google.chrome' })?.at).toBe(20)
  })
  it('no app named, or no picture of it: the newest picture', () => {
    expect(shotFor([chrome, notes])).toBe(notes)
    expect(shotFor([chrome, notes], { bundleId: 'com.apple.finder', name: 'Finder' })).toBe(notes)
  })
  it('no picture yet: nothing to map with', () => {
    expect(shotFor([])).toBeNull()
  })
})
