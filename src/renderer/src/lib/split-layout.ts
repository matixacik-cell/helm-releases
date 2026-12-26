/**
 * Split view's layout: a small binary tree of panes (like terminal splits). A leaf is
 * one pane (a chat, or null = a New Task); a branch divides its space in two along
 * `dir` at `ratio`. Pure functions only, so the rules are unit-tested and the reducer
 * stays small. One pane = the normal single view.
 *
 * The rules: at most 4 panes; the 4th always makes a 2x2 grid; a chat is in one pane
 * at most; closing a pane gives its space to its sibling.
 */

export type SplitDir = 'row' | 'column'
export type SplitSide = 'left' | 'right' | 'top' | 'bottom'
/** Where a dragged chat lands on a pane: one of its halves, or the middle = replace it. */
export type DropZone = SplitSide | 'center'
export type FocusMove = 'left' | 'right' | 'up' | 'down'

export interface PaneLeaf {
  kind: 'pane'
  id: string
  chatId: string | null
}

export interface PaneBranch {
  kind: 'split'
  id: string
  dir: SplitDir
  /** The share of the space `a` gets (0 to 1). */
  ratio: number
  a: PaneNode
  b: PaneNode
}

export type PaneNode = PaneLeaf | PaneBranch

export interface PaneLayout {
  root: PaneNode
  /** The focused pane's id. */
  focus: string
}

export interface PaneRect {
  id: string
  x: number
  y: number
  w: number
  h: number
}

export interface DividerInfo {
  splitId: string
  dir: SplitDir
  /** The space the split divides, as fractions of the whole area. */
  x: number
  y: number
  w: number
  h: number
  ratio: number
}

export interface AreaSize {
  w: number
  h: number
}

/** The drag data of a chat row dragged from the sidebar (its value is the chat id). */
export const CHAT_DRAG_TYPE = 'application/x-helm-chat'

export const MAX_PANES = 4
export const MIN_PANE_W = 360
export const MIN_PANE_H = 240
/** Below this a pane's composer folds its chips into the "+" menu. */
export const COMPACT_PANE_W = 460

let seq = 0
export const paneUid = (prefix: 'p' | 's' = 'p'): string => `${prefix}${Date.now().toString(36)}${(++seq).toString(36)}`

export function singlePane(chatId: string | null = null, id: string = paneUid()): PaneLayout {
  return { root: { kind: 'pane', id, chatId }, focus: id }
}

/** The panes, left to right and top to bottom as the tree holds them. */
export function leaves(node: PaneNode): PaneLeaf[] {
  return node.kind === 'pane' ? [node] : [...leaves(node.a), ...leaves(node.b)]
}

export const paneCount = (l: PaneLayout): number => leaves(l.root).length

export function findPane(l: PaneLayout, id: string): PaneLeaf | null {
  return leaves(l.root).find((p) => p.id === id) ?? null
}

export function focusedPane(l: PaneLayout): PaneLeaf {
  return findPane(l, l.focus) ?? leaves(l.root)[0]!
}

export function paneOfChat(l: PaneLayout, chatId: string): PaneLeaf | null {
  return leaves(l.root).find((p) => p.chatId === chatId) ?? null
}

/** Rebuild the tree with one node swapped (same object back when nothing changed). */
function mapNode(node: PaneNode, fn: (n: PaneNode) => PaneNode | null): PaneNode {
  const hit = fn(node)
  if (hit) return hit
  if (node.kind === 'pane') return node
  const a = mapNode(node.a, fn)
  const b = mapNode(node.b, fn)
  return a === node.a && b === node.b ? node : { ...node, a, b }
}

export function setPaneChat(l: PaneLayout, paneId: string, chatId: string | null): PaneLayout {
  const root = mapNode(l.root, (n) => (n.kind === 'pane' && n.id === paneId ? { ...n, chatId } : null))
  return root === l.root ? l : { ...l, root }
}

export function setFocus(l: PaneLayout, paneId: string): PaneLayout {
  return l.focus !== paneId && findPane(l, paneId) ? { ...l, focus: paneId } : l
}

/** Each pane's place as fractions of the area. */
export function paneRects(root: PaneNode): PaneRect[] {
  const out: PaneRect[] = []
  const walk = (n: PaneNode, x: number, y: number, w: number, h: number) => {
    if (n.kind === 'pane') {
      out.push({ id: n.id, x, y, w, h })
    } else if (n.dir === 'row') {
      walk(n.a, x, y, w * n.ratio, h)
      walk(n.b, x + w * n.ratio, y, w * (1 - n.ratio), h)
    } else {
      walk(n.a, x, y, w, h * n.ratio)
      walk(n.b, x, y + h * n.ratio, w, h * (1 - n.ratio))
    }
  }
  walk(root, 0, 0, 1, 1)
  return out
}

