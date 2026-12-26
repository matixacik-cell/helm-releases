/**
 * Auto-scroll state for the chat column.
 *
 * - While "stuck" to the bottom, new content scrolls into view.
 * - When the user scrolls up (away from the bottom), it unsticks and a
 *   "Jump to latest" pill appears once new content arrives below.
 * - Scrolling back to the bottom (or clicking the pill) sticks again.
 */
export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export interface AutoScrollState {
  stuck: boolean
  /** New content arrived while unstuck. */
  unseen: boolean
}

export const INITIAL_AUTOSCROLL: AutoScrollState = { stuck: true, unseen: false }

/** Within this many px of the bottom counts as "at the bottom". */
export const BOTTOM_SLOP = 40

export function distanceFromBottom(m: ScrollMetrics): number {
  return Math.max(0, m.scrollHeight - m.clientHeight - m.scrollTop)
}

export function isAtBottom(m: ScrollMetrics, slop = BOTTOM_SLOP): boolean {
  return distanceFromBottom(m) <= slop
}

/** A scroll event happened (the user's, or ours). */
export function onScroll(state: AutoScrollState, m: ScrollMetrics): AutoScrollState {
  const atBottom = isAtBottom(m)
  if (atBottom) return state.stuck && !state.unseen ? state : { stuck: true, unseen: false }
  return state.stuck ? { stuck: false, unseen: state.unseen } : state
}

/**
 * The user actively scrolled up (wheel/touch/keys moving up). Unstick right away,
 * even inside the slop, so a streaming reply never yanks the user back down.
 */
export function onUserScrollUp(state: AutoScrollState): AutoScrollState {
  return state.stuck ? { stuck: false, unseen: state.unseen } : state
}

/** Content grew. Returns the new state and whether to scroll to the bottom now. */
export function onContentGrow(state: AutoScrollState): { state: AutoScrollState; scroll: boolean } {
  if (state.stuck) return { state, scroll: true }
  return { state: state.unseen ? state : { ...state, unseen: true }, scroll: false }
}

/** The user clicked "Jump to latest" (or sent a message). */
export function jumpToLatest(): AutoScrollState {
  return { stuck: true, unseen: false }
}

/** Show the pill when unstuck and there is something below to see. */
export function showJumpPill(state: AutoScrollState, m: ScrollMetrics): boolean {
  return !state.stuck && (state.unseen || distanceFromBottom(m) > 240)
}
