/**
 * The create / edit sheet: name, what to do, where (a folder or none), which
 * model + effort, access, schedule (with the next runs previewed), notifications.
 * Laid out like Helm's settings cards; a centered sheet over a dimmed page.
 */
import { keyMakerName, planChatsOnly } from '@shared/api-key-providers'
import { billsKey, planOf } from '@shared/providers'
import { DOT_NAME } from '@shared/edition'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, CalendarClock, ChevronDown, Folder, FolderOpen, Hand, TriangleAlert, X } from 'lucide-react'
import { ACCESS_TEXT, BRAINS, type AccessMode, type BrainId } from '@shared/engine'
import { BRAIN_READY, carriedEffort, effortOption, effortsFor, modelOption, MODELS, normalizeChoice } from '@shared/models'
import {
  HOUR_STEPS,
  isAutomationIcon,
  MINUTE_STEPS,
  nextSlot,
  PROMPT_PLACEHOLDER,
  scheduleProblem,
  TEMPLATES,
  whenWords,
  type Automation,
  type AutomationInput,
  type Schedule
} from '@shared/automations'
import { useController } from '../../state/controller'
import { BrandIcon, modelMark } from '../../components/ui/BrandIcon'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from '../../components/ui/Menu'
import { Button, Segmented, Select, Switch, TextField } from '../../components/settings/ui'
import { IconButton } from '../../components/ui/IconButton'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { cx } from '../../components/ui/cx'
import { automationsApi, plainError } from './state'
import { IconTile } from './icons'
import { HelmLogo } from '../../components/ui/HelmLogo'
import { sentenceFromForm, type AutomationSentence } from '../../lib/intent'

type Kind = Schedule['kind']
const KINDS: { id: Kind; label: string }[] = [
  { id: 'minutes', label: 'Every few minutes' },
  { id: 'hours', label: 'Every few hours' },
  { id: 'daily', label: 'Every day' },
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'cron', label: 'Custom (cron)' }
]
const DAY_LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A schedule of another kind that keeps what can be kept (the time). */
function switchKind(s: Schedule, kind: Kind): Schedule {
  const time = 'time' in s ? s.time : '8:00'
  switch (kind) {
    case 'minutes':
      return { kind, every: 15 }
    case 'hours':
      return { kind, every: 1 }
    case 'daily':
    case 'weekdays':
      return { kind, time }
    case 'weekly':
      return { kind, days: [1], time }
    case 'cron':
      return { kind, expr: '0 8 * * 1-5' }
  }
}

const to24 = (t: string) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t)
  return m ? `${m[1]!.padStart(2, '0')}:${m[2]}` : '08:00'
}

/**
 * `initial`: an automation (edit), a prefilled one without id (a template, the AI's
 * proposal, a draft) or null (empty "New automation"). `title` overrides the header
 * ("Create from template").
 */
