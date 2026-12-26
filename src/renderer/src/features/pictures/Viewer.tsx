/**
 * The in-app picture viewer (ChatGPT/Claude style): the app dims away, the picture grows out
 * of its thumbnail to as big as fits, and flies back when it closes (X, Esc, a click outside).
 * Arrows (buttons and keys) step through every picture of the chat; Save as, Copy picture and
 * Show in Finder sit top right; pinch, scroll or double-click zoom, drag pans a zoomed picture.
 * Focus stays inside while it is open and goes back to the picture's thumbnail after.
 *
 * Helm's design rules: no backdrop blur and no soft shadows, so the app fades away behind a solid
 * layer of the app's own colour, and depth comes from hairlines and a top lip.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, Download, FolderOpen, Minus, Plus, X } from 'lucide-react'
import type { PictureRef } from '@shared/pictures'
import { useController } from '../../state/controller'
import { loadGeneratedImage } from '../../lib/generated-image'
import { shotImage } from '../../components/ScreenCard'
import { CAPTION_W, fileManager, isMac, isWin } from '../../lib/platform'
import { Tooltip } from '../../components/ui/Tooltip'
import { cx } from '../../components/ui/cx'
import { pictureFile, type ChatPicture } from './chat-pictures'
import { clampView, counterText, FIT, fitSize, maxScale, step, toggleZoom, wheelFactor, zoomAt, type Size, type View } from './zoom'

/** What the viewer has for a picture: its thumbnail first, then the full file. */
interface Shown {
  url: string
  w: number
  h: number
  full: boolean
}

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
const OPEN_MS = 280
const CLOSE_MS = 200
/** Room around the picture: the top bar, the zoom bar and the arrows. */
const INSET = { top: 64, bottom: 72, side: 76 }
/** A thumbnail stands in at the full picture's shape until the file arrives (its own pixels are too few to size by). */
const STAND_IN = 4000

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

function measure(url: string): Promise<Size | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img.naturalWidth > 0 ? { w: img.naturalWidth, h: img.naturalHeight } : null)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

