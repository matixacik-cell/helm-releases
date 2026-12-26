import { X } from 'lucide-react'
import { RENAMED_WHY, cancelSetup, setupRunning, setupStepText, startSetup, useComputerSetup } from '../features/computer/setup'

export function ComputerSetupCard({ chatId }: { chatId: string }) {
  const s = useComputerSetup()
  if (s.chatId !== chatId || !s.step) return null
  const running = setupRunning(s)
  return (
    <div className="mt-[12px] flex flex-wrap items-center gap-[10px] rounded-[12px] bg-raised px-[14px] py-[12px]" data-computer-setup={running ? 'running' : 'offered'}>
      <div className="min-w-0 flex-[1_1_210px]" aria-live="polite">
        <div className="text-[14px] leading-[20px] text-fg">{setupStepText(s)}</div>
        <div className="mt-[2px] text-[12.5px] leading-[18px] text-fg3">
          {s.renamed ? RENAMED_WHY : s.step === 'screen' ? 'Tinihero needs this to see your screen.' : 'Tinihero needs this to read and control apps.'}
        </div>
      </div>
      {!running && (
        <button type="button" onClick={startSetup} className="h-[28px] rounded-[8px] bg-action px-[13px] text-[12.5px] font-semibold text-action-ink hover:bg-action-hi active:bg-press">
          Open System Settings
        </button>
      )}
      <button type="button" onClick={cancelSetup} aria-label="Dismiss setup" title="Dismiss setup" className="grid size-[28px] shrink-0 place-items-center rounded-[8px] text-fg2 hover:text-fg">
        <X size={15} />
      </button>
    </div>
  )
}
