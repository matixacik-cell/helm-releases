/**
 * Automations: a big two-line title, tabs (Automations | Templates |
 * Run history) with counts, then flat cards. Templates = 2-column starter cards;
 * "Use template" opens the editor fully filled in. Each automation row: name, schedule in plain words,
 * folder, model, last run + next run, Run now, an on/off switch. Empty = a dashed
 * box with one primary button and a few starter ideas. At the bottom, honestly:
 * runs happen while Helm is closed and can wake the computer (with the limits).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, CalendarClock, CalendarCheck, Clock, List, Pause, Folder, FolderOpen, Play, Plus, RefreshCcw, Square } from 'lucide-react'
import {
  describeSchedule,
  distinctIcons,
  isActive,
  shortSchedule,
  TEMPLATES,
  templateInput,
  whenWords,
  type Automation,
  type AutomationIcon,
  type AutomationTemplate,
  type AutomationInput,
  type AutomationRun,
  type AutomationsState
} from '@shared/automations'
import { modelOption } from '@shared/models'
import { useController } from '../../state/controller'
import { BrandIcon, modelMark } from '../../components/ui/BrandIcon'
import { Button, Select, Switch } from '../../components/settings/ui'
import { IconButton } from '../../components/ui/IconButton'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { cx } from '../../components/ui/cx'
import { formatDuration } from '../../lib/time'
import { useNow } from '../../lib/use-now'
import { automationsApi, plainError, setAutomationsSnapshot, useAutomations } from './state'
import { Editor } from './Editor'
import { Accent } from '../../components/ui/Accent'
import { IconTile } from './icons'
import { AutomationCard, AutomationMenu, SortButton, sortAutomations, StatusWord, TemplateCards, useAutomationFacts, type AutomationActions, type SortBy } from './Cards'
import { PageBar, PageEmpty, PageFilter, PageTabs, PageTitle, useWorkspacePages } from '../PageFrame'
import { HelmLogo } from '../../components/ui/HelmLogo'
import { startAutomationDraft } from './draft'
import { AreaEmpty, AreaRow, AreaSection, AreaSidebar, useAreaChoice, useAreaSidebar } from '../../components/codex/AreaSidebar'
import { FeatureEmpty } from '../FeatureShell'
import { CreateChoices } from './Choices'
import { useCodexWidths } from '../../components/codex/widths'
import { DiscoveryHero } from '../../components/ui/DiscoveryHero'
import { GlassTabs } from '../../components/ui/GlassTabs'

type Filter = 'all' | 'active' | 'paused'
type Tab = 'automations' | 'templates' | 'history'

/** The empty state shows this many ideas; the Templates tab shows them all. */
const IDEAS = 4

