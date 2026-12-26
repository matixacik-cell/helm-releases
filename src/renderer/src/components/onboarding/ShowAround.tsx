/**
 * After the welcome, two real places in the app: where to type and where to change the model. A soft light on one at
 * a time and one short line. The app under it works the whole time; a click on the place itself counts as Next, and
 * it moves on by itself, so it is over in under ten seconds.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { pull, type Spring } from '@shared/cape'
import { motionAllowed } from '../together/avatar-motion'
import { Button } from '../settings/ui'
import { cx } from '../ui/cx'

const SPOT_MS = 4400
const PAD = 6
const WORDS_W = 262
const GAP = 14

interface Rect { x: number; y: number; w: number; h: number }
interface Spot { id: 'task' | 'model'; el: HTMLElement; line: string }

function rectOf(el: Element): Rect | null {
  const r = el.getBoundingClientRect()
  const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)
  // Mostly off screen, folded away or not drawn: not a place to show.
  if (r.width < 8 || r.height < 8 || w < r.width * 0.6 || h < r.height * 0.6) return null
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}
const seen = (selector: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>(selector)].find((el) => !el.closest('[inert]') && rectOf(el))
function findSpots(): Spot[] {
  const list: Spot[] = []
  const task = seen('[data-composer]')
  const model = seen('[data-composer-model]')
  if (task) list.push({ id: 'task', el: task, line: 'Type here what you want done.' })
  if (model) list.push({ id: 'model', el: model, line: 'Change the model here.' })
  return list
}

export function ShowAround({ onEnd }: { onEnd: () => void }) {
  const [spots, setSpots] = useState<Spot[] | null>(null)
  const [at, setAt] = useState(0)
  const [leaving, setLeaving] = useState(false)
  const done = useRef(onEnd)
  done.current = onEnd
  // The app was drawn a moment ago: its places are looked up once it stands.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const found = findSpots()
      if (found.length) setSpots(found)
      else done.current()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [])
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => done.current(), motionAllowed() ? 200 : 0)
    return () => window.clearTimeout(timer)
  }, [leaving])
  if (!spots) return null
  const onward = () => {
    let i = at + 1
    while (i < spots.length && !rectOf(spots[i]!.el)) i++
    if (i < spots.length) setAt(i)
    else setLeaving(true)
  }
  return <Light spots={spots} at={at} onNext={onward} onEnd={() => setLeaving(true)} leaving={leaving} />
}

function Light({ spots, at, onNext, onEnd, leaving }: { spots: Spot[]; at: number; onNext: () => void; onEnd: () => void; leaving: boolean }) {
  const spot = spots[at]!
  const light = useRef<HTMLDivElement | null>(null)
  const words = useRef<HTMLDivElement | null>(null)
  const springs = useRef<[Spring, Spring, Spring, Spring] | null>(null)
  const next = useRef(onNext)
  next.current = onNext
  const end = useRef(onEnd)
  end.current = onEnd
  const [held, setHeld] = useState(false)

  // The light glides from one place to the other; the words stand right above or under it.
  useLayoutEffect(() => {
    const el = light.current, box = words.current
    if (!el || !box) return
    const goal = (r: Rect): number[] => [r.x - PAD, r.y - PAD, r.w + PAD * 2, r.h + PAD * 2]
    const put = (r: Rect) => {
      const left = r.w > WORDS_W + 40 ? r.x + 16 : r.x + r.w / 2 - WORDS_W / 2
      const above = r.y > box.offsetHeight + GAP + PAD + 48
      box.style.left = `${Math.max(12, Math.min(window.innerWidth - WORDS_W - 12, left))}px`
      box.style.top = `${above ? r.y - PAD - GAP - box.offsetHeight : r.y + r.h + PAD + GAP}px`
    }
    const first = rectOf(spot.el)
    if (!first) return
    put(first)
    springs.current ??= goal(first).map((v) => [v, 0]) as [Spring, Spring, Spring, Spring]
    const s = springs.current
    const draw = () => {
      el.style.transform = `translate(${s[0][0].toFixed(2)}px, ${s[1][0].toFixed(2)}px)`
      el.style.width = `${Math.max(0, s[2][0]).toFixed(2)}px`
      el.style.height = `${Math.max(0, s[3][0]).toFixed(2)}px`
    }
    const moves = motionAllowed()
    let last = performance.now(), frame = 0
    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
      last = now
      // Read every time: the window may change size under it.
      const r = rectOf(spot.el)
      if (r) {
        goal(r).forEach((v, i) => { if (moves) pull(s[i]!, v, 11, 0.95, dt); else s[i] = [v, 0] })
        put(r)
      }
      draw()
      frame = requestAnimationFrame(step)
    }
    draw()
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [spot])

  useEffect(() => {
    if (held || leaving) return
    const timer = window.setTimeout(() => next.current(), SPOT_MS)
    return () => window.clearTimeout(timer)
  }, [at, held, leaving])
  useEffect(() => {
    if (leaving) return
    const press = (e: Event) => { if (e.target instanceof Node && spot.el.contains(e.target)) next.current() }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      end.current()
    }
    // `click`: the real thing does its own job first.
    document.addEventListener('click', press)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('click', press)
      window.removeEventListener('keydown', key, true)
    }
  }, [spot, leaving])

  const last = at === spots.length - 1
  return (
    <div className="view-in pointer-events-none fixed inset-0 z-[90] overflow-hidden transition-opacity duration-200" style={{ opacity: leaving ? 0 : 1 }} data-show-around={spot.id}>
      <div ref={light} className="absolute top-0 left-0 rounded-[16px] border border-fg4" style={{ boxShadow: '0 0 0 200vmax color-mix(in srgb, var(--color-app) 40%, transparent)' }} aria-hidden data-show-around-light />
      <div
        ref={words}
        key={spot.id}
        role="dialog"
        aria-label="A look around"
        className="fade-up pointer-events-auto absolute rounded-[13px] border border-line3 bg-pop px-[14px] pt-[12px] pb-[10px]"
        style={{ width: WORDS_W }}
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        data-show-around-words
      >
        <p className="text-[14px] leading-[20px] text-fg">{spot.line}</p>
        <div className="mt-[8px] flex items-center justify-end">
          {!last && <Button tone="ghost" className="h-[28px]" onClick={onEnd} data-show-around-skip>Skip</Button>}
          <Button tone="primary" className={cx('h-[28px]')} onClick={onNext} data-show-around-next>{last ? 'Done' : 'Next'}</Button>
        </div>
      </div>
    </div>
  )
}
