/**
 * Find in chat (⌘F, Ctrl+F on Windows), one per chat view so it works per pane.
 * The hits come from the whole timeline (lib/find-in-chat.ts); going to one asks
 * ChatView to scroll it into the list, opens what hides it (a tool row, a folded code block), then scrolls.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { clearFind, paintFind, rangesIn } from '../../lib/find-highlight'
import { hiddenCount } from '../../lib/chat-window'
import { findMatches, foldCase, nearestMatch, type FindMatch } from '../../lib/find-in-chat'
import { modHeld } from '../../lib/keys'
import { isWin } from '../../lib/platform'
import type { Chat } from '../../types'

/** Typing settles this long before a search (a jump may draw another part of the chat). */
const SETTLE_MS = 70
/** A tool row unfolds for this long; the view follows it down. */
const UNFOLD_MS = 320
const NONE: FindMatch[] = []

export interface FindState {
  open: boolean
  query: string
  setQuery: (q: string) => void
  /** Empty search box or a search still settling = nothing to report yet. */
  status: 'idle' | 'none' | 'hits'
  position: number
  total: number
  next: () => void
  prev: () => void
  close: () => void
  inputRef: RefObject<HTMLInputElement | null>
  /** The timeline item holding the current hit: what hides the hit in there opens. */
  revealItem: string | null
  /** The list just changed what is in the page. */
  onDrawn: () => void
}

/** Is this the pane ⌘F is for? The one holding focus, else the first one (split view marks its focused pane). */
function isTargetPane(pane: HTMLElement): boolean {
  const panes = [...document.querySelectorAll<HTMLElement>('[data-chat-id]')]
  const focused = panes.find((p) => p.contains(document.activeElement)) ?? document.querySelector<HTMLElement>('[data-pane-focused] [data-chat-id]') ?? panes[0]
  return focused === pane
}

