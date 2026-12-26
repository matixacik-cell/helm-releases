/**
 * Tinihero's logo mark (a disc cut by a T with a waving bar), drawn in the current
 * text color so it follows every theme and palette. Same geometry as the app icon:
 * both come from scripts/logo/tinihero-logo.mjs (`npm run icon` regenerates
 * helmLogoPaths.ts).
 *
 * One filled path, so what is behind it shows through the T. Under 14 px it uses the
 * version with a wider T. Takes lucide-style props, so it can stand in for an icon.
 */
import { HELM_LOGO, HELM_LOGO_SMALL } from './helmLogoPaths'

export function HelmLogo({ size = 24, className }: { size?: number | string; className?: string; strokeWidth?: number | string }) {
  const px = typeof size === 'number' ? size : parseFloat(size) || 24
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" data-helm-logo>
      <path d={px < 14 ? HELM_LOGO_SMALL : HELM_LOGO} />
    </svg>
  )
}