export default function AutomationsPage() {
  const ctl = useController()
  const data = useAutomations()
  const codex = useAreaSidebar()
  const workspace = useWorkspacePages()
  const [sort, setSort] = useAreaChoice<SortBy>('automations:sort', 'newest')
  // The sections layout: a Discovery header, chips in place of the sidebar's filter list.
  const { sections } = useCodexWidths()
  const [tab, setTab] = useAreaChoice<Tab>('automations:tab', 'automations')
  const [filter, setFilter] = useAreaChoice<Filter>('automations:filter', 'all')
  const [query, setQuery] = useAreaChoice('automations:query', '')
  const [editing, setEditing] = useState<Automation | Partial<AutomationInput> | null | undefined>(undefined)
  const [editorTitle, setEditorTitle] = useState<string | undefined>(undefined)
  const api = automationsApi()
  /** "Use template": the editor, fully filled in (the open workspace; the model is the current default). */
  const applyTemplate = (t: AutomationTemplate) => {
    setEditorTitle('Create from template')
    setEditing(templateInput(t, ctl.activeProject?.path ?? null))
  }

  // Fresh numbers when the page opens (the bridge keeps them fresh after that).
  useEffect(() => {
    void api?.list().then((s) => setAutomationsSnapshot(s)).catch(() => undefined)
  }, [api])

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e) {
      ctl.showToast(plainError(e))
    }
  }

  const all = data?.automations ?? []
  const q = workspace ? '' : query.trim().toLowerCase()
  const automations = all.filter((a) =>
    (filter === 'all' || a.enabled === (filter === 'active')) && (!q || a.name.toLowerCase().includes(q))
  )
  const runs = data?.runs ?? []
  // One icon per row, never the same twice on the page.
  const rowIcons = useMemo(() => distinctIcons(automations), [automations])
  const filters = [
    { id: 'all', label: 'All', icon: List },
    { id: 'active', label: 'Active', icon: CalendarCheck },
    { id: 'paused', label: 'Paused', icon: Pause }
  ] as const
  const filterList = (next: Filter) => {
    setTab('automations')
    setFilter(next)
  }
  const newAutomation = () => {
    setEditorTitle(undefined)
    setEditing(null)
  }
  const edit = (a: Automation) => {
    setEditorTitle(undefined)
    setEditing(a)
  }

  const repair = () => void run(async () => api && (await api.repair(), ctl.showToast('Every schedule is registered again.')))
  const actionsOf = (a: Automation): AutomationActions => ({
    onEdit: () => edit(a),
    onRunNow: () => void run(async () => api && (await api.runNow(a.id), ctl.showToast(`Started “${a.name}”. ${codex || workspace ? 'Follow it in Run history.' : 'It shows under Automations in the sidebar.'}`))),
    onToggle: (on) => void run(async () => api?.setEnabled(a.id, on)),
    onDelete: () => void run(async () => api?.remove(a.id))
  })
  const history = <History runs={runs} automations={automations} onStop={(id) => void run(async () => api?.stopRun(id))} calm={sections} />
  const background = data && <Background data={data} onWake={(on) => void run(async () => api?.setWake(on))} />
  const editor = editing !== undefined && (
    <Editor
      initial={editing}
      {...(editorTitle ? { title: editorTitle } : {})}
      onTalk={(start) => {
        setEditing(undefined)
        startAutomationDraft(ctl, start)
      }}
      onClose={() => setEditing(undefined)}
      onSaved={(a) => {
        setEditing(undefined)
        ctl.showToast(`Saved “${a.name}”. ${describeSchedule(a.schedule)}.`)
      }}
    />
  )

  if (workspace) {
    return (
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <PageBar>
          <IconButton label="Repair automations (re-register every schedule with the system)" onClick={repair} data-page-icon>
            <RefreshCcw size={15} strokeWidth={1.5} />
          </IconButton>
          <Button onClick={() => startAutomationDraft(ctl)} data-create-with-helm>Create with Tinihero</Button>
          <Button tone="primary" onClick={newAutomation} data-new-automation>
            <Plus size={14} strokeWidth={1.8} />
            New automation
          </Button>
        </PageBar>
        <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <div data-area-column className="settings-page mx-auto w-full">
            <PageTitle title="Automations" text="Tinihero does a job on a schedule, even while it is closed." />
            <PageTabs label="Automations" value={tab} onChange={setTab} items={[{ id: 'automations', label: 'Automations' }, { id: 'templates', label: 'Templates' }, { id: 'history', label: 'Run history' }]} />
            {tab === 'templates' ? (
              <TemplateCards onUse={applyTemplate} />
            ) : tab === 'history' ? (
              runs.length ? history : <PageEmpty icon={Clock} title="No runs yet" text="Every run lands here, with what it did." />
            ) : (
              <>
                <div className="ws-page-tools">
                  <PageFilter label="Show" value={filter} onChange={setFilter} items={filters} />
                  <SortButton value={sort} onChange={setSort} />
                </div>
                {automations.length ? (
                  <div className="ws-page-cards">
                    {sortAutomations(automations, sort, Date.now()).map((a) => <AutomationCard key={a.id} a={a} runs={runs} {...actionsOf(a)} />)}
                  </div>
                ) : data && (
                  <PageEmpty
                    icon={CalendarCheck}
                    title={!all.length ? 'No automations yet' : filter === 'active' ? 'No active automations' : 'No paused automations'}
                    text={all.length ? 'Pick All to see the others.' : 'Make one, or start from a template.'}
                    data-automations-empty
                  />
                )}
                {all.length > 0 && <div className="mt-[34px]">{background}</div>}
              </>
            )}
          </div>
        </div>
        {editor}
      </div>
    )
  }

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <AreaSidebar
        area="automations"
        search={{ label: 'Search automations', value: query, onChange: (q) => { setTab('automations'); setQuery(q) } }}
        filter={{ label: 'Filter automations', options: filters.map(({ id, label }) => ({ label, selected: tab === 'automations' && filter === id, onSelect: () => filterList(id) })) }}
      >
        {!sections && (
          <>
            <AreaRow icon={<Plus size={17} />} label="New automation" onClick={newAutomation} />
            {filters.map(({ id, label, icon: Icon }) => (
              <AreaRow key={id} icon={<Icon size={16} />} label={label} selected={tab === 'automations' && filter === id} onClick={() => filterList(id)} />
            ))}
            <AreaRow icon={<CalendarClock size={16} />} label="Templates" selected={tab === 'templates'} onClick={() => setTab('templates')} />
            <AreaRow icon={<Clock size={16} />} label="Run history" selected={tab === 'history'} onClick={() => setTab('history')} />
          </>
        )}
        <AreaSection title="Scheduled">
          {automations.map((a) => (
            <AreaRow key={a.id} icon={<CalendarClock size={16} />} label={a.name} onClick={() => edit(a)}
              trailing={a.enabled ? null : <span className="text-[12px] text-fg4">Paused</span>}
            />
          ))}
          {!automations.length && data && <AreaEmpty>{all.length ? 'No matching automations' : 'No scheduled automations'}</AreaEmpty>}
        </AreaSection>
      </AreaSidebar>
      <header className={cx('drag caption-pad h-[40px] shrink-0', sections && 'flex items-center justify-end gap-[6px] pt-[10px] pr-[22px]')}>
        {sections && (
          <div className="no-drag flex items-center gap-[6px]">
            <IconButton label="Repair automations (re-register every schedule with the system)" onClick={repair}>
              <RefreshCcw size={15} strokeWidth={1.5} />
            </IconButton>
            <Button tone="primary" onClick={() => startAutomationDraft(ctl)} data-create-with-helm>
              <HelmLogo size={15} />
              Create with Tinihero
            </Button>
          </div>
        )}
      </header>
      <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div data-area-column className="settings-page mx-auto w-full max-w-[900px] px-[32px] pt-[22px] pb-[72px]">
        {sections ? (
          <>
            <DiscoveryHero icon={<CalendarCheck size={16} strokeWidth={1.7} />} area="Automations" subtitle="Tinihero does a job on a schedule, even while it is closed" art={<AutomationsArt />} />
            <div className="flex items-center gap-[10px] px-[8px]">
              <GlassTabs
                label="Automations"
                items={[
                  { id: 'all', label: 'All', count: all.length },
                  { id: 'active', label: 'Active', count: all.filter((a) => a.enabled).length },
                  { id: 'paused', label: 'Paused', count: all.filter((a) => !a.enabled).length },
                  { id: 'templates', label: 'Templates', count: TEMPLATES.length },
                  { id: 'history', label: 'Run history', count: runs.length }
                ] as const}
                value={tab === 'automations' ? filter : tab}
                onChange={(id) => (id === 'templates' || id === 'history' ? setTab(id) : filterList(id))}
              />
              <div className="flex-1" />
              {all.length > 0 && (
                <Button tone="ghost" onClick={newAutomation} data-new-automation className="border border-line2">
                  <Plus size={15} strokeWidth={1.6} />
                  New automation
                </Button>
              )}
            </div>
          </>
        ) : (
        <>
        <div className="flex items-start gap-[16px] px-[24px]">
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-[26px] leading-[34px] font-medium tracking-[-0.018em] text-fg">
              {codex ? (tab === 'templates' ? 'Templates' : tab === 'history' ? 'Run history' : 'Automations') : <Accent where="title">Automations</Accent>}
            </h1>
            <p className="mt-[4px] max-w-[640px] text-[13.5px] leading-[20px] text-fg3">{codex ? 'Schedule recurring work and see each result in Run history.' : 'Tinihero starts a task on a schedule and keeps every result in Run history. It runs even when Tinihero is closed.'}</p>
          </div>
          {/* Talking it through is the first choice; the form is the second. */}
          {automations.length > 0 && (
            <Button tone="ghost" onClick={() => (setEditorTitle(undefined), setEditing(null))} data-new-automation className="mt-[2px] border border-line2">
              <Plus size={15} strokeWidth={1.6} />
              New automation
            </Button>
          )}
          <Button tone="primary" onClick={() => startAutomationDraft(ctl)} data-create-with-helm className="mt-[2px]">
            <HelmLogo size={15} />
            Create with Tinihero
          </Button>
        </div>

        <div className={cx("flex items-center gap-[10px] px-[18px]", codex ? "mt-[10px]" : "mt-[26px]")}>
          {!codex && <div role="tablist" aria-label="Automations" className="flex rounded-[9px] bg-ink/[0.05] p-[3px]">
            <TabButton on={tab === 'automations'} onClick={() => setTab('automations')} count={automations.length}>
              Automations
            </TabButton>
            <TabButton on={tab === 'templates'} onClick={() => setTab('templates')} count={TEMPLATES.length}>
              Templates
            </TabButton>
            <TabButton on={tab === 'history'} onClick={() => setTab('history')} count={runs.length}>
              Run history
            </TabButton>
          </div>}
          <div className="flex-1" />
          <IconButton label="Repair automations (re-register every schedule with the system)" onClick={repair}>
            <RefreshCcw size={15} strokeWidth={1.5} />
          </IconButton>
        </div>
        </>
        )}

        <div className="mt-[22px] flex flex-col gap-[34px]">
          {tab === 'templates' ? (
            <>
              {!sections && <CreateChoices onTalk={() => startAutomationDraft(ctl)} onForm={() => (setEditorTitle(undefined), setEditing(null))} className="-mb-[12px]" />}
              <Templates onUse={applyTemplate} quiet={sections} />
            </>
          ) : tab === 'automations' ? (
            automations.length === 0 ? (
              sections ? (
                <>
                  {/* A calm one-line card, not a big empty box: the primary is Create with Helm above. */}
                  <div className="flex items-center gap-[12px] rounded-[12px] border border-line2 bg-raised px-[16px] py-[12px]" data-automations-empty>
                    <CalendarCheck size={17} strokeWidth={1.5} className="shrink-0 text-fg3" />
                    <p className="min-w-0 flex-1 text-[13.5px] leading-[20px] text-fg2">
                      {all.length ? 'No automations match this filter.' : 'No automations yet. Pick a template below, or ask Tinihero to make one.'}
                    </p>
                    {all.length ? (
                      <Button tone="ghost" className="border border-line2" onClick={() => { filterList('all'); setQuery('') }}>Show all</Button>
                    ) : (
                      <Button tone="ghost" className="border border-line2" onClick={newAutomation}>New automation</Button>
                    )}
                  </div>
                  {!all.length && <Templates onUse={applyTemplate} quiet />}
                </>
              ) : codex ? (
                <>
                  <FeatureEmpty
                    icon={CalendarCheck}
                    title={all.length ? 'No matching automations' : 'Schedule a task'}
                    text={all.length ? 'Try another filter or search.' : 'Tinihero can run a task on a schedule, even while the app is closed.'}
                    action={<Button tone="primary" onClick={all.length ? () => { filterList('all'); setQuery('') } : newAutomation}>{all.length ? 'Show all' : 'New automation'}</Button>}
                  />
                  {!all.length && <Templates onUse={applyTemplate} />}
                </>
              ) : <EmptyState onTalk={() => startAutomationDraft(ctl)} onNew={newAutomation} onUse={applyTemplate} onAll={() => setTab('templates')} />
            ) : (
              <Section title="Scheduled" count={automations.length}>
                {automations.map((a, i) => (
                  <AutomationRow
                    key={a.id}
                    a={a}
                    icon={rowIcons[i]!}
                    runs={runs}
                    {...actionsOf(a)}
                  />
                ))}
              </Section>
            )
          ) : (
            history
          )}
          {background}
        </div>
        </div>
      </div>
      {editor}
    </div>
  )
}

