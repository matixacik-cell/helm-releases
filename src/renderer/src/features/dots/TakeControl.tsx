/**
 * A dot's own computer on screen (shared/dot-screen.ts, main/dots/remote.ts):
 *
 *   TakeoverCard   "<Dot> needs you: Log in to Gmail" in its chat: its computer live inside the message
 *                  (LiveScreen), with Take control and Cancel.
 *   DotScreen      the whole window shows the dot's desktop: the user clicks, types, scrolls and pastes
 *                  into it themselves; the top bar has its name, "You're in control" and a big Give back.
 *                  From the dot's page the same screen is Watch (view only, Close).
 *
 * Give back answers the card allowed (the dot hears "carry on" and continues from there), Cancel answers it denied (the dot stops
 * that step and asks). Either can come from another screen (the user's phone): the screen then closes itself.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, ArrowRight, Check, Globe, MonitorSmartphone, RotateCw, X } from 'lucide-react'
import { ADDRESS_HINT, ADDRESS_MAX, HANDOFF_THANKS, MOD, shownAddress, takeOverAsk, toPage, type ScreenButton, type ScreenIn, type ScreenOut } from '@shared/dot-screen'
import { Switch } from '../../components/settings/ui'
import { dotIdOfChat } from '@shared/dots'
import { cx } from '../../components/ui/cx'
import { Shimmer } from '../../components/ui/Shimmer'
import { chromeRightEdge } from '../../components/WindowChrome'
import { useController } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { DotAvatar } from './parts'
import { LiveScreen } from './LiveScreen'
import { dotsRemoteApi } from './remote'
import { useDots } from './store'
import { DOT_NAME } from '@shared/edition'

type Approval = Extract<TimelineItem, { kind: 'approval' }>

/* ------------------------------------------------------------------ which screen is open */

export interface ScreenOpen {
  dot: string
  /** The user came to take control (from its card); else Watch. */
  control: boolean
  /** The card it answers (control only). */
  chatId?: string
  requestId?: string
}

let open: ScreenOpen | null = null
const listeners = new Set<() => void>()
const setOpen = (v: ScreenOpen | null): void => {
  open = v
  for (const l of listeners) l()
}
export const openDotScreen = (v: ScreenOpen): void => setOpen(v)
export const closeDotScreen = (): void => setOpen(null)
const useOpen = (): ScreenOpen | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => open
  )

/* ------------------------------------------------------------------ the card */

