/**
 * The workspace look's model picker (Helm's own models and effort): a header strip,
 * Default / Custom tabs, one row per model under its provider's name, "Add API key" and "Manage models" at the foot, and a side card beside the
 * menu for the row under the pointer (or the current model) with its provider and a "Thinking effort"
 * scale. Default = the makers Helm leads with, then Claude, ChatGPT, Gemini, Grok, Mistral and Groq, connected or not,
 * then other subscriptions, and "More makers" for the rest. A model that is not connected says
 * "Connect" and connects in the menu itself (ConnectModel). Custom = your own server first, then models on any other API
 * key, OpenRouter's short list last, with its whole catalogue behind "All models". A maker shows four rows, then "Show all".
 * The search field looks through both tabs, the makers not connected yet and OpenRouter's whole catalogue at once.
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { RiArrowDownSLine, RiArrowLeftSLine, RiArrowRightSLine, RiKey2Line, RiQuestionLine, RiSearchLine, RiSettings3Line } from '@remixicon/react'
import { Zap } from 'lucide-react'
import { planOfMaker, type FoundApiKey } from '@shared/api-key-providers'

import { billsKey } from '@shared/providers'
import type { BrainId } from '@shared/engine'
import { carriedEffort, effortOption, effortsFor, openRouterCatalogue, openRouterSearchable, searchOpenRouter, type ModelChoice } from '@shared/models'
import { searchModels } from '@shared/model-search'
import { CHAT_ONLY_HINT } from '@shared/openrouter'
import { connectRows, connectedRow, isMenuMaker, pickerTabs, type PickerRow, type PickerTab } from '@shared/model-picker'
import { useController } from '../state/controller'
import { PopoverParent, useEscapeLayer, usePopoverChild } from '../lib/popover'
import { ConnectModel } from './ConnectModel'
import { PASTE_API_KEY } from './settings/PasteApiKey'
import { BrandIcon, modelMark } from './ui/BrandIcon'
import { MenuItem } from './ui/Menu'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'

type Group = 'default' | 'custom'
interface Row extends PickerRow { tab: PickerTab; /** Not a model: the way to add this connected maker's plan. */ addPlan?: true }

const CARD_W = 340
const CARD_GAP = 2.5
/** A first card waits a moment; the pointer may cross the gap to it before it goes. */
const CARD_ENTER_MS = 120
const CARD_LEAVE_MS = 120
const EDGE = 8
/** Rows a search shows at most; the last line then says to type more. */
const SEARCH_MAX = 30
/** Of those, the places always kept for models that are not connected yet. */
const CONNECT_KEPT = 10
/** A maker's rows before "Show all". One or two more are simply shown: a row to open them would take their place. */
const FOLD_AT = 4
const FOLD_FROM = 6
/** OpenRouter's catalogue is drawn a piece at a time, as he scrolls. */
const CATALOGUE_STEP = 60

export interface WorkspacePickerProps {
  open: boolean
  brain: BrainId
  choice: ModelChoice
  brains: readonly BrainId[]
  onPick: (brain: BrainId, model: string) => void
  /** An effort from the side card: for that card's model (picked first when it is another one). */
  onEffort: (brain: BrainId, model: string, effort: string) => void
  onSettings: (target: string) => void
  onManage: () => void
}

const customRank = (r: Row) => (r.tab.provider.id === 'custom' ? 0 : r.tab.provider.id === 'openrouter' ? 2 : 1)

const key = (r: { brain: BrainId; model: { id: string } }) => `${r.brain}:${r.model.id}`

