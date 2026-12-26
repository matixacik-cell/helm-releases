import { ActivityShimmer } from './ui/ActivityShimmer'

/** Code navigation's original 3 × 3 running mark, in the chosen accent. */
export function ChatRunningGlyph({ className = '' }: { className?: string }) {
  return (
    <span className={`chat-running-glyph shrink-0 ${className}`} role="img" aria-label="Running" data-running-glyph>
      {Array.from({ length: 9 }, (_, i) => <i key={i} aria-hidden />)}
    </span>
  )
}

/** The small running mark in places that have no room for a status label. */
export function RunningGlyph({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center text-fg3 ${className}`} role="img" aria-label="Running" data-running-glyph>
      <ActivityShimmer icon="running" size={12} />
    </span>
  )
}
