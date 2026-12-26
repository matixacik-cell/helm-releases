/**
 * The grey words in an empty message box. A textarea's own placeholder shows only while its value is
 * exactly '', so a lone newline (Shift+Enter), a space or what dictation left made the box look blank. This one shows
 * whenever the box is empty, and a box never holds whitespace alone (box-text.ts). It is never part of the message.
 *
 * `examples`: on the home box only, the words change every EXAMPLE_EVERY_MS, never while the user types (the box is
 * not empty then). The change is a clean vertical roll: inside a one-line window that clips
 * everything else, the old line slides up and out while the new one slides up in from below, HINT_ROLL_MS, with a
 * small fade at the edges, no blur. Both lines come from the SAME render (the last version added the old line back
 * in an effect after paint: the box blinked empty for a frame, then two blurred lines overlapped). The window lies
 * over the box, so the caret and the layout never move. Reduce Motion: a plain crossfade. Hidden window: no timer.
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { cx } from '../ui/cx'

export const EXAMPLE_EVERY_MS = 4000

/** A new task's box (home): "Ask Tinihero anything", then a few examples. */
export const homeHint = (edition: string): string => `Ask ${edition} anything`
export const HOME_EXAMPLES: readonly string[] = ['Fix a bug in my app…', 'Build a landing page for my business…', 'Explain how this repo works…']

/**
 * The workspace look's chat box: an example ask with the Tab key instead of plain words, still
 * (no roll in a chat). Which one follows how far the task is, so a task does not repeat one line forever.
 */
export const CHAT_EXAMPLES: readonly string[] = [
  'Explain how this project is put together, in plain words.',
  'Find what looks unfinished here and suggest the next step.',
  "Let's build something — start a new site for a small game landing page."
]
export const chatExample = (turns: number): string => CHAT_EXAMPLES[Math.max(0, turns) % CHAT_EXAMPLES.length]!

/** One roll (styles.css .composer-hint-roll). The old line is dropped after it. */
export const HINT_ROLL_MS = 420

/** What the hint shows: the line now, and while rolling the one it came from (set together, one render). */
interface Shown {
  at: number
  from: number | null
  /** Counts the rolls: each one a fresh animation. */
  n: number
}

export function ComposerHint({ text, examples, show, className, style, tabKey, onExample, lead }: {
  /** The first line is itself an example: it carries the Tab key and Tab takes it. */
  lead?: boolean
  text: string
  examples?: readonly string[]
  show: boolean
  className?: string
  style?: CSSProperties
  /** The workspace look: a "Tab" key after an example line; Tab puts that example in the box. */
  tabKey?: boolean
  /** The example on show now (null = the plain words), for Tab. */
  onExample?: (example: string | null) => void
}) {
  const lines = examples?.length ? [text, ...examples] : [text]
  const [shown, setShown] = useState<Shown>({ at: 0, from: null, n: 0 })
  const rotate = show && lines.length > 1
  useEffect(() => {
    if (!rotate) return
    // Only while the window is on screen: a hidden window runs no timer.
    let t: number | undefined
    const run = () => {
      window.clearInterval(t)
      t = document.hidden ? undefined : window.setInterval(() => setShown((s) => ({ at: (s.at + 1) % lines.length, from: s.at, n: s.n + 1 })), EXAMPLE_EVERY_MS)
    }
    run()
    document.addEventListener('visibilitychange', run)
    return () => {
      window.clearInterval(t)
      document.removeEventListener('visibilitychange', run)
    }
  }, [rotate, lines.length])
  // The roll is over: only the new line stays.
  useEffect(() => {
    if (shown.from === null) return
    const t = window.setTimeout(() => setShown((s) => (s.n === shown.n ? { ...s, from: null } : s)), HINT_ROLL_MS + 30)
    return () => window.clearTimeout(t)
  }, [shown.n, shown.from])
  // Typing starts the next empty box on the plain words again.
  useEffect(() => {
    if (!show) setShown({ at: 0, from: null, n: 0 })
  }, [show])
  const example = show && (lead || shown.at % lines.length > 0) ? lines[shown.at % lines.length]! : null
  useEffect(() => { onExample?.(example) }, [example, onExample])
  if (!show) return null
  const line = lines[shown.at % lines.length]!
  const from = shown.from === null ? null : lines[shown.from % lines.length]!
  return (
    <div aria-hidden className={cx('pointer-events-none absolute inset-x-0 top-0 select-none', className)} style={style} data-composer-hint>
      {/* One line tall, clipping: the roll never shows outside it. */}
      <span className="composer-hint-window" data-hint-window>
        <span key={shown.n} className={cx('composer-hint-track', from !== null && 'composer-hint-roll')} data-hint-track>
          {from !== null && <span className="composer-hint-from block truncate" data-hint-leaving>{from}</span>}
          {/* The "Tab" key is drawn by CSS (::after), so it is never part of the words. */}
          <span className={cx('block truncate', from !== null && 'composer-hint-to')} data-hint-line data-hint-tab={tabKey && example !== null ? '' : undefined}>{line}</span>
        </span>
      </span>
    </div>
  )
}
