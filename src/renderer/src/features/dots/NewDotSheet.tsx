/**
 * New dot, the "Create new Bot" sheet: its bot big on top in
 * the picked shape and colour, "Name your Dot", the 13 shapes (all in the picked colour), the 12
 * colours, then Cancel / Create (grey until it has a name). Its job, apps, schedule and AI come next,
 * in its own chat: the dot asks the user one thing at a time (setup.ts).
 */
import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { BLOB_COLOR_IDS, blobColorId, type BlobColorId, type BotShapeId } from '@shared/blob'
import { dotPlanProblem } from '@shared/dot-model'
import { onApiKey } from '@shared/model-picker'
import { billsKey } from '@shared/providers'
import { DOT_NAME } from '@shared/edition'
import { Blob } from '../../components/dots/Blob'
import { BotColorDots, BotShapeGrid } from '../../components/dots/BotLookPicker'
import { useController } from '../../state/controller'
import { useOpenPage } from '../open'
import { explainBilling } from '../../lib/key-billing'
import { DotModelButton, chatAi, pickedAi, type DotAi } from './DotModelPicker'
import { dotsAreRemote } from './remote'
import { closeNewDot, createDot, useDots } from './store'

/**
 * The sheet frame: 356 pt, #1c1c1c, the title row and the buttons
 * row each set off by a faint line, the window behind dimmed almost to black. It appears and goes
 * in one frame (only the bot inside moves: its shape and colour morph).
 */
export function SoftSheet({ label, title, onClose, children, footer, data }: { label: string; title: string; onClose: () => void; children: ReactNode; footer: ReactNode; data?: Record<string, string> }) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // A menu open over the sheet closes first.
      if (e.key !== 'Escape' || document.querySelector('[data-menu][data-state="open"]')) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [onClose])
  return createPortal(
    <div className="fixed inset-0 z-[86] flex items-center justify-center">
      <div className="soft-sheet-shade absolute inset-0" onMouseDown={onClose} />
      <div role="dialog" aria-modal="true" aria-label={label} {...data} className="soft-sheet relative w-[356px] max-w-[calc(100vw-32px)] overflow-hidden rounded-[12px]">
        <div className="soft-sheet-rule flex h-[44px] items-center justify-between pr-[10px] pl-[14px]">
          <h2 className="text-[12.5px] font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="soft-sheet-x grid size-[24px] place-items-center rounded-full">
            <X size={14} strokeWidth={1.8} />
          </button>
        </div>
        <div className="px-[13px] pt-[14px] pb-[16px]">{children}</div>
        <div className="soft-sheet-rule is-top flex h-[47px] items-center justify-end gap-[6px] px-[10px]">{footer}</div>
      </div>
    </div>,
    document.body
  )
}

/** the two pills: Cancel grey, the action white once it can go (grey and inert before). */
export function SheetPills({ ok, label, onCancel, onGo, data }: { ok: boolean; label: string; onCancel: () => void; onGo: () => void; data?: Record<string, string> }) {
  return (
    <>
      <button type="button" onClick={onCancel} className="soft-pill h-[26px] rounded-full px-[11px] text-[12px] font-medium">
        Cancel
      </button>
      <button type="button" disabled={!ok} onClick={onGo} className="own-hover soft-pill is-go h-[26px] rounded-full px-[11px] text-[12px] font-medium" {...data}>
        {label}
      </button>
    </>
  )
}

