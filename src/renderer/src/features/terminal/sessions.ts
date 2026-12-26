/**
 * Terminal tabs live here, outside React: each tab = one xterm + its shell in main.
 * The panel only shows them, so tabs survive the panel closing, the page changing
 * and React remounts. After a window reload, tabs whose shells are still alive come
 * back with what they printed (`replay`).
 */
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import type { HelmTerminalApi, ShellId, TerminalInfo } from '@shared/terminal'
import { terminalFont, terminalTheme } from './theme'
import { isWin } from '../../lib/platform'

export interface Tab {
  info: TerminalInfo
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  exited: boolean
  /** Old output is being drawn again: the terminal must not answer the questions in it a second time. */
  replaying?: boolean
}

let override: HelmTerminalApi | null = null
export function setTerminalApi(api: HelmTerminalApi | null): void {
  override = api
}
export function terminalApi(): HelmTerminalApi | null {
  return override ?? (window as unknown as { helm?: { terminal?: HelmTerminalApi } }).helm?.terminal ?? null
}

/** How links and keys reach the app (set by the panel). */
export interface TabHooks {
  openLink: (url: string) => void
  copy: (text: string) => void
}
let hooks: TabHooks = { openLink: () => undefined, copy: () => undefined }
export function setTabHooks(h: TabHooks): void {
  hooks = h
}

const tabs: Tab[] = []
let active: string | null = null
const listeners = new Set<() => void>()
let version = 0
let wired = false

function changed(): void {
  version++
  for (const l of listeners) l()
}
export function subscribeTabs(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
export function tabsVersion(): number {
  return version
}
export function allTabs(): readonly Tab[] {
  return tabs
}
export function activeTab(): Tab | null {
  return tabs.find((t) => t.info.id === active) ?? tabs[tabs.length - 1] ?? null
}
export function setActive(id: string): void {
  active = id
  changed()
}

function wire(api: HelmTerminalApi): void {
  if (wired) return
  wired = true
  api.onData(({ id, data }) => tabs.find((t) => t.info.id === id)?.term.write(data))
  api.onExit(({ id }) => {
    const t = tabs.find((x) => x.info.id === id)
    if (!t) return
    t.exited = true
    close(id, false)
  })
}

declare global {
  /** Test only (`scripts/e2e-terminal.mjs`): hands over each new tab, so a test can read what xterm drew. */
  var __helmOnTerminal: ((tab: Tab) => void) | undefined
}

function makeTab(api: HelmTerminalApi, info: TerminalInfo): Tab {
  const term = new Terminal({
    fontFamily: terminalFont(isWin()),
    fontSize: 12.5,
    lineHeight: 1.25,
    cursorBlink: false,
    cursorStyle: 'bar',
    cursorWidth: 2,
    scrollback: 5000,
    allowProposedApi: false,
    macOptionIsMeta: true,
    theme: terminalTheme(),
    drawBoldTextInBrightColors: false,
    minimumContrastRatio: 1
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(new WebLinksAddon((_e, url) => hooks.openLink(url)))
  // Copy / paste like a Mac app (⌘C, ⌘V) and like Windows Terminal (Ctrl+C copies only
  // when text is selected, otherwise it stops the program; Ctrl+V pastes).
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true
    const mod = isWin() ? e.ctrlKey && !e.metaKey : e.metaKey && !e.ctrlKey
    const k = e.key.toLowerCase()
    if (mod && k === 'c' && term.hasSelection()) {
      hooks.copy(term.getSelection())
      if (isWin()) term.clearSelection()
      return false
    }
    // Let the app's own shortcuts (and the browser's paste) through.
    if (mod && (k === 'v' || k === 'j' || k === ',' || k === 'n' || k === 'k' || k === 'w' || k === 't')) return false
    if (!isWin() && e.metaKey) return false
    return true
  })
  term.onResize(({ cols, rows }) => api.resize(info.id, cols, rows))
  const el = document.createElement('div')
  el.className = 'helm-xterm h-full w-full'
  el.dataset.terminalId = info.id
  const tab: Tab = { info, term, fit, el, exited: false }
  term.onData((d) => {
    if (!tab.replaying) api.write(info.id, d)
  })
  globalThis.__helmOnTerminal?.(tab)
  return tab
}

/** Opens a new shell in `cwd` and makes it the active tab. */
export async function newTab(cwd: string | undefined, shell?: ShellId, size = { cols: 100, rows: 20 }): Promise<Tab> {
  const api = terminalApi()
  if (!api) throw new Error('The terminal is not available here.')
  wire(api)
  const info = await api.create({ ...(cwd ? { cwd } : {}), ...(shell ? { shell } : {}), cols: size.cols, rows: size.rows })
  const tab = makeTab(api, info)
  tabs.push(tab)
  active = info.id
  changed()
  return tab
}

/** After a reload: bring back tabs whose shells are still running. */
export async function restoreTabs(): Promise<void> {
  const api = terminalApi()
  if (!api || tabs.length) return
  wire(api)
  const alive = await api.list().catch(() => [] as TerminalInfo[])
  for (const info of alive) {
    if (tabs.some((t) => t.info.id === info.id)) continue
    const tab = makeTab(api, info)
    tabs.push(tab)
    const past = await api.replay(info.id).catch(() => '')
    if (!past) continue
    // On Windows the answers would be typed into the shell.
    tab.replaying = isWin()
    tab.term.write(past, () => (tab.replaying = false))
  }
  if (alive.length) {
    active = alive[alive.length - 1]?.id ?? null
    changed()
  }
}

export function close(id: string, kill = true): void {
  const i = tabs.findIndex((t) => t.info.id === id)
  if (i < 0) return
  const [tab] = tabs.splice(i, 1)
  if (kill) void terminalApi()?.kill(id).catch(() => undefined)
  tab?.term.dispose()
  tab?.el.remove()
  if (active === id) active = tabs[Math.min(i, tabs.length - 1)]?.info.id ?? null
  changed()
}

/** Theme or font changed: every tab follows. */
export function retheme(): void {
  const theme = terminalTheme()
  for (const t of tabs) t.term.options.theme = theme
}
