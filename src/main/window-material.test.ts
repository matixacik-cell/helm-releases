import { describe, expect, it, vi } from 'vitest'
import { COLORWAYS } from '@shared/colorways'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { applyWindowMaterial, liquidGlassMaterial } from './window-material'

const glass = { ...DEFAULT_SETTINGS.appearance, colorway: 'liquid-glass' } as const
const window = () => ({ setVibrancy: vi.fn(), setBackgroundMaterial: vi.fn(), setBackgroundColor: vi.fn() })

describe('window material', () => {
  it('uses the material supported by the host OS', () => {
    expect(liquidGlassMaterial('darwin', '25.0.0')).toBe('vibrancy')
    expect(liquidGlassMaterial('win32', '10.0.22621')).toBe('mica')
    expect(liquidGlassMaterial('win32', '10.0.22000')).toBe('opaque')
    expect(liquidGlassMaterial('linux', '6.1.0')).toBe('opaque')
  })

  it('enables Mac vibrancy once and restores the opaque tint when switching themes', () => {
    const win = window()
    applyWindowMaterial(win, glass, true, 'vibrancy')
    applyWindowMaterial(win, glass, false, 'vibrancy')
    expect(win.setVibrancy).toHaveBeenCalledExactlyOnceWith('under-window')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith('#00000000')
    applyWindowMaterial(win, { ...glass, colorway: 'mono' }, false, 'vibrancy')
    expect(win.setVibrancy).toHaveBeenLastCalledWith(null)
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(COLORWAYS.mono.light.surface)
  })

  it('removes Mica when switching to Classic', () => {
    const win = window()
    applyWindowMaterial(win, glass, true, 'mica')
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('mica')
    applyWindowMaterial(win, { ...glass, layout: 'classic' }, true, 'mica')
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith('none')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(COLORWAYS['liquid-glass'].dark.surface)
  })

  it('uses the colorway tint when a native material is unavailable', () => {
    const win = window()
    win.setVibrancy.mockImplementationOnce(() => { throw new Error('Unsupported') })
    applyWindowMaterial(win, glass, false, 'vibrancy')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(COLORWAYS['liquid-glass'].light.surface)
    applyWindowMaterial(win, glass, true, 'opaque')
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith(COLORWAYS['liquid-glass'].dark.surface)
  })
})
