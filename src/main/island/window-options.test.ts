import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ISLAND_LEVEL, islandWindowOptions, setUpIslandWindow, type IslandWindowLike } from './window-options'

const bounds = { x: 674, y: 0, width: 380, height: 560 }
const opts = (platform: NodeJS.Platform) => islandWindowOptions({ platform, bounds, preload: '/p/island.js', offscreen: false, offscreenScale: 2 })

function fake(): IslandWindowLike & { calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    setAlwaysOnTop: (...a) => void calls.push(['setAlwaysOnTop', ...a]),
    setVisibleOnAllWorkspaces: (...a) => void calls.push(['setVisibleOnAllWorkspaces', ...a]),
    setIgnoreMouseEvents: (...a) => void calls.push(['setIgnoreMouseEvents', ...a])
  }
}

describe('island window', () => {
  it('level "status": above the menu bar, below pop-up menus, never "screen-saver" (macOS hides the pointer there)', () => {
    expect(ISLAND_LEVEL).toBe('status')
    const w = fake()
    setUpIslandWindow(w, 'darwin')
    expect(w.calls[0]).toEqual(['setAlwaysOnTop', true, 'status'])
    const src = readdirSync(__dirname)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => readFileSync(join(__dirname, f), 'utf8'))
      .join('\n')
    expect(src).not.toMatch(/'screen-saver'/)
  })
  it('Mac: every Space and over full-screen apps, without flipping the Dock icon; clicks go through at first', () => {
    const w = fake()
    setUpIslandWindow(w, 'darwin')
    expect(w.calls).toContainEqual(['setVisibleOnAllWorkspaces', true, { visibleOnFullScreen: true, skipTransformProcessType: true }])
    expect(w.calls).toContainEqual(['setIgnoreMouseEvents', true, { forward: true }])
  })
  it('Windows: no Spaces call (there are none)', () => {
    const w = fake()
    setUpIslandWindow(w, 'win32')
    expect(w.calls.map((c) => c[0])).toEqual(['setAlwaysOnTop', 'setIgnoreMouseEvents'])
  })
  it('a transparent, shadowless panel that never takes focus and is never throttled', () => {
    const o = opts('darwin')
    expect(o).toMatchObject({ ...bounds, type: 'panel', transparent: true, frame: false, hasShadow: false, focusable: false, skipTaskbar: true, hiddenInMissionControl: true, enableLargerThanScreen: true, acceptFirstMouse: true, resizable: false, movable: false })
    expect(o.webPreferences).toMatchObject({ backgroundThrottling: false, sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: false })
    expect(opts('win32')).toMatchObject({ type: 'toolbar', focusable: false, transparent: true })
    expect(opts('win32')).not.toHaveProperty('hiddenInMissionControl')
  })
})
