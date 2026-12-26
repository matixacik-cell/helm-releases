/**
 * The user picked a model on a monthly plan for a Dot. The makers sell those plans for chats a person is in, so the
 * menu says so in its own next step and offers the same maker's API key. Nothing changes until the user clicks.
 */
import { useLayoutEffect, useRef } from 'react'
import { RiArrowLeftSLine, RiKey2Line } from '@remixicon/react'
import { Zap } from 'lucide-react'
import { keyMakerName, planChatsOnly } from '@shared/api-key-providers'
import { onApiKey } from '@shared/model-picker'
import { DOT_NAME } from '@shared/edition'
import type { BrainId } from '@shared/engine'
import { BrandIcon, modelMark } from '../../components/ui/BrandIcon'
import { MenuItem } from '../../components/ui/Menu'
import { useEscapeLayer } from '../../lib/popover'
import { useController } from '../../state/controller'

export function PlanChatsOnly({ brain, model, label, onBack, onUse, onAddKey }: {
  brain: BrainId
  model: string
  label: string
  onBack: () => void
  onUse: (model: string) => void
  onAddKey: (setting: string) => void
}) {
  const ctl = useController()
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { box.current?.querySelector<HTMLElement>('.ws-connect-button')?.focus({ preventScroll: true }) }, [])
  // The app hears Escape before this menu does: it goes one step back, not out of the menu.
  useEscapeLayer(true, onBack)
  const other = onApiKey(ctl.brains, model)
  if (!other) return null
  const name = keyMakerName(other.plan.maker)
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col" data-plan-chats-only={other.plan.maker}>
      <div className="ws-picker-head">
        <Zap size={14} strokeWidth={1.7} aria-hidden />
        <span className="truncate">{planChatsOnly(other.plan).replace(/\.$/, '')}</span>
      </div>
      <div className="ws-picker-body">
        <div className="ws-connect">
          <MenuItem className="ws-model-row" icon={<RiArrowLeftSLine size={14} />} label="All models" onSelect={onBack} />
          <div className="ws-connect-name">
            <BrandIcon mark={modelMark(brain, model)} size={14} />
            <span className="truncate">{label}</span>
          </div>
          <p role="status" className="ws-connect-note">{name} doesn’t allow its monthly plan for work a {DOT_NAME.Dot} does on its own. {other.entry ? 'Your API key can do it.' : `A ${name} API key can do it.`}</p>
          {other.entry
            ? <MenuItem className="ws-model-row ws-connect-button" label={`Use ${other.entry.label} with your API key`} onSelect={() => onUse(other.entry!.id)} />
            : <MenuItem className="ws-model-row ws-connect-button" icon={<RiKey2Line size={14} />} label="Add an API key" onSelect={() => onAddKey(`key-${other.plan.maker}`)} />}
          <p className="ws-connect-note">An API key bills your {name} account for what this {DOT_NAME.Dot} uses.</p>
        </div>
      </div>
    </div>
  )
}