export function WorkspaceModelPicker(props: WorkspacePickerProps) {
  const ctl = useController()
  const all = pickerTabs(ctl.brains, props.brains, props.choice.model)
  const tabs = all.filter((t) => t.connected)
  // Until this computer's setup is known, nothing is called "not connected".
  const rows: Row[] = all.flatMap((tab) => (tab.connected ? tab.rows : ctl.brains ? connectRows(tab) : []).map((r) => ({ ...r, tab })))
  const groupOf = (r: Row): Group => (r.connect || r.via === 'subscription' || isMenuMaker(r.tab.provider) ? 'default' : 'custom')
  // Makers without a place of their own wait under one quiet row until they are connected.
  const isMore = (r: Row) => !!r.connect && !isMenuMaker(r.tab.provider)
  const more = rows.filter(isMore)
  const byGroup: Record<Group, Row[]> = {
    default: rows.filter((r) => groupOf(r) === 'default' && !isMore(r)),
    custom: rows.filter((r) => groupOf(r) === 'custom').sort((a, b) => customRank(a) - customRank(b))
  }
  const currentKey = `${props.brain}:${props.choice.model}`
  const current = rows.find((r) => key(r) === currentKey && !r.connect)
  const [group, setGroup] = useState<Group>(() =>
    current ? groupOf(current) : byGroup.default.length ? 'default' : 'custom'
  )
  const [hovered, setHovered] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement | null>(null)
  const searching = query.trim() !== ''
  // OpenRouter's whole catalogue takes the place of its short list, and stays off the page until something is typed.
  const orTab = searching && openRouterSearchable() ? tabs.find((t) => t.provider.id === 'openrouter') : undefined
  const listed = !searching ? [] : searchModels(query, [...byGroup.default, ...byGroup.custom, ...more].filter((r) => r.tab !== orTab), (r) => `${r.group} ${r.model.label} ${r.model.id}`)
  const ready: Row[] = [
    ...listed.filter((r) => !r.connect),
    ...(orTab ? searchOpenRouter(query, SEARCH_MAX + 1).map((model): Row => ({ brain: 'deepseek', model, via: 'api', group: orTab.provider.label, tab: orTab })) : [])
  ]
  // What runs now comes first (Enter takes the first); the ones to connect always keep some places below.
  const toConnect = listed.filter((r) => r.connect)
  const running = ready.slice(0, SEARCH_MAX - Math.min(toConnect.length, CONNECT_KEPT))
  const found = [...running, ...toConnect.slice(0, SEARCH_MAX - running.length)]
  const orConnected = tabs.find((t) => t.provider.id === 'openrouter')
  const [catalogue, setCatalogue] = useState(false)
  const [freeOnly, setFreeOnly] = useState(false)
  const [drawn, setDrawn] = useState(CATALOGUE_STEP)
  const browsing = catalogue && !!orConnected && openRouterSearchable()
  const everything = browsing ? openRouterCatalogue(query, freeOnly) : []
  const [moreOpen, setMoreOpen] = useState(false)
  const shown = browsing ? everything.slice(0, drawn).map((model): Row => ({ brain: 'deepseek', model, via: 'api', group: orConnected.provider.label, tab: orConnected })) :
    searching ? found : byGroup[group]
  const [connecting, setConnecting] = useState<Row | null>(null)
  const [missing, setMissing] = useState<string | null>(null)
  const [onComputer, setOnComputer] = useState<FoundApiKey[]>([])
  const canConnect = rows.some((r) => r.connect)
  /** A maker on an API key whose monthly plan can work here too. */
  const planRow = (name: string): Row | undefined => {
    const tab = tabs.find((t) => t.provider.label === name)
    const plan = planOfMaker(tab?.provider.id)
    if (!tab || !plan || !ctl.brains || ctl.brains.keys.includes(plan.id) || tab.subscription === 'signed-in') return undefined
    const label = `Use your ${name} plan`
    return { brain: 'deepseek', model: { id: `${plan.id}/`, label, short: label, hint: '' }, via: 'subscription', group: name, connect: true, addPlan: true, tab }
  }
  useEffect(() => {
    if (!canConnect) return
    let gone = false
    void ctl.host.foundApiKeys?.().then((keys) => { if (!gone) setOnComputer(keys) }).catch(() => undefined)
    return () => { gone = true }
  }, [canConnect, ctl.host])
  // The user's click on the model was the choice: once its maker is connected, by whichever way, the menu takes it.
  const target = connecting && all.find((t) => t.provider.id === connecting.tab.provider.id)
  useEffect(() => {
    if (!connecting || connecting.addPlan || !target?.connected) return
    setConnecting(null)
    const row = connectedRow(target, connecting)
    if (row) return props.onPick(row.brain, row.model.id)
    setMissing(`${connecting.group} is connected, but ${connecting.model.label} is not included. Pick another model.`)
    requestAnimationFrame(() => field.current?.focus())
  }, [connecting, target?.connected])
  const choose = (r: Row) => {
    stay()
    setHovered(null)
    setMissing(null)
    if (r.connect) setConnecting(r)
    else props.onPick(r.brain, r.model.id)
  }
  const root = useRef<HTMLDivElement | null>(null)
  const back = () => {
    const from = connecting && key(connecting)
    setConnecting(null)
    // The keyboard goes back to the row the user came from.
    requestAnimationFrame(() => (root.current?.querySelector<HTMLElement>(`[data-picker-row="${CSS.escape(from ?? '')}"] [data-menu-item]`) ?? field.current)?.focus())
  }
  // By provider, as the picker was before the redesign; the catalog already keeps each one's rows together.
  const byMaker = (list: Row[]) => [...new Set(list.map((r) => r.group))].map((name) => ({ name, rows: list.filter((r) => r.group === name) }))
  const cardRow = [...shown, ...more].find((r) => key(r) === hovered) ?? null
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const stay = () => clearTimeout(leaving.current)
  const leave = () => { stay(); leaving.current = setTimeout(() => setHovered(null), CARD_LEAVE_MS) }
  const hover = (k: string) => {
    stay()
    if (hovered) setHovered(k)
    else leaving.current = setTimeout(() => setHovered(k), CARD_ENTER_MS)
  }
  useEffect(() => stay, [])
  // The rows fade out where there is more to scroll to.
  const list = useRef<HTMLDivElement | null>(null)
  const fade = () => {
    const el = list.current
    if (!el) return
    if (browsing && drawn < everything.length && el.clientHeight > 0 && el.scrollTop + el.clientHeight * 2 > el.scrollHeight) setDrawn(drawn + CATALOGUE_STEP)
    el.toggleAttribute('data-more-above', el.scrollTop > 1)
    // The last row's own margin is not more to scroll to.
    el.toggleAttribute('data-more-below', el.scrollTop + el.clientHeight < el.scrollHeight - 4)
  }
  useLayoutEffect(() => {
    if (list.current) {
      list.current.scrollTop = 0
      if (!searching) list.current.querySelector('.is-current')?.scrollIntoView?.({ block: 'nearest' })
    }
    fade()
  }, [group, browsing, freeOnly, query, !connecting])
  useLayoutEffect(fade, [shown.length])
  /** Rows came or went under a click: the pointer's card belongs to the old place. */
  const moved = () => {
    stay()
    setHovered(null)
    requestAnimationFrame(fade)
  }
  /** The row stands at the end of the list: what it opens would be below the edge, so it goes to the top. */
  const showMore = () => {
    const el = list.current
    const row = el?.querySelector('[data-more-makers]')
    if (el && row) el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top
  }
  const browse = (open: boolean) => {
    moved()
    setCatalogue(open)
    setQuery('')
    setFreeOnly(false)
    setDrawn(CATALOGUE_STEP)
    requestAnimationFrame(() => (open ? field.current : root.current?.querySelector<HTMLElement>('[data-all-models] [data-menu-item]') ?? field.current)?.focus())
  }
  // The app hears Escape before this menu does: it goes one step back, not out of the menu.
  useEscapeLayer(browsing && !connecting, () => browse(false))
  /** The menu itself moves through the rows with the arrows; this adds the way back up to the field and typing from anywhere. */
  const onKeyDown = (e: KeyboardEvent) => {
    const row = (e.target as HTMLElement).closest('[data-menu-item]')
    if (e.target === field.current) {
      if (e.key !== 'Enter') return
      e.preventDefault()
      const first = shown[0]
      if ((searching || browsing && freeOnly) && first) choose(first)
    } else if (row && e.key === 'ArrowUp' && row === e.currentTarget.querySelector('[data-menu-item]')) {
      e.preventDefault()
      e.stopPropagation()
      field.current?.focus()
    } else if (row && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'Backspace' || (e.key.length === 1 && e.key !== ' '))) {
      // The pointer lights a row by focusing it: the next letter still belongs to the search.
      field.current?.focus()
    }
  }
  const item = (r: Row) => <PickerRowItem key={key(r)} row={r} selected={!r.connect && key(r) === currentKey} onHover={hover} onPick={choose} />
  const maker = (p: { name: string; rows: Row[] }) => {
    const plan = searching ? undefined : planRow(p.name)
    // OpenRouter's rows are a short list already; the rest of it has a page of its own.
    const short = p.rows[0]?.tab === orConnected
    return (
      <div key={p.name} role="group" aria-label={p.name} data-picker-provider={p.name}>
        <div aria-hidden className="ws-model-provider" data-picker-provider-name>{p.name}</div>
        {searching || short ? p.rows.map(item) : <MakerRows rows={p.rows} name={p.name} currentKey={currentKey} onToggle={moved}>{item}</MakerRows>}
        {!searching && short && openRouterSearchable() && (
          <div className="contents" data-all-models>
            <MenuItem className="ws-model-row" icon={<RiArrowRightSLine size={14} />} label="All models" onSelect={() => browse(true)} />
          </div>
        )}
        {plan && (
          <div className="contents" data-picker-row={key(plan)} data-add-plan={plan.tab.provider.id}>
            <MenuItem className="ws-model-row" icon={<BrandIcon mark={modelMark('deepseek', plan.model.id)} size={14} />} label={plan.model.label}
              trailing={<span className="ws-model-badge">Connect</span>} onSelect={() => choose(plan)} />
          </div>
        )}
      </div>
    )
  }
  const head = connecting ? `Connect ${connecting.group}` : canConnect && !tabs.length ? 'Pick a model to connect it' : !rows.length ? 'No model is connected yet' : !current ? 'Choose a model' :
    current.via === 'subscription' ? 'Using your subscription' : billsKey(ctl.brains, current.model.id) ? 'Using your API key' : 'Using your server'

  const foot = (
    <div className="ws-picker-foot">
      {<MenuItem className="ws-model-row" icon={<RiKey2Line size={14} />} label="Add API key" onSelect={() => props.onSettings(PASTE_API_KEY)} />}
      <MenuItem className="ws-model-row" icon={<RiSettings3Line size={14} />} label="Manage models" onSelect={props.onManage} />
    </div>
  )

  return (
    <div ref={root} className="flex min-h-0 flex-1 flex-col" data-workspace-picker onKeyDown={connecting ? undefined : onKeyDown}>
      <div className="ws-picker-head" data-picker-head>
        <Zap size={14} strokeWidth={1.7} aria-hidden />
        <span className="truncate">{head}</span>
      </div>
      <div className="ws-picker-body">
      {connecting && target ? <ConnectModel key={key(connecting)} row={connecting} tab={target} found={onComputer.find((f) => f.provider === target.provider.id)} onBack={back} foot={foot}
        // Added beside the key: nothing is picked for the user, its models just join the list.
        onConnected={connecting.addPlan ? () => { setConnecting(null); requestAnimationFrame(() => field.current?.focus()) } : undefined} />  : <>
      {browsing ? (
        <div className="ws-picker-catalogue" data-catalogue>
          <MenuItem className="ws-model-row" icon={<RiArrowLeftSLine size={14} />} label="OpenRouter" onSelect={() => browse(false)} />
          <button type="button" className="ws-picker-free" data-free-only aria-pressed={freeOnly} onClick={() => { moved(); setFreeOnly(!freeOnly); setDrawn(CATALOGUE_STEP) }}>Free</button>
        </div>
      ) : <div role="tablist" aria-label="Models" className="ws-picker-tabs" data-picker-tabs data-group={group} data-searching={searching || undefined}>
        {(['default', 'custom'] as const).map((g) => (
          <button
            key={g}
            type="button"
            role="tab"
            aria-selected={!searching && group === g}
            data-picker-tab={g}
            onClick={() => { setGroup(g); setQuery(''); setHovered(null) }}
            className="ws-picker-tab"
          >
            {g === 'default' ? 'Default' : 'Custom'}
          </button>
        ))}
      </div>}
      <label className="ws-skill-search ws-picker-search">
        <RiSearchLine size={14} aria-hidden />
        <input
          ref={field}
          data-autofocus
          data-model-search
          aria-label={browsing ? 'Search all OpenRouter models' : 'Search models'}
          placeholder={browsing ? `Search ${everything.length} models` : 'Search models'}
          value={query}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => { stay(); setQuery(e.target.value); setHovered(null); setDrawn(CATALOGUE_STEP) }}
        />
      </label>
      <div ref={list} onScroll={fade} className="ws-model-list min-h-0 flex-1 overflow-y-auto overscroll-contain" data-model-list onMouseLeave={leave}>
        {missing && <p role="status" className="ws-connect-note" data-picker-missing>{missing}</p>}
        {shown.length === 0 && (
          <p className="px-[10px] py-[8px] text-[12.5px] leading-[17px] text-fg3" data-picker-empty>
            {searching || browsing ? `No model matches "${query.trim()}".` : group === 'default' ? 'No subscription or key is connected. Add one under Manage models.' : 'No other models yet. Click Add API key below and paste your key.'}
          </p>
        )}
        {browsing ? shown.map(item) : byMaker(shown).map(maker)}
        {!browsing && !searching && group === 'default' && more.length > 0 && (
          <div data-more-makers>
            <MenuItem className="ws-model-row" icon={moreOpen ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />} label="More makers" expanded={moreOpen}
              onSelect={() => { moved(); setMoreOpen(!moreOpen); if (!moreOpen) requestAnimationFrame(showMore) }} />
            {moreOpen && byMaker(more).map(maker)}
          </div>
        )}
        {!browsing && ready.length + toConnect.length > SEARCH_MAX && <p className="px-[10px] py-[8px] text-[12.5px] leading-[17px] text-fg3" data-search-more>Type more to narrow.</p>}
      </div>
      {foot}
      </>}
      </div>
      {cardRow && <SideCard open={props.open} row={cardRow} current={props} anchorKey={key(cardRow)} onStay={stay} onLeave={leave} />}
    </div>
  )
}

