/**
 * Which displays have a camera notch, and how big it is. Electron does not say, so
 * on a Mac Helm asks the Mac once per display change through a tiny JXA script
 * (osascript, read-only, ~0.2 s): NSScreen's auxiliaryTopLeftArea /
 * auxiliaryTopRightArea (the menu bar beside the camera) + safeAreaInsets.top.
 * Display ids match Electron's (both are the CGDirectDisplayID).
 */
import { execFile } from 'node:child_process'
import { notchFromProbe } from '@shared/island'

const JXA = `ObjC.import('AppKit');
var out = [];
var screens = $.NSScreen.screens;
for (var i = 0; i < screens.count; i++) {
  var s = screens.objectAtIndex(i);
  var id = ObjC.unwrap(s.deviceDescription.objectForKey('NSScreenNumber'));
  var l = s.respondsToSelector('auxiliaryTopLeftArea') ? s.auxiliaryTopLeftArea.size.width : 0;
  var r = s.respondsToSelector('auxiliaryTopRightArea') ? s.auxiliaryTopRightArea.size.width : 0;
  var top = s.respondsToSelector('safeAreaInsets') ? s.safeAreaInsets.top : 0;
  out.push({ id: id, w: s.frame.size.width, top: top, left: l, right: r });
}
JSON.stringify(out);`

export type NotchMap = Map<number, { width: number; height: number } | null>

/** Display id -> its notch (null = none). Empty map when the Mac could not be asked (not a Mac, error). */
export function probeNotches(): Promise<NotchMap> {
  if (process.platform !== 'darwin') return Promise.resolve(new Map())
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', JXA], { timeout: 4000 }, (err, stdout) => {
      const map: NotchMap = new Map()
      if (!err) {
        try {
          for (const p of JSON.parse(String(stdout).trim()) as { id: number; w: number; top: number; left: number; right: number }[]) {
            if (typeof p.id === 'number') map.set(p.id, notchFromProbe(p))
          }
        } catch {
          // an older macOS: no notch info (fallback below)
        }
      }
      resolve(map)
    })
  })
}

/**
 * Without a probe answer for a display: a built-in Mac screen whose menu bar is
 * notch-tall (>= 30 pt) gets the usual 185 pt notch; anything else none.
 */
export function guessNotch(d: { internal?: boolean; bounds: { y: number }; workArea: { y: number } }): { width: number; height: number } | null {
  if (process.platform !== 'darwin' || !d.internal) return null
  const bar = d.workArea.y - d.bounds.y
  return bar >= 30 && bar <= 44 ? { width: 185, height: bar } : null
}
