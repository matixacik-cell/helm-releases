/**
 * The bottom Terminal panel: tabs of real shells in the chat's folder,
 * resizable by its top edge, colours from the theme. ⌘J / Ctrl+J or the header's
 * bottom-panel button shows and hides it; closing keeps the shells running.
 */
import '@xterm/xterm/css/xterm.css'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, GitBranch, MessageSquarePlus, Plus, SquareChevronRight, SquareCode, SquareTerminal, Terminal, Trash2, X, type LucideProps } from 'lucide-react'
import type { ShellId, ShellOption } from '@shared/terminal'
import { useController } from '../../state/controller'
import { IconButton } from '../../components/ui/IconButton'
import { Menu, MenuItem } from '../../components/ui/Menu'
import { cx } from '../../components/ui/cx'
import { isLocalUrl } from '../../lib/links'
import { askToOpenLink } from '../../components/OpenLinkDialog'
import { sidebarMoving } from '../../components/codex/sidebar-fold'
import { activeTab, allTabs, close, newTab, restoreTabs, retheme, setActive, setTabHooks, subscribeTabs, tabsVersion, terminalApi } from './sessions'
import { setTerminalHeight, setTerminalOpen, TERMINAL_MIN, useTerminalUi } from './store'
import type { ComponentType, MouseEvent } from 'react'

/** Each shell in the "New terminal with" menu has its own icon. */
const SHELL_ICON: Record<ShellId | string, ComponentType<LucideProps>> = { zsh: SquareTerminal, bash: Terminal, powershell: SquareChevronRight, gitbash: GitBranch, cmd: SquareCode }

/** Puts text into the chat's message box (as a code block) and focuses it. */
export function sendToComposer(text: string): boolean {
  // Split view: the focused pane's box.
  const box = document.querySelector<HTMLTextAreaElement>('[data-pane-focused] textarea[aria-label="Message"]') ?? document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
  if (!box) return false
  const block = '```\n' + text.replace(/\s+$/, '') + '\n```\n'
  const value = box.value ? `${box.value.replace(/\s*$/, '')}\n\n${block}` : block
  // React keeps the textarea's value: set it the way typing would.
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(box, value)
  box.dispatchEvent(new Event('input', { bubbles: true }))
  box.focus()
  box.setSelectionRange(value.length, value.length)
  return true
}

