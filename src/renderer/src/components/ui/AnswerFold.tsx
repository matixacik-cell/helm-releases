/**
 * A card he answers, closing in one calm movement: what he picked stays and is marked, the rest
 * fades while the card closes to its answer, and what arrives with the answer (his message, the working line, the next
 * card) slides out from under its lower edge. Nothing waits for it: the answer is already sent.
 *
 * Layout follows the movement on every frame, so a chat that follows its latest message stays at the bottom by itself.
 * Mark the picked parts of the card with `data-answer-picked`, and with `data-answer-target` the part of the answer the
 * picked one turns into (same words: it glides there).
 */
import { Component, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'

/** The curve of the workspace's folding lists (workspace.css .activity-disclosure), the length of the composer hint's roll. */
export const ANSWER_FOLD_MS = 420
const MOVE = { duration: ANSWER_FOLD_MS, easing: 'cubic-bezier(0.32, 0, 0.16, 1)' } as const
/** An answer on the dots computer comes back a moment later: what it brings still slides in. */
const ARRIVALS_MS = 1500

const moves = (): boolean =>
  'animate' in Element.prototype && document.documentElement.dataset.motion !== 'reduce' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface Before {
  height: number
  /** Where the card sat in its chat row: a row's margins may change with the answer. */
  top: number
  scroll: number
}

/** React's own "just before the page changes" moment, which only a class has. */
class BeforeChange extends Component<{ open: boolean; read: () => Before | null; play: (before: Before) => void }> {
  override getSnapshotBeforeUpdate(prev: { open: boolean }): Before | null {
    return prev.open && !this.props.open ? this.props.read() : null
  }
  override componentDidUpdate(_props: unknown, _state: unknown, before: Before | null): void {
    if (before) this.props.play(before)
  }
  override render(): ReactNode {
    return null
  }
}

/** What stands after `el`: its next siblings, and the chat rows after its own. */
const following = (el: HTMLElement): HTMLElement[] => {
  const out: HTMLElement[] = []
  for (const from of [el, el.closest('[data-row]')])
    for (let n = from?.nextElementSibling; n; n = n.nextElementSibling) if (n instanceof HTMLElement && !n.hasAttribute('data-row-spacer')) out.push(n)
  return out
}

export function AnswerFold({ open, card, answer, ...root }: { open: boolean; card: ReactNode; answer: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const el = useRef<HTMLDivElement | null>(null)
  const stop = useRef<(() => void) | null>(null)
  const [was, setWas] = useState(open)
  const [closing, setClosing] = useState(false)
  if (was !== open) {
    setWas(open)
    setClosing(!open && moves())
  }
  useLayoutEffect(() => () => stop.current?.(), [])

  const zoomOf = (node: HTMLElement) => node.getBoundingClientRect().width / node.offsetWidth || 1
  const topInRow = (node: HTMLElement) => {
    const row = node.closest('[data-row]')
    return row ? (node.getBoundingClientRect().top - row.getBoundingClientRect().top) / zoomOf(node) : 0
  }
  const known = useRef(new Set<HTMLElement>())
  const read = (): Before | null => {
    const node = el.current
    if (!node || !moves()) return null
    known.current = new Set(following(node))
    return { height: node.offsetHeight, top: topInRow(node), scroll: node.closest('[data-chat-scroller]')?.scrollTop ?? 0 }
  }

  const play = (before: Before) => {
    const node = el.current!
    const cardLayer = node.querySelector<HTMLElement>(':scope > [data-answer-card]')
    const answerLayer = node.querySelector<HTMLElement>(':scope > [data-answer-line]')
    if (!cardLayer || !answerLayer) return
    stop.current?.()
    const zoom = zoomOf(node)
    const running: Animation[] = []
    const move = (target: Element, frames: Keyframe[], options: KeyframeAnimationOptions = MOVE) => {
      const a = target.animate(frames, options)
      running.push(a)
      return a
    }

    const surface = cardLayer.firstElementChild
    if (surface) node.style.borderRadius = getComputedStyle(surface).borderRadius
    const main = move(node, [{ height: `${before.height}px` }, { height: `${answerLayer.offsetHeight}px` }])
    const row = node.closest<HTMLElement>('[data-row]')
    const shift = before.top - topInRow(node)
    if (row && Math.abs(shift) > 0.5) move(row, [{ marginTop: `${shift}px` }, { marginTop: '0px' }])

    // The rest of the card fades first, then what he picked, unless that part lives on in the answer.
    const picked = [...cardLayer.querySelectorAll<HTMLElement>('[data-answer-picked]')]
    const target = answerLayer.querySelector<HTMLElement>('[data-answer-target]')
    const glides = !!target && picked.length === 1 && picked[0]!.textContent === target.textContent
    const fade = (part: Element, from: number, to: number) =>
      move(part, [{ opacity: 1 }, { opacity: 1, offset: from }, { opacity: 0, offset: to }, { opacity: 0 }], { duration: MOVE.duration, fill: 'forwards' })
    const fadeRest = (parent: Element) => {
      for (const part of parent.children) {
        if (picked.includes(part as HTMLElement)) {
          fade(part, 0.3, 0.7)
          if (glides) for (const inner of part.children) (inner as HTMLElement).style.visibility = 'hidden'
        } else if (picked.some((p) => part.contains(p))) fadeRest(part)
        else fade(part, 0, 0.28)
      }
    }
    if (surface) fadeRest(surface)
    const keepsSurface = answerLayer.querySelector('[data-answer-surface]')
    if (!keepsSurface) fade(cardLayer, 0.2, 0.8)
    const appear = (part: Element, from: number, to: number) =>
      move(part, [{ opacity: 0 }, { opacity: 0, offset: from }, { opacity: 1, offset: to }, { opacity: 1 }], { duration: MOVE.duration })
    if (glides) {
      const dy = (picked[0]!.firstElementChild!.getBoundingClientRect().top - target.firstElementChild!.getBoundingClientRect().top) / zoom
      move(target, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }])
      for (const part of target.parentElement!.children) if (part !== target) appear(part, 0.1, 0.55)
    } else appear(answerLayer, 0.35, 0.9)

    // What arrives with the answer: each new part starts with its lower edge on the card's, hidden beneath it.
    const arrive = () => {
      for (const part of following(node)) {
        if (known.current.has(part)) continue
        known.current.add(part)
        const gap = part.parentElement === node.parentElement ? parseFloat(getComputedStyle(node.parentElement!).rowGap) || 0 : 0
        const height = part.getBoundingClientRect().height / zoom + gap
        move(part, [{ marginTop: `${-height}px`, opacity: 0 }, { opacity: 0, offset: 0.25 }, { marginTop: '0px', opacity: 1 }])
      }
    }
    arrive()
    // Measuring the closed card let the browser pull a chat at its end up with it: back to where he was.
    const scroller = node.closest('[data-chat-scroller]')
    if (scroller) scroller.scrollTop = before.scroll
    const list = row?.parentElement
    const watch = new MutationObserver(arrive)
    if (list) watch.observe(list, { childList: true })
    const enough = window.setTimeout(() => watch.disconnect(), ARRIVALS_MS)

    main.onfinish = () => {
      node.style.borderRadius = ''
      setClosing(false)
    }
    stop.current = () => {
      stop.current = null
      watch.disconnect()
      window.clearTimeout(enough)
      main.onfinish = null
      node.style.borderRadius = ''
      for (const a of running) a.cancel()
    }
  }

  return (
    <div {...root} ref={el} data-answer-fold={open ? 'open' : closing ? 'closing' : 'closed'}>
      <BeforeChange open={open} read={read} play={play} />
      {(open || closing) && <div key="card" data-answer-card inert={closing} aria-hidden={closing || undefined}>{card}</div>}
      {!open && <div key="answer" data-answer-line>{answer}</div>}
    </div>
  )
}
