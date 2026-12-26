/**
 * The Sites page's two sheets: the dev server's log, and the phone preview (QR code).
 * Flat cards over a quiet dim: no blur, no glow.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { Copy, X } from 'lucide-react'
import qrcode from 'qrcode-generator'
import type { SiteInfo, SiteLogLine, SiteRun } from '@shared/sites'
import { IconButton } from '../../components/ui/IconButton'
import { Shimmer } from '../../components/ui/Shimmer'
import { cx } from '../../components/ui/cx'
import { useEscapeLayer } from '../../lib/popover'
import { shortUrl } from './api'

function Sheet(props: { label: string; onClose: () => void; width: number; tall?: boolean; children: ReactNode }) {
  // Escape closes the sheet, never the page behind it (the app would read the key as Back).
  useEscapeLayer(true, props.onClose)
  return (
    <div className="fade-in fixed inset-0 z-[70] flex items-center justify-center bg-shade/[0.38] p-[24px]" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div
        role="dialog"
        aria-label={props.label}
        className={cx('pop-in flex max-h-full w-full flex-col overflow-hidden rounded-[14px] border border-line3 bg-pop', props.tall && 'h-[min(620px,100%)]')}
        style={{ maxWidth: props.width }}
      >
        {props.children}
      </div>
    </div>
  )
}

function SheetHeader(props: { title: string; sub?: ReactNode; onClose: () => void; actions?: ReactNode }) {
  return (
    <header className="flex shrink-0 items-center gap-[10px] border-b border-line2 py-[10px] pr-[10px] pl-[18px]">
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[14px] font-medium text-fg">{props.title}</h2>
        {props.sub && <div className="mt-[1px] truncate text-[12px] text-fg3">{props.sub}</div>}
      </div>
      {props.actions}
      <IconButton label="Close" size="sm" onClick={props.onClose}>
        <X size={15} strokeWidth={1.5} />
      </IconButton>
    </header>
  )
}

export function LogSheet(props: { site: SiteInfo; run?: SiteRun; lines: SiteLogLine[]; onClose: () => void; onCopy: (text: string) => void }) {
  const box = useRef<HTMLDivElement | null>(null)
  const stick = useRef(true)
  useLayoutEffect(() => {
    const el = box.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [props.lines])
  const status = props.run?.status ?? 'stopped'
  return (
    <Sheet label={`Log of ${props.site.name}`} onClose={props.onClose} width={780} tall>
      <SheetHeader
        title={`Log · ${props.site.name}`}
        sub={status === 'running' ? `Running on ${shortUrl(props.run?.url)}` : status === 'failed' ? props.run?.error : status[0]?.toUpperCase() + status.slice(1)}
        onClose={props.onClose}
        actions={
          <IconButton label="Copy the log" size="sm" onClick={() => props.onCopy(props.lines.map((l) => l.text).join('\n'))} disabled={!props.lines.length}>
            <Copy size={14} strokeWidth={1.5} />
          </IconButton>
        }
      />
      <div
        ref={box}
        data-site-log
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className="selectable min-h-0 flex-1 overflow-auto bg-app px-[18px] py-[12px] font-mono text-[12px] leading-[19px]"
      >
        {props.lines.length === 0 ? (
          <p className="text-fg4">Nothing yet. Start the site and its output shows up here.</p>
        ) : (
          props.lines.map((l) => (
            <div key={l.seq} className={cx('break-words whitespace-pre-wrap', l.stream === 'helm' ? 'text-fg3' : l.stream === 'err' ? 'text-fg2' : 'text-fg')}>
              {l.text}
            </div>
          ))
        )}
      </div>
    </Sheet>
  )
}

/** A QR code as one SVG path: dark modules on a light tile so every phone camera reads it. */
export function QrCode({ text, size = 196 }: { text: string; size?: number }) {
  const { d, n } = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    const count = qr.getModuleCount()
    let path = ''
    for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) path += `M${c} ${r}h1v1h-1z`
    return { d: path, n: count }
  }, [text])
  return (
    <div className="rounded-[12px] bg-paper p-[12px]" data-qr={text}>
      <svg width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" role="img" aria-label={`QR code for ${text}`} className="block text-paper-ink">
        <path d={d} fill="currentColor" />
      </svg>
    </div>
  )
}

export function PhoneSheet(props: { site: SiteInfo; run?: SiteRun; onClose: () => void; onCopy: (text: string) => void }) {
  const run = props.run
  const busy = run?.status === 'starting' || run?.status === 'installing'
  const url = run?.status === 'running' && run.phone ? run.lanUrl : undefined
  return (
    <Sheet label="Open on your phone" onClose={props.onClose} width={380}>
      <SheetHeader title="Open on your phone" sub={props.site.name} onClose={props.onClose} />
      <div className="flex flex-col items-center px-[24px] pt-[22px] pb-[22px] text-center">
        {url ? (
          <>
            <QrCode text={url} />
            <p className="mt-[16px] text-[13px] leading-[20px] text-fg2">Point your phone's camera at the code and tap the link.</p>
            <button
              type="button"
              onClick={() => props.onCopy(url)}
              className="selectable mt-[12px] flex h-[30px] max-w-full items-center gap-[8px] rounded-[8px] border border-line2 bg-app px-[10px] font-mono text-[12.5px] text-fg"
              aria-label={`Copy ${url}`}
            >
              <span className="truncate">{shortUrl(url)}</span>
              <Copy size={13} strokeWidth={1.5} className="shrink-0 text-fg3" />
            </button>
            <p className="mt-[12px] text-[12px] leading-[17px] text-fg4">Your phone must be on the same Wi-Fi as this computer.</p>
          </>
        ) : busy || !run || (run.status === 'running' && !run.phone) ? (
          <div className="flex h-[220px] flex-col items-center justify-center">
            <Shimmer text={run?.status === 'installing' ? 'Installing packages…' : 'Starting it on your Wi-Fi…'} className="text-[13px] text-fg2" />
            <p className="mt-[10px] max-w-[260px] text-[12px] leading-[17px] text-fg4">The QR code shows up as soon as the site answers.</p>
          </div>
        ) : (
          <div className="flex h-[200px] flex-col items-center justify-center">
            <p className="max-w-[280px] text-[13px] leading-[19px] text-err">
              {run.status === 'running' ? "This computer isn't on a Wi-Fi network Tinihero can see. Connect to Wi-Fi, then try again." : (run.error ?? 'The site is not running.')}
            </p>
          </div>
        )}
      </div>
    </Sheet>
  )
}