export function TakeoverCard({ chat, item }: { chat: Chat; item: Approval }) {
  const { respond } = useController()
  const dotId = dotIdOfChat(chat.id)
  const dot = useDots().dots.find((d) => d.id === dotId)
  if (item.state !== 'waiting') {
    const done = item.state === 'allowed'
    return (
      <div className="flex items-center gap-[8px] text-[13px] text-fg3" data-approval={item.state} data-takeover={item.state}>
        {done ? <Check size={14} strokeWidth={1.6} className="shrink-0 text-fg3" /> : <X size={14} strokeWidth={1.6} className="shrink-0 text-red" />}
        <span className="shrink-0">{done ? 'You did it:' : 'Cancelled:'}</span>
        <span className="truncate text-fg2">{item.title}</span>
        {done && <span className="shrink-0 text-fg3">· {HANDOFF_THANKS}</span>}
      </div>
    )
  }
  const take = () => dotId && openDotScreen({ dot: dotId, control: true, chatId: chat.id, requestId: item.id })
  const live = !!dotId && !!dotsRemoteApi()
  // Mostly its screen: one short line on top, the live screen across the card, Take control on it.
  return (
    <div className="fade-up w-full max-w-[520px] overflow-hidden rounded-[14px] bg-raised p-[8px]" role="group" aria-label={`${item.heading ?? `Your ${DOT_NAME.dot} needs you`}: ${item.title}`} data-approval="waiting" data-takeover="waiting">
      <div className="flex min-w-0 items-center gap-[8px] px-[4px] pt-[1px] pb-[8px] text-[13px] leading-[18px]" title="It paused and never types passwords or codes itself. Take control, do it, then press Give back.">
        {dot ? <DotAvatar dot={dot} size={18} live={false} /> : <MonitorSmartphone size={15} strokeWidth={1.5} className="shrink-0 text-fg3" />}
        <span className="min-w-0 truncate font-medium text-fg [overflow-wrap:anywhere]" data-takeover-title>{item.title}</span>
        <button
          type="button"
          onClick={() => respond(chat.id, item.id, false)}
          className="ml-auto h-[24px] shrink-0 rounded-[7px] px-[8px] text-[12px] text-fg3 hover:text-fg"
          data-takeover-cancel
        >
          Cancel
        </button>
      </div>
      <div className="relative">
        {live && <LiveScreen dot={dotId!} label={item.title} onOpen={take} />}
        <button
          type="button"
          onClick={take}
          className={cx('h-[34px] rounded-[9px] bg-action px-[16px] text-[13px] font-semibold text-action-ink hover:bg-action-hi active:bg-press',
            live ? 'dot-take-control absolute right-[10px] bottom-[10px]' : 'ml-[4px]')}
          data-takeover-take
        >
          Take control
        </button>
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ the screen */

const BUTTONS: ScreenButton[] = ['left', 'middle', 'right']
/** No picture this long after opening: say so in words instead of waiting silently. */
const NO_PICTURE_MS = 10_000

/** A picture that is one flat colour (an empty page): checked on a tiny copy, so it costs nothing. */
const probe = typeof document === 'undefined' ? null : document.createElement('canvas')
function isFlat(bmp: ImageBitmap): boolean {
  if (!probe) return false
  probe.width = 8
  probe.height = 8
  const g = probe.getContext('2d', { willReadFrequently: true })
  if (!g) return false
  g.drawImage(bmp, 0, 0, 8, 8)
  const d = g.getImageData(0, 0, 8, 8).data
  for (let i = 4; i < d.length; i += 4) {
    if (Math.abs(d[i]! - d[0]!) + Math.abs(d[i + 1]! - d[1]!) + Math.abs(d[i + 2]! - d[2]!) > 12) return false
  }
  return true
}
const modsOf = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number =>
  (e.altKey ? MOD.alt : 0) | (e.ctrlKey ? MOD.ctrl : 0) | (e.metaKey ? MOD.meta : 0) | (e.shiftKey ? MOD.shift : 0)

/** The open screen, over the whole window (mounted once by the Dots page). */
export function DotScreen() {
  const v = useOpen()
  if (!v) return null
  return <Screen key={`${v.dot}:${v.control}:${v.requestId ?? ''}`} v={v} />
}

function Screen({ v }: { v: ScreenOpen }) {
  const { respond } = useController()
  const s = useDots()
  const dot = s.dots.find((d) => d.id === v.dot)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const surface = useRef<HTMLDivElement | null>(null)
  const [info, setInfo] = useState<Extract<ScreenOut, { k: 'screen' }> | null>(null)
  const [closed, setClosed] = useState<string | null>(null)
  const [ended, setEnded] = useState<'done' | 'cancelled' | null>(null)
  const [frames, setFrames] = useState(0)
  /** The last picture was one flat colour: the page is empty. */
  const [flat, setFlat] = useState(false)
  /** No picture yet after NO_PICTURE_MS. */
  const [slow, setSlow] = useState(false)
  /** The address bar while the user edits it (null = it shows the page's address). */
  const [draft, setDraft] = useState<string | null>(null)
  /** The user took it over from Watch (no hand-off): Done gives it back. */
  const [took, setTook] = useState(false)
  const [asking, setAsking] = useState(false)
  const infoRef = useRef(info)
  infoRef.current = info
  const api = dotsRemoteApi()

  useEffect(() => {
    if (!api) {
      setClosed(`Your ${DOT_NAME.dots} computer is not connected.`)
      return
    }
    let drawing = false
    let next: Uint8Array | null = null
    const draw = async (jpeg: Uint8Array): Promise<void> => {
      drawing = true
      try {
        const bmp = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }))
        const c = canvas.current
        if (c) {
          if (c.width !== bmp.width || c.height !== bmp.height) {
            c.width = bmp.width
            c.height = bmp.height
          }
          c.getContext('2d')?.drawImage(bmp, 0, 0)
          setFrames((n) => n + 1)
          setFlat(isFlat(bmp))
        }
        bmp.close()
      } catch {
        // a broken picture: the next one comes
      }
      drawing = false
      if (next) {
        const n = next
        next = null
        void draw(n)
      }
    }
    const offFrame = api.onScreenFrame((jpeg) => {
      // Behind? Only the newest picture matters.
      if (drawing) next = jpeg
      else void draw(jpeg)
    })
    const offInfo = api.onScreenInfo((m) => {
      if (m.k === 'screen') setInfo(m)
      else if (m.k === 'control') setEnded(m.why)
      else if (m.k === 'clipboard') void window.helm.clipboard.writeText(m.text)
      else if (m.k === 'closed') {
        setClosed(m.why)
        setTook(false)
      }
    })
    const width = Math.round(Math.min(2560, (surface.current?.clientWidth ?? 1280) * (window.devicePixelRatio || 1)))
    void api.screenOpen({ dot: v.dot, control: v.control, maxWidth: width }).catch(() => setClosed(`Tinihero could not reach your ${DOT_NAME.dots} computer.`))
    return () => {
      offFrame()
      offInfo()
      api.screenClose()
    }
  }, [])

  useEffect(() => {
    if (frames) return
    const t = window.setTimeout(() => setSlow(true), NO_PICTURE_MS)
    return () => window.clearTimeout(t)
  }, [frames])

  // Done or Cancel from another screen (the user's phone): say so for a moment, then close.
  useEffect(() => {
    if (!ended || took) return
    const t = window.setTimeout(closeDotScreen, 1400)
    return () => window.clearTimeout(t)
  }, [ended])

  // The user's keyboard goes to the dot's page while the user is in control (Escape too: Done is a button).
  const inControl = (v.control || took) && !!info?.control && !ended
  useEffect(() => {
    if (inControl) surface.current?.focus({ preventScroll: true })
  }, [inControl])

  const send = (m: ScreenIn): void => {
    if (inControl) api?.screenInput(m)
  }
  const at = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const c = canvas.current
    const i = infoRef.current
    if (!c || !i) return null
    const r = c.getBoundingClientRect()
    return toPage(e.clientX - r.left, e.clientY - r.top, r.width, r.height, i)
  }
  const lastMove = useRef(0)

  const done = () => {
    if (v.chatId && v.requestId) respond(v.chatId, v.requestId, true)
    closeDotScreen()
  }
  const cancel = () => {
    if (v.chatId && v.requestId) respond(v.chatId, v.requestId, false)
    closeDotScreen()
  }

  const takeOver = () => {
    setAsking(false)
    setTook(true)
    api?.screenInput({ k: 'take' })
  }
  const giveBack = () => {
    api?.screenInput({ k: 'give' })
    closeDotScreen()
  }

  const name = dot?.name ?? `Your ${DOT_NAME.dot}`
  const ask = takeOverAsk(name)
  const status = ended === 'done' ? HANDOFF_THANKS : ended === 'cancelled' ? 'Cancelled' : inControl ? 'You’re in control' : v.control || took ? `Waiting for the ${DOT_NAME.dot}’s computer…` : 'Watching'
  const aspect = info ? `${info.w} / ${info.h}` : '16 / 10'
  const caption = info?.asks ?? (info?.desktop ? undefined : info?.title)

  return (
    <div className="dot-screen-in fixed inset-0 z-[60] flex flex-col bg-frame" role="dialog" aria-modal="true" aria-label={`${name}’s computer`} data-dot-screen={v.control ? 'control' : 'watch'}>
      <header className="drag caption-pad flex h-[52px] shrink-0 items-center gap-[10px] border-b border-line2 pr-[12px]" style={{ paddingLeft: chromeRightEdge() + 14 }}>
        {dot && <DotAvatar dot={dot} size={24} />}
        <div className="min-w-0">
          <div className="flex items-center gap-[8px]">
            <span className="text-[14px] font-medium text-fg">{name}</span>
            <span className={cx('rounded-[6px] px-[7px] py-[1px] text-[12px] leading-[18px]', inControl ? 'bg-action text-action-ink' : 'bg-ink/[0.08] text-fg2')} data-screen-status>
              {status}
            </span>
          </div>
          {caption && <div className="truncate text-[12px] leading-[16px] text-fg3" title={info?.url}>{caption}</div>}
        </div>
        <span className="no-drag ml-auto flex shrink-0 items-center gap-[8px]">
          {v.control && !ended && (
            <button type="button" onClick={cancel} className="h-[34px] rounded-[9px] border border-ink/[0.16] px-[14px] text-[13px] font-medium text-fg" data-screen-cancel>
              Cancel
            </button>
          )}
          {!v.control && !took && (
            <span className="flex items-center gap-[8px] text-[13px] text-fg2" data-screen-watch-only>
              Watch only
              <Switch checked label="Watch only" disabled={!frames || !!closed} onChange={(on) => !on && (dot?.status === 'working' ? setAsking(true) : takeOver())} />
            </span>
          )}
          {took && !closed ? (
            <button type="button" onClick={giveBack} className="h-[34px] min-w-[96px] rounded-[9px] bg-action px-[20px] text-[14px] font-semibold text-action-ink hover:bg-action-hi active:bg-press" data-screen-done>
              Give back
            </button>
          ) : v.control && !ended ? (
            <button type="button" onClick={done} className="h-[34px] min-w-[96px] rounded-[9px] bg-action px-[20px] text-[14px] font-semibold text-action-ink hover:bg-action-hi active:bg-press" data-screen-done>
              Give back
            </button>
          ) : (
            <button type="button" onClick={closeDotScreen} className="h-[34px] rounded-[9px] border border-ink/[0.16] px-[16px] text-[13px] font-medium text-fg" data-screen-close>
              Close
            </button>
          )}
        </span>
      </header>
      {info?.desktop && inControl && (
        <div className="flex shrink-0 justify-end border-b border-line2 px-[12px] py-[4px]">
          <button type="button" className="rounded px-[8px] py-[4px] text-[13px] text-fg2" onClick={() => send({ k: 'clipboard-read' })}>
            Copy desktop clipboard
          </button>
        </div>
      )}
      {!info?.desktop && <div className="flex h-[44px] shrink-0 items-center gap-[4px] border-b border-line2 px-[12px]" data-screen-toolbar>
        {(
          [
            ['back', ArrowLeft, 'Back'],
            ['forward', ArrowRight, 'Forward'],
            ['reload', RotateCw, 'Reload']
          ] as const
        ).map(([to, Icon, label]) => (
          <button
            key={to}
            type="button"
            aria-label={label}
            title={inControl ? label : `${label} (take over first)`}
            disabled={!inControl}
            onClick={() => send({ k: 'nav', to })}
            className="grid h-[30px] w-[30px] place-items-center rounded-[7px] text-fg2 enabled:hover:text-fg disabled:text-fg4"
          >
            <Icon size={15} strokeWidth={1.6} />
          </button>
        ))}
        <form
          className="ml-[6px] flex h-[32px] min-w-0 flex-1 items-center gap-[8px] rounded-[9px] bg-ink/[0.06] px-[11px] focus-within:bg-ink/[0.09]"
          onSubmit={(e) => {
            e.preventDefault()
            const to = (draft ?? '').trim()
            if (!inControl || !to) return
            send({ k: 'go', to })
            setDraft(null)
            surface.current?.focus({ preventScroll: true })
          }}
          data-screen-address
        >
          <Globe size={14} strokeWidth={1.6} className="shrink-0 text-fg3" />
          <input
            value={draft ?? shownAddress(info?.url ?? '')}
            readOnly={!inControl}
            maxLength={ADDRESS_MAX}
            placeholder={inControl ? ADDRESS_HINT : 'Take over to type an address'}
            aria-label="Address"
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => inControl && e.target.select()}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setDraft(null)
                e.currentTarget.blur()
              }
            }}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg4"
            data-screen-address-input
          />
        </form>
      </div>}
      {!info?.desktop && info?.tabs && info.tabs.length > 1 && (
        <div className="scroll-quiet flex h-[36px] shrink-0 items-center gap-[4px] overflow-x-auto border-b border-line2 px-[12px]" role="tablist" aria-label="Tabs" data-screen-tabs>
          {info.tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.active}
              disabled={!inControl && !t.active}
              title={t.url}
              onClick={() => !t.active && send({ k: 'tab', id: t.id })}
              className={cx(
                'h-[26px] max-w-[220px] shrink-0 truncate rounded-[7px] px-[10px] text-[12.5px]',
                t.active ? 'bg-ink/[0.1] text-fg' : 'text-fg3 enabled:hover:text-fg'
              )}
              data-screen-tab={t.active ? 'active' : 'other'}
            >
              {t.title}
            </button>
          ))}
        </div>
      )}
      {asking && (
        <div className="fade-up flex items-center gap-[12px] bg-raised px-[16px] py-[12px]" role="alertdialog" aria-label={ask.title} data-screen-take-ask>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-medium text-fg">{ask.title}</div>
            <div className="text-[12.5px] text-fg2">{ask.detail}</div>
          </div>
          <button type="button" onClick={() => setAsking(false)} className="h-[30px] rounded-[8px] border border-ink/[0.16] px-[13px] text-[12.5px] font-medium text-fg">
            Keep watching
          </button>
          <button type="button" onClick={takeOver} className="h-[30px] rounded-[8px] bg-action px-[14px] text-[12.5px] font-semibold text-action-ink hover:bg-action-hi" data-screen-take>
            Take over
          </button>
        </div>
      )}
      <div
        ref={surface}
        tabIndex={-1}
        className="relative flex min-h-0 flex-1 items-center justify-center bg-app p-[16px] outline-none"
        onKeyDown={(e) => {
          if (!inControl) return
          // ⌘V comes as a paste (below); everything else goes to the page as a key.
          if (e.metaKey && e.key.toLowerCase() === 'v') return
          e.preventDefault()
          const text = e.key.length === 1 && !e.metaKey && !e.ctrlKey ? e.key : e.key === 'Enter' ? '\r' : undefined
          send({ k: 'key', type: 'down', key: e.key, code: e.code, mods: modsOf(e), ...(text ? { text } : {}) })
        }}
        onKeyUp={(e) => {
          if (!inControl || (e.metaKey && e.key.toLowerCase() === 'v')) return
          e.preventDefault()
          send({ k: 'key', type: 'up', key: e.key, code: e.code, mods: modsOf(e) })
        }}
        onPaste={(e) => {
          if (!inControl) return
          e.preventDefault()
          const text = e.clipboardData.getData('text/plain').slice(0, 8000)
          if (text) send({ k: 'text', text })
        }}
      >
        <canvas
          ref={canvas}
          className={cx('max-h-full max-w-full rounded-[6px] border border-line2 bg-shade', inControl ? 'cursor-default' : 'cursor-not-allowed', !frames && 'invisible')}
          style={{ aspectRatio: aspect }}
          onContextMenu={(e) => e.preventDefault()}
          onMouseMove={(e) => {
            const now = performance.now()
            if (now - lastMove.current < 33) return
            lastMove.current = now
            const p = at(e)
            if (p) send({ k: 'mouse', type: 'move', ...p, mods: modsOf(e) })
          }}
          onMouseDown={(e) => {
            surface.current?.focus({ preventScroll: true })
            const p = at(e)
            if (p) send({ k: 'mouse', type: 'down', ...p, button: BUTTONS[e.button] ?? 'left', clicks: e.detail || 1, mods: modsOf(e) })
          }}
          onMouseUp={(e) => {
            const p = at(e)
            if (p) send({ k: 'mouse', type: 'up', ...p, button: BUTTONS[e.button] ?? 'left', clicks: e.detail || 1, mods: modsOf(e) })
          }}
          onWheel={(e) => {
            const p = at(e)
            if (p) send({ k: 'wheel', ...p, dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) })
          }}
          data-screen-canvas
        />
        {(!frames || closed) && (
          <div className="absolute inset-0 grid place-items-center px-[24px] text-center text-[14px] text-fg2" data-screen-wait={closed ? 'closed' : slow ? 'slow' : 'opening'}>
            {closed ?? (slow ? `Nothing has come from ${name}’s computer yet. It may still be starting; this closes itself if it cannot.` : <Shimmer text={`Opening ${name}’s computer…`} />)}
          </div>
        )}
        {!!frames && !closed && !info?.desktop && flat && (
          <div className="pointer-events-none absolute inset-x-0 top-[28px] flex justify-center" data-screen-empty>
            <span className="rounded-[9px] bg-raised px-[12px] py-[6px] text-[13px] text-fg2 ring-1 ring-line2">This page is empty{inControl ? '. Type an address above.' : '.'}</span>
          </div>
        )}
      </div>
    </div>
  )
}
