/**
 * <BrowserPanel chatId="..." />: the built-in browser side panel.
 *
 * The page itself is NOT drawn by React: it is a native Electron view that main
 * lays on top of the window. This component draws the toolbar, the empty/error
 * states, and a placeholder <div> whose on-screen rect it keeps reporting to main
 * so the native view sits exactly inside it.
 *
 * Mount it while the panel is open; unmounting hides the view (the page keeps running).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { defaultBrowserApi, displayParts, emptyBrowserState, explainError, type BrowserBounds, type BrowserState, type HelmBrowserApi } from './api'
import { MousePointerClick } from 'lucide-react'
import { Shimmer } from '../../src/components/ui/Shimmer'
import { RunningGlyph } from '../../src/components/RunningGlyph'
import { modHeld } from '../../src/lib/keys'
import { useLinkPopup } from '../../src/lib/link-popup'
import {
  BackIcon,
  CloseIcon,
  CompassIcon,
  DownloadOffIcon,
  ForwardIcon,
  GlobeIcon,
  LaptopIcon,
  LockIcon,
  PlugIcon,
  ReloadIcon,
  StopIcon,
  WarningIcon
} from './icons'

export interface BrowserPanelProps {
  chatId: string
  /** Defaults to window.helm.browser. */
  api?: HelmBrowserApi | null
  /** Shows a close button at the right of the toolbar. */
  onClose?: () => void
  className?: string
  /** Screenshot harness only: an image drawn where the native view would be. */
  pagePreview?: string
}

const QUICK_ADDRESSES = ['localhost:3000', 'localhost:5173']

function sameBounds(a: BrowserBounds | null, b: BrowserBounds): boolean {
  return !!a && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function readBounds(el: HTMLElement): BrowserBounds {
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }
}

