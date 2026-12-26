/**
 * Heroes with no Hero yet: the crew all around the words, each busy with something of its own.
 * Point at one and it looks up, happy, and says its job; a click takes it on. The grey one is yours: it sleeps, without a
 * colour, until you come for it. Nothing opens by itself.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import type { Gaze } from '@shared/blob'
import { marketBot } from '@shared/bot-market'
import type { HeroState } from '@shared/cape'
import { DOT_NAME } from '@shared/edition'
import { Blob } from '../../components/dots/Blob'
import { motionAllowed } from '../../components/together/avatar-motion'
import { cx } from '../../components/ui/cx'
import { openDotsView, openNewDot } from './store'
import { useTakeOn } from './take-on'

interface Member { id: string; name: string; role: string; color: string; shape: string }
const OWN = 'own'
const crewOf = (ids: readonly string[]): Member[] => ids.flatMap((id) => {
  if (id === OWN) return { id, name: `Your own ${DOT_NAME.Dot}`, role: 'You pick its look and its job', color: 'purple', shape: 'circle' }
  const b = marketBot(id)
  return b ? { id, name: b.name, role: b.role, color: b.look.color, shape: b.look.body } : []
})
const TOP = crewOf(['social-poster', 'researcher', 'lead-finder', 'website-checker'])
const BOTTOM = crewOf(['inbox-manager', 'meeting-prep', 'deal-tracker', OWN])

export interface CrewLayout { s: number; gap: number; size: number; ring: number; top: number }
/** The words with the space around them, at scale 1 (on-shift.css), and in a Hero's own size how high it hops and how far its cape swings out. */
export const WORDS_H = 292, HOP = 0.25, SWING = 0.2
/** A Hero in parts of the way to the next one. */
const CLOSE = 0.92
/**
 * Everything from the page's own size. `s` scales words and spacing (1 in a 1440 x 900 window), `gap` is from one Hero to
 * the next. The outer Heroes stand `ring` nearer to the words, a ring around them, but only a little where the page is so
 * narrow that they stand above and below the words themselves. `top` moves it all down where the upper row could not hop. Pure.
 */
export function crewLayout(w: number, h: number): CrewLayout {
  const s = Math.round(Math.min(1.6, Math.max(0.74, Math.min(w / 1106, h / 850))) * 100) / 100
  const gap = Math.min(430, (w / 2 - 4) / (1.5 + CLOSE * (0.5 + SWING)))
  const size = Math.round(Math.max(48, Math.min(gap * CLOSE, (h - (WORDS_H + 10) * s) / (2 + HOP))))
  const beside = 1.5 * gap - size / 2 > 235 * s
  const free = h - 2 * size - WORDS_H * s
  return { s, gap, size, top: Math.max(0, Math.round(2 * HOP * size - free)), ring: Math.round(Math.min(size * 0.14, beside ? Infinity : 8 * s)) }
}

function useLayout() {
  const ref = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState({ w: 1106, h: 850 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => { if (el.clientWidth && el.clientHeight) setPage({ w: el.clientWidth, h: el.clientHeight }) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, width: page.w, ...crewLayout(page.w, page.h) }
}

const SHIFT: readonly HeroState[] = ['typing', 'typing', 'done', 'idle', 'thinking', 'thinking', 'done']
const STEP_MS = 3200
/** Everyone one step on at a time, no two at the same step. It waits while the window is not in front. */
function useShift(): (m: Member, i: number) => HeroState {
  const [step, setStep] = useState(0)
  useEffect(() => {
    const t = setInterval(() => { if (document.hasFocus() && !document.hidden && motionAllowed()) setStep((n) => n + 1) }, STEP_MS)
    return () => clearInterval(t)
  }, [])
  return (m, i) => (m.id === OWN ? 'asleep' : SHIFT[(step + i * 2) % SHIFT.length]!)
}

/** The pointer has rested this long: they stop watching it. */
const STARE_MS = 3500
/** Whoever has nothing to do watches the pointer: one listener writes each one's direction into a ref the motion loop reads. */
function useCrewEyes() {
  const eyes = useRef(new Map<string, { el: HTMLElement | null; pointer: { current: Gaze | null } }>())
  const [watching, setWatching] = useState(false)
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(rest.current), [])
  const of = (id: string) => {
    let e = eyes.current.get(id)
    if (!e) eyes.current.set(id, (e = { el: null, pointer: { current: null } }))
    return e
  }
  return {
    watching,
    of,
    page: {
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const reach = e.currentTarget.clientWidth * 0.42
        for (const { el, pointer } of eyes.current.values()) {
          if (!el) continue
          const r = el.getBoundingClientRect()
          // The eyes sit in the upper third of the figure.
          pointer.current = { x: (e.clientX - r.left - r.width / 2) / reach, y: (e.clientY - r.top - r.height * 0.34) / reach }
        }
        setWatching(true)
        clearTimeout(rest.current)
        rest.current = setTimeout(() => setWatching(false), STARE_MS)
      },
      onPointerLeave: () => {
        clearTimeout(rest.current)
        setWatching(false)
      }
    }
  }
}

