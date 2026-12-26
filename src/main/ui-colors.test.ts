import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { toAvatarColor } from '@shared/avatar'
import { BLOB_COLORS, BLOB_COLOR_IDS, BLOB_COLOR_LABEL, blobColorId } from '@shared/blob'
import { toDotLook } from '@shared/dots'
import { ICON_COLORS, projectIconColor } from '@shared/project-icon'
import { normalizeSettings } from '@shared/settings'

const root = join(__dirname, '../..')
const GREEN_THEME = join('src', 'renderer', 'src', 'theme-green.css')
const sources = [
  'src/renderer',
  'src/main/browser/annotate-agent.js',
  'src/main/computer/cursor-html.ts'
]

/** The makers' own logo colors (model icons in color): some logos are green. Only these tokens, only here. */
const MAKER_COLOR = /--color-brand-[\w-]+(?:: [^;\n]+;)?/g
const MAKER_FILES = ['theme.css', 'outline.css', join('components', 'ui', 'brandMarkColors.ts')].map((f) => join('src', 'renderer', 'src', f))

function visualFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return visualFiles(path)
    return /\.(tsx?|css|svg|html)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : []
  })
}

function isGreen(r: number, g: number, b: number): boolean {
  return g >= r && g >= b && g > Math.min(r, b)
}

function paletteLeaks(source: string): string[] {
  const values: string[] = []
  for (const match of source.matchAll(/(?:#|0x)([0-9a-f]{6})(?![0-9a-f])/gi)) {
    const value = Number.parseInt(match[1]!, 16)
    if (isGreen(value >> 16, (value >> 8) & 255, value & 255)) values.push(match[0])
  }
  for (const match of source.matchAll(/rgba?\(\s*(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?:\s*,\s*|\s+)(\d{1,3})(?=[\s,/)])/g)) {
    if (isGreen(Number(match[1]), Number(match[2]), Number(match[3]))) values.push(match[0])
  }
  for (const match of source.matchAll(/--color-[\w-]*(?:green|teal|lime|emerald)\b|\b(?:bg|text|border|ring|accent|fill|stroke|decoration|outline|from|to|via|shadow|caret)-(?:green|teal|lime|emerald)\b|\.(?:green|systemGreen)\b(?![\w:])|(?:color|fill|stroke|background(?:-color)?):\s*(?:green|lime|teal)\b/gi)) {
    values.push(match[0])
  }
  return [...new Set(values)]
}

describe('Tinihero accent colors', () => {
  it('uses blue or other non-green colors for the interface tokens', () => {
    const paths = sources.flatMap((source) => /\.(?:js|ts)$/.test(source) ? [join(root, source)] : visualFiles(join(root, source)))
    const leaks = paths.flatMap((path) => {
      const file = relative(root, path)
      // The one exception: the green Codex theme in theme-green.css.
      if (file === GREEN_THEME) return []
      const content = readFileSync(path, 'utf8')
      // Otherwise none: the character picker's green and teal are gone too.
      return paletteLeaks(MAKER_FILES.includes(file) ? content.replace(MAKER_COLOR, '') : content).map((value) => `${file}: ${value}`)
    })
    expect(leaks).toEqual([])
    expect(paletteLeaks(ICON_COLORS.join('\n'))).toEqual([])
  })

  it("keeps the makers' green to their own logos", () => {
    const greens = [...readFileSync(join(root, MAKER_FILES[0]!), 'utf8').matchAll(/--color-(brand-[\w-]+): (#[0-9a-f]{6});/g)]
      .filter((m) => paletteLeaks(m[2]!).length).map((m) => m[1]!)
    expect(greens).toContain('brand-nvidia')
    const users = visualFiles(join(root, 'src/renderer')).filter((path) => {
      const content = readFileSync(path, 'utf8')
      return greens.some((token) => content.includes(token))
    }).map((path) => relative(root, path)).sort()
    expect(users).toEqual([...MAKER_FILES].sort())
  })

  it('keeps green to the green Codex theme', () => {
    const css = readFileSync(join(root, GREEN_THEME), 'utf8')
    // The workspace green must never reach another theme.
    for (const selector of css.replace(/\/\*[\s\S]*?\*\//g, '').match(/^[^{}]+(?=\{)/gm) ?? []) {
      expect(selector).toMatch(/data-colorway='codex'/)
    }
  })

  it('keeps the Dot picker free of green and teal; a saved green or teal draws as sky', () => {
    expect(BLOB_COLOR_IDS).toEqual(['white', 'brown', 'red', 'orange', 'amber', 'yellow', 'sky', 'blue', 'lavender', 'purple', 'pink', 'grey'])
    expect(BLOB_COLOR_LABEL).toMatchObject({ sky: 'Sky', lavender: 'Lavender' })
    expect(BLOB_COLORS).toMatchObject({ sky: '#5eaceb', lavender: '#b28fef' })
    for (const color of ['green', 'teal']) {
      expect(blobColorId(color)).toBe('sky')
      // The saved id is kept as it was (older Helms and phones read it); it only draws as sky.
      expect(toDotLook({ color, shape: 'circle' }).color).toBe(color)
    }
  })

  it('renders saved colors from older Tinihero installs in the new palette', () => {
    expect(toAvatarColor('green')).toBe('sky')
    expect(toAvatarColor('teal')).toBe('sky')
    expect(normalizeSettings({ profile: { accent: 'green' } }).profile.accent).toBe('cobalt')
    expect(projectIconColor('#4FC483')).toBe(ICON_COLORS[2])
    expect(projectIconColor('#47c6c6')).toBe(ICON_COLORS[5])
  })
})
