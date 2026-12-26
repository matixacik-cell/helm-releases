import type { CSSProperties } from 'react'

/**
 * Something drawn in a hue of its own (a folder, a file, a dot's name). The colour is used as it is;
 * light mode reads `--hue` to keep a pale one visible on a light page (theme.css).
 */
export const hue = (color: string): CSSProperties => ({ color, '--hue': color }) as CSSProperties

/** The same for a filled round mark. */
export const hueFill = (color: string): CSSProperties => ({ ...hue(color), background: 'currentColor' })
