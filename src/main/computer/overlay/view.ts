import { randomUUID } from 'node:crypto'
import { mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { ComputerHelper } from '../helper'
import type { AppInfo } from '../safety'
import { isFrame, resized, type Frame } from '../shot-map'
import type { LiveFrame } from '../live/frames'
import { usable } from '../live/view'
import type { Box, WindowReader } from '../window-reader'
import type { Rect, Target } from './items'

type WindowShot = { width: number; height: number; window: number; frame: Frame; label: string; app: AppInfo }
export type View = {
  app: AppInfo & { pictureOnly?: boolean }; id: number; page: string; frame: Rect
  width: number; height: number; tree: string; boxes: Box[]; image?: string
}

export const rect = ([x, y, w, h]: Frame): Rect => ({ x, y, w, h })
export function unit(r: Rect, frame: Rect): Rect {
  return { x: (r.x - frame.x) / frame.w, y: (r.y - frame.y) / frame.h, w: r.w / frame.w, h: r.h / frame.h }
}
export function place(r: Rect, frame: Rect): Rect {
  return { x: frame.x + r.x * frame.w, y: frame.y + r.y * frame.h, w: r.w * frame.w, h: r.h * frame.h }
}

const textKey = (text: string) => 'text ' + text.trim().toLowerCase()
/** The one element that says exactly this, for where no reader looks at the picture (Windows). */
function saying(tree: string, text: string): string | undefined {
  const want = text.trim().toLowerCase()
  const ids = [...tree.matchAll(/^\s*(e\d+) .*$/gm)].filter(([line]) =>
    [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].some(([, words]) => words!.replace(/\\(.)/g, '$1').trim().toLowerCase() === want)).map(m => m[1]!)
  return ids.length === 1 ? ids[0] : undefined
}

export function locate(t: Target, v: View, elements: Map<string, Rect>): Rect | undefined {
  if ('id' in t) return elements.get(t.id)
  if ('region' in t) {
    const x = t.region.endsWith('left') ? 0 : t.region.endsWith('right') ? 1 : .5
    return { x, y: t.region.startsWith('top') ? 0 : t.region.startsWith('bottom') ? 1 : .5, w: 0, h: 0 }
  }
  if ('percent' in t) {
    const [x = 0, y = 0, w = 0, h = 0] = t.percent
    return { x: x / 100, y: y / 100, w: w / 100, h: h / 100 }
  }
  const pixels = { x: 0, y: 0, w: v.width, h: v.height }
  if ('point' in t) {
    const [x = 0, y = 0] = t.point
    return x < v.width && y < v.height ? unit({ x, y, w: 0, h: 0 }, pixels) : undefined
  }
  const named = elements.get(textKey(t.text))
  if (named) return named
  const matches = v.boxes.filter(b => b.text.trim().toLowerCase() === t.text.trim().toLowerCase())
  if (matches.length === 1) return unit(matches[0]!, pixels)
}

// Only helper snapshots of the permitted app, never desktop images or the
// pilot's shot map. The model's input file lives until the turn finishes.
export class WindowView {
  readonly known = new Set<string>()
  constructor(private helper: ComputerHelper, private dir: string, private reader?: Pick<WindowReader, 'read'>,
    private protectedApp?: (app: AppInfo) => boolean | Promise<boolean>) {}

  private async check(app: AppInfo) {
    if (await this.protectedApp?.(app)) throw Error('This app contains saved details. Use the text view.')
  }

  // Use only geometry from the approved feed. Never retain its JPEG. Older
  // helpers need one app shot to identify the window for the observer.
  async live(app: View['app'], sample?: LiveFrame): Promise<View> {
    if (!sample) return this.read(app, false)
    const { frame } = await this.helper.call<{ frame?: Frame }>('window', { window: sample.window })
    if (!isFrame(frame) || resized(sample.frame, frame)) throw Error('The window changed.')
    return this.read(app, false, false, {
      app, id: sample.window, page: '', tree: '', boxes: [], frame: rect(frame),
      width: sample.width, height: sample.height
    })
  }

  async read(app: View['app'], images: boolean, text = false, previous?: View): Promise<View> {
    // Covers both a new overlay and refreshes of an existing one.
    await this.check(app)
    const query = { app: String(app.pid) }
    const tree = app.pictureOnly ? undefined : await this.helper.call<{ app: AppInfo; text: string; window: string; refused?: boolean }>(
      'tree', { ...query, max_nodes: 480 })
    if (tree && tree.app.pid !== app.pid) throw Error('The app changed.')
    await this.check(app)
    const content = tree && !tree.refused ? tree.text : ''
    const page = tree?.window ?? ''
    if (previous && !text) return { ...previous, tree: content, page: page || previous.page }
    await mkdir(this.dir, { recursive: true })
    const out = join(this.dir, randomUUID() + '.jpg')
    let keep = false
    try {
      const shot = await this.helper.call<WindowShot>('shot', { ...query, out, ...(page ? { window: page } : {}) })
      if (!Number.isSafeInteger(shot.window) || shot.app?.pid !== app.pid || !isFrame(shot.frame) ||
          !(shot.width > 0 && shot.height > 0) || (previous && previous.id !== shot.window)) throw Error('The window changed.')
      const boxes = this.reader && (text || !usable(content)) ? await this.reader.read(out) : []
      await this.check(app)
      keep = images
      return { app, id: shot.window, page: page || shot.label, frame: rect(shot.frame), tree: content,
        boxes, width: shot.width, height: shot.height, ...(images ? { image: out } : {}) }
    } finally { if (!keep) await unlink(out).catch(() => {}) }
  }

  async elements(view: View, targets: Target[]) {
    const ids = new Set([...view.tree.matchAll(/^\s*(e\d+)\s/gm)].map(m => m[1]))
    const texts = new Map<string, string>()
    if (!this.reader) for (const t of targets) {
      const id = 'text' in t && saying(view.tree, t.text)
      if (id) texts.set(textKey((t as { text: string }).text), id)
    }
    const wanted = [...new Set([...targets.flatMap(t => 'id' in t && (ids.has(t.id) || this.known.has(t.id)) ? [t.id] : []), ...texts.values()])]
    const positions = new Map<string, Rect>()
    if (!wanted.length) return positions
    type Element = { id: string; frame: Frame; app?: AppInfo; window?: string; secure?: boolean }
    const { targets: found } = await this.helper.call<{ targets: Element[] }>('resolve', { targets: wanted.map(id => ({ id })) })
    for (const e of found) {
      if (!wanted.includes(e.id) || e.secure || e.app?.pid !== view.app.pid || (e.window && e.window !== view.page) || !isFrame(e.frame)) continue
      const r = unit(rect(e.frame), view.frame)
      const x = Math.max(0, r.x), y = Math.max(0, r.y)
      const w = Math.min(1, r.x + r.w) - x, h = Math.min(1, r.y + r.h) - y
      if (w > 0 && h > 0) positions.set(e.id, { x, y, w, h })
    }
    for (const [name, id] of texts) if (positions.has(id)) positions.set(name, positions.get(id)!)
    return positions
  }
}