/** A maker's newest four and the model in use, then the way to the rest. */
function MakerRows({ rows, name, currentKey, onToggle, children }: { rows: Row[]; name: string; currentKey: string; onToggle: () => void; children: (row: Row) => ReactNode }) {
  const [open, setOpen] = useState(false)
  if (rows.length < FOLD_FROM) return rows.map(children)
  return (
    <>
      {(open ? rows : rows.filter((r, i) => i < FOLD_AT || !r.connect && key(r) === currentKey)).map(children)}
      <div className="contents" data-show-all={name}>
        <MenuItem className="ws-model-row" icon={open ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />} label={open ? 'Show fewer' : `Show all ${rows.length}`}
          expanded={open} onSelect={() => { onToggle(); setOpen(!open) }} />
      </div>
    </>
  )
}

function PickerRowItem({ row, selected, onHover, onPick }: { row: Row; selected: boolean; onHover: (k: string) => void; onPick: (row: Row) => void }) {
  const ctl = useController()
  const mh = ctl.health[row.brain]?.models?.[row.model.id] ?? ctl.health[row.brain]
  const down = !row.connect && !!mh && !mh.ok
  return (
    <div className="contents" data-picker-row={key(row)} onMouseEnter={() => onHover(key(row))} onFocus={(e) => { if (e.target.matches(':focus-visible')) onHover(key(row)) }}>
      <MenuItem
        className={cx('ws-model-row', selected && 'is-current', down && 'is-down')}
        icon={<BrandIcon mark={modelMark(row.brain, row.model.id, ctl.brains?.served?.[row.model.id])} size={14} mono={down} />}
        label={row.model.label}
        trailing={row.connect ? <>{row.planOnly && <span className="ws-model-badge" data-plan-only>Needs the plan</span>}<span className="ws-model-badge" data-connect-tag>Connect</span></> :
          billsKey(ctl.brains, row.model.id) ? <>{row.model.hint === CHAT_ONLY_HINT && <span className="ws-model-badge">Chat only</span>}<span className="ws-model-badge">API key</span></> :
          down ? <span className="ws-model-badge" data-offline>Offline</span> :
          row.via === 'subscription' ? <span className="ws-model-badge">Subscription</span> : undefined}
        selected={selected}
        onSelect={() => onPick(row)}
      />
    </div>
  )
}