/** What the one you point at does: a small plate over the hem of its cape that never leaves the page. */
function Job({ x, top, width, children }: { x: number; top: number; width: number; children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [half, setHalf] = useState(0)
  useLayoutEffect(() => setHalf((ref.current?.offsetWidth ?? 0) / 2), [children, width])
  const most = Math.max(0, width / 2 - half - 8)
  return <p ref={ref} className="crew-job" style={{ left: `calc(50% + ${Math.max(-most, Math.min(most, x))}px)`, top }} data-crew-job>{children}</p>
}

/** How long a Hero is happy about being taken on before its chat opens. */
const cheer = async () => { if (motionAllowed()) await new Promise((r) => setTimeout(r, 620)) }

export function OnShift() {
  const { ref, width, s, gap, size, ring, top: down } = useLayout()
  const { adding, takeOn, menu } = useTakeOn(cheer)
  const shift = useShift()
  const eyes = useCrewEyes()
  const [at, setAt] = useState<string | null>(null)
  // A sweep across the crew wakes nobody: the pointer has to stay a moment.
  const intent = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(intent.current), [])
  const point = (id: string | null) => {
    clearTimeout(intent.current)
    intent.current = setTimeout(() => setAt(id), id ? 70 : 140)
  }
  const forward = adding ?? at

  const row = (crew: Member[], from: number) => (
    <div className="relative w-full shrink-0" style={{ height: size }}>
      {crew.map((m, i) => {
        const on = m.id === forward, state = shift(m, from + i), eye = eyes.of(m.id)
        const x = (i - 1.5) * gap
        const top = i === 0 || i === 3 ? (from ? -ring : ring) : 0
        const place = { width: size, height: size, left: `calc(50% + ${x - size / 2}px)`, top }
        const busy = !on && state !== 'idle' && state !== 'done'
        return (
          <div key={m.id}>
            <div ref={(el) => { eye.el = el }} className={cx('crew-hero', on && 'is-forward', m.id === OWN && !on && 'is-waiting')} style={place}>
              <Blob color={m.color} shape={m.shape} size={size} seed={m.id} resting state={on ? 'done' : state} hop={on ? (adding ? 2 : 1) : 0} looking={eyes.watching && !busy} pointer={eye.pointer} />
            </div>
            {/* What you point at stays where it is while the Hero over it hops, so the pointer never loses it. */}
            <button type="button" className="crew-hit own-hover" style={place}
              aria-label={m.id === OWN ? `Make your own ${DOT_NAME.Dot}` : `Take on ${m.name}. ${m.role}.`}
              onPointerEnter={() => point(m.id)} onPointerLeave={() => point(null)}
              onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setAt(m.id) }} onBlur={() => setAt((v) => (v === m.id ? null : v))}
              onClick={(e) => { const bot = marketBot(m.id); if (bot) takeOn(bot, e.currentTarget); else openNewDot() }}
              data-hero={m.id} />
            {on && <Job x={x} top={top + size * 0.8} width={width}>{m.role}</Job>}
          </div>
        )
      })}
    </div>
  )

  return (
    <div ref={ref} className="crew-page scroll-quiet relative h-full min-h-0 w-full flex-1 overflow-x-hidden overflow-y-auto" style={{ ['--s' as string]: s }} data-dots-empty {...eyes.page}>
      <div className="drag absolute inset-x-0 top-0 h-[45px]" />
      {menu}
      <div className="relative flex min-h-full flex-col items-center justify-center" style={{ paddingTop: down }}>
        {row(TOP, 0)}
        <div className="crew-words">
          <h1 className="crew-title">Your 24/7 assistants.</h1>
          {/* True as it stands: on its own computer a Hero works around the clock, on this one while it is on. */}
          <p className="crew-line">Give one its own computer and it works while you sleep.</p>
          <button type="button" className="crew-go bg-action text-action-ink hover:bg-action-hi" onClick={openNewDot} onPointerEnter={() => point(OWN)} onPointerLeave={() => point(null)} data-hero-own>Make your own {DOT_NAME.Dot}</button>
          <button type="button" className="crew-more" onClick={() => openDotsView({ kind: 'market' })}>See all ready-made {DOT_NAME.Dots}</button>
        </div>
        {row(BOTTOM, 4)}
      </div>
    </div>
  )
}
