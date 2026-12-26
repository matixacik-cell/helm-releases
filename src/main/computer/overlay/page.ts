import css from './page.css?raw'
import page from './draw.js?raw'
import { chartLayout } from './chart'
import type { Drawing } from './layer'

export const overlayPage = '<style>' + css + '</style><script>' + page + '\ninstallOverlay(' + chartLayout.toString() + ')</script>'

export function overlayCommand(scene: Drawing[], offset: { x: number; y: number; width: number; height: number }, accent: string, quiet: boolean, immediate: boolean) {
  const local = (r: Drawing['frame']) => ({ ...r, x: r.x - offset.x, y: r.y - offset.y })
  const display = { x: 0, y: 0, w: offset.width, h: offset.height }
  const data = scene.filter(({ bounds: b, frame, screen }) => {
    if (screen) return true
    const x = Math.min(frame.x + frame.w - 1, b.x + b.w / 2) - offset.x
    const y = Math.min(frame.y + frame.h - 1, b.y + b.h / 2) - offset.y
    return x >= 0 && x < offset.width && y >= 0 && y < offset.height
  })
    .map(p => p.screen ? { ...p, frame: display, bounds: { x: display.w, y: 0, w: 0, h: 0 } }
      : { ...p, frame: local(p.frame), bounds: local(p.bounds) })
  return 'window.helmOverlay(...' + JSON.stringify([data, accent, quiet, immediate]) + ')'
}