/** One divider per split, with the space that split divides. */
export function dividers(root: PaneNode): DividerInfo[] {
  const out: DividerInfo[] = []
  const walk = (n: PaneNode, x: number, y: number, w: number, h: number) => {
    if (n.kind === 'pane') return
    out.push({ splitId: n.id, dir: n.dir, x, y, w, h, ratio: n.ratio })
    if (n.dir === 'row') {
      walk(n.a, x, y, w * n.ratio, h)
      walk(n.b, x + w * n.ratio, y, w * (1 - n.ratio), h)
    } else {
      walk(n.a, x, y, w, h * n.ratio)
      walk(n.b, x, y + h * n.ratio, w, h * (1 - n.ratio))
    }
  }
  walk(root, 0, 0, 1, 1)
  return out
}

/** The panes in reading order (top row first, each row left to right). */
function readingOrder(root: PaneNode): PaneLeaf[] {
  const rects = new Map(paneRects(root).map((r) => [r.id, r]))
  return [...leaves(root)].sort((p, q) => {
    const a = rects.get(p.id)!
    const b = rects.get(q.id)!
    return Math.abs(a.y - b.y) > 0.01 ? a.y - b.y : a.x - b.x
  })
}

/** Is this four panes in a 2x2 (either way round)? */
function isGrid(root: PaneNode): boolean {
  if (root.kind !== 'split' || root.a.kind !== 'split' || root.b.kind !== 'split') return false
  const flipped = root.dir === 'row' ? 'column' : 'row'
  return root.a.dir === flipped && root.b.dir === flipped && [root.a.a, root.a.b, root.b.a, root.b.b].every((n) => n.kind === 'pane')
}

/** Four panes as an even 2x2, panes in reading order. An existing 2x2 keeps its proportions. */
function toGrid(root: PaneNode): PaneNode {
  if (isGrid(root)) return root
  const [tl, tr, bl, br] = readingOrder(root) as [PaneLeaf, PaneLeaf, PaneLeaf, PaneLeaf]
  const row = (a: PaneLeaf, b: PaneLeaf): PaneBranch => ({ kind: 'split', id: paneUid('s'), dir: 'row', ratio: 0.5, a, b })
  return { kind: 'split', id: paneUid('s'), dir: 'column', ratio: 0.5, a: row(tl, tr), b: row(bl, br) }
}

export interface SplitIds {
  pane?: string
  split?: string
  /** The area in pixels: a new pane that would come out too small evens out its whole row or column. */
  area?: AreaSize
}

function holds(n: PaneNode, paneId: string): boolean {
  return leaves(n).some((p) => p.id === paneId)
}

/** The outermost split along `dir` that holds this pane: the row (or column) it sits in. */
function runOf(root: PaneNode, paneId: string, dir: SplitDir): PaneBranch | null {
  let n = root
  while (n.kind === 'split') {
    if (n.dir === dir) return n
    n = holds(n.a, paneId) ? n.a : n.b
  }
  return null
}

/**
 * Split `paneId` on `side` with a new pane holding `chatId`; the new pane gets the focus.
 * Refused (the same layout back) when full, when the pane is unknown, or when the chat is
 * already open in a pane.
 */
export function splitPane(l: PaneLayout, paneId: string, side: SplitSide, chatId: string | null, ids: SplitIds = {}): PaneLayout {
  if (paneCount(l) >= MAX_PANES || !findPane(l, paneId)) return l
  if (chatId && paneOfChat(l, chatId)) return l
  const fresh: PaneLeaf = { kind: 'pane', id: ids.pane ?? paneUid(), chatId }
  const dir: SplitDir = side === 'left' || side === 'right' ? 'row' : 'column'
  const first = side === 'left' || side === 'top'
  const root = mapNode(l.root, (n) =>
    n.kind === 'pane' && n.id === paneId
      ? { kind: 'split', id: ids.split ?? paneUid('s'), dir, ratio: 0.5, a: first ? fresh : n, b: first ? n : fresh }
      : null
  )
  let sized = root
  if (ids.area) {
    const r = paneRects(root).find((x) => x.id === fresh.id)!
    const tooSmall = dir === 'row' ? r.w * ids.area.w < MIN_PANE_W : r.h * ids.area.h < MIN_PANE_H
    const run = tooSmall ? runOf(root, fresh.id, dir) : null
    if (run) sized = mapNode(root, (n) => (n === run ? equaliseNode(n, dir) : null))
  }
  return { root: leaves(sized).length === MAX_PANES ? toGrid(sized) : sized, focus: fresh.id }
}

