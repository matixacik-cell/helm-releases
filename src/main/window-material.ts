import { release } from 'node:os'
import type { BrowserWindow } from 'electron'
import { COLORWAYS } from '@shared/colorways'
import type { HelmSettings } from '@shared/settings'

type Material = 'opaque' | 'vibrancy' | 'mica'
type MaterialWindow = Pick<BrowserWindow, 'setBackgroundColor' | 'setVibrancy' | 'setBackgroundMaterial'>

export function liquidGlassMaterial(platform: NodeJS.Platform, osRelease: string): Material {
  if (platform === 'darwin') return 'vibrancy'
  if (platform === 'win32' && Number(osRelease.split('.')[2]) >= 22621) return 'mica'
  return 'opaque'
}

export function windowSurface(appearance: HelmSettings['appearance'], dark: boolean): string {
  if (appearance.layout === 'classic' && appearance.colorway === 'codex') return dark ? '#242624' : '#f3f4f2'
  return COLORWAYS[appearance.colorway][dark ? 'dark' : 'light'].surface
}

const activeMaterials = new WeakMap<MaterialWindow, Material>()

export function applyWindowMaterial(
  win: MaterialWindow,
  appearance: HelmSettings['appearance'],
  dark: boolean,
  available = liquidGlassMaterial(process.platform, release())
): void {
  const glass = appearance.layout === 'codex' && appearance.colorway === 'liquid-glass'
  const material = glass ? available : 'opaque'
  const previous = activeMaterials.get(win)
  try {
    if (previous !== material) {
      if (previous === 'vibrancy' || material === 'vibrancy') win.setVibrancy(material === 'vibrancy' ? 'under-window' : null)
      if (previous === 'mica' || material === 'mica') win.setBackgroundMaterial(material === 'mica' ? 'mica' : 'none')
      activeMaterials.set(win, material)
    }
    if (material !== 'opaque') {
      win.setBackgroundColor('#00000000')
      return
    }
  } catch {
    // Keep an opaque background when the OS rejects a material.
  }
  win.setBackgroundColor(windowSurface(appearance, dark))
}
