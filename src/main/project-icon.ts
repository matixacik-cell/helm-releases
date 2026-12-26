/**
 * "Use project icon": find a project's own icon on disk (favicon, Next.js app
 * icon, an iOS AppIcon). Pure file finding here (tested);
 * main turns the file into a small data: URL with Electron's nativeImage.
 */
import { readdirSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'

export type IconSource = { path: string; type: 'png' | 'jpg' | 'ico' | 'svg' | 'webp' }

/** Checked in this order: the most "designed" icon first. */
export const ICON_CANDIDATES = [
  'app/icon.svg',
  'app/icon.png',
  'src/app/icon.svg',
  'src/app/icon.png',
  'app/apple-icon.png',
  'public/apple-touch-icon.png',
  'public/icon.svg',
  'public/icon.png',
  'public/logo.svg',
  'public/logo.png',
  'public/favicon.svg',
  'public/favicon.png',
  'app/favicon.ico',
  'src/app/favicon.ico',
  'public/favicon.ico',
  'static/favicon.png',
  'static/favicon.ico',
  'favicon.svg',
  'favicon.png',
  'favicon.ico',
  'icon.png'
] as const

const MAX_BYTES = 2 * 1024 * 1024
const TYPES: Record<string, 'png' | 'jpg' | 'ico' | 'svg' | 'webp'> = { '.png': 'png', '.jpg': 'jpg', '.jpeg': 'jpg', '.ico': 'ico', '.svg': 'svg', '.webp': 'webp' }

function isSmallFile(p: string): boolean {
  try {
    const st = statSync(p)
    return st.isFile() && st.size > 0 && st.size <= MAX_BYTES
  } catch {
    return false
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** The biggest PNG in an `*.xcassets/AppIcon.appiconset` (top level or one folder down). */
function findAppIcon(dir: string): string | undefined {
  const roots = [dir, ...list(dir).filter((n) => !n.startsWith('.') && n !== 'node_modules').map((n) => join(dir, n))]
  for (const root of roots) {
    for (const name of list(root)) {
      if (!name.endsWith('.xcassets')) continue
      const set = join(root, name, 'AppIcon.appiconset')
      const pngs = list(set)
        .filter((f) => /\.png$/i.test(f))
        .map((f) => join(set, f))
        .filter(isSmallFile)
        .sort((a, b) => statSync(b).size - statSync(a).size)
      if (pngs[0]) return pngs[0]
    }
  }
  return undefined
}

export function findProjectIcon(dir: string): IconSource | null {
  for (const rel of ICON_CANDIDATES) {
    const p = join(dir, rel)
    if (isSmallFile(p)) return { path: p, type: TYPES[extname(p).toLowerCase()]! }
  }
  const appIcon = findAppIcon(dir)
  return appIcon ? { path: appIcon, type: 'png' } : null
}
