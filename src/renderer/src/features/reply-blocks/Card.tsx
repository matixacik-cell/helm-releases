import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { REPLY_BLOCK_LIMIT, REPLY_PREVIEW_URL } from '@shared/reply-preview'
import { ArrowDown, ArrowDownUp, ArrowUp, ChartNoAxesCombined, Check, CodeXml, Copy, Download, Image as ImageIcon, Maximize, Play, RotateCcw, Square, Table2, X } from 'lucide-react'
import { copyText } from '../../lib/clipboard'
import { ReplyChart } from './Chart'
import { parseChart, parseSheet, sheetCsv, sheetTitle, sortSheetRows, type Sheet } from './spec'
import { parseSvg } from './svg'

export type ReplyBlockKind = 'sheet' | 'chart' | 'svg' | 'html'
const kinds: readonly string[] = ['sheet', 'chart', 'svg', 'html']
export const isReplyBlockKind = (lang: string | undefined): lang is ReplyBlockKind => !!lang && kinds.includes(lang)
const labels = { sheet: 'Sheet', chart: 'Chart', svg: 'Drawing', html: 'Preview' }
const icons = { sheet: Table2, chart: ChartNoAxesCombined, svg: ImageIcon, html: CodeXml }

function download(title: string, extension: string, data: BlobPart, type: string): void {
  const blob = URL.createObjectURL(new Blob([data], { type }))
  const exportLink = document.createElement('a')
  exportLink.href = blob
  exportLink.download = (title.trim().replace(/[^\p{L}\p{N} _.-]/gu, '_') || 'Tinihero') + '.' + extension
  exportLink.click()
  setTimeout(() => URL.revokeObjectURL(blob), 10_000)
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const reset = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(reset)
  }, [copied])
  return (
    <button type="button" className="reply-action" title={copied ? 'Copied' : 'Copy'} aria-label={copied ? 'Copied' : 'Copy'} onClick={async () => setCopied(await copyText(value))}>
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}

