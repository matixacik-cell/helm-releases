/**
 * A running step in the chat: a still, dim hollow circle in the same place as the done check
 * it turns into. Nothing moves here: the dots on the live line are the chat's one working motion.
 */
import { Circle } from 'lucide-react'
import { cx } from './cx'

export function RunningCircle({ className }: { className?: string }) {
  return <Circle size={13} strokeWidth={1.6} className={cx('shrink-0 text-fg4', className)} aria-label="Running" role="img" data-running-circle />
}