function TabButton(props: { on: boolean; onClick: () => void; count: number; children: ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={props.on}
      onClick={props.onClick}
      className={cx(
        'flex h-[28px] items-center gap-[7px] rounded-[7px] px-[11px] text-[13.5px]',
        props.on ? 'bg-seg-on text-fg' : 'text-fg3 hover:text-fg2'
      )}
    >
      {props.children}
      <span className={cx('tabular-nums', props.on ? 'text-fg3' : 'text-fg4')}>{props.count}</span>
    </button>
  )
}

function Section(props: { title: string; count?: number; children: ReactNode; footer?: ReactNode }) {
  return (
    <section className="settings-group">
      <h2 className="mb-[12px] px-[24px] text-[13.5px] leading-[20px] text-fg3">
        {props.title}
        {props.count !== undefined && <span className="ml-[8px] text-fg4 tabular-nums">{props.count}</span>}
      </h2>
      <div className="overflow-hidden rounded-[14px] border border-line2 bg-raised [&>*+*]:border-t [&>*+*]:border-dashed [&>*+*]:border-line2">{props.children}</div>
      {props.footer && <p className="mt-[10px] px-[24px] text-[12.5px] leading-[18px] text-fg4">{props.footer}</p>}
    </section>
  )
}

/* ---------------------------------------------------------------- one automation */