/** Close a pane; its sibling takes the space and the focus. The last pane cannot close. */
export function closePane(l: PaneLayout, paneId: string): PaneLayout {
  if (l.root.kind === 'pane' || !findPane(l, paneId)) return l
  let inheritor: PaneNode | null = null
  const cut = (n: PaneNode): PaneNode => {
    if (n.kind === 'pane') return n
    if (n.a.kind === 'pane' && n.a.id === paneId) {
      inheritor = n.b
      return n.b
    }
    if (n.b.kind === 'pane' && n.b.id === paneId) {
      inheritor = n.a
      return n.a
    }
    const a = cut(n.a)
    const b = a === n.a ? cut(n.b) : n.b
    return a === n.a && b === n.b ? n : { ...n, a, b }
  }
  const root = cut(l.root)
  const focus = l.focus === paneId ? leaves(inheritor!)[0]!.id : l.focus
  return { root, focus }
}

const axisOf = (dir: SplitDir): 'w' | 'h' => (dir === 'row' ? 'w' : 'h')

/** The fewest pixels a node needs along one axis. */
function minSpan(n: PaneNode, axis: 'w' | 'h'): number {
  if (n.kind === 'pane') return axis === 'w' ? MIN_PANE_W : MIN_PANE_H
  const a = minSpan(n.a, axis)
  const b = minSpan(n.b, axis)
  return n.dir === (axis === 'w' ? 'row' : 'column') ? a + b : Math.max(a, b)
}

function findSplit(n: PaneNode, id: string): PaneBranch | null {
  if (n.kind === 'pane') return null
  return n.id === id ? n : (findSplit(n.a, id) ?? findSplit(n.b, id))
}

/** The ratio a divider may take: both sides keep their minimum size (when the space allows it). */
export function clampRatio(l: PaneLayout, splitId: string, ratio: number, area: AreaSize): number {
  const s = findSplit(l.root, splitId)
  const d = dividers(l.root).find((x) => x.splitId === splitId)
  if (!s || !d) return ratio
  const axis = axisOf(s.dir)
  const span = area[axis] * d[axis]
  const low = span > 0 && Number.isFinite(span) ? minSpan(s.a, axis) / span : 0.1
  const high = span > 0 && Number.isFinite(span) ? 1 - minSpan(s.b, axis) / span : 0.9
  // Too small for both minimums: keep it where the two sides are equally short of room.
  if (low > high) return (low + high) / 2
  return Math.min(high, Math.max(low, ratio))
}

export function resizeSplit(l: PaneLayout, splitId: string, ratio: number, area: AreaSize): PaneLayout {
  const next = clampRatio(l, splitId, ratio, area)
  const root = mapNode(l.root, (n) => (n.kind === 'split' && n.id === splitId && n.ratio !== next ? { ...n, ratio: next } : null))
  return root === l.root ? l : { ...l, root }
}

/** How many panes sit side by side along `dir` in this node. */
function countAlong(n: PaneNode, dir: SplitDir): number {
  if (n.kind === 'pane') return 1
  const a = countAlong(n.a, dir)
  const b = countAlong(n.b, dir)
  return n.dir === dir ? a + b : Math.max(a, b)
}

function equaliseNode(n: PaneNode, dir: SplitDir): PaneNode {
  if (n.kind === 'pane') return n
  const a = equaliseNode(n.a, dir)
  const b = equaliseNode(n.b, dir)
  if (n.dir !== dir) return a === n.a && b === n.b ? n : { ...n, a, b }
  const na = countAlong(a, dir)
  return { ...n, a, b, ratio: na / (na + countAlong(b, dir)) }
}

/** Double-click on a divider: every pane along that divider's direction gets an equal share. */
export function equalise(l: PaneLayout, splitId: string): PaneLayout {
  const s = findSplit(l.root, splitId)
  if (!s) return l
  const root = mapNode(l.root, (n) => (n === s ? equaliseNode(n, s.dir) : null))
  return { ...l, root }
}

/** A pane that got too narrow: its side-by-side split becomes stacked. */
export function stackPane(l: PaneLayout, paneId: string): PaneLayout {
  const walk = (n: PaneNode): PaneNode | null => {
    if (n.kind === 'pane') return null
    const holds = (c: PaneNode) => c.kind === 'pane' && c.id === paneId
    if (holds(n.a) || holds(n.b)) return n.dir === 'row' ? { ...n, dir: 'column', ratio: 0.5 } : null
    const a = walk(n.a)
    if (a) return { ...n, a }
    const b = walk(n.b)
    if (b) return { ...n, b }
    return null
  }
  const root = walk(l.root)
  return root ? { ...l, root } : l
}

