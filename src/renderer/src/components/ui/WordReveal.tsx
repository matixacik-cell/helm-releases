import { Fragment, useLayoutEffect, useRef, type AnimationEvent } from 'react'

interface Word {
  key: number
  text: string
  enter: boolean
  previous?: string
}

/** The wave: words that arrive together start one after another. With the 180 ms fade the last is clear within 300 ms. */
const WAVE_STEP_MS = 24
const WAVE_MAX_MS = 120
/** When the newest word of each text starts, so the next piece of a stream joins the wave behind it. */
const lastStart = new WeakMap<Element, number>()
let waiting: HTMLElement[] = []

/** All new words of one update, in reading order, before they are painted (a bold word is its own <WordReveal>). */
function startWave(): void {
  const texts = new Map<Element, HTMLElement[]>()
  for (const word of waiting) {
    const text = word.closest('.md') ?? word.parentElement
    if (text) texts.set(text, [...(texts.get(text) ?? []), word])
  }
  waiting = []
  const now = performance.now()
  for (const [text, words] of texts) {
    const lead = Math.min(WAVE_MAX_MS, Math.max(0, (lastStart.get(text) ?? 0) - now))
    const step = Math.min(WAVE_STEP_MS, (WAVE_MAX_MS - lead) / words.length)
    words.forEach((word, i) => word.style.setProperty('--wave', `${Math.round(lead + i * step)}ms`))
    lastStart.set(text, now + lead + words.length * step)
  }
}

const joinWave = (word: HTMLElement | null): void => {
  if (word && waiting.push(word) === 1) queueMicrotask(startWave)
}

/** Its entrance played: without the class, nothing (a hidden page shown again, a moved row) can play it twice. */
const entered = (event: AnimationEvent<HTMLElement>): void => {
  if (event.target === event.currentTarget) event.currentTarget.classList.remove('word-reveal')
}

/** Preserve unchanged words across recognition corrections and streamed chunks. */
export function WordReveal({ text, animate = true, corrections = false }: { text: string; animate?: boolean; corrections?: boolean }) {
  const committed = useRef<Word[]>([])
  const sequence = useRef(0)
  const before = committed.current
  const parts = text.match(/\S+|\s+/gu) ?? []
  let prefix = 0
  while (prefix < parts.length && parts[prefix] === before[prefix]?.text) prefix++
  let suffix = 0
  while (suffix < parts.length - prefix && suffix < before.length - prefix &&
    parts[parts.length - suffix - 1] === before[before.length - suffix - 1]?.text) suffix++
  let key = sequence.current
  const words = parts.map((part, i): Word => {
    if (i < prefix) return before[i]!
    if (i >= parts.length - suffix) return before[before.length - (parts.length - i)]!
    // A word that only got longer ("said" -> "said.", or writing without spaces) is still the word on screen.
    // While dictating only punctuation joins it that way: other letters are a correction.
    const same = i === prefix ? before[i] : undefined
    if (same && /\S/u.test(same.text) && part.startsWith(same.text) && (!corrections || /^\p{P}+$/u.test(part.slice(same.text.length)))) return { ...same, text: part }
    const previous = corrections && i < before.length - suffix ? before[i]?.text : undefined
    return { key: ++key, text: part, enter: animate, previous: previous?.trim() ? previous : undefined }
  })
  useLayoutEffect(() => {
    committed.current = words
    sequence.current = key
  }, [words, key])

  return words.map((word) => (
    <Fragment key={word.key}>
      {/\S/u.test(word.text) ? (
        <span className={word.previous ? 'word-correction' : undefined}>
          {word.previous && <span aria-hidden className="word-previous">{word.previous}</span>}
          {/* A corrected word cross-fades with the old one at once; only new words wait for their turn. */}
          <span ref={word.enter && !word.previous ? joinWave : undefined} className={word.enter ? 'word-reveal' : undefined} onAnimationEnd={word.enter && !corrections ? entered : undefined}>{word.text}</span>
        </span>
      ) : word.text}
    </Fragment>
  ))
}
