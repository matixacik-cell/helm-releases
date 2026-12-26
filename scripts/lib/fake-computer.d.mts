export interface FakePicture { app: string; rect: number[]; display?: number; width: number; height: number }
export interface FakeElement {
  id: string
  role: string
  label?: string
  value?: string
  focused?: boolean
  /** Ignores typing: always, or this many times. */
  deaf?: boolean | number
  requiresHeldButton?: boolean
  frame?: number[]
  /** Pictures pasted into it. */
  pictures?: FakePicture[]
  children?: FakeElement[]
}
/** The Browser app: a real Chrome window in small (see fake-computer.mjs). */
export interface FakeBrowser {
  name: string
  bundleId: string
  pid: number
  window: string
  /** How its links take a click: 'real' (only a real click), 'key' (once its window has the keyboard), 'late', 'never', 'fine'. */
  mode: 'real' | 'key' | 'late' | 'never' | 'fine'
  /** Does its window have the keyboard? */
  key: boolean
  /** true: its tab's memory figure moves with every call (a change no action caused). */
  ticking?: boolean
  root: { children: { role: string; label?: string; children: { role: string; label?: string }[] }[] }
}
export declare class FakeComputer {
  constructor(opts?: { live?: boolean; sites?: { load?: number; read?: number }; perms?: string; logFile?: string; slowMs?: number; stateFile?: string; closed?: string[]; frames?: boolean; desk?: string })
  closed: Set<string>
  /** The everyday apps (fake-desk.mjs), when it was made with `desk`. */
  desk: { state(): { page: string; sent: Record<string, string> | null; opened: string[]; form: Record<string, string> | null; notes: string[]; oldNotes: string; textEdit: string; cells: Record<string, string> } } | null
  apps: { name: string; bundleId: string; pid: number; window: string; root: FakeElement; grid?: { top: number } }[]
  front: { name: string; bundleId: string; pid: number; window: string; root: FakeElement }
  setFocus(app: { root: FakeElement }, target: FakeElement | null): void
  perms: string
  log: Record<string, unknown>[]
  abortGen: number
  strokes: { x: number; y: number }[][]
  pixels: { answer: string; caret?: boolean }
  moved: Set<number>
  findApp(query: string): { root: FakeElement }
  typing: { error: string; there?: string } | null
  dragResults: { done: number; delivery: 'warp' | 'pid'; changed: boolean; ms: number }[]
  pen: boolean
  paper: number[] | null
  shelf: Map<string, FakePicture>
  clipboard: unknown
  files?: Set<string>
  /** false: an app that ignores a pasted picture. */
  takesPictures: boolean | 'read'
  buttonDown: boolean
  slowMs: number
  /** false: screenshots do not say where they were taken (an older helper, Windows). */
  frames: boolean
  /** true: the last resort is switched off, as in the native tests. */
  noWarp?: boolean
  /** Window id (the app's pid * 10) -> where it is now; delete = closed. */
  windowFrames: Map<number, number[]>
  onEvent: (e: object) => void
  browser(): FakeBrowser
  one(action: { do: string; app?: string }, given: FakeComputer['front'] | undefined, gen: number,
    target: (app: FakeComputer['front']) => void): Promise<string | null>
  handle(req: Record<string, unknown>, gen?: number): Promise<Record<string, unknown>>
}
export declare const BROWSER_WINDOW: { frame: number[]; width: number; height: number }
export declare function fakeScreenshot(seed?: string): Buffer
export declare function serveStdio(fake?: FakeComputer): void
