import { capeGlyph } from '@shared/cape'

const FACE = capeGlyph()

/**
 * The one icon for Heroes: a Hero's own figure (components/dots/Blob.tsx draws the living one) in one
 * colour. `filled` marks the area he is in; the figure is solid either way, so only the hook differs.
 */
export function DotFace({ size = 24, filled = false, className }: { size?: number | string; strokeWidth?: number | string; filled?: boolean; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="-60 -60 120 120" fill="currentColor" fillRule="evenodd" className={className} aria-hidden data-dot-face={filled ? 'filled' : ''}>
      <path d={FACE} />
    </svg>
  )
}
