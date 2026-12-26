/**
 * Windows: the helper counts in the main display's points everywhere (computer_win.rs `logical`), Electron in each
 * display's own. They only agree while every display has the same scale. Helm's cursor and notes go through here.
 */
import type { Drawing } from './overlay/layer'
import type { Point } from './cursor-html'

interface Displays {
  screenToDipPoint(p: Point): Point
  getDisplayNearestPoint(p: Point): { scaleFactor: number }
}

export interface ScreenPoints {
  point(p: Point): Point
  drawing(d: Drawing): Drawing
}

/** `scale`: real pixels per point of the helper. */
export function windowsPoints(scale: () => number, screen: Displays): ScreenPoints {
  const point = (p: Point) => screen.screenToDipPoint({ x: Math.round(p.x * scale()), y: Math.round(p.y * scale()) })
  return {
    point,
    drawing(d) {
      if (d.screen) return d
      const { frame, bounds } = d
      // A window has one scale: that of the display its middle is on.
      const k = scale() / screen.getDisplayNearestPoint(point({ x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 })).scaleFactor
      const at = point(frame)
      return {
        ...d,
        frame: { ...at, w: frame.w * k, h: frame.h * k },
        bounds: { x: at.x + (bounds.x - frame.x) * k, y: at.y + (bounds.y - frame.y) * k, w: bounds.w * k, h: bounds.h * k }
      }
    }
  }
}

/** Left out of screen pictures? Before Windows 10 2004 the same switch paints the whole display black in them. */
export const canHideFromPictures = (platform: NodeJS.Platform, release: string): boolean =>
  platform !== 'win32' || Number(release.split('.')[2]) >= 19041