function thumbButton(root: ParentNode, key: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-picture-key="${CSS.escape(key)}"]`)
}

/** The rectangle a picture flies from / back to: its thumbnail, when it is on screen. */
function thumbRect(el: HTMLElement | null): DOMRect | null {
  if (!el?.isConnected) return null
  const r = (el.querySelector('img') ?? el).getBoundingClientRect()
  const visible = r.width > 4 && r.height > 4 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth
  return visible ? r : null
}

/** The transform that puts `frame` over `from` (same centre, same area), for the grow/shrink. */
function flyTransform(from: DOMRect, frame: DOMRect): string {
  const s = Math.sqrt((from.width * from.height) / Math.max(1, frame.width * frame.height))
  const dx = from.left + from.width / 2 - (frame.left + frame.width / 2)
  const dy = from.top + from.height / 2 - (frame.top + frame.height / 2)
  return `translate(${dx}px, ${dy}px) scale(${s})`
}

export function PictureViewer(props: { pictures: ChatPicture[]; start: number; from: HTMLElement | null; root: ParentNode; onClosed: () => void }) {
  const { pictures, root, from, onClosed } = props
  const { host } = useController()
  const [index, setIndex] = useState(props.start)
  const [shown, setShown] = useState<Record<string, Shown | 'missing'>>({})
  const [view, setViewState] = useState<View>(FIT)
  const [smooth, setSmooth] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [stage, setStage] = useState<Size>({ w: 0, h: 0 })
  const [notice, setNotice] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const dialog = useRef<HTMLDivElement | null>(null)
  const scrim = useRef<HTMLDivElement | null>(null)
  const chrome = useRef<HTMLDivElement | null>(null)
  const stageEl = useRef<HTMLDivElement | null>(null)
  const clip = useRef<HTMLDivElement | null>(null)
  const frame = useRef<HTMLDivElement | null>(null)
  const loading = useRef(new Set<string>())
  const grown = useRef(false)
  const closing = useRef(false)
  const drag = useRef<{ id: number; x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const pressedOutside = useRef(false)

  const pic = pictures[index] ?? pictures[0]!
  const cur = shown[pic.key]
  const natural: Size | null = cur && cur !== 'missing' ? { w: cur.w, h: cur.h } : null
  const fit = natural ? fitSize(natural, stage) : { w: 0, h: 0 }
  const max = natural ? maxScale(natural, fit) : 4

  // The latest values for the window-wide listeners (added once).
  const live = useRef({ view, fit, stage, natural, max })
  live.current = { view, fit, stage, natural, max }

  const setView = useCallback((v: View, animate = false) => {
    setSmooth(animate)
    setViewState(v)
  }, [])

  /* ---------------------------------------------------------------- loading */

  const put = useCallback((key: string, v: Shown | 'missing') => {
    setShown((all) => {
      const was = all[key]
      // A late thumbnail never replaces the full picture.
      if (v !== 'missing' && !v.full && was && was !== 'missing' && was.full) return all
      return { ...all, [key]: v }
    })
  }, [])

  const fullOf = useCallback(
    async (p: ChatPicture): Promise<Shown | null> => {
      if (p.source.kind === 'screen') {
        const url = await shotImage(p.source.id)
        const size = url ? await measure(url) : null
        return url && size ? { url, ...size, full: true } : null
      }
      const { path, generated } = p.source
      if (host.loadPicture) {
        const got = await host.loadPicture(path).catch(() => null)
        return got ? { url: got.url, w: got.width || STAND_IN, h: got.height || STAND_IN, full: true } : null
      }
      // No main to ask (screenshot scenarios): the best preview there is.
      const url = generated ? await loadGeneratedImage(path) : ((await host.thumbnail?.(path).catch(() => null)) ?? null)
      const size = url ? await measure(url) : null
      return url && size ? { url, ...size, full: true } : null
    },
    [host]
  )

  const want = useCallback(
    (p: ChatPicture | undefined) => {
      if (!p || loading.current.has(p.key)) return
      loading.current.add(p.key)
      const img = thumbButton(root, p.key)?.querySelector('img')
      if (img?.src && img.naturalWidth > 0) {
        const k = STAND_IN / Math.max(img.naturalWidth, img.naturalHeight)
        const w = p.width ?? Math.round(img.naturalWidth * k)
        const h = p.height ?? Math.round(img.naturalHeight * k)
        put(p.key, { url: img.src, w, h, full: false })
      }
      void fullOf(p).then((got) => {
        if (got) put(p.key, got)
        else if (!img?.src) put(p.key, 'missing')
      })
    },
    [root, fullOf, put]
  )

  useEffect(() => {
    want(pictures[index])
    want(pictures[index + 1])
    want(pictures[index - 1])
  }, [index, pictures, want])

  /* ---------------------------------------------------------------- stage */

  useLayoutEffect(() => {
    const el = stageEl.current
    if (!el) return
    const read = () => setStage({ w: el.clientWidth, h: el.clientHeight })
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  /* ---------------------------------------------------------------- open / close */

  useLayoutEffect(() => {
    dialog.current?.focus({ preventScroll: true })
    const quick = reducedMotion()
    scrim.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: quick ? 120 : 220, easing: 'ease-out' })
    chrome.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: quick ? 120 : 220, delay: quick ? 0 : 80, easing: 'ease-out', fill: 'backwards' })
  }, [])

  useLayoutEffect(() => {
    if (grown.current || fit.w <= 0 || !frame.current) return
    grown.current = true
    const f = frame.current.getBoundingClientRect()
    const r = reducedMotion() ? null : thumbRect(from)
    if (r) frame.current.animate([{ transform: flyTransform(r, f), opacity: 0.5 }, { transform: 'none', opacity: 1 }], { duration: OPEN_MS, easing: EASE })
    else frame.current.animate([{ transform: 'scale(0.97)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: EASE })
  }, [fit.w, from])

  const close = useCallback(() => {
    if (closing.current) return
    closing.current = true
    const target = thumbButton(root, pic.key) ?? from
    const quick = reducedMotion()
    const anims: Animation[] = []
    if (scrim.current) anims.push(scrim.current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: quick ? 100 : CLOSE_MS, easing: 'ease-in', fill: 'forwards' }))
    chrome.current?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 110, easing: 'ease-in', fill: 'forwards' })
    if (frame.current) {
      const f = frame.current.getBoundingClientRect()
      const r = quick || live.current.view.scale > 1.001 ? null : thumbRect(target)
      anims.push(
        r
          ? frame.current.animate([{ transform: 'none', opacity: 1 }, { transform: flyTransform(r, f), opacity: 0.6 }], { duration: CLOSE_MS, easing: EASE, fill: 'forwards' })
          : frame.current.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(0.97)', opacity: 0 }], { duration: quick ? 100 : 160, easing: 'ease-in', fill: 'forwards' })
      )
    }
    let done = false
    const finish = () => {
      if (done) return
      done = true
      onClosed()
      // Back to the picture the user was looking at (or the one the user opened it from).
      ;(target?.isConnected ? target : from)?.focus({ preventScroll: true })
    }
    void Promise.all(anims.map((a) => a.finished)).then(finish, finish)
    setTimeout(finish, CLOSE_MS + 200)
  }, [root, pic.key, from, onClosed])

  /* ---------------------------------------------------------------- actions */

  const go = useCallback(
    (by: -1 | 1) => {
      setIndex((i) => {
        const n = step(i, by, pictures.length)
        if (n !== i) setView(FIT)
        return n
      })
    },
    [pictures.length, setView]
  )

  const say = useCallback((text: string) => setNotice(text), [])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 2400)
    return () => clearTimeout(t)
  }, [notice])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const refOf = useCallback((): PictureRef | null => {
    const file = pictureFile(pic)
    if (file) return { path: file }
    const s = shown[pic.key]
    return s && s !== 'missing' ? { dataUrl: s.url, name: pic.name } : null
  }, [pic, shown])

  const copy = useCallback(() => {
    const ref = refOf()
    if (!ref || !host.copyPicture) return say('This picture cannot be copied here.')
    void host.copyPicture(ref).then(
      (ok) => (ok ? setCopied(true) : say('Tinihero could not copy that picture.')),
      () => say('Tinihero could not copy that picture.')
    )
  }, [refOf, host, say])

  const save = useCallback(() => {
    const ref = refOf()
    if (!ref || !host.savePicture) return say('This picture cannot be saved here.')
    void host.savePicture(ref).then(
      (path) => path && say(`Saved as ${path.split(/[\\/]/).pop()}`),
      () => say('Tinihero could not save that picture.')
    )
  }, [refOf, host, say])

  const file = pictureFile(pic)
  const reveal = useCallback(() => {
    if (!file || !host.revealFile) return
    void host.revealFile(file).catch(() => say('That file is gone.'))
  }, [file, host, say])

  const zoomBy = useCallback(
    (k: number) => {
      const { view: v, fit: f, stage: s, max: m } = live.current
      if (f.w <= 0) return
      setView(zoomAt(v, v.scale * k, { x: 0, y: 0 }, f, s, m), true)
    },
    [setView]
  )

  /* ---------------------------------------------------------------- keys */

  const keys = useRef({ close, go, zoomBy, copy, setView })
  keys.current = { close, go, zoomBy, copy, setView }
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const k = keys.current
      const mod = e.metaKey || e.ctrlKey
      if (e.key === 'Tab') {
        // Focus stays inside the viewer.
        const items = [...(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])]
        if (items.length === 0) return e.preventDefault()
        const at = items.indexOf(document.activeElement as HTMLElement)
        const next = e.shiftKey ? (at <= 0 ? items.length - 1 : at - 1) : at === -1 || at === items.length - 1 ? 0 : at + 1
        items[next]?.focus()
      } else if (e.key === 'Escape') k.close()
      else if (e.key === 'ArrowLeft') k.go(-1)
      else if (e.key === 'ArrowRight') k.go(1)
      else if (!mod && (e.key === '+' || e.key === '=')) k.zoomBy(1.5)
      else if (!mod && (e.key === '-' || e.key === '_')) k.zoomBy(1 / 1.5)
      else if (!mod && e.key === '0') k.setView(FIT, true)
      else if (mod && e.key.toLowerCase() === 'c') k.copy()
      else return
      // Nothing behind the viewer (the chat's own Esc, the composer) hears a key it used.
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [])

  /* ---------------------------------------------------------------- pointer */

  const pointAt = (clientX: number, clientY: number) => {
    const r = stageEl.current?.getBoundingClientRect()
    return r ? { x: clientX - (r.left + r.width / 2), y: clientY - (r.top + r.height / 2) } : { x: 0, y: 0 }
  }

  useEffect(() => {
    const el = dialog.current
    if (!el) return
    const on = (e: WheelEvent) => {
      e.preventDefault()
      const { view: v, fit: f, stage: s, max: m } = live.current
      if (f.w <= 0) return
      const at = pointAt(e.clientX, e.clientY)
      if (e.ctrlKey) setView(zoomAt(v, v.scale * wheelFactor(e.deltaY, true), at, f, s, m))
      else if (v.scale > 1.001) setView(clampView({ scale: v.scale, x: v.x - e.deltaX, y: v.y - e.deltaY }, f, s))
      else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) setView(zoomAt(v, v.scale * wheelFactor(e.deltaY, false), at, f, s, m))
    }
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [setView])

  const onPointerDown = (e: ReactPointerEvent) => {
    dragged.current = false
    if (e.button !== 0 || live.current.view.scale <= 1.001) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }
    setDragging(true)
  }
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
    const { view: v, fit: f, stage: s } = live.current
    setView(clampView({ scale: v.scale, x: d.vx + dx, y: d.vy + dy }, f, s))
  }
  const onPointerUp = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    dragged.current = d.moved
    drag.current = null
    setDragging(false)
  }

  /* ---------------------------------------------------------------- draw */

  const total = pictures.length
  const zoomed = view.scale > 1.001
  // Fitted it says Fit; zoomed in, how big against the picture's real pixels.
  const percent = zoomed && natural && fit.w > 0 && cur !== 'missing' && cur?.full ? Math.round(((fit.w * view.scale) / natural.w) * 100) : null
  const left = (stage.w - fit.w) / 2
  const top = (stage.h - fit.h) / 2

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={`Picture viewer: ${pic.name}`}
      tabIndex={-1}
      className="no-drag fixed inset-0 z-[95] select-none outline-none"
      data-picture-viewer
      data-picture-index={index}
      data-picture-zoom={view.scale.toFixed(2)}
      data-picture-full={cur && cur !== 'missing' && cur.full ? 'yes' : 'no'}
      onPointerDownCapture={(e) => {
        // Where the press began decides a click: a zoomed picture captures the pointer, so the click itself lands on the stage.
        const t = e.target
        pressedOutside.current = t === e.currentTarget || t === scrim.current || t === clip.current || t === stageEl.current
      }}
      onClick={() => {
        // A click on the dimmed area (not the picture, not a button) closes; the end of a drag does not.
        if (dragged.current) return void (dragged.current = false)
        if (pressedOutside.current) close()
      }}
    >
      {/* Solid (the fade-in is the dimming): no app text may show through behind the picture. */}
      <div ref={scrim} className="absolute inset-0 bg-app" data-picture-scrim />

      {/* A zoomed picture stays between the top bar and the zoom bar, so the name and buttons stay readable. */}
      <div ref={clip} className="absolute inset-x-0 overflow-hidden" style={{ top: INSET.top, bottom: INSET.bottom }}>
      <div
        ref={stageEl}
        className="absolute inset-y-0"
        style={{ left: INSET.side, right: INSET.side }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        // On the stage, not the picture: a zoomed picture captures the pointer, so its double-click lands here.
        onDoubleClick={(e) => !pressedOutside.current && natural && setView(toggleZoom(view, pointAt(e.clientX, e.clientY), natural, fit, stage), true)}
      >
        {cur === 'missing' && (
          <div className="absolute inset-0 grid place-items-center text-[13px] text-fg3" data-picture-missing>
            This picture is gone from this computer.
          </div>
        )}
        {cur && cur !== 'missing' && fit.w > 0 && (
          <div ref={frame} key={pic.key} className="absolute" style={{ left, top, width: fit.w, height: fit.h }} data-picture-frame>
            <img
              src={cur.url}
              alt={`${pic.caption}: ${pic.name}`}
              draggable={false}
              className={cx(
                'block h-full w-full rounded-[6px] border border-line2 bg-tile object-contain',
                dragging ? 'cursor-grabbing' : zoomed ? 'cursor-grab' : 'cursor-zoom-in',
                smooth && 'transition-transform duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)]'
              )}
              style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`, transformOrigin: 'center', willChange: 'transform' }}
              data-picture-image={pic.key}
            />
          </div>
        )}
      </div>
      </div>

      <div ref={chrome} className="pointer-events-none absolute inset-0">
        {/* Top bar: what this is on the left, the actions on the right. */}
        <div
          className="absolute inset-x-0 top-0 flex h-[64px] items-center justify-between gap-[16px]"
          style={{ paddingLeft: isMac() ? 88 : 18, paddingRight: isWin() ? CAPTION_W + 12 : 16 }}
        >
          <div className="min-w-0">
            <div className="truncate text-[13.5px] leading-[18px] font-medium text-fg" data-picture-name>
              {pic.name}
            </div>
            <div className="flex items-center gap-[6px] text-[12px] leading-[17px] text-fg3">
              <span className="truncate">{pic.caption}</span>
              {total > 1 && (
                <>
                  <span className="text-fg4" aria-hidden>
                    ·
                  </span>
                  <span className="shrink-0 tabular-nums" data-picture-counter>
                    {counterText(index, total)}
                  </span>
                </>
              )}
            </div>
          </div>
          <div className="pointer-events-auto flex shrink-0 items-center gap-[8px]">
            <Group>
              <BarButton label="Save as…" onClick={save} action="save">
                <Download size={15} strokeWidth={1.6} />
              </BarButton>
              <BarButton label={copied ? 'Copied' : 'Copy picture'} onClick={copy} action="copy">
                {copied ? <Check size={15} strokeWidth={1.8} className="text-success" /> : <Copy size={15} strokeWidth={1.6} />}
              </BarButton>
              {file && host.revealFile && (
                <BarButton label={`Show in ${fileManager()}`} onClick={reveal} action="reveal">
                  <FolderOpen size={15} strokeWidth={1.6} />
                </BarButton>
              )}
            </Group>
            <Tooltip label="Close (Esc)" side="bottom">
              <button type="button" aria-label="Close" onClick={close} className={ROUND_BUTTON + ' h-[38px] w-[38px]'} data-viewer-action="close">
                <X size={17} strokeWidth={1.7} />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* Arrows through the chat's pictures. */}
        {total > 1 && (
          <>
            <div className="pointer-events-auto absolute top-1/2 left-[16px] -translate-y-1/2">
              <Tooltip label="Previous picture (←)" side="right">
                <button type="button" aria-label="Previous picture" disabled={index === 0} onClick={() => go(-1)} className={ROUND_BUTTON + ' h-[44px] w-[44px]'} data-viewer-action="prev">
                  <ChevronLeft size={20} strokeWidth={1.7} />
                </button>
              </Tooltip>
            </div>
            <div className="pointer-events-auto absolute top-1/2 right-[16px] -translate-y-1/2">
              <Tooltip label="Next picture (→)" side="bottom">
                <button type="button" aria-label="Next picture" disabled={index === total - 1} onClick={() => go(1)} className={ROUND_BUTTON + ' h-[44px] w-[44px]'} data-viewer-action="next">
                  <ChevronRight size={20} strokeWidth={1.7} />
                </button>
              </Tooltip>
            </div>
          </>
        )}

        {/* Zoom, bottom centre; a short note (Saved, could not copy) sits just above it. */}
        <div className="absolute inset-x-0 bottom-[18px] flex flex-col items-center gap-[10px]">
          <div role="status" aria-live="polite" className="min-h-[30px]">
            {notice && (
              <div className="pop-in rounded-[9px] border border-line3 bg-pop px-[12px] py-[6px] text-[12.5px] text-fg shadow-[inset_0_1px_0_0_var(--color-line3)]" data-picture-notice>
                {notice}
              </div>
            )}
          </div>
          <div className="pointer-events-auto">
            <Group>
              <BarButton label="Zoom out (−)" onClick={() => zoomBy(1 / 1.5)} disabled={!zoomed} action="zoom-out" side="top">
                <Minus size={15} strokeWidth={1.7} />
              </BarButton>
              <Tooltip label="Fit to the window (0)" side="top">
                <button
                  type="button"
                  aria-label={zoomed ? 'Fit to the window' : 'Fitted to the window'}
                  onClick={() => setView(FIT, true)}
                  className="h-[30px] min-w-[58px] rounded-[8px] px-[8px] text-[12.5px] text-fg2 tabular-nums hover:text-fg"
                  data-viewer-action="fit"
                >
                  {percent === null ? 'Fit' : `${percent}%`}
                </button>
              </Tooltip>
              <BarButton label="Zoom in (+)" onClick={() => zoomBy(1.5)} disabled={!natural || view.scale >= max - 0.001} action="zoom-in" side="top">
                <Plus size={15} strokeWidth={1.7} />
              </BarButton>
            </Group>
          </div>
        </div>
      </div>

      <div className="sr-only" aria-live="polite">
        {total > 1 ? `Picture ${index + 1} of ${total}. ` : ''}
        {pic.caption}, {pic.name}
      </div>
    </div>
  )
}

/** A raised round button: a hairline, a lighter top lip. */
const ROUND_BUTTON =
  'grid place-items-center rounded-full border border-line3 bg-pop text-fg2 shadow-[inset_0_1px_0_0_var(--color-line3)] hover:text-fg disabled:pointer-events-none disabled:opacity-30'

/** A tray of buttons on one raised surface (the toolbar and the zoom control). */
function Group({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-[2px] rounded-[12px] border border-line3 bg-pop p-[3px] shadow-[inset_0_1px_0_0_var(--color-line3)]">{children}</div>
}

function BarButton(props: { label: string; onClick: () => void; disabled?: boolean; action: string; side?: 'top' | 'bottom'; children: ReactNode }) {
  return (
    <Tooltip label={props.label} side={props.side ?? 'bottom'}>
      <button
        type="button"
        aria-label={props.label}
        disabled={props.disabled}
        onClick={props.onClick}
        className="grid h-[30px] w-[30px] place-items-center rounded-[8px] text-fg2 hover:text-fg disabled:pointer-events-none disabled:opacity-35"
        data-viewer-action={props.action}
      >
        {props.children}
      </button>
    </Tooltip>
  )
}
