import { REPLY_BLOCK_LIMIT } from '@shared/reply-preview'
import { readCsv } from '@shared/delimited'
import type { SheetCell } from '@shared/spreadsheet'

export { readCsv } from '@shared/delimited'
export type { SheetCell } from '@shared/spreadsheet'
export type Sheet = { title: string; columns: string[]; rows: SheetCell[][] }
export type ChartKind = 'line' | 'bar' | 'area' | 'pie'
export type ChartSeries = { name: string; values: number[] }
export type Chart = { title: string; type: ChartKind; labels: string[]; series: ChartSeries[] }

const CHART_KINDS: readonly string[] = ['line', 'bar', 'area', 'pie']
const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i

export function sheetTitle(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : fallback
}

function json(source: string): unknown {
  try {
    return JSON.parse(source)
  } catch {
    return null
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function gridCell(value: unknown): SheetCell {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) ? value : null
}

export function parseSheet(raw: string): Sheet | null {
  if (raw.length > REPLY_BLOCK_LIMIT) return null
  const body = raw.trim().replace(/^\uFEFF/, '')
  const note = /^#[ \t]+([^\n]+)\r?\n/.exec(body)
  const source = note ? body.slice(note[0].length).trimStart() : body
  const data = json(source)
  const object = record(data)
  let heads: unknown[]
  let values: unknown[][]
  if (object && Array.isArray(object.columns) && Array.isArray(object.rows) && object.rows.every(Array.isArray)) {
    heads = object.columns
    values = object.rows
  } else if (Array.isArray(data) && data.every(Array.isArray)) {
    ;[heads = [], ...values] = data
  } else if (Array.isArray(data) && data.length && data.every((value) => !!record(value))) {
    const objects = data as Record<string, unknown>[]
    const keys = [...new Set(objects.flatMap(Object.keys))]
    heads = keys
    values = objects.map((row) => keys.map((key) => Object.hasOwn(row, key) ? row[key] : null))
  } else {
    if (source.startsWith('{') || source.startsWith('[')) return null
    const rows = readCsv(source)
    if (!rows) return null
    const [csvHeaders = [], ...csvRows] = rows
    heads = csvHeaders
    values = csvRows.map((row) => row.map((cell) => number.test(cell) && Number.isFinite(Number(cell)) ? Number(cell) : cell))
  }
  if (!heads.length || heads.length > 40 || values.length > 2000 || values.some((row) => row.length > heads.length)) return null
  const columns = heads.map((head, index) => String(gridCell(head) ?? '').trim() || `Column ${index + 1}`)
  return { title: sheetTitle(object?.title ?? note?.[1], 'Sheet'), columns, rows: values.map((row) => columns.map((_, index) => gridCell(row[index]))) }
}

export function parseChart(raw: string): Chart | null {
  if (raw.length > REPLY_BLOCK_LIMIT) return null
  const object = record(json(raw))
  if (!object || typeof object.type !== 'string' || !CHART_KINDS.includes(object.type)) return null
  if (!Array.isArray(object.labels) || !object.labels.length || object.labels.length > 160 || !object.labels.every((label) => typeof label === 'string')) return null
  const labels = object.labels as string[]
  if (!Array.isArray(object.series) || !object.series.length || object.series.length > 8) return null
  const type = object.type as ChartKind
  const series: ChartSeries[] = []
  for (const [index, rawSeries] of object.series.entries()) {
    const item = record(rawSeries)
    if (!item || !Array.isArray(item.values) || item.values.length !== labels.length ||
        !item.values.every((value) => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e15)) return null
    const values = item.values as number[]
    series.push({ name: sheetTitle(item.name, `Series ${index + 1}`), values })
  }
  if (type === 'pie' && (series.length !== 1 || series[0]!.values.some((value) => value < 0) || !series[0]!.values.some((value) => value > 0))) return null
  return { title: sheetTitle(object.title, 'Chart'), type, labels, series }
}

export function sortSheetRows(rows: SheetCell[][], column: number, descending: boolean): SheetCell[][] {
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return [...rows].sort((a, b) => {
    const left = a[column]
    const right = b[column]
    if (left === null || left === '') return right === null || right === '' ? 0 : 1
    if (right === null || right === '') return -1
    const direction = descending ? -1 : 1
    const comparison = typeof left === 'number' && typeof right === 'number'
      ? left - right
      : collator.compare(String(left ?? ''), String(right ?? ''))
    return direction * comparison
  })
}

export function sheetCsv(columns: string[], rows: SheetCell[][]): string {
  return [columns, ...rows].map((row) => row.map((cell) => {
    const raw = String(cell ?? '')
    // CSV programs can interpret formula-looking text even in quoted cells.
    const safe = typeof cell === 'string' && /^[\s]*[=+@-]/.test(raw) ? "'" + raw : raw
    return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
  }).join(',')).join('\r\n')
}
