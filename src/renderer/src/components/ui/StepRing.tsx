/**
 * The Dynamic Island's running glyph (its pill and card rows; a running chat step is a still RunningCircle): a ring of four flat arcs
 * that turns once a second (`.step-ring` in theme.css). Gray by default; the caller
 * may tint it with a token class.
 */
import { cx } from './cx'

/** `tone` = its color class (default the quiet gray). */
export function StepRing({ className, tone = 'text-fg3', size = 13 }: { className?: string; tone?: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 13 13" className={cx('step-ring shrink-0', tone, className)} aria-label="Running" role="img" data-step-ring>
      <circle cx="6.5" cy="6.5" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="5.35 2.5" />
    </svg>
  )
}

