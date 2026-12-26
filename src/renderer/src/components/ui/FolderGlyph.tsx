/**
 * Finder-style folder: a filled, tinted folder (back flap + front pocket)
 * in the project's color, drawn on a 16px grid so edges land on whole pixels.
 */
import { useId } from 'react'

export function FolderGlyph({ color, size = 16, className }: { color: string; size?: number; className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={className} aria-hidden>
      <defs>
        <linearGradient id={`f${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.95" />
          <stop offset="1" stopColor={color} stopOpacity="0.78" />
        </linearGradient>
      </defs>
      {/* back flap with the tab */}
      <path d="M1 4.5C1 3.67 1.67 3 2.5 3h3.38c.4 0 .78.16 1.06.44L8 4.5h5.5c.83 0 1.5.67 1.5 1.5v6.5c0 .83-.67 1.5-1.5 1.5h-11C1.67 14 1 13.33 1 12.5v-8Z" fill={color} fillOpacity="0.55" />
      {/* front pocket */}
      <path d="M1 6.5C1 5.67 1.67 5 2.5 5h11c.83 0 1.5.67 1.5 1.5v6c0 .83-.67 1.5-1.5 1.5h-11C1.67 14 1 13.33 1 12.5v-6Z" fill={`url(#f${id})`} />
      {/* top highlight on the pocket */}
      <path d="M2.5 5.5h11" stroke="white" strokeOpacity="0.28" strokeWidth="1" />
    </svg>
  )
}