/** Is there room to split this pane on this side (given the area in pixels)? */
export function splitFits(l: PaneLayout, paneId: string, side: SplitSide, area: AreaSize): boolean {
  if (!Number.isFinite(area.w) || !Number.isFinite(area.h)) return true
  // The 4th pane reshapes everything into a 2x2: the whole area must hold that.
  if (paneCount(l) === MAX_PANES - 1) return area.w >= MIN_PANE_W * 2 && area.h >= MIN_PANE_H * 2
  const r = paneRects(l.root).find((x) => x.id === paneId)
  if (!r) return false
  const dir: SplitDir = side === 'left' || side === 'right' ? 'row' : 'column'
  const axis = axisOf(dir)
  const min = dir === 'row' ? MIN_PANE_W : MIN_PANE_H
  if (r[axis] * area[axis] >= min * 2) return true
  // Halving this pane is too small, but evening out its whole row or column may do.
  const run = runOf(l.root, paneId, dir)
  const span = run ? dividers(l.root).find((d) => d.splitId === run.id)! : null
  return !!run && !!span && (span[axis] * area[axis]) / (countAlong(run, dir) + 1) >= min
}

/** The pane next to the focused one in that direction (the one sharing the longest edge). */
export function moveFocus(l: PaneLayout, move: FocusMove): PaneLayout {
  const rects = paneRects(l.root)
  const cur = rects.find((r) => r.id === l.focus)
  if (!cur) return l
  const eps = 0.001
  const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0))
  let best: { id: string; shared: number; gap: number } | null = null
  for (const r of rects) {
    if (r.id === cur.id) continue
    const beside = move === 'left' ? r.x + r.w <= cur.x + eps : move === 'right' ? r.x >= cur.x + cur.w - eps : move === 'up' ? r.y + r.h <= cur.y + eps : r.y >= cur.y + cur.h - eps
    if (!beside) continue
    const shared = move === 'left' || move === 'right' ? overlap(r.y, r.y + r.h, cur.y, cur.y + cur.h) : overlap(r.x, r.x + r.w, cur.x, cur.x + cur.w)
    if (shared <= eps) continue
    const gap = move === 'left' ? cur.x - (r.x + r.w) : move === 'right' ? r.x - (cur.x + cur.w) : move === 'up' ? cur.y - (r.y + r.h) : r.y - (cur.y + cur.h)
    if (!best || gap < best.gap - eps || (Math.abs(gap - best.gap) <= eps && shared > best.shared)) best = { id: r.id, shared, gap }
  }
  return best ? { ...l, focus: best.id } : l
}

/** Which part of a pane a point falls on (fractions inside the pane). The middle replaces it. */
export function dropZoneAt(fx: number, fy: number): DropZone {
  if (Math.abs(fx - 0.5) < 0.2 && Math.abs(fy - 0.5) < 0.2) return 'center'
  const edges: [SplitSide, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy]
  ]
  return edges.reduce((best, e) => (e[1] < best[1] ? e : best))[0]
}

/** What the save keeps: only real chats; a single pane (or none) is not a split worth saving. */
export function serializeLayout(l: PaneLayout): PaneLayout | null {
  let out = l
  for (const p of leaves(l.root)) if (p.chatId === null) out = out.root.kind === 'pane' ? out : closePane(out, p.id)
  return paneCount(out) >= 2 ? out : null
}

function parseNode(raw: unknown): PaneNode | null {
  if (!raw || typeof raw !== 'object') return null
  const n = raw as Record<string, unknown>
  if (n.kind === 'pane') {
    if (typeof n.id !== 'string' || typeof n.chatId !== 'string') return null
    return { kind: 'pane', id: n.id, chatId: n.chatId }
  }
  if (n.kind !== 'split' || typeof n.id !== 'string' || (n.dir !== 'row' && n.dir !== 'column') || typeof n.ratio !== 'number' || !Number.isFinite(n.ratio)) return null
  const a = parseNode(n.a)
  const b = parseNode(n.b)
  return a && b ? { kind: 'split', id: n.id, dir: n.dir, ratio: Math.min(0.9, Math.max(0.1, n.ratio)), a, b } : null
}

/**
 * A saved layout back, or null (the normal single view): chats that are gone lose their
 * pane; a broken save, duplicate chats or too many panes are ignored.
 */
export function restoreLayout(raw: unknown, chatExists: (id: string) => boolean): PaneLayout | null {
  if (!raw || typeof raw !== 'object') return null
  const saved = raw as { root?: unknown; focus?: unknown }
  const root = parseNode(saved.root)
  if (!root) return null
  const all = leaves(root)
  if (all.length > MAX_PANES) return null
  if (new Set(all.map((p) => p.chatId)).size !== all.length) return null
  if (new Set(all.map((p) => p.id)).size !== all.length) return null
  let l: PaneLayout = { root, focus: typeof saved.focus === 'string' && all.some((p) => p.id === saved.focus) ? saved.focus : all[0]!.id }
  for (const p of all) {
    if (!chatExists(p.chatId as string)) {
      if (l.root.kind === 'pane') return null
      l = closePane(l, p.id)
    }
  }
  return paneCount(l) >= 2 ? l : null
}