function AutomationRow(props: AutomationActions & { a: Automation; icon: AutomationIcon; runs: AutomationRun[] }) {
  const { a } = props
  const { state, openChat } = useController()
  const { now, last, active, next, chat } = useAutomationFacts(a, props.runs)
  const project = state.projects.find((p) => p.path === a.workspace)
  const folder = a.workspace ? (project?.name ?? a.workspace.replace(/[\\/]+$/, '').split(/[\\/]/).pop()) : null
  return (
    <div className={cx('sidebar-hover-row sidebar-hover-hold group flex min-h-[84px] items-center gap-[14px] px-[18px] py-[14px]', !a.enabled && 'opacity-[0.72]')} data-automation={a.name}>
      <IconTile icon={props.icon} className="self-start" />
      <button type="button" onClick={props.onEdit} className="min-w-0 flex-1 text-left [--sidebar-hover-color:transparent]" aria-label={`Edit ${a.name}`}>
        <div className="flex items-center gap-[8px]">
          <span className="truncate text-[14px] leading-[20px] font-medium text-fg">{a.name}</span>
          {!a.enabled && <span className="shrink-0 rounded-[5px] border border-line2 px-[6px] text-[11.5px] leading-[18px] text-fg3">Paused</span>}
        </div>
        <div className="mt-[3px] flex min-w-0 flex-wrap items-center gap-x-[12px] gap-y-[4px] text-[12.5px] leading-[18px] text-fg3">
          <span className="flex items-center gap-[5px] text-fg2">
            <Clock size={13} strokeWidth={1.6} />
            {describeSchedule(a.schedule)}
          </span>
          <span className="flex min-w-0 items-center gap-[5px]">
            {project ? <WorkspaceGlyph project={project} size={13} /> : folder ? <Folder size={13} strokeWidth={1.6} /> : <FolderOpen size={13} strokeWidth={1.6} />}
            <span className="truncate">{folder ?? 'No folder'}</span>
          </span>
          <span className="flex items-center gap-[5px]">
            <BrandIcon mark={modelMark(a.brain, a.model)} size={13} />
            {modelOption(a.brain, a.model).label}
          </span>
        </div>
        <div className="mt-[5px] flex flex-wrap items-center gap-x-[6px] text-[12.5px] leading-[18px] text-fg4">
          {last ? (
            <>
              <StatusWord status={last.status} />
              <span>{whenWords(last.startedAt ?? last.queuedAt, now)}</span>
            </>
          ) : (
            <span>Never run yet</span>
          )}
          {next !== null && (
            <>
              <span aria-hidden>·</span>
              <span>Next {whenWords(next, now)}</span>
            </>
          )}
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-[6px]">
        {chat && (
          <Button tone="ghost" onClick={() => openChat(chat.id)} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100">
            Open last run
          </Button>
        )}
        <Button tone="default" onClick={props.onRunNow} disabled={active} data-run-now={a.name}>
          <Play size={13} strokeWidth={1.8} />
          {active ? 'Running' : 'Run now'}
        </Button>
        <AutomationMenu a={a} active={active} onEdit={props.onEdit} onRunNow={props.onRunNow} onToggle={props.onToggle} onDelete={props.onDelete} />
        <Switch label={`${a.name} on`} checked={a.enabled} onChange={props.onToggle} />
      </div>
    </div>
  )
}