export function Editor(props: {
  initial: Automation | Partial<AutomationInput> | null
  title?: string
  onClose: () => void
  onSaved: (a: Automation) => void
  /** New / from template only: "Rather talk it through?" closes the sheet and opens the sentence with what the user
* typed. */
  onTalk?: (start: AutomationSentence) => void
}) {
  const ctl = useController()
  const { state } = ctl
  const init = props.initial
  const editing = !!init && 'id' in init && !!init.id
  const defBrain: BrainId = (init?.brain as BrainId | undefined) ?? state.draft.brain
  const defChoice = normalizeChoice(defBrain, init?.model ? { model: init.model, ...(init.effort ? { effort: init.effort } : {}) } : state.settings.models[defBrain])
  const [name, setName] = useState(init?.name ?? '')
  const [prompt, setPrompt] = useState(init?.prompt ?? '')
  const [workspace, setWorkspace] = useState<string | null>(init?.workspace !== undefined ? init.workspace : (ctl.activeProject?.path ?? null))
  const [brain, setBrain] = useState<BrainId>(defBrain)
  const [model, setModel] = useState(defChoice.model)
  const [effort, setEffort] = useState(defChoice.effort)
  const [access, setAccess] = useState<AccessMode>(init?.access ?? 'full')
  const [schedule, setSchedule] = useState<Schedule>(init?.schedule ?? { kind: 'weekdays', time: '8:00' })
  const [notifyDone, setNotifyDone] = useState(init?.notify?.finished ?? true)
  const [notifyAsk, setNotifyAsk] = useState(init?.notify?.needsYou ?? true)
  const icon = isAutomationIcon(init?.icon) ? init.icon : undefined
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [menu, setMenu] = useState<'model' | 'where' | null>(null)
  const modelBtn = useRef<HTMLButtonElement | null>(null)
  const whereBtn = useRef<HTMLButtonElement | null>(null)
  const nameRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    nameRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="menu"]')) props.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [props])

  const title = props.title ?? (editing ? 'Edit automation' : 'New automation')
  const problem = scheduleProblem(schedule)
  const preview = useMemo(() => {
    if (problem) return []
    const out: number[] = []
    let t = Date.now()
    for (let i = 0; i < 3; i++) {
      const n = nextSlot(schedule, t)
      if (n === null) break
      out.push(n)
      t = n
    }
    return out
  }, [schedule, problem])

  const project = state.projects.find((p) => p.path === workspace)
  const folderName = workspace ? (project?.name ?? workspace.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? workspace) : null
  const mOpt = modelOption(brain, model)

  /** The makers' rule for monthly plans, and why their API key is no way out here. */
  const planProblem = (id: string) => {
    const plan = planOf(id)
    return plan && `${planChatsOnly(plan)} Automations don’t use API keys either, so choose another subscription or a server. A ${DOT_NAME.Dot} can work on a schedule with your ${keyMakerName(plan.maker)} API key.`
  }

  const save = async () => {
    const plan = planProblem(model)
    if (plan) return setError(plan)
    if (billsKey(ctl.brains, model)) return setError('Choose a subscription or server for this automation.')
    const api = automationsApi()
    if (!api) return
    setSaving(true)
    setError(null)
    try {
      const input: AutomationInput = {
        ...(editing ? { id: (init as Automation).id } : {}),
        name,
        prompt,
        workspace,
        brain,
        model,
        effort,
        access,
        schedule,
        notify: { finished: notifyDone, needsYou: notifyAsk },
        ...(icon ? { icon } : {})
      }
      props.onSaved(await api.save(input))
    } catch (e) {
      setError(plainError(e, 'Tinihero could not save it.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    // Always fits the window: header and footer (Cancel / Create) stay put, only the fields scroll.
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-shade/45 px-[24px] pt-[max(24px,6vh)] pb-[24px] fade-in" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="card-enter flex max-h-full w-full max-w-[640px] flex-col overflow-hidden rounded-[14px] border border-line3 bg-app" data-automation-editor>
        <div className="flex h-[56px] shrink-0 items-center gap-[10px] border-b border-line2 pr-[12px] pl-[22px]">
          {icon ? <IconTile icon={icon} size="sm" /> : <CalendarClock size={17} strokeWidth={1.5} className="text-fg2" />}
          <h2 className="flex-1 text-[15px] font-medium text-fg" data-editor-title>
            {title}
          </h2>
          <IconButton label="Close" onClick={props.onClose}>
            <X size={16} strokeWidth={1.5} />
          </IconButton>
        </div>

        {props.onTalk && !editing && (
          <button
            type="button"
            data-talk-instead
            onClick={() => props.onTalk?.(sentenceFromForm({ name, prompt, schedule }, TEMPLATES))}
            className="group flex shrink-0 items-center gap-[10px] border-b border-line2 bg-action/[0.06] px-[22px] py-[9px] text-left text-[13px] text-fg2 hover:text-fg"
          >
            <HelmLogo size={15} className="shrink-0 text-link" />
            <span className="min-w-0 flex-1">
              Rather talk it through? <span className="font-medium text-link">Create with Tinihero</span>
              <span className="text-fg3"> · it fills this in with you</span>
            </span>
            <ArrowRight size={14} strokeWidth={1.7} className="shrink-0 text-fg3 group-hover:text-fg" />
          </button>
        )}

        <div className="scroll-quiet flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto overscroll-contain px-[22px] pt-[18px] pb-[20px]" data-editor-body>
          <Field label="Name">
            <TextField ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning site check" aria-label="Automation name" className="h-[34px] w-full text-[13.5px]" />
          </Field>

          <Field label="What should the AI do each time?" hint="Write it like a note to a helper: what to look at, what it may change, and what to report.">
            <textarea
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={prompt ? 10 : 9}
              placeholder={PROMPT_PLACEHOLDER}
              aria-label="Agent prompt"
              className="w-full resize-y rounded-[8px] border border-line2 bg-field px-[11px] py-[9px] text-[13.5px] leading-[21px] text-fg own-hover placeholder:text-fg4 hover:border-line3 focus:border-focus"
            />
          </Field>

          <div className="grid grid-cols-2 gap-[14px]">
            <Field label="Work in">
              <button
                ref={whereBtn}
                type="button"
                aria-label={`Work in: ${folderName ?? 'No folder'}`}
                aria-haspopup="menu"
                onClick={() => setMenu(menu === 'where' ? null : 'where')}
                className={cx(pickerCls, menu === 'where' && 'border-line3')}
              >
                {project ? <WorkspaceGlyph project={project} /> : workspace ? <Folder size={15} strokeWidth={1.6} className="text-fg2" /> : <FolderOpen size={15} strokeWidth={1.5} className="text-fg3" />}
                <span className="min-w-0 flex-1 truncate text-left">{folderName ?? 'No folder'}</span>
                <ChevronDown size={14} strokeWidth={1.6} className="text-fg3" />
              </button>
            </Field>
            <Field label="Model">
              <button
                ref={modelBtn}
                type="button"
                aria-label={!effort ? `Model: ${mOpt.label}` : `Model: ${mOpt.label} · ${effortOption(brain, effort, model).label}`}
                aria-haspopup="menu"
                onClick={() => setMenu(menu === 'model' ? null : 'model')}
                className={cx(pickerCls, menu === 'model' && 'border-line3')}
              >
                <BrandIcon mark={modelMark(brain, model)} size={15} />
                <span className="min-w-0 flex-1 truncate text-left">{billsKey(ctl.brains, model) || planOf(model) ? 'Choose a model' : mOpt.label}</span>
                <span className="shrink-0 text-fg3">{effortOption(brain, effort, model).label}</span>
                <ChevronDown size={14} strokeWidth={1.6} className="text-fg3" />
              </button>
            </Field>
          </div>

          <Field label="Access">
            <div className="flex items-center gap-[10px]">
              <Segmented
                label="Access"
                value={access}
                options={[
                  { id: 'full', label: ACCESS_TEXT.full.label },
                  { id: 'ask', label: ACCESS_TEXT.ask.label }
                ]}
                onChange={setAccess}
              />
              <span className={cx('flex items-center gap-[6px] text-[12.5px]', access === 'full' ? 'text-red' : 'text-fg3')}>
                {access === 'full' ? <TriangleAlert size={14} strokeWidth={1.6} /> : <Hand size={14} strokeWidth={1.5} />}
                {access === 'full' ? ACCESS_TEXT.full.hint : 'Waits in Needs you before file changes, commands and risky steps'}
              </span>
            </div>
          </Field>

          <Field label="Schedule">
            <div className="flex flex-wrap items-center gap-[8px]" data-schedule-editor>
              <Select label="Repeat" value={schedule.kind} options={KINDS} onChange={(k) => setSchedule(switchKind(schedule, k))} width={200} />
              {schedule.kind === 'minutes' && (
                <Select label="Every" value={String(schedule.every)} options={MINUTE_STEPS.map((n) => ({ id: String(n), label: n === 1 ? 'Every minute' : `Every ${n} minutes` }))} onChange={(v) => setSchedule({ kind: 'minutes', every: Number(v) })} width={180} />
              )}
              {schedule.kind === 'hours' && (
                <Select label="Every" value={String(schedule.every)} options={HOUR_STEPS.map((n) => ({ id: String(n), label: n === 1 ? 'Every hour' : `Every ${n} hours` }))} onChange={(v) => setSchedule({ kind: 'hours', every: Number(v) })} width={180} />
              )}
              {'time' in schedule && (
                <label className="flex items-center gap-[8px] text-[13px] text-fg3">
                  at
                  <TextField
                    type="time"
                    aria-label="Time"
                    value={to24(schedule.time)}
                    onChange={(e) => e.target.value && setSchedule({ ...schedule, time: e.target.value.replace(/^0(\d)/, '$1') })}
                    className="h-[30px] w-[128px] tabular-nums [color-scheme:inherit]"
                  />
                </label>
              )}
              {schedule.kind === 'cron' && (
                <TextField value={schedule.expr} onChange={(e) => setSchedule({ kind: 'cron', expr: e.target.value })} aria-label="Cron line" placeholder="0 8 * * 1-5" className="w-[180px] font-mono text-[12.5px]" />
              )}
            </div>
            {schedule.kind === 'weekly' && (
              <div role="group" aria-label="Days" className="mt-[10px] flex gap-[6px]">
                {DAY_LETTERS.map((l, d) => {
                  const on = schedule.days.includes(d)
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={on}
                      aria-label={DAY_NAMES[d]}
                      title={DAY_NAMES[d]}
                      onClick={() => setSchedule({ ...schedule, days: on ? schedule.days.filter((x) => x !== d) : [...schedule.days, d].sort() })}
                      className={cx(
                        'h-[30px] w-[34px] rounded-[8px] border text-[12.5px] font-medium',
                        on ? 'border-transparent bg-action text-action-ink hover:bg-action-hi' : 'border-line2 bg-app text-fg3 hover:text-fg'
                      )}
                    >
                      {l}
                    </button>
                  )
                })}
              </div>
            )}
            <p className={cx('mt-[9px] text-[12.5px] leading-[18px]', problem ? 'text-err' : 'text-fg3')} data-next-runs>
              {problem ?? (preview.length ? `Next: ${preview.map((t) => whenWords(t, Date.now())).join(' · ')}` : 'This schedule never comes round.')}
            </p>
          </Field>

          <Field label="Notify me">
            <div className="flex flex-col gap-[10px] rounded-[10px] border border-line2 bg-raised px-[14px] py-[11px]">
              <label className="flex items-center justify-between gap-[12px] text-[13.5px] text-fg">
                When a run finishes
                <Switch label="Notify when a run finishes" checked={notifyDone} onChange={setNotifyDone} />
              </label>
              <div className="border-t border-dashed border-line2" />
              <label className="flex items-center justify-between gap-[12px] text-[13.5px] text-fg">
                When a run needs my OK
                <Switch label="Notify when a run needs my OK" checked={notifyAsk} onChange={setNotifyAsk} />
              </label>
            </div>
          </Field>
        </div>

        <div className="flex shrink-0 items-center gap-[10px] border-t border-line2 px-[22px] py-[14px]" data-editor-footer>
          <p className="min-w-0 flex-1 text-[12.5px] leading-[18px] text-err" role="alert">
            {error}
          </p>
          <Button tone="ghost" onClick={props.onClose}>
            Cancel
          </Button>
          <Button tone="primary" disabled={saving || !name.trim() || !prompt.trim() || !!problem} onClick={() => void save()} data-save-automation>
            {editing ? 'Save' : 'Create'}
          </Button>
        </div>
      </div>

      <Menu open={menu === 'where'} onClose={() => setMenu(null)} anchor={whereBtn} width={300} label="Work in">
        <MenuItem icon={<FolderOpen size={15} strokeWidth={1.5} />} label="No folder" hint="Tinihero makes a fresh folder for each run" selected={workspace === null} onSelect={() => (setWorkspace(null), setMenu(null))} />
        {state.projects.length > 0 && <MenuSeparator />}
        {state.projects.length > 0 && <MenuLabel>Workspaces</MenuLabel>}
        {state.projects.map((p) => (
          <MenuItem key={p.id} icon={<WorkspaceGlyph project={p} />} label={p.name} hint={p.path} selected={workspace === p.path} onSelect={() => (setWorkspace(p.path), setMenu(null))} />
        ))}
        <MenuSeparator />
        <MenuItem
          icon={<Folder size={15} strokeWidth={1.5} />}
          label="Choose a folder…"
          onSelect={() => {
            setMenu(null)
            void ctl.host.openProjectFolder?.().then((p) => p && setWorkspace(p))
          }}
        />
      </Menu>

      <Menu open={menu === 'model'} onClose={() => setMenu(null)} anchor={modelBtn} align="end" width={320} label="Model">
        <div className="max-h-[min(420px,calc(100vh-260px))] overflow-y-auto overscroll-contain">
          {BRAINS.filter((b) => BRAIN_READY[b.id] || b.id === brain).map((b, bi) => (
            <Fragment key={b.id}>
              {bi > 0 && <MenuSeparator />}
              {MODELS[b.id].models.filter(m => !billsKey(ctl.brains, m.id)).map((m, mi, all) => (
                <Fragment key={m.id}>
                {m.group && m.group !== all[mi - 1]?.group && <MenuLabel>{m.group}</MenuLabel>}
                <MenuItem
                  icon={<BrandIcon mark={modelMark(b.id, m.id)} size={15} />}
                  label={m.label}
                  hint={m.hint}
                  selected={brain === b.id && model === m.id}
                  {...(planOf(m.id) ? { trailing: <span className="shrink-0 text-[12px] text-fg4">Subscription</span> } : {})}
                  onSelect={() => {
                    const plan = planProblem(m.id)
                    setError(plan ?? null)
                    if (plan) return setMenu(null)
                    const c = normalizeChoice(b.id, { model: m.id, effort: carriedEffort(b.id, b.id === brain ? { model, effort } : state.settings.models[b.id], m.id, state.settings.general.effort) })
                    setBrain(b.id)
                    setModel(c.model)
                    setEffort(c.effort)
                  }}
                />
                </Fragment>
              ))}
            </Fragment>
          ))}
        </div>
        {effort && <>
          <MenuSeparator />
          <MenuLabel>Effort</MenuLabel>
          <div role="group" aria-label="Effort" className="flex flex-wrap gap-[2px] px-[4px] pb-[4px]">
            {effortsFor(brain, model).map((e) => (
              <button
                key={e.id}
                type="button"
                aria-pressed={e.id === effort}
                onClick={() => setEffort(e.id)}
                className={cx(
                  'h-[30px] flex-1 rounded-[6px] px-[4px] text-[12.5px] whitespace-nowrap',
                  e.id === effort ? 'bg-ink/[0.1] text-fg' : 'text-fg3 hover:text-fg'
                )}
              >
                {e.label}
              </button>
            ))}
          </div>
        </>}
      </Menu>
    </div>
  )
}

const pickerCls =
  'flex h-[34px] w-full items-center gap-[8px] rounded-[8px] border border-line2 bg-app pr-[9px] pl-[11px] text-[13.5px] text-fg'

function Field(props: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-[7px] text-[12.5px] font-medium text-fg2">{props.label}</div>
      {props.children}
      {props.hint && <p className="mt-[6px] text-[12px] leading-[17px] text-fg4">{props.hint}</p>}
    </div>
  )
}
