/**
 * The model a Dot runs on, picked like a chat's: the composer's own menu (the same list, order and effort)
 * behind the Dot's model chip. Used where a Dot is made, on its AI card, in the Marketplace, in its panel
 * ("Its AI") and next to an error in its chat.
 *
 * A pick of a model on a personal key is the owner's yes for this Dot alone (shared/dot-model.ts).
 * While the Dots run on the dots computer, only models that need no key of this Mac are offered.
 */
import { useRef, useState, type RefObject } from 'react'
import { ChevronDown, RefreshCw } from 'lucide-react'
import { dotIdOfChat } from '@shared/dots'
import { dotModelProblem, dotNeedsModel } from '@shared/dot-model'

import { BRAINS, type BrainId } from '@shared/engine'
import { BRAIN_READY, carriedEffort, effortOption, modelOption, normalizeChoice } from '@shared/models'
import { billsKey, planOf } from '@shared/providers'
import { servedTitle } from '@shared/served-model'
import { EffortRow } from '../../components/EffortRow'
import { ModelPicker, ModelPickerMenu } from '../../components/ModelPicker'
import { WorkspaceModelPicker } from '../../components/WorkspaceModelPicker'
import { openSubscriptionSetting } from '../../components/settings/ProviderSettings'
import { BrandIcon, modelMark } from '../../components/ui/BrandIcon'
import { MenuLabel, MenuSeparator } from '../../components/ui/Menu'
import { cx } from '../../components/ui/cx'
import { explainBilling } from '../../lib/key-billing'
import { workspaceLook } from '../../lib/workspace-look'
import { useController, type Controller } from '../../state/controller'
import { choiceOf } from '../../state/store'
import { PlanChatsOnly } from './PlanChatsOnly'
import { dotsAreRemote } from './remote'
import { dotsApi, realDot, setRealDots, dotsState, useDots } from './store'

export interface DotAi { brain: BrainId; model: string; effort: string; keyModel?: string }

/** The AI a new Dot starts on: the one picked for new chats. A yes to a key there is not a yes here. */
export function chatAi(ctl: Pick<Controller, 'state'>): DotAi {
  const brain = ctl.state.draft.brain
  const { model, effort } = ctl.state.settings.models[brain]
  return { brain, model, effort }
}

/** What the owner picked, with the yes for a key when that model bills one. */
export function pickedAi(ctl: Pick<Controller, 'state' | 'brains'>, from: DotAi, brain: BrainId, model: string): DotAi {
  const next = normalizeChoice(brain, { model, effort: carriedEffort(brain, brain === from.brain ? from : ctl.state.settings.models[brain], model, ctl.state.settings.general.effort) })
  return { brain, model: next.model, effort: next.effort, ...(brain === 'deepseek' && billsKey(ctl.brains, next.model) ? { keyModel: next.model } : {}) }
}

export function DotModelMenu({ open, onClose, anchor, value, onPick, onLeave, side = 'bottom', align = 'end' }: {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  value: DotAi
  onPick: (ai: DotAi) => void
  /** The user goes to Settings from the menu (a sheet around it closes). */
  onLeave?: () => void
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
}) {
  const ctl = useController()
  const remote = dotsAreRemote()
  const workspace = !remote && workspaceLook(ctl.state.settings.appearance)
  const choice = { model: value.model, effort: value.effort }
  const brains = BRAINS.filter((b) => BRAIN_READY[b.id] || b.id === value.brain).map((b) => b.id)
  const take = (brain: BrainId, model: string): DotAi => {
    if (brain === 'deepseek') explainBilling(ctl, model)
    return pickedAi(ctl, value, brain, model)
  }
  // A monthly plan never runs a Dot (the makers' rule): the menu says so and offers the maker's API key.
  const [plan, setPlan] = useState<{ brain: BrainId; model: string }>()
  const refused = (brain: BrainId, model: string) => {
    if (!planOf(model)) return false
    setPlan({ brain, model })
    return true
  }
  const pick = (brain: BrainId, model: string) => {
    if (refused(brain, model)) return
    onPick(take(brain, model))
    onClose()
  }
  const settings = (target?: string) => {
    setPlan(undefined)
    onClose()
    onLeave?.()
    if (target) openSubscriptionSetting(ctl, target)
    else ctl.dispatch({ type: 'settings/open', page: 'subscriptions' })
  }
  return (
    <ModelPickerMenu workspace={workspace} open={open} onClose={() => { setPlan(undefined); onClose() }} anchor={anchor} side={side} align={align}>
      {plan ? (
        <PlanChatsOnly brain={plan.brain} model={plan.model} label={modelOption(plan.brain, plan.model).label} onBack={() => setPlan(undefined)} onAddKey={settings}
          onUse={(model) => { setPlan(undefined); pick('deepseek', model) }} />
      ) : workspace ? (
        <WorkspaceModelPicker open={open} brain={value.brain} choice={choice} brains={brains} onPick={pick}
          onEffort={(b, m, effort) => refused(b, m) || onPick({ ...(b === value.brain && m === value.model ? value : take(b, m)), effort })}
          onSettings={settings} onManage={() => settings()} />
      ) : (
        <>
          <ModelPicker excludePersonalKeys={remote} brain={value.brain} choice={choice} brains={brains} onPick={pick} onSettings={settings} />
          {!remote && effortOption(value.brain, value.effort, value.model).label && (
            <div className="shrink-0">
              <MenuSeparator />
              <MenuLabel>Effort</MenuLabel>
              <EffortRow brain={value.brain} model={value.model} value={value.effort} onPick={(effort) => onPick({ ...value, effort })} />
            </div>
          )}
        </>
      )}
    </ModelPickerMenu>
  )
}

