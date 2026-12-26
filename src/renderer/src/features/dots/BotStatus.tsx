/**
 * The legacy dot chat keeps the dot's portrait beside its working or typing label.
 */
import { useEffect, useRef, useState } from 'react'
import { BOT_WORDS, botWord, type BlobState } from '@shared/blob'
import type { Chat } from '../../types'
import { Blob } from '../../components/dots/Blob'
import { ActivityShimmer } from '../../components/ui/ActivityShimmer'
import type { Dot } from './data'

/** What the bot is doing for a chat: typing while the newest answer is still being written. */
export function botState(chat: Pick<Chat, 'running' | 'timeline'>): BlobState | null {
  if (!chat.running) return null
  const last = chat.timeline[chat.timeline.length - 1]
  return last && last.kind === 'text' && !last.done ? 'typing' : 'thinking'
}

/** Keep the portrait briefly, then fade it out when the turn ends. */
export const LINGER_MS = 470
export const FADE_MS = 250

export function BotStatus({ dot, chat }: { dot: Pick<Dot, 'id' | 'look'>; chat: Pick<Chat, 'running' | 'timeline'> }) {
  const live = botState(chat)
  const [shown, setShown] = useState<BlobState | null>(live)
  const started = useRef<number>(Date.now())
  const [, tick] = useState(0)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    if (live) {
      if (!shown) started.current = Date.now()
      setShown(live)
      setLeaving(false)
      return
    }
    if (!shown || shown === 'done') return
    setShown('done')
    const a = window.setTimeout(() => setLeaving(true), LINGER_MS)
    const b = window.setTimeout(() => {
      setShown(null)
      setLeaving(false)
    }, LINGER_MS + FADE_MS)
    return () => {
      window.clearTimeout(a)
      window.clearTimeout(b)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live])
  // The words move on a few times while it works.
  useEffect(() => {
    if (shown !== 'thinking') return
    const left = BOT_WORDS.map(([at]) => at * 1000 - (Date.now() - started.current)).filter((ms) => ms > 0)
    const ids = left.map((ms) => window.setTimeout(() => tick((n) => n + 1), ms + 5))
    return () => ids.forEach((id) => window.clearTimeout(id))
  }, [shown])
  if (!shown) return null
  const word = botWord((Date.now() - started.current) / 1000, shown === 'typing')
  return (
    <div role="status" className="mt-[10px] flex h-[28px] items-center gap-[10px] text-[15px] transition-opacity" style={{ opacity: leaving ? 0 : 1, transitionDuration: `${FADE_MS}ms`, transitionTimingFunction: 'cubic-bezier(0.33, 1, 0.68, 1)' }} data-bot-status={shown}>
      <Blob color={dot.look.color} shape={dot.look.body} size={26} seed={dot.id} live={false} />
      {shown !== 'done' && <span className="chat-thinking"><ActivityShimmer text={word} /></span>}
    </div>
  )
}