export function BrowserPanel({ chatId, api: apiProp, onClose, className = '', pagePreview }: BrowserPanelProps) {
  const api = apiProp === undefined ? defaultBrowserApi() : apiProp
  const [state, setState] = useState<BrowserState>(() => emptyBrowserState(chatId))
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const placeholder = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const lastBounds = useRef<BrowserBounds | null>(null)
  const seenDownload = useRef<number>(0)
  const [annotating, setAnnotating] = useState(false)
  // The page is a native view drawn above everything: it steps aside while "Open link?" is up.
  const covered = useLinkPopup() !== null

  // Follow this chat's browser state.
  useEffect(() => {
    setState(emptyBrowserState(chatId))
    if (!api) return
    let alive = true
    void api.state(chatId).then((s) => alive && setState(s))
    const off = api.onState((s) => {
      if (s.chatId === chatId) setState(s)
    })
    return () => {
      alive = false
      off()
    }
  }, [api, chatId])

  // Keep the native view glued to the placeholder: on mount, resize, and any layout shift.
  useLayoutEffect(() => {
    const el = placeholder.current
    if (!api || !el || covered) return
    lastBounds.current = readBounds(el)
    void api.show(chatId, lastBounds.current).then(setState)
    const sync = () => {
      const b = readBounds(el)
      if (sameBounds(lastBounds.current, b)) return
      lastBounds.current = b
      api.setBounds(chatId, b)
    }
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    window.addEventListener('resize', sync)
    // Position can change without a resize (sidebar toggles, panel slide-in): cheap rect check each frame.
    let raf = 0
    const tick = () => {
      sync()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', sync)
      cancelAnimationFrame(raf)
      void api.hide(chatId)
    }
  }, [api, chatId, covered])

  // Cmd+L focuses the address bar (while focus is in Helm, not inside the page).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (modHeld(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // A refused download shows a short notice.
  useEffect(() => {
    const d = state.blockedDownload
    if (!d || d.at === seenDownload.current) return
    seenDownload.current = d.at
    setNotice(`Download blocked: ${d.filename}. Tinihero's browser doesn't save files.`)
    const t = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(t)
  }, [state.blockedDownload])

  const go = useCallback(
    async (address: string) => {
      if (!api || !address.trim()) return
      setEditing(false)
      input.current?.blur()
      try {
        setState(await api.navigate(chatId, address))
      } catch (err) {
        const msg = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(err)
        setNotice(msg)
      }
    },
    [api, chatId]
  )

  // Annotate is per panel visit: leaving the chat or closing the panel turns it off.
  useEffect(() => {
    setAnnotating(false)
    return () => {
      void api?.annotate?.(chatId, false).catch(() => undefined)
    }
  }, [api, chatId])

  // Helm closes Annotate when the AI starts clicking on the page (Annotate would catch its clicks): the toggle follows.
  useEffect(() => {
    return api?.onAnnotateState?.((s) => {
      if (s.chatId !== chatId || s.on || !s.forAi) return
      setAnnotating(false)
      const line = 'Annotate closed: the AI is using this page.'
      setNotice(line)
      setTimeout(() => setNotice((n) => (n === line ? null : n)), 6000)
    })
  }, [api, chatId])

  const toggleAnnotate = async () => {
    if (!api?.annotate) return
    try {
      setAnnotating(await api.annotate(chatId, !annotating))
    } catch (err) {
      setAnnotating(false)
      setNotice(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '') : String(err))
    }
  }

  const act = (action: 'back' | 'forward' | 'reload' | 'stop') => {
    if (api) void api.action(chatId, action).then(setState)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') void go(draft)
    if (e.key === 'Escape') {
      setDraft(state.url)
      setEditing(false)
      input.current?.blur()
    }
  }

  const hasPage = state.url !== '' && state.url !== 'about:blank'
  const parts = displayParts(state.url)
  const showError = state.error !== null
  const showEmpty = !hasPage && !showError

  return (
    <section className={`@container flex h-full min-w-0 flex-col bg-app text-[13px] text-fg ${className}`} aria-label="Browser">
      <div className="flex h-11 shrink-0 items-center gap-1 border-b border-line bg-app px-2">
        <ToolButton label="Back" disabled={!state.canGoBack} onClick={() => act('back')}>
          <BackIcon />
        </ToolButton>
        <ToolButton label="Forward" disabled={!state.canGoForward} onClick={() => act('forward')}>
          <ForwardIcon />
        </ToolButton>
        <ToolButton
          label={state.loading ? 'Stop loading' : 'Reload'}
          disabled={!hasPage && !showError}
          onClick={() => act(state.loading ? 'stop' : 'reload')}
        >
          {state.loading ? <StopIcon /> : <ReloadIcon />}
        </ToolButton>

        <div
          className={`sidebar-hover-row group mx-1 flex h-[30px] min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-[7px] bg-field pl-2.5 pr-2 ring-1 ${
            editing ? 'ring-line3' : 'ring-line2'
          }`}
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-ink/40">
            {state.favicon && !editing ? (
              <img src={state.favicon} alt="" className="size-3.5 rounded-[3px]" draggable={false} />
            ) : hasPage && parts.local && !editing ? (
              <LaptopIcon size={14} />
            ) : hasPage && parts.secure && !editing ? (
              <LockIcon size={13} />
            ) : (
              <GlobeIcon size={14} />
            )}
          </span>
          <div className="relative h-full min-w-0 flex-1">
            <input
              ref={input}
              value={editing ? draft : ''}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={(e) => {
                setDraft(state.error?.url ?? state.url)
                setEditing(true)
                requestAnimationFrame(() => e.target.select())
              }}
              onBlur={() => setEditing(false)}
              onKeyDown={onKeyDown}
              placeholder={editing ? 'Search or type an address' : ''}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              aria-label="Address"
              className="absolute inset-0 w-full bg-transparent text-[13px] text-ink/90 outline-none placeholder:text-ink/30"
            />
            {!editing && (
              <div
                className="pointer-events-none absolute inset-0 flex items-center truncate whitespace-nowrap"
                aria-hidden="true"
              >
                {hasPage || showError ? (
                  <>
                    <span className="text-ink/90">{displayParts(state.error?.url ?? state.url).host}</span>
                    <span className="truncate text-ink/38">{displayParts(state.error?.url ?? state.url).rest}</span>
                  </>
                ) : (
                  <span className="text-ink/32">Search or type an address</span>
                )}
              </div>
            )}
          </div>
          {state.loading && (
            <span className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden" aria-hidden="true">
              <span className="helm-browser-progress absolute inset-y-0 w-1/3 bg-fg2" />
            </span>
          )}
        </div>

        <AiBadge active={state.aiActive} />

        {api?.annotate && (
          <AnnotateToggle on={annotating} disabled={!hasPage || showError} onClick={() => void toggleAnnotate()} />
        )}

        {onClose && (
          <ToolButton label="Close browser" onClick={onClose}>
            <CloseIcon />
          </ToolButton>
        )}
      </div>

      {annotating && (
        <div className="flex h-[34px] shrink-0 items-center gap-2 border-b border-line bg-raised px-3 text-[12.5px] text-fg2" role="status" data-annotate-hint>
          <MousePointerClick size={14} strokeWidth={1.6} className="shrink-0 text-link" />
          <span className="min-w-0 flex-1 truncate">Click anything on the page to comment on it. Each comment goes into your message.</span>
          <button
            type="button"
            onClick={() => void toggleAnnotate()}
            className="h-[24px] shrink-0 rounded-[6px] px-2 text-[12px] text-fg"
          >
            Done
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-line bg-raised px-3 py-2 text-[12.5px] text-amber"
        >
          {notice.startsWith('Download') ? <DownloadOffIcon size={15} /> : <WarningIcon size={15} />}
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded-md px-1.5 py-0.5 text-[12px] text-amber/80 hover:text-amber"
          >
            Dismiss
          </button>
        </div>
      )}

      <div ref={placeholder} className="relative min-h-0 flex-1 bg-white" data-browser-viewport>
        {pagePreview && hasPage && !showError && (
          <img src={pagePreview} alt="" className="absolute inset-0 h-full w-full object-cover object-left-top" draggable={false} />
        )}
        {(showEmpty || showError || !api) && (
          <div className="absolute inset-0 flex items-center justify-center bg-app px-8">
            {!api ? (
              <EmptyState icon={<CompassIcon size={24} />} title="The browser isn't connected yet">
                Tinihero's browser bridge is missing from this build.
              </EmptyState>
            ) : showError && state.error ? (
              <EmptyState
                tone="warn"
                icon={/CONNECTION_REFUSED|EMPTY_RESPONSE/.test(state.error.description) ? <PlugIcon size={24} /> : <WarningIcon size={24} />}
                title={`Can't open ${displayParts(state.error.url).host}`}
                action={
                  <PrimaryButton onClick={() => act('reload')}>
                    <ReloadIcon size={15} />
                    Try again
                  </PrimaryButton>
                }
              >
                {explainError(state.error.description)}
              </EmptyState>
            ) : (
              <EmptyState
                icon={<CompassIcon size={24} />}
                title="Open a page or ask Tinihero to open your site"
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    {QUICK_ADDRESSES.map((a) => (
                      <QuickButton key={a} onClick={() => void go(a)}>
                        <LaptopIcon size={14} />
                        {a}
                      </QuickButton>
                    ))}
                  </div>
                }
              >
                Type an address above. Sites running on your Mac work too.
              </EmptyState>
            )}
          </div>
        )}
      </div>
      <style>{PROGRESS_CSS}</style>
    </section>
  )
}