/** The Dot's model chip as a button that opens the menu. */
export function DotModelButton({ value, onPick, onLeave, className }: { value: DotAi; onPick: (ai: DotAi) => void; onLeave?: () => void; className?: string }) {
  const ctl = useController()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const { label, hint } = modelOption(value.brain, value.model)
  const served = value.model && !dotsAreRemote() ? ctl.brains?.served?.[value.model] : undefined
  const bills = value.brain === 'deepseek' && hint !== 'Unavailable' && !dotsAreRemote() && billsKey(ctl.brains, value.model)
  const runsOn = bills ? 'API key' : planOf(value.model) ? 'Subscription' : ''
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}
        aria-label={`Its AI: ${label}${runsOn && ` · ${runsOn}`}${served ? ` · answers as ${served}` : ''}`}
        title={served ? servedTitle(label, served) : bills ? 'This bills your API key, not your subscription.' : undefined}
        className={cx('inline-flex min-w-0 items-center gap-[6px] text-[12px]', className ?? 'h-[24px] max-w-full rounded-[7px] border border-line2 px-[8px] text-fg2 hover:text-fg')}
        data-dot-model data-dot-model-pick>
        <BrandIcon mark={modelMark(value.brain, value.model, served)} size={13} />
        <span className="min-w-0 truncate">{label}</span>
        {runsOn && <span className="shrink-0 opacity-70">{runsOn}</span>}
        <ChevronDown size={12} strokeWidth={1.7} className="shrink-0 opacity-60" />
      </button>
      <DotModelMenu open={open} onClose={() => setOpen(false)} anchor={anchor} value={value} onPick={onPick} {...(onLeave ? { onLeave } : {})} />
    </>
  )
}

const plain = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

/** A real Dot's own AI: what it runs on now, and saving another one (main keeps it, its chat follows: bridge.tsx). */
function useDotAi(dotId: string): { value: DotAi; save: (ai: DotAi) => void } | null {
  const ctl = useController()
  useDots()
  const v = realDot(dotId)
  if (!v) return null
  const chat = Object.values(ctl.state.chats).find((c) => dotIdOfChat(c.id) === dotId && !c.remote)
  const now = chat ? choiceOf(ctl.state, chat) : undefined
  // Its chat holds the effort it really runs at; an old Dot without a model of its own runs on its chat's.
  const value: DotAi = v.model
    ? { brain: v.brain, model: v.model, effort: (chat?.brain === v.brain && now?.model === v.model ? now.effort : v.effort) || normalizeChoice(v.brain, { model: v.model }).effort, ...(v.keyModel ? { keyModel: v.keyModel } : {}) }
    : chat && now ? { brain: chat.brain, model: now.model, effort: now.effort } : { brain: v.brain, ...ctl.state.settings.models[v.brain] }
  const save = (ai: DotAi) => {
    void dotsApi()?.update({ id: dotId, brain: ai.brain, model: ai.model, effort: ai.effort, ...(ai.keyModel ? { keyModel: ai.keyModel } : {}) })
      .then((next) => {
        setRealDots((dotsState().real ?? []).map((d) => (d.id === dotId ? next : d)), dotsState().computers)
        // Only the effort changed: its chat hears it now (a new model goes through the bridge, after a running turn).
        if (chat && chat.brain === ai.brain && now?.model === ai.model && now.effort !== ai.effort) ctl.dispatch({ type: 'chat/set-effort', id: chat.id, effort: ai.effort })
      })
      .catch((e: unknown) => ctl.showToast(plain(e)))
  }
  return { value, save }
}

/** True while a Dot of this computer has no model it could think with (made after a chats-only plan, or before any login). */
export function useNeedsModel(dotId: string): boolean {
  const { brains } = useController()
  useDots()
  const v = realDot(dotId)
  return !!v && !dotsAreRemote() && dotNeedsModel(brains, v)
}

/** "Its AI" in the Dot's panel: the chip that opens the menu, and one plain line when it cannot run on that model. */
export function DotModelSetting({ dotId }: { dotId: string }) {
  const ctl = useController()
  const ai = useDotAi(dotId)
  if (!ai) return null
  const needs = useNeedsModel(dotId)
  const problem = dotsAreRemote() ? undefined : dotModelProblem(ctl.brains, ai.value)
  if (needs) return <div data-dot-ai><DotModelFix dotId={dotId} label="Connect a model" className={NEEDS_BUTTON} /></div>
  return (
    <div data-dot-ai>
      <DotModelButton value={ai.value} onPick={ai.save} />
      {problem && <p className="mt-[7px] text-[12px] leading-[17px] text-fg3" data-dot-model-problem>{problem}</p>}
    </div>
  )
}

export const NEEDS_BUTTON = 'inline-flex h-[30px] items-center gap-[7px] rounded-[8px] border border-line2 px-[11px] text-[13px] font-medium text-fg'

/** Next to an error in a Dot's chat: a way to another model, never a dead end. */
export function DotModelFix({ dotId, className, label = 'Choose a model' }: { dotId: string; className?: string; label?: string }) {
  const ai = useDotAi(dotId)
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  if (!ai) return null
  return (
    <>
      <button ref={anchor} type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} className={className} data-dot-model-fix>
        <RefreshCw size={15} aria-hidden /> {label}
      </button>
      <DotModelMenu open={open} onClose={() => setOpen(false)} anchor={anchor} value={ai.value} onPick={ai.save} side="top" align="start" />
    </>
  )
}
