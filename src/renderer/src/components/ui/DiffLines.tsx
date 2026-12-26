/**
 * Line-numbered red and blue diff lines: the Changes panel and the chat's code cards.
 * `numbers`: 'both' = old and new columns, 'one' = a single column (the chat is narrower).
 */
import type { StepCodeLine } from '@shared/step-code'
import { cx } from './cx'

export function DiffLines({ hunks, numbers = 'both' }: { hunks: readonly { header?: string; lines: readonly StepCodeLine[] }[]; numbers?: 'both' | 'one' }) {
  return (
    <>
      {hunks.map((h, i) => (
        <div key={i}>
          {h.header ? (
            <div className="bg-raised px-[12px] text-fg4">{h.header.replace(/^(@@[^@]+@@).*$/, '$1')}</div>
          ) : (
            i > 0 && (
              <div className="px-[12px] text-fg4 select-none" aria-hidden>
                ⋯
              </div>
            )
          )}
          {h.lines.map((l, j) => (
            <div
              key={j}
              className={cx(
                'flex min-w-max',
                l.kind === 'add' && 'bg-diff-add/[0.16] text-diff-add-fg',
                l.kind === 'del' && 'bg-diff-del/[0.14] text-diff-del-fg',
                l.kind === 'ctx' && 'text-fg2'
              )}
            >
              {numbers === 'both' ? (
                <>
                  <span className="w-[38px] shrink-0 pr-[6px] text-right text-fg4 select-none">{l.oldNo ?? ''}</span>
                  <span className="w-[38px] shrink-0 pr-[6px] text-right text-fg4 select-none">{l.newNo ?? ''}</span>
                </>
              ) : (
                <span className="w-[44px] shrink-0 pr-[8px] text-right text-fg4 select-none">{l.kind === 'del' ? (l.oldNo ?? '') : (l.newNo ?? l.oldNo ?? '')}</span>
              )}
              <span className={cx('w-[16px] shrink-0 text-center select-none', l.kind === 'add' ? 'text-add' : l.kind === 'del' ? 'text-red' : 'text-fg4')}>{l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ''}</span>
              <span className="pr-[12px] whitespace-pre">{l.text || ' '}</span>
            </div>
          ))}
        </div>
      ))}
    </>
  )
}