/* ---------------------------------------------------------------- empty */

function EmptyState(props: { onTalk: () => void; onNew: () => void; onUse: (t: AutomationTemplate) => void; onAll: () => void }) {
  return (
    <>
      <section className="settings-group flex flex-col items-center rounded-[14px] border border-dashed border-line3 px-[24px] py-[46px] text-center" data-automations-empty>
        <span className="grid h-[44px] w-[44px] place-items-center rounded-[12px] border border-line2 bg-raised text-fg2">
          <CalendarClock size={21} strokeWidth={1.4} />
        </span>
        <h2 className="mt-[16px] text-[15px] font-medium text-fg">No automations yet</h2>
        <p className="mt-[6px] max-w-[440px] text-[13px] leading-[20px] text-fg3">
          Give Tinihero a job and a time, like checking your sites every morning. Each run is a normal task you can open, continue or undo.
        </p>
        <CreateChoices onTalk={props.onTalk} onForm={props.onNew} className="mt-[20px] w-full max-w-[720px] text-left" />
      </section>
      <section className="settings-group">
        <div className="mb-[12px] flex items-center px-[24px]">
          <h2 className="flex-1 text-[13.5px] leading-[20px] text-fg3">Start from an idea</h2>
          <button
            type="button"
            onClick={props.onAll}
            className="group flex h-[26px] items-center gap-[5px] rounded-[7px] px-[8px] text-[12.5px] text-fg3 hover:text-fg"
            data-see-templates
          >
            See all templates
            <ArrowRight size={13} strokeWidth={1.7} />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-[12px]">
          {TEMPLATES.slice(0, IDEAS).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => props.onUse(t)}
              className="group flex items-start gap-[12px] rounded-[12px] border border-line2 bg-raised px-[15px] py-[13px] text-left"
              data-template={t.name}
            >
              <IconTile icon={t.icon} size="sm" className="text-fg3 group-hover:text-fg2" />
              <span className="min-w-0">
                <span className="block text-[13.5px] leading-[19px] text-fg">{t.hint}</span>
                <span className="mt-[3px] block text-[12.5px] leading-[18px] text-fg4">{describeSchedule(t.schedule)}</span>
              </span>
            </button>
          ))}
        </div>
      </section>
    </>
  )
}