/** The picker inside both sheets, at the sizes. */
export function SoftLookPicker({ color, body, name, setName, setBody, setColor, onEnter, seed, nameData, autoFocus }: {
  color: BlobColorId
  body: BotShapeId
  name: string
  setName: (v: string) => void
  setBody: (b: BotShapeId) => void
  setColor: (c: BlobColorId) => void
  onEnter: () => void
  seed: string
  nameData: Record<string, string>
  autoFocus?: boolean
}) {
  return (
    <>
      <div className="flex justify-center" data-dots-preview>
        <Blob color={color} shape={body} size={88} seed={seed} />
      </div>
      <input
        aria-label="Name"
        autoFocus={autoFocus}
        value={name}
        maxLength={32}
        placeholder={`Name your ${DOT_NAME.Dot}`}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter() } }}
        className="soft-field mt-[14px] h-[28px] w-full rounded-[7px] px-[10px] text-center text-[12px] outline-none"
        {...nameData}
      />
      <div className="mt-[16px]">
        <BotShapeGrid color={color} value={body} onChange={setBody} size={30} cell={40} gap={5} />
      </div>
      <div className="mt-[14px]">
        <BotColorDots value={color} onChange={setColor} size={20} gap={6} />
      </div>
    </>
  )
}

export function NewDotSheet({ chatOnly = false }: { chatOnly?: boolean } = {}) {
  const s = useDots()
  const ctl = useController()
  const { ui, showToast, brains } = ctl
  const openPage = useOpenPage()
  // A colour none of the user's dots has yet, so a new one stands apart in the sidebar.
  const used = new Set(s.dots.map((d) => blobColorId(d.look.color)))
  const [color, setColor] = useState<BlobColorId>(() => BLOB_COLOR_IDS.find((c) => c !== 'white' && !used.has(c)) ?? 'sky')
  const [body, setBody] = useState<BotShapeId>('circle')
  const [name, setName] = useState('')
  // It starts on the AI picked for new chats; what the user sees here when the user presses Create is what it runs on.
  const [ai, setAi] = useState<DotAi>(() => chatAi(ctl))
  const bills = ai.brain === 'deepseek' && billsKey(brains, ai.model)
  // The AI for new chats can be a monthly plan, and those never run a Dot: the user picks this one's own.
  const plan = dotPlanProblem(ai)
  const onKey = plan ? onApiKey(brains, ai.model)?.entry : undefined
  const look = { color, shape: 'circle' as const, body }
  const ok = name.trim().length > 0 && !plan
  const create = () => {
    if (!ok) return
    if (bills && dotsAreRemote()) return showToast(`Your ${DOT_NAME.dots} computer cannot use this Mac’s API key. Choose another model.`)
    void createDot(name.trim().slice(0, 32), look, { ...ai, ...(bills ? { keyModel: ai.model } : {}) }, chatOnly ? null : 'activity')
    if (!chatOnly && (ui.page !== 'dots' || ui.inbox)) openPage('dots')
  }
  return (
    <SoftSheet label={`Create new ${DOT_NAME.Dot}`} title={`Create new ${DOT_NAME.Dot}`} onClose={closeNewDot} data={{ 'data-dots-sheet': '' }}
      footer={<SheetPills ok={ok} label="Create" onCancel={closeNewDot} onGo={create} data={{ 'data-dots-create': '' }} />}>
      <SoftLookPicker color={color} body={body} name={name} setName={setName} setBody={setBody} setColor={setColor} onEnter={create} seed="new" nameData={{ 'data-dots-name': '' }} autoFocus />
      <div className="mt-[16px] flex flex-col items-center gap-[6px]">
          <DotModelButton value={ai} onPick={setAi} onLeave={closeNewDot} className="soft-pill h-[26px] max-w-full rounded-full px-[11px] font-medium" />
          {plan && <p className="text-center text-[11.5px] opacity-70" data-dots-plan>{plan}</p>}
          {onKey && <button type="button" className="h-[26px] rounded-full px-[11px] text-[12px]" data-dots-use-key onClick={() => { explainBilling(ctl, onKey.id); setAi(pickedAi(ctl, ai, 'deepseek', onKey.id)) }}>Use your API key</button>}
          {bills && <p className="text-[11.5px] opacity-70" data-dots-bills>This {DOT_NAME.Dot}’s work bills your API key.</p>}
        </div>
    </SoftSheet>
  )
}
