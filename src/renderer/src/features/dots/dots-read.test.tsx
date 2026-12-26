// @vitest-environment jsdom
/**
 * The readability round: a dot is marked once per message, and the
 * pinned tile's name card keeps the timing.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InlineWords, InlineWordsSeen, Markdown } from '../../components/Markdown'
import { DOTS, type Dot } from './data'
import { useMentionWords } from './mentions'
import { CARD_DELAY_MS, CARD_FADE_MS, CARD_LEAVE_MS, CARD_WIDTH, usePinnedPreview } from './pinned-preview'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
let host: HTMLDivElement
beforeEach(() => {
  host = document.createElement('div')
  host.setAttribute('data-dots-desktop', '')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const dot = (id: string, name: string): Dot => ({ ...DOTS[0]!, id, name, look: { color: 'pink', shape: 'circle', character: 'owl' } })

describe('mentions in a dot chat', () => {
  function Chat({ messages }: { messages: string[] }) {
    const words = useMentionWords([dot('ceo', 'CEO'), dot('out', 'Harbor Research')], 'ceo')
    return (
      <InlineWords.Provider value={words}>
        {messages.map((m, i) => (
          <div key={i} data-message={i}>
            <InlineWordsSeen.Provider value={new Set()}>
              <Markdown text={m} cache />
            </InlineWordsSeen.Provider>
          </div>
        ))}
      </InlineWords.Provider>
    )
  }
  it('marks a dot the first time a message names it, later it is plain words (the user\'s screenshot)', () => {
    act(() => root!.render(<Chat messages={[
      'Here is where things stand. Harbor Research is mostly reading.\n\nI will brief Harbor Research on what to read.',
      'Ask Harbor Research again.'
    ]} />))
    const first = host.querySelector('[data-message="0"]')!
    expect(first.querySelectorAll('[data-dot-mention]').length).toBe(1)
    expect(first.textContent).toContain('I will brief Harbor Research on what to read.')
    // A new message marks it again.
    expect(host.querySelectorAll('[data-message="1"] [data-dot-mention]').length).toBe(1)
  })
})

describe('the pinned tile name card', () => {
  function Tiles() {
    const preview = usePinnedPreview()
    const { card } = preview
    return (
      <nav data-dots-sidebar>
        {['morgan', 'ceo'].map((id) => (
          <button key={id} type="button" data-tile={id}
            onPointerEnter={(e) => preview.enter(id, e.currentTarget)}
            onPointerLeave={() => preview.leave(id)}
            onPointerDown={preview.dismiss}
          >{id}</button>
        ))}
        {card && <div data-card={card.id} data-shown={card.shown} style={{ left: card.x, top: card.y }} />}
      </nav>
    )
  }
  const over = (el: Element | null, from: Element | null = null) => act(() => { el!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: from })) })
  const out = (el: Element | null, to: Element | null = null) => act(() => { el!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: to })) })
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

  it('fades the first card in place while the next tile waits its own full delay', () => {
    vi.useFakeTimers()
    act(() => root!.render(<Tiles />))
    const morgan = host.querySelector('[data-tile="morgan"]')!
    const ceo = host.querySelector('[data-tile="ceo"]')!
    vi.spyOn(morgan, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 24, 80, 91))
    vi.spyOn(ceo, 'getBoundingClientRect').mockReturnValue(new DOMRect(102, 24, 80, 91))
    over(morgan)
    tick(CARD_DELAY_MS - 10)
    expect(host.querySelector('[data-card]')).toBeNull()
    tick(10)
    const card = host.querySelector<HTMLElement>('[data-card="morgan"]')
    expect(card?.getAttribute('data-shown')).toBe('true')
    expect(card?.style.left).toBe('103px')
    expect(card?.style.top).toBe('69.5px')
    out(morgan, ceo)
    expect(host.querySelector('[data-card]')).toBe(card)
    tick(CARD_LEAVE_MS - 1)
    expect(card?.getAttribute('data-shown')).toBe('true')
    tick(1)
    expect(card?.getAttribute('data-shown')).toBe('false')
    expect(card?.style.left).toBe('103px')
    tick(CARD_FADE_MS)
    expect(host.querySelector('[data-card]')).toBeNull()
    tick(CARD_DELAY_MS - CARD_LEAVE_MS - CARD_FADE_MS)
    const next = host.querySelector<HTMLElement>('[data-card="ceo"]')
    expect(next?.style.left).toBe('189px')
    expect(next?.getAttribute('data-shown')).toBe('true')
    expect(host.querySelectorAll('[data-card]')).toHaveLength(1)
    out(ceo)
    tick(CARD_LEAVE_MS + CARD_FADE_MS)
    expect(host.querySelector('[data-card]')).toBeNull()
  })

  it('holds on a brief exit, reverses a fade on return and ignores a grazed neighbour', () => {
    vi.useFakeTimers()
    act(() => root!.render(<Tiles />))
    const morgan = host.querySelector('[data-tile="morgan"]')
    const ceo = host.querySelector('[data-tile="ceo"]')
    over(morgan)
    tick(CARD_DELAY_MS)
    const card = host.querySelector('[data-card="morgan"]')
    out(morgan)
    tick(CARD_LEAVE_MS - 1)
    over(morgan)
    tick(CARD_LEAVE_MS)
    expect(card?.getAttribute('data-shown')).toBe('true')
    out(morgan)
    tick(CARD_LEAVE_MS + 20)
    expect(card?.getAttribute('data-shown')).toBe('false')
    over(morgan)
    tick(CARD_FADE_MS)
    expect(host.querySelector('[data-card]')).toBe(card)
    expect(card?.getAttribute('data-shown')).toBe('true')
    out(morgan, ceo)
    tick(40)
    out(ceo)
    tick(CARD_LEAVE_MS - 40)
    expect(card?.getAttribute('data-shown')).toBe('false')
    tick(CARD_DELAY_MS)
    expect(host.querySelector('[data-card]')).toBeNull()
  })

  it('dismisses both a retiring card and a pending one on Escape', () => {
    vi.useFakeTimers()
    act(() => root!.render(<Tiles />))
    const morgan = host.querySelector('[data-tile="morgan"]')
    over(morgan)
    tick(CARD_DELAY_MS)
    out(morgan, host.querySelector('[data-tile="ceo"]'))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(host.querySelector('[data-card]')).toBeNull()
    tick(CARD_DELAY_MS)
    expect(host.querySelector('[data-card]')).toBeNull()
  })

  it('cancels a pending or visible card when a tile is pressed', () => {
    vi.useFakeTimers()
    act(() => root!.render(<Tiles />))
    const morgan = host.querySelector('[data-tile="morgan"]')
    const press = () => act(() => { morgan!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    over(morgan)
    tick(CARD_DELAY_MS - 1)
    press()
    tick(CARD_DELAY_MS)
    expect(host.querySelector('[data-card]')).toBeNull()
    out(morgan)
    over(morgan)
    tick(CARD_DELAY_MS)
    expect(host.querySelector('[data-card]')).not.toBeNull()
    press()
    expect(host.querySelector('[data-card]')).toBeNull()
  })

  it('places the card to the left when it would run off the window', () => {
    vi.useFakeTimers()
    act(() => root!.render(<Tiles />))
    const morgan = host.querySelector('[data-tile="morgan"]')!
    const left = window.innerWidth - 100
    vi.spyOn(morgan, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 24, 80, 91))
    over(morgan)
    tick(CARD_DELAY_MS)
    expect(host.querySelector<HTMLElement>('[data-card="morgan"]')?.style.left).toBe(`${left - 7 - CARD_WIDTH}px`)
  })
})