const PROGRESS_CSS = `
@keyframes helm-browser-progress { 0% { left: -35%; } 100% { left: 100%; } }
.helm-browser-progress { animation: helm-browser-progress 1.1s cubic-bezier(.45,.05,.55,.95) infinite; }
@media (prefers-reduced-motion: reduce) { .helm-browser-progress { animation: none; } .helm-browser-progress { left: 0; width: 100%; } }
`

function ToolButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-[7px] text-ink/60 outline-none hover:text-ink/95 focus-visible:outline focus-visible:outline-[1.5px] focus-visible:outline-fg2 disabled:pointer-events-none disabled:text-ink/20"
    >
      {children}
    </button>
  )
}

function AnnotateToggle({ on, disabled, onClick }: { on: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label="Annotate"
      title={on ? 'Stop annotating' : 'Annotate: click an element on the page and say what to change'}
      disabled={disabled}
      onClick={onClick}
      className={`ml-1 flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] border px-2 text-[12.5px] outline-none focus-visible:outline focus-visible:outline-[1.5px] focus-visible:outline-fg2 disabled:pointer-events-none disabled:text-ink/20 ${
        on ? 'border-bubble-line bg-bubble text-link' : 'border-transparent text-ink/60 hover:text-ink/95'
      }`}
      data-annotate-toggle={on ? 'on' : 'off'}
    >
      <MousePointerClick size={15} strokeWidth={1.6} />
      <span className="hidden @min-[420px]:inline">Annotate</span>
    </button>
  )
}

function AiBadge({ active }: { active: boolean }) {
  return (
    <div
      role="status"
      aria-live="polite"
      title="The AI is driving this browser right now"
      className={`flex h-[26px] shrink-0 items-center overflow-hidden rounded-[8px] border border-line2 bg-ink/[0.04] px-[10px] text-[12px] font-medium transition-[opacity,transform,max-width,margin] duration-300 ease-out ${
        active ? 'ml-1 max-w-[260px] translate-x-0 opacity-100' : 'pointer-events-none ml-0 max-w-0 translate-x-2 border-transparent px-0 opacity-0'
      }`}
    >
      {active && (
        <span className="flex items-center gap-[7px] whitespace-nowrap">
          <RunningGlyph />
          <span className="hidden @min-[560px]:inline">
            <Shimmer text="AI is using the browser" />
          </span>
          <span className="@min-[560px]:hidden">
            <Shimmer text="AI browsing" />
          </span>
        </span>
      )}
    </div>
  )
}

function EmptyState({
  icon,
  title,
  children,
  action,
  tone = 'calm'
}: {
  icon: ReactNode
  title: string
  children: ReactNode
  action?: ReactNode
  tone?: 'calm' | 'warn'
}) {
  return (
    <div className="flex max-w-[360px] flex-col items-center text-center">
      <div
        className={`mb-5 flex size-14 items-center justify-center rounded-[10px] bg-raised ring-1 ring-line ${
          tone === 'warn' ? 'text-amber' : 'text-fg3'
        }`}
      >
        {icon}
      </div>
      <h2 className="text-balance text-[14px] font-semibold text-fg">{title}</h2>
      <p className="mt-1.5 text-[13px] leading-[1.5] text-pretty text-fg3">{children}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

function QuickButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 items-center gap-2 rounded-[6px] px-3 text-[12.5px] text-fg2 ring-1 ring-line2 outline-none hover:text-fg focus-visible:outline focus-visible:outline-[1.5px] focus-visible:outline-fg2"
    >
      <span className="text-ink/45">{(children as ReactNode[])[0]}</span>
      {(children as ReactNode[])[1]}
    </button>
  )
}

function PrimaryButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-8 items-center gap-2 rounded-[6px] bg-action px-3.5 text-[13px] font-medium text-action-ink outline-none hover:bg-action-hi focus-visible:outline focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-fg2"
    >
      {children}
    </button>
  )
}
