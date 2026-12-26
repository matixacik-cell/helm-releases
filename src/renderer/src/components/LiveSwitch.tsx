import { useEffect, useRef, useState } from 'react'
import { AudioLines, Mic } from 'lucide-react'
import type { VoiceStatus } from '@shared/live-voice'
import type { AccessMode } from '@shared/engine'
import { useController } from '../state/controller'
import { choiceOf, isArchived } from '../state/store'
import { callHistory } from '../lib/computer-history'
import { isMac } from '../lib/platform'
import { Tooltip } from './ui/Tooltip'
import { cx } from './ui/cx'

export function useLiveVoice() {
  const [status, set] = useState<VoiceStatus | null>(null)
  useEffect(() => {
    const api = window.helm?.liveVoice
    if (!api || !isMac()) return
    let stale = false
    const off = api.onStatus(s => { stale = true; set(s) })
    void api.status().then(s => { if (!stale) set(s) })
    return () => { stale = true; off() }
  }, [])
  return status
}

export function LivePermission() {
  return (
    <div className="mb-[8px] flex items-center gap-[12px] rounded-[12px] border border-line2 bg-raised px-[14px] py-[12px]">
      <Mic size={16} strokeWidth={1.6} />
      <span className="min-w-0 flex-1 text-[14px] leading-[20px] text-fg">Allow Tinihero to use your microphone, then turn Live on again.</span>
      <button type="button" className="h-[28px] shrink-0 rounded-[8px] bg-action px-[13px] text-[12.5px] font-semibold text-action-ink hover:bg-action-hi active:bg-press"
        onClick={() => void window.helm.dictation?.openPrivacy('mic')}>Open Privacy</button>
    </div>
  )
}

export function LiveSwitch({ status: voice, chatId, access, blocked, plan }: {
  status: VoiceStatus | null; chatId: string | null; access: AccessMode; blocked: boolean; plan: boolean
}) {
  const { state, createLiveChat, warmLiveChat, showToast } = useController()
  const api = window.helm?.liveVoice
  const status: VoiceStatus = voice ?? { state: 'idle', minutes: 0 }
  const unavailable = !isMac() ? 'Live is available on Mac only.'
    : !state.settings.computer.enabled ? 'Turn on Computer use in Settings to use Live.'
    : 'Live is unavailable. Check your ElevenLabs key and Computer use setup.'
  const on = !!status.chatId
  const chat = chatId ? state.chats[chatId] : undefined
  const brain = chat?.brain ?? state.draft.brain
  const { model, effort } = choiceOf(state, chat ?? state.draft)
  const owner = status.chatId && (status.chatId === chatId || (!chatId && !state.chats[status.chatId]))
  const notice = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (status.notice && status.notice !== notice.current) showToast(status.notice)
    notice.current = status.notice
  }, [showToast, status.notice])
  const told = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!api || !owner || !status.chatId) return
    if ((chat && (isArchived(chat) || chat.remote)) || access !== status.access || blocked) void api.end()
    else {
      // While the chat works, only a finished row tells the call anything new.
      const key = chat?.running && !plan ? JSON.stringify([chat.id, model, chat.timeline.filter(i => i.kind !== 'text' || i.done).length]) : undefined
      if (key && key === told.current) return
      told.current = key
      void api.context({ chatId: status.chatId, access, plan, brain, model, history: callHistory(chat) })
    }
  }, [owner, chat, status.chatId, status.access, access, blocked, plan, api, brain, model])
  useEffect(() => {
    if (owner && chat && !chat.remote && !blocked && !plan && access === status.access)
      void warmLiveChat(chat.id).catch(() => undefined)
  }, [owner, chat?.id, chat?.remote, blocked, plan, access, status.access, brain, model, effort, warmLiveChat])
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cancelHover = () => clearTimeout(hover.current)
  useEffect(() => cancelHover, [])
  const warm = () => {
    cancelHover()
    if (api && voice && !on && !blocked && !chat?.remote && !(chat && isArchived(chat))) {
      hover.current = setTimeout(() => api.warm(), 180)
    }
  }
  const toggle = async () => {
    cancelHover()
    const pressedAt = Date.now()
    if (!api || !isMac()) return showToast(unavailable)
    if (on) return api.toggle()
    if (blocked || chat?.remote || (chat && isArchived(chat))) {
      showToast('Start Live in a local chat with Goal off.')
      return
    }
    // The home screen can mount before the voice service finishes starting.
    const current = voice ?? await api.status().catch(() => null)
    if (!current) return showToast(unavailable)
    if (current.chatId) return api.toggle()
    await api.toggle({ chatId: chat?.id ?? createLiveChat(plan), access, plan, brain, model, history: callHistory(chat) }, pressedAt)
  }
  const action = on ? (status.ready || status.capturing ? 'Click to end Live.' : 'Connecting. Click to stop.') : 'Tinihero listens and acts while you speak.'
  const label = !voice ? unavailable : action + ' ElevenLabs charges for listening and replies. ' +
    status.minutes.toFixed(1) + ' minutes today. A spoken yes can approve a request.'
  return (
    <Tooltip label={label} side="top">
      <button type="button" role="switch" aria-checked={on} aria-label="Live"
        data-live-switch={on ? 'on' : 'off'} data-listening={status.state !== 'muted' && status.capturing || undefined} onClick={toggle} onPointerEnter={warm} onPointerLeave={cancelHover}
        className={cx(
          'sidebar-hover-row flex h-[28px] shrink-0 items-center gap-[5px] rounded-[6px] px-[7px] text-[13.5px]',
          on ? 'bg-ink/[0.07] text-fg' : 'text-fg3 hover:text-fg2'
        )}>
        <AudioLines size={14} strokeWidth={on ? 2 : 1.6} className="shrink-0" />
        <span className="@max-[430px]:hidden">Live</span>
      </button>
    </Tooltip>
  )
}
