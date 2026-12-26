/**
 * The bottom Terminal panel: real shells (node-pty) in the chat's folder.
 * Shared by main (src/main/terminal), the preload and the panel
 * (src/renderer/src/features/terminal).
 */

export type ShellId = 'zsh' | 'bash' | 'powershell' | 'gitbash' | 'cmd'

export interface ShellOption {
  id: ShellId
  label: string
  /** Absolute path (or a command on PATH). */
  path: string
  default?: boolean
}

export interface TerminalCreateRequest {
  /** Folder to open in (missing / gone = home). */
  cwd?: string
  shell?: ShellId
  cols: number
  rows: number
}

export interface TerminalInfo {
  id: string
  /** Shell label, e.g. "zsh". */
  title: string
  shell: ShellId
  cwd: string
  pid: number
}

export const TERMINAL_IPC = {
  /** invoke() -> ShellOption[] */
  shells: 'helm:terminal:shells',
  /** invoke(TerminalCreateRequest) -> TerminalInfo */
  create: 'helm:terminal:create',
  /** send({ id, data }) (keystrokes; fire and forget) */
  write: 'helm:terminal:write',
  /** send({ id, cols, rows }) */
  resize: 'helm:terminal:resize',
  /** invoke(id) -> void */
  kill: 'helm:terminal:kill',
  /** invoke(id) -> string (what it printed so far, to redraw after a reload) */
  replay: 'helm:terminal:replay',
  /** invoke() -> TerminalInfo[] (still alive) */
  list: 'helm:terminal:list',
  /** push: { id, data } */
  data: 'helm:terminal:data',
  /** push: { id, exitCode } */
  exit: 'helm:terminal:exit'
} as const

/** `window.helm.terminal` */
export interface HelmTerminalApi {
  shells(): Promise<ShellOption[]>
  create(req: TerminalCreateRequest): Promise<TerminalInfo>
  write(id: string, data: string): void
  resize(id: string, cols: number, rows: number): void
  kill(id: string): Promise<void>
  replay(id: string): Promise<string>
  list(): Promise<TerminalInfo[]>
  onData(listener: (e: { id: string; data: string }) => void): () => void
  onExit(listener: (e: { id: string; exitCode: number }) => void): () => void
}

/** The app-wide event the More menu (and anything else) fires to show/hide the panel. */
export const TOGGLE_TERMINAL_EVENT = 'helm:toggle-terminal'
