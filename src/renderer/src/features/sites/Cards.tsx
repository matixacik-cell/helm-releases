/**
 * A site on the Sites page of Helm's workspace look: a picture of its own page with the name, when it
 * last changed and its state (grid), or the same facts in one row (list). What a site can do is one
 * menu, the same everywhere on the page.
 */
import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { RiGlobalLine, RiLayoutGridLine, RiListUnordered, RiMoreLine, RiPlayLine, RiStopLine } from '@remixicon/react'
import { Copy, ExternalLink, FolderOpen, PanelRight, Rocket, ScrollText, Smartphone } from 'lucide-react'
import { FRAMEWORK_LABEL, type SiteInfo, type SiteRun } from '@shared/sites'
import { Button } from '../../components/settings/ui'
import { IconButton } from '../../components/ui/IconButton'
import { Menu, MenuItem, MenuSeparator } from '../../components/ui/Menu'
import { Shimmer } from '../../components/ui/Shimmer'
import { Tooltip } from '../../components/ui/Tooltip'
import { fileManager } from '../../lib/platform'
import { shortUrl, updatedWords, type SitesView } from './api'

export interface SiteActions {
  onStart: () => void
  onStop: () => void
  onPreview: () => void
  onOutside: () => void
  onPhone: () => void
  onLog: () => void
  onCopy: (url: string) => void
  onReveal: () => void
}

export interface SiteCardProps extends SiteActions {
  site: SiteInfo
  /** The workspace or chat it was found in. */
  where: string
  run?: SiteRun
  previewing: boolean
  /** The picture of its page (data: URL), once there is one. */
  picture?: string
  now: number
}

export function SiteMenu({ site, run, open, onClose, anchor, ...on }: SiteActions & { site: SiteInfo; run?: SiteRun; open: boolean; onClose: () => void; anchor: RefObject<HTMLElement | null> }) {
  const url = run?.status === 'running' ? run.url : undefined
  const pick = (act: () => void) => () => {
    onClose()
    act()
  }
  return (
    <Menu open={open} onClose={onClose} anchor={anchor} align="end" label={`${site.name} actions`} width={248}>
      <MenuItem icon={<PanelRight size={15} strokeWidth={1.5} />} label="Open in the browser panel" onSelect={pick(on.onPreview)} />
      <MenuItem icon={<ExternalLink size={15} strokeWidth={1.5} />} label="Open in your browser" onSelect={pick(on.onOutside)} />
      <MenuItem icon={<Smartphone size={15} strokeWidth={1.5} />} label="Open on your phone" onSelect={pick(on.onPhone)} />
      <MenuItem icon={<Copy size={15} strokeWidth={1.5} />} label="Copy address" disabled={!url} onSelect={pick(() => url && on.onCopy(url))} />
      <MenuItem icon={<ScrollText size={15} strokeWidth={1.5} />} label="Show log" onSelect={pick(on.onLog)} />
      <MenuItem icon={<FolderOpen size={15} strokeWidth={1.5} />} label={`Show in ${fileManager()}`} onSelect={pick(on.onReveal)} />
      <MenuSeparator />
      <MenuItem icon={<Rocket size={15} strokeWidth={1.5} />} label="Deploy" hint="Coming later, always asks first" disabled />
    </Menu>
  )
}

export function isLive(run?: SiteRun): boolean {
  return run?.status === 'running' || run?.status === 'starting' || run?.status === 'installing'
}

function Mark({ site }: { site: SiteInfo }) {
  const [broken, setBroken] = useState(false)
  if (site.favicon && !broken) return <img className="ws-site-mark" src={site.favicon} alt="" draggable={false} onError={() => setBroken(true)} />
  return <RiGlobalLine className="ws-site-mark" aria-hidden />
}

/** The site's own page, or a quiet tile while there is no picture of it. A click opens the site beside the list. */
function Picture({ site, picture, previewing, onPreview, named }: Pick<SiteCardProps, 'site' | 'picture' | 'previewing' | 'onPreview'> & { named: boolean }) {
  return (
    <button type="button" className="ws-site-picture" onClick={onPreview} aria-label={`Open ${site.name} in the browser panel`} aria-pressed={previewing} data-site-picture={picture ? 'page' : 'tile'}>
      {picture ? (
        <img src={picture} alt="" draggable={false} />
      ) : (
        <span className="ws-site-tile">
          <Mark site={site} />
          {named && <span>{site.name}</span>}
        </span>
      )}
    </button>
  )
}