function SideCard({ open, row, current, anchorKey, onStay, onLeave }: { open: boolean; row: Row; current: WorkspacePickerProps; anchorKey: string; onStay: () => void; onLeave: () => void }) {
  const ctl = useController()
  const menu = useContext(PopoverParent)
  const ref = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number; side: 'left' | 'right' } | null>(null)
  usePopoverChild(open, ref)

  useLayoutEffect(() => {
    const place = () => {
      const m = menu?.current?.getBoundingClientRect()
      const el = menu?.current?.querySelector(`[data-picker-row="${CSS.escape(anchorKey)}"] > *`)?.getBoundingClientRect()
      if (!m || !el || m.left < 0) return
      const h = ref.current?.offsetHeight ?? 160
      const left = m.left - CARD_W - CARD_GAP
      const side = left >= EDGE ? 'left' : 'right'
      const top = Math.max(EDGE, Math.min(el.top, window.innerHeight - h - EDGE))
      setPos({ left: side === 'left' ? left : m.right + CARD_GAP, top, side })
    }
    place()
    const raf = requestAnimationFrame(place)
    const list = menu?.current?.querySelector('[data-model-list]')
    list?.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    return () => {
      cancelAnimationFrame(raf)
      list?.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
    }
  }, [anchorKey, menu, open])

  const efforts = row.connect ? [] : effortsFor(row.brain, row.model.id)
  const { models, general } = ctl.state.settings
  const effort = effortOption(row.brain, carriedEffort(row.brain, row.brain === current.brain ? current.choice : models[row.brain], row.model.id, general.effort), row.model.id).id
  const via = row.connect ? `${row.tab.provider.label}, not connected yet` : row.via === 'subscription' ? `${row.tab.provider.label}, on your subscription` : row.tab.provider.id === 'custom' ? 'OpenAI Compatible' : `${row.tab.provider.label}, on your API key`

  return createPortal(
    <div
      ref={ref}
      data-popover
      data-model-card={anchorKey}
      data-state={open && pos ? 'open' : 'closed'}
      data-side={pos?.side}
      inert={!open}
      onMouseEnter={onStay}
      onMouseLeave={onLeave}
      className="ws-model-card fixed z-[91]"
      style={{ width: CARD_W, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
    >
      <div className="ws-model-card-name">{row.model.label}</div>
      <div className="ws-model-card-provider">{via}</div>
      {row.model.hint === CHAT_ONLY_HINT && <div className="ws-model-card-provider">{CHAT_ONLY_HINT}</div>}
      {efforts.length > 0 && (
        <>
          <div className="ws-model-card-rule" />
          <div className="ws-model-card-label">
            Thinking effort
            <Tooltip label="How hard the AI thinks. Higher is slower and uses more of your plan." side="top">
              <span className="inline-flex" tabIndex={-1}><RiQuestionLine size={11.5} aria-hidden /></span>
            </Tooltip>
          </div>
          <div role="radiogroup" aria-label="Thinking effort" className="ws-effort-scale" data-effort-scale>
            {efforts.map((e) => (
              <button
                key={e.id}
                type="button"
                role="radio"
                aria-checked={e.id === effort}
                data-effort={e.id}
                className="ws-effort-step"
                onClick={() => current.onEffort(row.brain, row.model.id, e.id)}
              >
                {e.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>,
    document.body
  )
}
