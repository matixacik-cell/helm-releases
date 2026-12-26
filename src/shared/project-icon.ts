/**
 * A workspace's icon in the sidebar (each workspace can have its own).
 * Stored on the project in the renderer's saved state.
 */
export type ProjectIcon =
  /** The folder icon in a tint. */
  | { kind: 'folder'; color: string }
  /** One of the curated line icons (ICON_NAMES), in a tint. */
  | { kind: 'lucide'; name: string; color: string }
  | { kind: 'emoji'; emoji: string }
  /** The project's own icon (favicon, app icon), as a small data: URL. */
  | { kind: 'image'; src: string }

/** Folder tints (muted, flat; the first ones match the folder colors Helm already uses). */
export const ICON_COLORS = ['#5ba4f7', '#e7a74e', '#7393ef', '#a98bf2', '#ec7aa4', '#66afe8', '#ec5b56', '#b5b7ba'] as const

const LEGACY_ICON_COLORS: Record<string, string> = { '#4fc483': ICON_COLORS[2], '#47c6c6': ICON_COLORS[5] }

export function projectIconColor(color: string): string {
  return LEGACY_ICON_COLORS[color.toLowerCase()] ?? color
}

/** Curated line icons for a workspace (lucide names, kebab-case). */
export const ICON_NAMES = [
  'folder',
  'globe',
  'code-xml',
  'smartphone',
  'gamepad-2',
  'rocket',
  'briefcase',
  'house',
  'heart',
  'star',
  'music',
  'camera',
  'brush',
  'palette',
  'bot',
  'database',
  'terminal',
  'layers',
  'book-open',
  'puzzle'
] as const

/** Drop anything that is not a valid icon (old saves, bad input). */
export function normalizeIcon(raw: unknown): ProjectIcon | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const r = raw as Record<string, unknown>
  const color = typeof r.color === 'string' && /^#[0-9a-f]{6}$/i.test(r.color) ? projectIconColor(r.color) : undefined
  if (r.kind === 'folder' && color) return { kind: 'folder', color }
  if (r.kind === 'lucide' && color && typeof r.name === 'string' && (ICON_NAMES as readonly string[]).includes(r.name)) {
    return { kind: 'lucide', name: r.name, color }
  }
  if (r.kind === 'emoji' && typeof r.emoji === 'string') {
    const e = firstGrapheme(r.emoji.trim())
    return e ? { kind: 'emoji', emoji: e } : undefined
  }
  if (r.kind === 'image' && typeof r.src === 'string' && /^data:image\/(png|jpeg|svg\+xml|webp);base64,/.test(r.src) && r.src.length < 200_000) {
    return { kind: 'image', src: r.src }
  }
  return undefined
}

/** The first user-perceived character ("👍🏽" stays whole). */
export function firstGrapheme(s: string): string {
  if (!s) return ''
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter
  if (Seg) {
    for (const part of new Seg(undefined, { granularity: 'grapheme' }).segment(s)) return part.segment
  }
  return Array.from(s)[0] ?? ''
}
