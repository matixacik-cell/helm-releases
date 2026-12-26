/**
 * The AI's suggested instructions (propose_instructions), as a calm card in the
 * chat like the automation card: each suggested section with its changed lines
 * marked (added in the diff blue, removed in red and struck through). Save
 * instructions writes ~/Helm/instructions.md (only those sections change; the
 * rest of the file stays as it is); Edit first opens Settings > Instructions with
 * the suggestion filled in, unsaved.
 */
import { useEffect, useMemo, useState } from 'react'
import { Check, PenLine, ScrollText } from 'lucide-react'
import { joinInstructions, lineDiff, SECTION_INFO, SECTION_KEYS, splitInstructions } from '@shared/instructions'
import type { InstructionsInfo } from '@shared/ipc'
import { useController } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { Button } from '../../components/settings/ui'
import { cx } from '../../components/ui/cx'
import { setInstructionsDraft } from './draft'

type Item = Extract<TimelineItem, { kind: 'instructions' }>

export function InstructionsCard({ chat, item }: { chat: Chat; item: Item }) {
  const ctl = useController()
  const [info, setInfo] = useState<InstructionsInfo | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    void ctl.host.getInstructions?.().then((i) => live && setInfo(i)).catch(() => undefined)
    return () => {
      live = false
    }
  }, [ctl.host, item.savedAt])
  const current = useMemo(() => (info ? splitInstructions(info.text) : null), [info])
  const keys = SECTION_KEYS.filter((k) => item.proposal.sections[k] !== undefined)
  const saved = !!item.savedAt

  const save = async () => {
    if (!info || !ctl.host.saveInstructions) return
    setBusy(true)
    try {
      await ctl.host.saveInstructions(joinInstructions(info.text, item.proposal.sections))
      ctl.dispatch({ type: 'chat/instructions-saved', id: chat.id, itemId: item.id, at: Date.now() })
      ctl.showToast('Saved. New tasks use these instructions.')
    } catch (e) {
      ctl.showToast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Could not save.')
    } finally {
      setBusy(false)
    }
  }
  const openPage = () => ctl.dispatch({ type: 'settings/open', page: 'instructions' })

  return (
    <div className="overflow-hidden rounded-[8px] border border-line bg-raised" data-instructions-card={item.id} data-instructions-state={saved ? 'saved' : 'open'}>
      <div className="flex items-center gap-[10px] px-[14px] pt-[12px] pb-[10px]">
        <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-[8px] bg-tile text-fg3">
          <ScrollText size={15} strokeWidth={1.5} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] text-fg4">Instructions</div>
          <div className="truncate text-[13.5px] font-medium text-fg">{keys.map((k) => SECTION_INFO[k].title).join(' · ')}</div>
        </div>
        {saved && (
          <span className="flex shrink-0 items-center gap-[5px] text-[13px] text-success" data-instructions-saved>
            <Check size={14} strokeWidth={1.8} />
            Saved
          </span>
        )}
      </div>
      <div className="flex flex-col gap-[12px] border-t border-dashed border-line2 px-[14px] py-[12px]">
        {keys.map((k) => {
          const diff = lineDiff(current?.[k] ?? '', item.proposal.sections[k] ?? '')
          return (
            <section key={k} data-instructions-section={k}>
              <h4 className="mb-[4px] text-[12px] text-fg3">{SECTION_INFO[k].title}</h4>
              {diff.length === 0 ? (
                <p className="text-[12.5px] text-fg4">Emptied: this section is removed.</p>
              ) : (
                <div className="selectable text-[13px] leading-[20px] whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {diff.map((d, i) => (
                    <div
                      key={i}
                      data-diff={d.op}
                      className={cx(d.op === 'add' ? 'text-add' : d.op === 'del' ? 'text-red/80 line-through decoration-red/40' : 'text-fg2')}
                    >
                      <span className="mr-[6px] inline-block w-[8px] text-fg4 select-none">{d.op === 'add' ? '+' : d.op === 'del' ? '−' : ''}</span>
                      {d.text || ' '}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>
      <div className="flex items-center gap-[8px] border-t border-line2 px-[14px] py-[10px]">
        <span className="min-w-0 flex-1 text-[12px] text-fg4">{saved ? 'New tasks use these instructions.' : 'Nothing changes until you save.'}</span>
        {saved ? (
          <Button tone="ghost" className="h-[28px]" onClick={openPage} data-open-instructions>
            Open Instructions
          </Button>
        ) : (
          <>
            <Button
              tone="ghost"
              className="h-[28px]"
              disabled={busy}
              onClick={() => {
                setInstructionsDraft(item.proposal.sections)
                openPage()
              }}
              data-instructions-edit
            >
              <PenLine size={14} strokeWidth={1.6} />
              Edit first
            </Button>
            <Button tone="primary" className="h-[28px]" disabled={busy || !info} onClick={() => void save()} data-instructions-save>
              <Check size={14} strokeWidth={1.8} />
              Save instructions
            </Button>
          </>
        )}
      </div>
    </div>
  )
}
