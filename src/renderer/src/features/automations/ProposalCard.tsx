/**
 * The AI suggested an automation (propose_automation): a calm card in the chat,
 * like the Plan card. Icon tile + name + schedule; then when it runs next, where,
 * on which model, and the first lines of its prompt. Create automation saves it
 * (the card then says Created, with Open Automations); Edit first opens the
 * automation editor filled in with the same.
 */
import { createPortal } from 'react-dom'
import { useMemo, useState } from 'react'
import { useKeepRow } from '../../lib/row-memory'
import { Check, Folder, FolderOpen, PenLine, Plus } from 'lucide-react'
import { describeSchedule, guessIcon, nextSlot, whenWords, type Automation } from '@shared/automations'
import { modelOption } from '@shared/models'
import { useController } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { BrandIcon, modelMark } from '../../components/ui/BrandIcon'
import { Button } from '../../components/settings/ui'
import { WorkspaceGlyph } from '../../components/WorkspaceIcon'
import { useOpenPage } from '../open'
import { useNow } from '../../lib/use-now'
import { Editor } from './Editor'
import { IconTile } from './icons'
import { promptPreview, proposalContext, proposalInput } from './proposal'
import { automationsApi, plainError } from './state'

type ProposalItem = Extract<TimelineItem, { kind: 'automation' }>

export function ProposalCard({ chat, item }: { chat: Chat; item: ProposalItem }) {
  const ctl = useController()
  const { state, dispatch } = ctl
  const openPage = useOpenPage()
  const now = useNow(true, 60_000)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  useKeepRow(busy || editing)
  const p = item.proposal
  const ctx = useMemo(() => proposalContext(chat, state.projects, state.settings.models), [chat, state.projects, state.settings.models])
  const input = useMemo(() => proposalInput(p, ctx), [p, ctx])
  const next = useMemo(() => {
    try {
      return nextSlot(p.schedule, now)
    } catch {
      return null
    }
  }, [p.schedule, now])
  const project = state.projects.find((x) => x.path === input.workspace)
  const folder = input.workspace ? (project?.name ?? input.workspace.replace(/[\\/]+$/, '').split(/[\\/]/).pop()) : null
  const created = !!item.createdId

  const markCreated = (a: Automation) => {
    dispatch({ type: 'chat/automation-created', id: chat.id, itemId: item.id, automationId: a.id })
    ctl.showToast(`Created “${a.name}”. ${describeSchedule(a.schedule)}.`)
  }

  const create = async () => {
    const api = automationsApi()
    if (!api) return
    setBusy(true)
    try {
      markCreated(await api.save(input))
    } catch (e) {
      ctl.showToast(plainError(e, 'Tinihero could not create it.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="overflow-hidden rounded-[8px] border border-line bg-raised" data-proposal-card={item.id} data-proposal-state={created ? 'created' : 'open'}>
      <div className="flex items-center gap-[14px] border-b border-line px-[16px] py-[12px]">
        <IconTile icon={input.icon ?? guessIcon(p.name, p.prompt)} size="lg" quiet />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-[12px] leading-[16px] text-fg4">Automation</span>
          <strong className="truncate text-[14px] leading-[20px] font-semibold text-fg" title={p.name}>
            {p.name}
          </strong>
        </div>
        {created && (
          <span className="flex shrink-0 items-center gap-[5px] text-[13px] text-success" data-proposal-created>
            <Check size={14} strokeWidth={2} />
            Created
          </span>
        )}
      </div>

      <dl className="divide-y divide-line">
        <Row label="Schedule">
          <span className="text-fg">{describeSchedule(p.schedule)}</span>
          {next !== null && <span className="text-fg3"> · next {whenWords(next, now)}</span>}
        </Row>
        <Row label="Works in">
          <span className="flex min-w-0 items-center gap-[6px] text-fg2">
            {project ? <WorkspaceGlyph project={project} size={14} /> : folder ? <Folder size={14} strokeWidth={1.6} /> : <FolderOpen size={14} strokeWidth={1.6} />}
            <span className="truncate" title={input.workspace ?? undefined}>
              {folder ?? 'No folder (a fresh one each run)'}
            </span>
          </span>
        </Row>
        <Row label="Model">
          <span className="flex items-center gap-[6px] text-fg2">
            <BrandIcon mark={modelMark(input.brain, input.model)} size={14} />
            {modelOption(input.brain, input.model).label}
          </span>
        </Row>
        <Row label="Each run">
          <div className="flex min-w-0 flex-col" data-proposal-prompt>
            {promptPreview(p.prompt).map((l, i) =>
              l.kind === 'label' ? (
                <span key={i} className="mt-[7px] text-[11.5px] leading-[16px] font-medium text-fg3 first:mt-0" data-preview-label>
                  {l.text}
                </span>
              ) : (
                <span key={i} className="truncate text-[13px] leading-[19px] text-fg2" title={l.text}>
                  {l.text}
                </span>
              )
            )}
          </div>
        </Row>
      </dl>

      <div className="flex items-center gap-[8px] border-t border-line px-[12px] py-[10px]">
        {created ? (
          <>
            <span className="min-w-0 flex-1 truncate px-[4px] text-[12.5px] text-fg3">It runs on its own now. Change or pause it on the Automations page.</span>
            <Button tone="default" className="h-[28px]" onClick={() => openPage('automations')} data-open-automations>
              Open Automations
            </Button>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate px-[4px] text-[12.5px] text-fg4">Nothing is set up until you create it.</span>
            <Button tone="ghost" className="h-[28px]" onClick={() => setEditing(true)} disabled={busy} data-proposal-edit>
              <PenLine size={14} strokeWidth={1.6} />
              Edit first
            </Button>
            <Button tone="primary" className="h-[28px]" onClick={() => void create()} disabled={busy} data-proposal-create>
              <Plus size={14} strokeWidth={1.9} />
              Create automation
            </Button>
          </>
        )}
      </div>
      {/* In the body: the chat's scroller contains its layout, so a fixed sheet inside it would be clipped to it. */}
      {editing &&
        createPortal(
          <Editor
            initial={input}
            title="Edit before creating"
            onClose={() => setEditing(false)}
            onSaved={(a) => {
              setEditing(false)
              markCreated(a)
            }}
          />,
          document.body
        )}
    </div>
  )
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] items-baseline gap-[12px] px-[16px] py-[9px] text-[13px] leading-[19px]">
      <dt className="text-[12.5px] font-medium text-fg3">{props.label}</dt>
      <dd className="min-w-0">{props.children}</dd>
    </div>
  )
}