/* ---------------------------------------------------------------- templates */

function Templates({ onUse, quiet }: { onUse: (t: AutomationTemplate) => void; quiet?: boolean }) {
  return (
    <section className="settings-group" data-templates>
      {quiet ? (
        <h2 className="mb-[10px] px-[8px] text-[13px] leading-[20px] text-fg3">Templates: use one and everything is filled in; change anything before you save.</h2>
      ) : (
        <p className="mb-[14px] px-[24px] text-[13px] leading-[20px] text-fg3">Ready-made jobs. Use one and everything is filled in for you; change anything before you create it.</p>
      )}
      <div className="grid grid-cols-1 gap-[12px] min-[760px]:grid-cols-2">
        {TEMPLATES.map((t) => (
          <article
            key={t.id}
            className="group flex flex-col rounded-[14px] border border-line2 bg-raised px-[18px] pt-[16px] pb-[14px]"
            data-template-card={t.id}
            data-area-card
          >
            <div className="flex items-start gap-[12px]">
              <IconTile icon={t.icon} />
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-[14px] leading-[20px] font-semibold text-fg">{t.name}</h3>
                <p className="mt-[3px] line-clamp-2 min-h-[38px] text-[12.5px] leading-[19px] text-fg3">{t.description}</p>
              </div>
            </div>
            {!quiet && <div className="mt-[14px] border-t border-dashed border-line2" />}
            <div className="mt-[12px] flex items-center gap-[10px]">
              <span className="flex min-w-0 items-center gap-[6px] rounded-[7px] bg-ink/[0.04] px-[8px] py-[3px] text-[12px] leading-[18px] text-fg3" title={`Recommended: ${describeSchedule(t.schedule)}`}>
                <Clock size={12.5} strokeWidth={1.7} className="shrink-0" />
                <span className="truncate">Recommended: {shortSchedule(t.schedule)}</span>
              </span>
              <div className="flex-1" />
              {quiet ? (
                <Button tone="ghost" className="h-[28px] shrink-0 border border-line2" onClick={() => onUse(t)} data-use-template={t.id}>
                  Use
                </Button>
              ) : (
                <Button tone="primary" className="h-[28px] shrink-0" onClick={() => onUse(t)} data-use-template={t.id}>
                  Use template
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- run history */

const dayKey = (t: number) => new Date(t).toDateString()
function dayTitle(t: number, now: number): string {
  const w = whenWords(t, now)
  return w.split(' ').slice(0, -1).join(' ') || w
}

function History(props: { runs: AutomationRun[]; automations: Automation[]; onStop: (runId: string) => void; calm?: boolean }) {
  const { state, openChat } = useController()
  const now = useNow(true, 30_000)
  const [who, setWho] = useState('all')
  const [status, setStatus] = useState<'all' | 'failed' | 'active' | 'done'>('all')
  const names = [...new Map(props.runs.map((r) => [r.automationId, r.name])).entries()]
  const shown = props.runs.filter(
    (r) =>
      (who === 'all' || r.automationId === who) &&
      (status === 'all' || (status === 'failed' ? r.status === 'failed' : status === 'active' ? isActive(r.status) : r.status === 'done'))
  )
  const days: { key: string; title: string; runs: AutomationRun[] }[] = []
  for (const r of shown) {
    const t = r.startedAt ?? r.queuedAt
    const k = dayKey(t)
    const d = days.at(-1)
    if (d && d.key === k) d.runs.push(r)
    else days.push({ key: k, title: dayTitle(t, now), runs: [r] })
  }
  return (
    <div className="flex flex-col gap-[26px]" data-run-history>
      <div className="flex items-center gap-[8px] px-[18px]">
        <Select label="Filter by automation" value={who} options={[{ id: 'all', label: 'All automations' }, ...names.map(([id, n]) => ({ id, label: n }))]} onChange={setWho} width={240} />
        <Select
          label="Filter by status"
          value={status}
          options={[
            { id: 'all', label: 'Any status' },
            { id: 'done', label: 'Done' },
            { id: 'failed', label: 'Failed' },
            { id: 'active', label: 'Running or waiting' }
          ]}
          onChange={setStatus}
          width={200}
        />
      </div>
      {days.length === 0 ? (
        <div className={props.calm ? 'rounded-[12px] border border-line2 bg-raised px-[16px] py-[12px] text-[13.5px] text-fg2' : 'rounded-[14px] border border-dashed border-line3 px-[24px] py-[34px] text-center text-[13px] text-fg3'}>
          {props.runs.length === 0 ? 'No runs yet. Use Run now on an automation to try it.' : 'No runs match these filters.'}
        </div>
      ) : (
        days.map((d) => (
          <Section key={d.key} title={d.title} count={d.runs.length}>
            {d.runs.map((r) => {
              const chat = r.chatId && state.chats[r.chatId]?.archivedAt === undefined ? state.chats[r.chatId] : undefined
              const took = r.startedAt && r.endedAt ? formatDuration(r.endedAt - r.startedAt) : null
              return (
                <div key={r.id} className="sidebar-hover-row sidebar-hover-hold group flex items-start gap-[14px] px-[18px] py-[13px]" data-run={r.id} data-run-status={r.status}>
                  <div className="w-[76px] shrink-0 pt-[1px]">
                    <StatusWord status={r.status} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-[8px] text-[13.5px] leading-[20px] text-fg">
                      <span className="truncate">{r.name}</span>
                      <span className="shrink-0 text-[12px] text-fg4">{r.trigger === 'manual' ? 'Run now' : r.trigger === 'catch-up' ? 'Caught up' : r.headless ? 'On schedule · Tinihero was closed' : 'On schedule'}</span>
                    </div>
                    {(r.summary || r.error) && <p className={cx('mt-[2px] line-clamp-2 text-[12.5px] leading-[18px]', r.error ? 'text-err' : 'text-fg3')}>{r.error ?? r.summary}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-[10px] pt-[1px] text-[12.5px] text-fg4 tabular-nums">
                    <span>{whenWords(r.startedAt ?? r.queuedAt, now).split(' ').at(-1)}</span>
                    {took && <span>{took}</span>}
                    {isActive(r.status) && (
                      <Button tone="ghost" onClick={() => props.onStop(r.id)} className="h-[26px] px-[8px]">
                        <Square size={11} strokeWidth={2} />
                        Stop
                      </Button>
                    )}
                    {chat && (
                      <Button tone="default" onClick={() => openChat(chat.id)} className="h-[26px] px-[10px]" data-open-run>
                        Open
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </Section>
        ))
      )}
    </div>
  )
}

/* ---------------------------------------------------------------- while closed */

function Background({ data, onWake }: { data: AutomationsState; onWake: (on: boolean) => void }) {
  const s = data.scheduler
  const mac = data.platform === 'darwin'
  const system = mac ? 'macOS' : data.platform === 'win32' ? 'Windows' : 'the system'
  const enabled = data.automations.filter((a) => a.enabled).length
  const registered =
    s.kind === 'in-app'
      ? 'This build runs automations only while Tinihero is open (the installed app registers them with the system).'
      : s.problems.length
        ? s.problems.join(' ')
        : `${s.registered} of ${enabled} registered with ${system}${s.syncedAt ? '' : ' (checking…)'}.`
  const w = data.wake
  return (
    <Section
      title="When Tinihero is closed"
      footer={
        <>
          Runs even when Tinihero is closed. Can wake your computer from sleep. A fully shut-down computer can't be woken. On a laptop, keep it on the charger;
          {mac ? ' with the lid closed it only wakes with an external display.' : ' a closed lid may keep it asleep.'} Quitting Tinihero stops a run that is going, never the schedule.
        </>
      }
    >
      <BgRow title="Runs without Tinihero open" hint={registered} bad={s.problems.length > 0}>
        <span className="text-[12.5px] text-fg3">{s.kind === 'launchd' ? 'macOS scheduler' : s.kind === 'task-scheduler' ? 'Task Scheduler' : 'Only while open'}</span>
      </BgRow>
      {w.kind === 'mac' && (
        <BgRow
          title="Wake my Mac for automations"
          hint={
            w.best
              ? `Your Mac allows one wake time, so Tinihero uses ${w.best.label} (for ${w.best.covers.join(', ')}). macOS asks for your password; Tinihero never sees it.${w.enabled && w.applied && w.applied.label !== w.best.label ? ` Set now: ${w.applied.label}. Turn off and on to update.` : ''}`
              : 'Turns on once an automation runs at a fixed time of day. macOS asks for your password; Tinihero never sees it.'
          }
        >
          <Switch label="Wake my Mac for automations" checked={w.enabled} disabled={!w.best && !w.enabled} onChange={onWake} />
        </BgRow>
      )}
      {w.kind === 'windows' && (
        <BgRow
          title="Wake the computer to run"
          hint={`Every automation asks Windows to wake the computer. Windows only does that when "Allow wake timers" is on (Control Panel > Power Options > Change plan settings > Advanced > Sleep).`}
          bad={w.wakeTimers === 'off'}
        >
          <span className={cx('text-[12.5px]', w.wakeTimers === 'off' ? 'text-red' : 'text-fg3')}>
            {w.wakeTimers === 'on' ? 'Wake timers: On' : w.wakeTimers === 'off' ? 'Wake timers: Off' : w.wakeTimers === 'important' ? 'Wake timers: Important only' : 'Wake timers: Unknown'}
          </span>
        </BgRow>
      )}
    </Section>
  )
}

function BgRow(props: { title: string; hint: string; bad?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-h-[72px] items-center gap-[16px] px-[18px] py-[15px]" data-setting={props.title}>
      <div className="min-w-0 flex-1">
        <div className="text-[14px] leading-[20px] text-fg">{props.title}</div>
        <div className={cx('mt-[3px] text-[13px] leading-[19px]', props.bad ? 'text-err' : 'text-fg3')}>{props.hint}</div>
      </div>
      <div className="flex shrink-0 items-center gap-[8px]">{props.children}</div>
    </div>
  )
}

/** The Discovery header's cluster: the icons of a few things automations do. */
function AutomationsArt() {
  const spots: [number, number, number][] = [[8, 32, -6], [66, 4, 4], [124, 38, -3], [176, 8, 6]]
  return (
    <>
      {TEMPLATES.slice(0, 4).map((t, i) => (
        <span key={t.id} className="absolute" style={{ left: spots[i]![0], top: spots[i]![1], transform: `rotate(${spots[i]![2]}deg)` }}>
          <IconTile icon={t.icon} size="lg" />
        </span>
      ))}
    </>
  )
}