function State({ run, onPreview, onLog }: { run?: SiteRun } & Pick<SiteActions, 'onPreview' | 'onLog'>) {
  const status = run?.status ?? 'stopped'
  if (status === 'running') {
    return (
      <button type="button" className="ws-site-state" onClick={onPreview} title={`Running on ${shortUrl(run?.url)}${run?.phone ? ', and on your Wi-Fi' : ''}`} data-site-status="running">
        Running
      </button>
    )
  }
  if (status === 'starting' || status === 'installing') {
    return <span data-site-status={status}><Shimmer text={status === 'installing' ? 'Installing packages…' : 'Starting…'} /></span>
  }
  if (status === 'failed') {
    return (
      <span className="ws-site-failed" title={run?.error} data-site-status="failed">
        <span className="text-err">Didn’t start</span>
        <button type="button" className="ws-site-state" onClick={onLog}>Show log</button>
      </span>
    )
  }
  return <span data-site-status="stopped">Stopped</span>
}

function Facts(props: SiteCardProps) {
  const updated = updatedWords(props.site.updatedAt, props.now)
  return (
    <p className="ws-site-facts">
      {updated && <span>{updated}</span>}
      {updated && <i aria-hidden />}
      <State run={props.run} onPreview={props.onPreview} onLog={props.onLog} />
    </p>
  )
}

function StartStop({ run, onStart, onStop, words }: Pick<SiteCardProps, 'run' | 'onStart' | 'onStop'> & { words: boolean }) {
  const live = isLive(run)
  const label = live ? 'Stop' : run?.status === 'failed' ? 'Try again' : 'Start'
  const Icon = live ? RiStopLine : RiPlayLine
  return words ? (
    <Button className="ws-site-start" onClick={live ? onStop : onStart}><Icon size={14} />{label}</Button>
  ) : (
    <IconButton label={label} onClick={live ? onStop : onStart}><Icon size={16} /></IconButton>
  )
}

function Buttons(props: SiteCardProps & { row: boolean }) {
  const { site, run, row } = props
  const [open, setOpen] = useState(false)
  const more = useRef<HTMLButtonElement | null>(null)
  return (
    <span className="ws-site-buttons" data-open={open || undefined}>
      <StartStop run={run} onStart={props.onStart} onStop={props.onStop} words={row} />
      <IconButton ref={more} label="More" active={open} onClick={() => setOpen((o) => !o)}>
        <RiMoreLine size={16} />
      </IconButton>
      <SiteMenu {...props} open={open} onClose={() => setOpen(false)} anchor={more} site={site} />
    </span>
  )
}

function Shell({ kind, props, children }: { kind: 'card' | 'row'; props: SiteCardProps; children: ReactNode }) {
  const { site } = props
  return (
    <article className={`ws-site-${kind}`} data-site={site.name} data-site-id={site.id} data-site-kind={FRAMEWORK_LABEL[site.framework]} aria-label={`Site ${site.name}`}>
      {children}
    </article>
  )
}

function Name({ site, where }: Pick<SiteCardProps, 'site' | 'where'>) {
  return <h3 title={`${where}, ${FRAMEWORK_LABEL[site.framework]}\n${site.dir}`}>{site.name}</h3>
}

export function SitePageCard(props: SiteCardProps) {
  return (
    <Shell kind="card" props={props}>
      <Picture {...props} named />
      <div className="ws-site-head">
        <Name {...props} />
        <Buttons {...props} row={false} />
      </div>
      <Facts {...props} />
    </Shell>
  )
}

export function SitePageRow(props: SiteCardProps) {
  return (
    <Shell kind="row" props={props}>
      <Picture {...props} named={false} />
      <div className="min-w-0 flex-1">
        <Name {...props} />
        <Facts {...props} />
      </div>
      <Buttons {...props} row />
    </Shell>
  )
}

const VIEWS = [
  { id: 'grid', label: 'Grid view', icon: RiLayoutGridLine },
  { id: 'list', label: 'List view', icon: RiListUnordered }
] as const

export function ViewSwitch({ value, onChange }: { value: SitesView; onChange: (view: SitesView) => void }) {
  return (
    <div role="group" aria-label="Site view" className="ws-site-views">
      {VIEWS.map(({ id, label, icon: Icon }) => (
        <Tooltip key={id} label={label}>
          <button type="button" aria-label={label} aria-pressed={value === id} onClick={() => onChange(id)}><Icon size={16} /></button>
        </Tooltip>
      ))}
    </div>
  )
}

/** A round badge with a soft wavy edge. */
const WAVES = 10
const WAVY = `M${Array.from({ length: 180 }, (_, i) => {
  const a = (i / 180) * Math.PI * 2
  const r = 23.4 + 1.6 * Math.cos(a * WAVES)
  return `${(25 + r * Math.sin(a)).toFixed(2)} ${(25 - r * Math.cos(a)).toFixed(2)}`
}).join('L')}Z`

export function Wavy() {
  return <svg className="ws-sites-wavy" viewBox="0 0 50 50" aria-hidden><path d={WAVY} /></svg>
}