export function useFindInChat(opts: {
  chat: Chat
  pane: RefObject<HTMLElement | null>
  scroller: RefObject<HTMLElement | null>
  content: RefObject<HTMLElement | null>
  /** Is this timeline item in the page? */
  isDrawn: (index: number) => boolean
  showItem: (index: number) => void
}): FindState {
  const { chat, pane, scroller, content, isDrawn, showItem } = opts
  const owner = useId()
  const [open, setOpen] = useState(false)
  const [query, setQueryRaw] = useState('')
  const [settled, setSettled] = useState('')
  const [current, setCurrent] = useState(0)
  /** Bumped to go to the current hit. */
  const [jump, setJump] = useState(0)
  const [revealItem, setRevealItem] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const anchor = useRef(0)

  // What a /clear put away is not on screen, so it is not a hit.
  const floor = hiddenCount(chat)
  const matches = useMemo(() => (open ? findMatches(chat.timeline, settled).filter((m) => m.item >= floor) : NONE), [open, chat.timeline, settled, floor])
  const position = matches.length ? Math.min(current, matches.length - 1) : 0
  const live = useRef({ matches, position, revealItem, needle: '' })
  live.current = { matches, position, revealItem, needle: foldCase(settled.trim()) }

  const setQuery = useCallback((q: string) => setQueryRaw(q), [])
  useEffect(() => {
    if (!open || query === settled) return
    const t = setTimeout(() => setSettled(query), query.trim() ? SETTLE_MS : 0)
    return () => clearTimeout(t)
  }, [open, query, settled])

  // A new search: start from the place the user is reading (not from the very top). Before paint: the count never shows a wrong number.
  useLayoutEffect(() => {
    if (!open) return
    const i = nearestMatch(live.current.matches, anchor.current)
    setCurrent(Math.max(0, i))
    if (i >= 0) setJump((n) => n + 1)
    else setRevealItem(null)
    // Only a new search moves the view; new text streaming in does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settled])

  const go = useCallback((delta: 1 | -1) => {
    const { matches: all, position: at } = live.current
    if (all.length === 0) return
    const next = (at + delta + all.length) % all.length
    anchor.current = (all[next] as FindMatch).item
    setCurrent(next)
    setJump((n) => n + 1)
  }, [])
  const next = useCallback(() => go(1), [go])
  const prev = useCallback(() => go(-1), [go])

  const reset = useCallback(() => {
    setOpen(false)
    setQueryRaw('')
    setSettled('')
    setCurrent(0)
    setRevealItem(null)
  }, [])
  const close = useCallback(() => {
    // revealItem stays: folding what the user was just taken to would pull the page out from under the user.
    setOpen(false)
    setQueryRaw('')
    setSettled('')
    setCurrent(0)
    returnFocus.current?.focus({ preventScroll: true })
    returnFocus.current = null
  }, [])
  useEffect(() => reset, [chat.id, reset])
  useEffect(() => () => clearFind(owner), [owner])

  /** The current hit's text on screen; null when it is not drawn (or not unfolded) yet. */
  const locate = useCallback((): Range | null => {
    const { matches: all, position: at, needle } = live.current
    const m = all[at]
    const root = content.current
    if (!m || !root) return null
    // A very long answer is several rows; while it holds the current hit they are all in the page.
    const hosts = [...root.querySelectorAll(`[data-item="${m.item}"]`)]
    if (hosts.length === 0) return null
    const scopes = m.stepId !== undefined ? hosts.flatMap((h) => [...h.querySelectorAll(`[data-step-id="${CSS.escape(m.stepId as string)}"]`)]) : hosts
    if (scopes.length === 0) return null
    const hits = scopes.flatMap((s) => rangesIn(s, needle))
    return hits[Math.min(m.ordinal, hits.length - 1)] ?? null
  }, [content])

  const paint = useCallback((): Range | null => {
    const root = content.current
    const { needle, matches: all } = live.current
    if (!root || !needle || all.length === 0) {
      clearFind(owner)
      return null
    }
    const now = locate()
    paintFind(owner, rangesIn(root, needle), now)
    return now
  }, [content, locate, owner])

  const reveal = useCallback(
    (target: Range | Element | null) => {
      const el = scroller.current
      if (!el || !target) return
      const r = target.getBoundingClientRect()
      const box = el.getBoundingClientRect()
      // Already comfortably on screen (clear of the bar): leave the view alone.
      if (r.top >= box.top + 56 && r.bottom <= box.bottom - 24) return
      el.scrollTop += r.top - (box.top + box.height * 0.4)
    },
    [scroller]
  )

  /** The jump still waiting to land: 0 = none. */
  const landing = useRef(0)
  const land = useCallback(() => {
    const id = landing.current
    if (!id) return
    const { matches: all, position: at } = live.current
    const m = all[at]
    // Wait until the row is in the page and whatever was hiding the hit has opened.
    if (!m || !isDrawn(m.item) || live.current.revealItem !== m.itemId) return
    const started = performance.now()
    const step = () => {
      if (landing.current !== id) return
      const now = paint()
      if (m.stepId === undefined) {
        landing.current = 0
        reveal(now ?? content.current?.querySelector(`[data-item="${m.item}"] > *`) ?? null)
        return
      }
      reveal(now)
      // A tool row: its steps appear over the next frames and it grows while it unfolds.
      if (performance.now() - started < UNFOLD_MS) requestAnimationFrame(step)
      else landing.current = 0
    }
    step()
  }, [content, paint, reveal, isDrawn])

  const onDrawn = useCallback(() => {
    if (landing.current) land()
  }, [land])

  useLayoutEffect(() => {
    if (!jump) return
    const m = live.current.matches[live.current.position]
    if (!m) return
    showItem(m.item)
    setRevealItem(m.itemId)
    landing.current = jump
    land()
    // showItem changes with the timeline; a jump is only ever triggered by `jump`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump])

  // The hits changed, or the hit opened: repaint, and finish a jump that was waiting for it.
  useLayoutEffect(() => {
    if (!open) {
      clearFind(owner)
      return
    }
    if (landing.current) land()
    else paint()
  }, [open, settled, matches, position, revealItem, owner, land, paint])

  // Text that streams in, a row unfolding: keep the highlights true.
  useEffect(() => {
    const root = content.current
    if (!open || !settled.trim() || !root) return
    let raf = 0
    const mo = new MutationObserver(() => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        paint()
      })
    })
    mo.observe(root, { childList: true, characterData: true, subtree: true })
    return () => {
      mo.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [open, settled, content, paint])

  const openBar = useCallback(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== inputRef.current && active !== document.body) returnFocus.current = active
    const sel = window.getSelection()
    const picked = sel && !sel.isCollapsed && scroller.current?.contains(sel.anchorNode) ? sel.toString().trim() : ''
    if (picked && picked.length <= 200 && !picked.includes('\n')) {
      setQueryRaw(picked)
      setSettled(picked)
    }
    // Where the user is reading: the last item that starts above the bottom of the view.
    const box = scroller.current?.getBoundingClientRect()
    if (box && content.current) {
      const items = [...content.current.querySelectorAll<HTMLElement>('[data-item]')]
      const at = items.reverse().find((el) => (el.firstElementChild?.getBoundingClientRect().top ?? Infinity) <= box.bottom)
      anchor.current = at ? Number(at.dataset.item) : 0
    }
    setOpen(true)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
  }, [content, scroller])

  const state = useRef({ open, close, openBar })
  state.current = { open, close, openBar }
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const root = pane.current
      if (!root) return
      if (e.key === 'Escape' && state.current.open && !e.defaultPrevented) {
        // In the box its own handler closes it; the message box keeps its own Esc.
        const a = document.activeElement
        if (a === document.body || !a || scroller.current?.contains(a)) state.current.close()
        return
      }
      if (e.key.toLowerCase() !== 'f' || !modHeld(e) || e.altKey || e.shiftKey || (isWin() ? e.metaKey : e.ctrlKey)) return
      // Ctrl+F is a real key in a Windows terminal.
      if (isWin() && (e.target as Element | null)?.closest?.('.xterm')) return
      if (!isTargetPane(root)) return
      e.preventDefault()
      state.current.openBar()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [pane, scroller])

  const waiting = query.trim() !== settled.trim()
  return {
    open,
    query,
    setQuery,
    status: !settled.trim() ? 'idle' : matches.length ? 'hits' : waiting ? 'idle' : 'none',
    position,
    total: matches.length,
    next,
    prev,
    close,
    inputRef,
    revealItem,
    onDrawn
  }
}
