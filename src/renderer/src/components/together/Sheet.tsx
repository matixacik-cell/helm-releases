/** The frame both Work together sheets share: backdrop, card, title row, Escape closes. */
import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function Sheet(props: { label: string; title: string; subtitle?: ReactNode; onClose: () => void; children: ReactNode; data?: Record<string, string> }) {
  const { onClose } = props
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', on, true)
    return () => window.removeEventListener('keydown', on, true)
  }, [onClose])
  return createPortal(
    <div className="fixed inset-0 z-[86] flex items-center justify-center">
      <div className="fade-in absolute inset-0 bg-shade/40" onMouseDown={onClose} />
      <div role="dialog" aria-modal="true" aria-label={props.label} {...props.data} className="ux-sheet-in relative w-[440px] max-w-[calc(100vw-32px)] rounded-[14px] border border-line3 bg-pop p-[18px]">
        <div className="flex items-start justify-between gap-[12px]">
          <div className="min-w-0">
            <h2 className="text-[15px] leading-[21px] font-medium text-fg">{props.title}</h2>
            {props.subtitle && <div className="mt-[2px] truncate text-[12px] text-fg4">{props.subtitle}</div>}
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-[6px] p-[5px] text-fg3 hover:text-fg">
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>
        {props.children}
      </div>
    </div>,
    document.body
  )
}
