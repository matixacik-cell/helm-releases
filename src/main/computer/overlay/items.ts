import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'

export type Rect = { x: number; y: number; w: number; h: number }
export type Target = { id: string } | { text: string } | { region: string } | { percent: number[] } | { point: number[] }
export type Chart = {
  kind: 'chart'; style: 'line' | 'area' | 'bar'; labels: string[]; unit?: string
  series: { name: string; values: number[] }[]
}
type Body = Chart | { kind: 'table'; columns: string[]; rows: string[][] } |
  { kind: 'list' | 'steps'; lines: string[] } | { kind: 'image'; file: string }
export type Item = { key: string; target: Target; /** Set by a resize, never by a model. */ scale?: number } & (
  { type: 'caption'; text: string; style?: 'label' | 'note' | 'banner' | 'badge' | 'timer'; until?: number } | { type: 'anchor' } | { type: 'arrow'; from: string } |
  { type: 'mark'; shape: 'circle' | 'box' | 'underline' | 'highlight' | 'spotlight' } |
  { type: 'card'; title: string; text?: string; body: Body } |
  // A picture the user grabbed, pinned over a window. Made by Helm only: no model can send one.
  { type: 'picture'; title: string; src: string; opacity: number }
)

function check(ok: unknown, why = 'Use plain text and the listed fields only.'): asserts ok {
  if (!ok) throw Error(why)
}
function fields(value: unknown, keys: string): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => keys.split(' ').includes(k)))
}
export function plain(v: unknown, max = 96): asserts v is string {
  check(typeof v === 'string' && v.trim() && v.length <= max &&
    !/[<>{}\x00-\x1f\x7f\u2028-\u202e\u2066-\u2069]|(?:[a-z][\w+.-]*:|^)\/\/|www\.|(?:data|javascript|https?|ftp|file|mailto):|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|test|dev|app)\b|\*\*|~~|`|!\[|\]\(|url\s*\(|&#?\w+;/i.test(v),
    'Use plain text up to ' + max + ' characters without markup or links.')
}
function key(v: unknown): asserts v is string {
  check(typeof v === 'string' && /^[a-z0-9_-]{1,32}$/i.test(v), 'Use a short name with letters, digits, underscores or hyphens.')
}
function list(v: unknown, max: number, min = 1): asserts v is unknown[] {
  check(Array.isArray(v) && v.length >= min && v.length <= max, 'Check the number of entries. The limit is ' + max + '.')
}
function target(v: unknown) {
  fields(v, 'id text region point percent')
  check(Object.keys(v).length === 1, 'Choose one target.')
  if ('id' in v) check(typeof v.id === 'string' && /^e\d{1,10}$/.test(v.id))
  else if ('text' in v) plain(v.text)
  else if ('region' in v) check(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center', 'centre'].includes(String(v.region)) && typeof v.region === 'string')
  else {
    const a = 'point' in v ? v.point : v.percent
    list(a, 'point' in v ? 2 : 4, 2)
    check(a.length !== 3 && a.every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= ('point' in v ? 8192 : 100)))
    if (a.length === 4) {
      const [x, y, w, h] = a as number[]
      check(w! > 0 && h! > 0 && x! + w! <= 100 && y! + h! <= 100, 'Keep the region inside the window.')
    }
  }
}

function body(v: unknown) {
  fields(v, 'kind style labels unit series columns rows lines file')
  switch (v.kind) {
    case 'chart':
      fields(v, 'kind style labels unit series')
      check(v.style === 'line' || v.style === 'bar' || v.style === 'area')
      if (v.unit !== undefined) plain(v.unit, 10)
      list(v.labels, 200)
      v.labels.forEach(s => plain(s, 22))
      list(v.series, 4)
      for (const series of v.series) {
        fields(series, 'name values')
        plain(series.name, 32)
        list(series.values, v.labels.length, v.labels.length)
        check(series.values.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e12), 'Use finite numbers up to one trillion.')
      }
      break
    case 'table':
      fields(v, 'kind columns rows')
      list(v.columns, 6)
      v.columns.forEach(s => plain(s, 24))
      list(v.rows, 8)
      for (const row of v.rows) {
        list(row, v.columns.length, v.columns.length)
        row.forEach(s => plain(s, 48))
      }
      break
    case 'steps':
    case 'list':
      fields(v, 'kind lines')
      list(v.lines, 8)
      v.lines.forEach(s => plain(s))
      break
    case 'image':
      fields(v, 'kind file')
      plain(v.file, 180)
      check(!isAbsolute(v.file) && !v.file.includes('..') && /^[\w /.-]+\.(?:png|jpe?g)$/i.test(v.file), 'Use a PNG or JPEG inside Tinihero’s data folder.')
      break
    default: throw Error('Choose a chart, table, list, steps or image.')
  }
}

function item(v: unknown): Item {
  const base = 'type key target'
  fields(v, base + ' text shape title body from')
  key(v.key)
  target(v.target)
  switch (v.type) {
    case 'caption': fields(v, base + ' text'); plain(v.text, 110); break
    case 'mark':
      fields(v, base + ' shape')
      check(['box', 'circle', 'underline', 'highlight'].some(s => s === v.shape))
      break
    case 'arrow': fields(v, base + ' from'); key(v.from); break
    case 'card':
      fields(v, base + ' title text body')
      plain(v.title, 64)
      if (v.text !== undefined) plain(v.text, 160)
      body(v.body)
      break
    default: throw Error('Choose a caption, arrow, mark or card.')
  }
  return v as Item
}

export function parseSet(v: unknown) {
  fields(v, 'id op items')
  const { id, op } = v
  if (op === 'look') {
    fields(v, 'op')
    return { op } as const
  }
  if (op === 'clear' && !('items' in v)) {
    if (id !== undefined) key(id)
    return { op, id } as const
  }
  check(op === 'show' || op === 'update', 'Choose look, show, update or clear.')
  key(id)
  list(v.items, 16)
  const items = new Map<string, Item>()
  const issues: string[] = []
  for (const [index, raw] of v.items.entries()) {
    try {
      const value = item(raw)
      check(!items.has(value.key), 'Give each item a different key.')
      items.set(value.key, value)
    } catch (e) { issues.push('Item ' + (index + 1) + '. ' + (e as Error).message) }
  }
  return { op, id, items, issues } as const
}

// Resolve links before opening. Only raster bytes cross into the page, never a path or a URL from a model.
export async function picture(root: string, file: string) {
  const base = await realpath(root)
  const path = await realpath(join(base, file))
  const rel = relative(base, path)
  check(!isAbsolute(rel) && !rel.startsWith('..'))
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    check(stat.isFile() && stat.nlink === 1 && stat.size <= 2_000_000)
    const bytes = Buffer.alloc(stat.size)
    check((await handle.read(bytes)).bytesRead === bytes.length)
    const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    check(png || bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')))
    return 'data:image/' + (png ? 'png' : 'jpeg') + ';base64,' + bytes.toString('base64')
  } finally { await handle.close() }
}
