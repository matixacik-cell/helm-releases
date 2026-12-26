/**
 * The bottom line of a working chat: a funny word that
 * shimmers and changes every 6 to 12 s, what Helm is doing, the seconds, and the tokens when
 * the brain really reports them. It stays for the whole turn.
 */
import type { TurnWait } from '@shared/engine'
import { workingWord } from '@shared/working-words'
import { COMPACTING_LABEL, quietText } from '../lib/live-status'
import { openMonitor } from './ToolGroup'
import { ActivityShimmer } from './ui/ActivityShimmer'
import { ActivityLine } from './ui/ChatActivity'
import { cx } from './ui/cx'
import { formatElapsed } from '../lib/time'
import { shortTokens } from '../lib/timeline'
import { useNow } from '../lib/use-now'
import { useController } from '../state/controller'
import { useFriendView } from '../state/friend-view'

export function InlineThinking({ label, className }: { label: string; className: string }) {
  return (
    <div role="status" className={cx('chat-thinking', className)} data-chat-thinking data-live-line data-doing={label} data-word="" data-thinking={label === COMPACTING_LABEL ? label : undefined}>
      <ActivityShimmer text={label} />
    </div>
  )
}

export function LiveLine(props: {
  chatId: string
  seed: string
  startedAt: number
  doing: string
  tokens?: number | undefined
  waiting: boolean
  /** The silence clock: the turn has been quiet this long, on this (no funny word then: it must not look busy). */
  quiet?: TurnWait | undefined
  /** Who the quiet line names ("Claude", "the AI service"). */
  who?: string
  className?: string | undefined
}) {
  const { chatId, seed, startedAt, doing, tokens, waiting, quiet, who = 'the AI service', className } = props
  const { dispatch } = useController()
  const friendView = useFriendView()
  const now = useNow(true, 1000)
  const elapsed = Math.max(0, now - startedAt)
  const word = workingWord(seed, elapsed)
  const quietLine = !waiting && quiet ? quietText(quiet, who, now) : undefined
  return (
    <div
      className={cx('flex h-[28px] min-w-0 items-center gap-[9px] px-[8px] text-[14.5px] leading-[20px]', className)}
      data-live-line
      data-word={waiting || quietLine ? '' : word}
      data-doing={quietLine ?? doing}
      data-quiet={quiet ? quiet.on : undefined}
      data-secs={Math.floor(elapsed / 1000)}
    >
      {waiting ? (
        <span className="min-w-0 truncate text-amber">Waiting for your OK</span>
      ) : quietLine ? (
        <span className="min-w-0 truncate text-amber" title={quietLine}>
          {quietLine}
        </span>
      ) : (
        <>
          <span key={word} className="word-in shrink-0">
            <ActivityShimmer text={`${word}…`} />
          </span>
          {doing && <ActivityLine line={{ key: doing, text: doing, active: false }} hold className="activity-caption" />}
        </>
      )}
      <span className="shrink-0 text-fg4 tabular-nums" data-live-meta>
        · {formatElapsed(elapsed)}
        {tokens !== undefined && tokens > 0 && ` · ${shortTokens(tokens)} tokens`}
      </span>
      {!friendView && (
        <button
          type="button"
          // Nobody took the event (the chat was not in that state yet): open it straight away.
          onClick={() => openMonitor(chatId) || dispatch({ type: 'monitor/open', id: chatId, open: true })}
          className="ml-auto shrink-0 rounded-[5px] px-[5px] text-[12px] leading-[20px] text-fg4 hover:text-fg2"
          data-open-monitor
        >
          Details
        </button>
      )}
    </div>
  )
}
