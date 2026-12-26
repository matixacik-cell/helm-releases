/**
 * How Helm's clicks got through, per app, in <userData>/computer-clicks.json: by accessibility ("ax"), by an event sent
 * only to that app ("pid"), or by the last resort ("warp": a real click with the user's pointer put straight back).
 * An app stays on the last resort only after a real click visibly did what an event sent to it had not.
 * It also keeps what went wrong, so a real app's answer can be read after the user used it: `hover` (clicks sent to the
 * app that only made it show a hover), `notKey` (clicks sent while its window did not have the keyboard) and `axMiss`
 * (why the last click by id could not go through accessibility). Delete the file to start over.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Pixels } from './click-check'

export type ClickMethod = 'ax' | 'pid' | 'warp'
export interface ClickRecord {
  method: ClickMethod
  bundleId?: string
  app?: string
  /** Did the clicked window have the keyboard when the events were sent? Missing = the app does not say. */
  key?: boolean
  /** Why accessibility could not do this click ("no AXPress action", "AXPress failed (-25204)"). */
  ax?: string
  /** What the window's pixels did around the click (a window without readable text). */
  pixels?: Pixels
}
export interface ClickRow {
  name: string
  ax: number
  pid: number
  warp: number
  /** This app ignores events sent to it, so every click goes the last-resort way. */
  needsWarp?: boolean
  hover?: number
  notKey?: number
  axMiss?: string
}

export interface RecordOptions {
  /** false: a real click that worked does not put the app on the last resort (the first click had a known excuse). */
  learn?: boolean
  /** These clicks only made the app show a hover. */
  hovered?: boolean
}

export class ClickLog {
  readonly rows: Record<string, ClickRow>

  constructor(private readonly file: string) {
    this.rows = load(file)
  }

  /** `changed`: did the app visibly do something after these clicks (a hover does not count)? */
  record(clicks: ClickRecord[], changed: boolean, opts: RecordOptions = {}): void {
    let dirty = false
    for (const c of clicks) {
      if (!c.bundleId) continue
      const row = (this.rows[c.bundleId] ??= { name: c.app ?? c.bundleId, ax: 0, pid: 0, warp: 0 })
      row[c.method]++
      if (c.method === 'warp' && changed && opts.learn !== false) row.needsWarp = true
      if (c.key === false) row.notKey = (row.notKey ?? 0) + 1
      if (c.ax) row.axMiss = c.ax
      if (opts.hovered && c.method !== 'ax') row.hover = (row.hover ?? 0) + 1
      dirty = true
    }
    if (!dirty) return
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify(this.rows, null, 2))
    } catch {
      // only a tally: never fail a click over it
    }
  }

  /** Apps known to ignore events sent to them (the helper gets this with each batch). */
  warpApps(): string[] {
    return Object.keys(this.rows).filter((id) => this.rows[id]!.needsWarp)
  }
}

function load(file: string): Record<string, ClickRow> {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, ClickRow>) : {}
  } catch {
    return {}
  }
}