export function ReplyBlock({ kind, source, ready }: { kind: ReplyBlockKind; source: string; ready: boolean }) {
  const Icon = icons[kind]
  const [expanded, setExpanded] = useState(false)
  const [sort, setSort] = useState<{ column: number; descending: boolean } | null>(null)
  const data = useMemo(() => {
    if (!ready || source.length > REPLY_BLOCK_LIMIT) return null
    if (kind === 'sheet') {
      const sheet = parseSheet(source)
      return sheet ? { kind, title: sheet.title, sheet } as const : null
    }
    if (kind === 'chart') {
      const chart = parseChart(source)
      return chart ? { kind, title: chart.title, chart } as const : null
    }
    if (kind === 'svg') {
      const image = parseSvg(source)
      return image ? { kind, ...image } as const : null
    }
    if (!source.trim()) return null
    const title = /<title\b[^>]*>([^<]+)<\/title>/i.exec(source)?.[1]
    return { kind, title: sheetTitle(title, 'HTML preview') } as const
  }, [kind, ready, source])
  const sheet = data?.kind === 'sheet' ? data.sheet : null
  const rows = useMemo(() => sheet ? (sort ? sortSheetRows(sheet.rows, sort.column, sort.descending) : sheet.rows) : [], [sheet, sort])
  const title = data?.title ?? labels[kind]
  const csv = sheet ? sheetCsv(sheet.columns, rows) : ''
  const sourceToCopy = data?.kind === 'svg' ? data.svg : sheet ? csv : source
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (expanded) dialog.current?.showModal()
  }, [expanded])

  const actions = (full: boolean) => (
    <div className="reply-actions" data-find-skip>
      {ready && <CopyButton value={sourceToCopy} />}
      {sheet ? (
        <>
          <button type="button" className="reply-action" onClick={() => download(title, 'csv', csv, 'text/csv;charset=utf-8')} aria-label="Download CSV" title="Download CSV">CSV</button>
          <button type="button" className="reply-action" aria-label="Download Excel workbook" title="Download Excel workbook" onClick={async () => {
            const { sheetWorkbook } = await import('@shared/spreadsheet')
            download(title, 'xlsx', sheetWorkbook(sheet.columns, rows), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
          }}>Excel</button>
        </>
      ) : data && (
        <button type="button" className="reply-action" aria-label="Download" title="Download" onClick={() => {
          if (data.kind === 'svg') download(title, 'svg', data.svg, 'image/svg+xml')
          else if (data.kind === 'chart') download(title, 'json', source, 'application/json')
          else download(title, 'html', source, 'text/html;charset=utf-8')
        }}><Download size={15} /></button>
      )}
      {data && (full ? (
        <button type="button" className="reply-action" title="Close full view" aria-label="Close full view" onClick={() => dialog.current?.close()}><X size={17} /></button>
      ) : (
        <button type="button" className="reply-action" title="Open full screen" aria-label="Open full screen" onClick={() => setExpanded(true)}><Maximize size={15} /></button>
      ))}
    </div>
  )
  const header = (full: boolean) => (
    <header className="reply-card-header">
      <Icon size={16} aria-hidden />
      <strong dir="auto">{title}</strong>
      {actions(full)}
    </header>
  )
  const body = (full: boolean): ReactNode => {
    if (!data) return <p className="reply-card-status">{ready ? 'This block could not be displayed.' : 'Preparing preview…'}</p>
    switch (data.kind) {
      case 'sheet':
        return (
          <SheetView
            sheet={data.sheet} rows={rows} sort={sort} full={full}
            onSort={(column) => setSort((old) => ({ column, descending: old?.column === column && !old.descending }))}
          />
        )
      case 'chart': return <ReplyChart chart={data.chart} />
      case 'svg': return <img className="reply-drawing" alt={title} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}`} />
      case 'html': return <HtmlPreview source={source} title={title} full={full} />
    }
  }
  return (
    <section className="reply-card" aria-label={title} data-reply-block={kind}>
      {header(false)}
      {!expanded && body(false)}
      {expanded && (
        <dialog ref={dialog} className="reply-dialog" aria-label={title} onClose={() => setExpanded(false)}>
          {header(true)}
          <div className="reply-dialog-body">{body(true)}</div>
        </dialog>
      )}
    </section>
  )
}

function SheetView({ sheet, rows, sort, onSort, full }: {
  sheet: Sheet
  rows: Sheet['rows']
  sort: { column: number; descending: boolean } | null
  onSort: (column: number) => void
  full: boolean
}) {
  return (
    <div className={full ? 'reply-sheet is-full' : 'reply-sheet'} role="region" aria-label={sheet.title + ' rows'} tabIndex={0}>
      <table>
        <thead>
          <tr>{sheet.columns.map((column, index) => {
            const active = sort?.column === index
            const SortIcon = !active ? ArrowDownUp : sort.descending ? ArrowDown : ArrowUp
            return (
              <th key={index} scope="col" aria-sort={active ? sort.descending ? 'descending' : 'ascending' : undefined}>
                <button type="button" onClick={() => onSort(index)}><bdi>{column}</bdi><SortIcon size={13} aria-hidden /></button>
              </th>
            )
          })}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) => <td key={column} dir="auto" className={typeof cell === 'number' ? 'reply-number' : undefined}>{cell === null ? '' : String(cell)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function previewUrl(source: string): string {
  // Base64 keeps even the largest Unicode block below Chromium's URL length limit.
  const bytes = new TextEncoder().encode(source)
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384))
  }
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  return `${REPLY_PREVIEW_URL}?source=${encoded}`
}

function HtmlPreview({ source, title, full }: { source: string; title: string; full: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [run, setRun] = useState(0)
  const [height, setHeight] = useState(220)
  const running = run > 0
  const url = useMemo(() => running ? previewUrl(source) : undefined, [running, source])
  useEffect(() => {
    const update = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null' ||
          event.data?.kind !== 'helm-reply-height' || typeof event.data.height !== 'number' || !Number.isFinite(event.data.height)) return
      setHeight(Math.min(full ? 1200 : 560, Math.max(100, event.data.height)))
    }
    window.addEventListener('message', update)
    return () => window.removeEventListener('message', update)
  }, [full])
  return (
    <div className="reply-preview">
      <div className="reply-preview-controls" data-find-skip>
        <button type="button" className="reply-action" onClick={() => setRun((n) => n + 1)}>
          {run ? <RotateCcw size={14} /> : <Play size={14} />}{run ? 'Replay' : 'Play preview'}
        </button>
        {run > 0 && <button type="button" className="reply-action" onClick={() => setRun(0)}><Square size={13} />Stop</button>}
      </div>
      {run > 0 && (
        <iframe key={run} ref={frame} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'"
          src={url} style={{ height }} data-reply-frame />
      )}
    </div>
  )
}