export function TerminalPanel({ cwd }: { cwd: string | undefined }) {
  const ctl = useController()
  const { open, height } = useTerminalUi()
  useSyncExternalStore(subscribeTabs, tabsVersion)
  const tabs = allTabs()
  const tab = activeTab()
  const host = useRef<HTMLDivElement | null>(null)
  const [drag, setDrag] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [shells, setShells] = useState<ShellOption[]>([])
  const [shellMenu, setShellMenu] = useState(false)
  const [hasSel, setHasSel] = useState(false)
  const plusAnchor = useRef<HTMLButtonElement | null>(null)
  const start = useRef({ y: 0, h: 0 })
  const ctlRef = useRef(ctl)
  ctlRef.current = ctl
  const api = terminalApi()

  // Links: localhost opens in the browser panel (when a chat is open), others in the user's browser.
  useEffect(() => {
    setTabHooks({
      openLink: (url) => {
        const c = ctlRef.current
        if (isLocalUrl(url) && c.openLink(url)) return
        askToOpenLink(url)
      },
      copy: (text) => void ctlRef.current.host.copyText?.(text)
    })
  }, [])

  useEffect(() => {
    void restoreTabs()
    void api?.shells().then(setShells).catch(() => undefined)
  }, [api])

  // First open with no shell yet: start one in this chat's folder.
  useEffect(() => {
    if (!open || tabs.length || !api) return
    newTab(cwd).catch((e: unknown) => setError(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Show the active tab's xterm in the panel body.
  useLayoutEffect(() => {
    const box = host.current
    if (!box || !tab) return
    for (const child of [...box.children]) if (child !== tab.el) child.remove()
    if (tab.el.parentElement !== box) {
      box.appendChild(tab.el)
      if (!tab.el.querySelector('.xterm')) tab.term.open(tab.el)
    }
    const sel = tab.term.onSelectionChange(() => setHasSel(tab.term.hasSelection()))
    setHasSel(tab.term.hasSelection())
    if (open) {
      requestAnimationFrame(() => {
        try {
          tab.fit.fit()
        } catch {
          // not laid out yet
        }
        tab.term.focus()
      })
    }
    return () => sel.dispose()
  }, [tab, open])

  // Keep the grid fitted to the panel.
  useEffect(() => {
    const box = host.current
    if (!box) return
    let later = 0
    const refit = () => {
      window.clearTimeout(later)
      // One new size for the shell when the sidebar has arrived, not one per frame.
      if (sidebarMoving()) return void (later = window.setTimeout(refit, 60))
      const t = activeTab()
      if (!t || !open || box.clientHeight < 20) return
      try {
        t.fit.fit()
      } catch {
        // ignore
      }
    }
    const ro = new ResizeObserver(refit)
    ro.observe(box)
    return () => {
      window.clearTimeout(later)
      ro.disconnect()
    }
  }, [open])

  // Follow theme / colorway changes.
  useEffect(() => {
    const mo = new MutationObserver(() => setTimeout(retheme, 30))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-colorway', 'class', 'style'] })
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const on = () => setTimeout(retheme, 30)
    mq.addEventListener('change', on)
    return () => {
      mo.disconnect()
      mq.removeEventListener('change', on)
    }
  }, [])

  // The last shell exited: fold the panel away. Only once there was a shell: the first one can take a while to start.
  const hadShell = useRef(false)
  if (tabs.length) hadShell.current = true
  useEffect(() => {
    if (open && tabs.length === 0 && hadShell.current && !error && api) {
      const t = setTimeout(() => {
        if (allTabs().length) return
        hadShell.current = false
        setTerminalOpen(false)
      }, 50)
      return () => clearTimeout(t)
    }
    return undefined
  }, [open, tabs.length, error, api])

  const add = (shell?: ShellId) => {
    setShellMenu(false)
    setError(null)
    newTab(cwd, shell).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }

  const sendSelection = () => {
    const text = tab?.term.getSelection()
    if (!text) return
    if (sendToComposer(text)) ctl.showToast('Added to your message')
    else ctl.showToast('Open a task to send the selection to it.')
  }

  // The panel's strips around the grid (its margins, the empty tab bar) count as the terminal: a click there types into it.
  const focusOnPress = (e: MouseEvent<HTMLElement>) => {
    const target = e.target as Element
    if (!e.currentTarget.contains(target) || target.closest('button, .xterm') || e.button !== 0) return
    e.preventDefault()
    activeTab()?.term.focus()
  }

  const maxH = () => Math.max(TERMINAL_MIN, window.innerHeight - 220)
  const h = Math.min(height, maxH())

  return (
    <section
      aria-label="Terminal"
      aria-hidden={!open}
      data-terminal-panel={open ? 'open' : 'closed'}
      className={cx('relative shrink-0 overflow-hidden border-line2', open && 'border-t', !drag && 'transition-[height] duration-200 ease-[var(--ease-out-quint)]')}
      style={{ height: open ? h : 0 }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize terminal"
        className="group absolute inset-x-0 -top-[3px] z-10 h-[7px] cursor-row-resize"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          start.current = { y: e.clientY, h }
          setDrag(true)
        }}
        onPointerMove={(e) => drag && setTerminalHeight(Math.min(maxH(), start.current.h + (start.current.y - e.clientY)))}
        onPointerUp={() => {
          setDrag(false)
          activeTab()?.term.focus()
        }}
      >
        <div className={cx('mt-[3px] h-[2px] w-full transition-colors duration-150', drag ? 'bg-fg3' : 'group-hover:bg-line3')} />
      </div>
      <div className="flex h-full flex-col bg-app">
        <header className="flex h-[34px] shrink-0 items-center gap-[2px] pr-[8px] pl-[10px]" onMouseDown={focusOnPress}>
          <div className="flex min-w-0 flex-1 items-center gap-[2px] overflow-x-auto" role="tablist" aria-label="Terminals">
            {tabs.map((t, i) => {
              const on = t === tab
              return (
                <div
                  key={t.info.id}
                  role="tab"
                  aria-selected={on}
                  tabIndex={0}
                  onClick={() => setActive(t.info.id)}
                  onKeyDown={(e) => e.key === 'Enter' && setActive(t.info.id)}
                  title={t.info.cwd}
                  className={cx(
                    'sidebar-hover-row sidebar-hover-hold group/tab flex h-[24px] shrink-0 cursor-default items-center gap-[6px] rounded-[6px] pr-[3px] pl-[8px] text-[12.5px]',
                    on ? 'bg-ink/[0.08] text-fg' : 'text-fg3 hover:text-fg2'
                  )}
                >
                  <SquareTerminal size={13} strokeWidth={1.5} className="shrink-0" />
                  <span className="whitespace-nowrap">
                    {t.info.title}
                    {tabs.filter((x) => x.info.title === t.info.title).length > 1 ? ` ${i + 1}` : ''}
                  </span>
                  <button
                    type="button"
                    aria-label={`Close ${t.info.title}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      close(t.info.id)
                    }}
                    className={cx('flex h-[18px] w-[18px] items-center justify-center rounded-[4px] text-fg3 hover:text-fg', on ? 'opacity-100' : 'opacity-0 group-hover/tab:opacity-100')}
                  >
                    <X size={12} strokeWidth={1.5} />
                  </button>
                </div>
              )
            })}
            <div className="ml-[2px] flex shrink-0 items-center">
              <IconButton label="New terminal" size="sm" onClick={() => add()}>
                <Plus size={15} strokeWidth={1.5} />
              </IconButton>
              {shells.length > 1 && (
                <>
                  <IconButton ref={plusAnchor} label="Choose a shell" size="sm" active={shellMenu} onClick={() => setShellMenu((o) => !o)} className="w-[18px]">
                    <ChevronDown size={13} strokeWidth={1.5} />
                  </IconButton>
                  <Menu open={shellMenu} onClose={() => setShellMenu(false)} anchor={plusAnchor} side="top" label="New terminal with" width={210}>
                    {shells.map((s) => (
                      <MenuItem key={s.id} icon={(() => { const I = SHELL_ICON[s.id] ?? SquareTerminal; return <I size={15} strokeWidth={1.5} /> })()} label={s.label} hint={s.default ? 'Default' : undefined} onSelect={() => add(s.id)} />
                    ))}
                  </Menu>
                </>
              )}
            </div>
          </div>
          <IconButton label="Send selection to chat" size="sm" onClick={sendSelection} disabled={!hasSel}>
            <MessageSquarePlus size={15} strokeWidth={1.5} />
          </IconButton>
          <IconButton label="Kill terminal" size="sm" onClick={() => tab && close(tab.info.id)} disabled={!tab}>
            <Trash2 size={14} strokeWidth={1.5} />
          </IconButton>
          <IconButton label="Hide terminal" size="sm" onClick={() => setTerminalOpen(false)}>
            <X size={15} strokeWidth={1.5} />
          </IconButton>
        </header>
        {error ? (
          <div className="flex flex-1 items-center justify-center px-[24px] text-center text-[13px] text-err">{error}</div>
        ) : (
          <div ref={host} className="min-h-0 flex-1 pr-[6px] pb-[6px] pl-[14px]" data-terminal-host onMouseDown={focusOnPress} />
        )}
      </div>
    </section>
  )
}
