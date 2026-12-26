import { useRef, useState } from 'react'
import { Bookmark, ChevronUp } from 'lucide-react'
import { memoryTitle, privateMemory, PRIVATE_MEMORY, type MemoryChat } from '@shared/memory'
import type { Chat } from '../../types'
import { useController } from '../../state/controller'
import { isDotChat } from '../../state/store'
import { Button, Switch } from '../../components/settings/ui'
import { Menu, MenuItem, MenuSub } from '../../components/ui/Menu'
import { Tooltip } from '../../components/ui/Tooltip'
import { useOpenPage } from '../open'
import { useMemory, useMemoryAction } from './api'

export function Remember({ chat, text, user }: { chat: Chat; text: string; user?: boolean }) {
  const act = useMemoryAction()
  if (!text || isDotChat(chat) || typeof window === 'undefined' || !window.helm?.memory) return null
  return <Tooltip label="Remember" side="top">
    <button aria-label="Remember" onClick={() => void act({ kind: 'offer', chat: chat.id, text })}
      className={'grid h-[26px] w-[26px] shrink-0 place-items-center rounded-[6px] text-fg3 hover:text-fg ' +
        (user ? 'mt-[6px] opacity-0 group-hover/user:opacity-100 focus-visible:opacity-100' : '')}>
      <Bookmark size={15} strokeWidth={1.5} />
    </button>
  </Tooltip>
}

export function MemoryMenu({ chat, close }: { chat: string | null; close: () => void }) {
  const { reserveDraft, state } = useController()
  const id = chat ?? reserveDraft()
  const data = useMemory(id)
  const act = useMemoryAction()
  const open = useOpenPage()
  const current = state.chats[id]
  if (!data || (current && isDotChat(current))) return null
  return <MenuSub label="Memory" icon={<Bookmark size={14} />} width={240}>
    <MenuItem label="Use memory in this chat" selected={data.enabled} disabled={!data.global}
      hint={data.global ? undefined : 'Off in Settings'}
      onSelect={() => void act({ kind: 'toggle', chat: id, enabled: !data.enabled }, close)} />
    <MenuItem label="Manage notes" onSelect={() => { close(); open('memory') }} />
  </MenuSub>
}

export function ChatMemory({ chat }: { chat: string }) {
  const data = useMemory(chat)
  const act = useMemoryAction()
  const [expanded, expand] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const open = useOpenPage()
  if (!data) return null
  return <>
    {!!data.given.length && <div className="mb-2">
      <button ref={anchor} data-memory-chip aria-expanded={expanded} onClick={() => expand(!expanded)}
        className="inline-flex items-center gap-1.5 rounded-lg bg-raised px-2.5 py-1 text-[12px] text-fg2 hover:text-fg">
        <Bookmark size={13} /> Memory · {data.enabled ? data.given.length : 'Off'} <ChevronUp size={12} />
      </button>
      <Menu open={expanded} onClose={() => expand(false)} anchor={anchor} side="top" width={290} label="Memory in this chat" interactive>
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-[13px] font-medium text-fg">
          Use memory in this chat
          <Switch label="Use memory in this chat" checked={data.enabled} disabled={!data.global}
            onChange={enabled => void act({ kind: 'toggle', chat, enabled })} />
        </div>
        <p className="px-3 pb-2 text-[12px] leading-[17px] text-fg3">Turning this off stops new reads. Notes already sent stay in the conversation.</p>
        <ul className="max-h-[220px] overflow-auto px-3 text-[13px] text-fg2">
          {data.given.map(n => <li className="py-1 [overflow-wrap:anywhere]" key={n.id}>{n.title}{n.titleOnly && <span className="text-fg3"> · Title only</span>}</li>)}
        </ul>
        <MenuItem label="Manage notes" onSelect={() => { expand(false); open('memory') }} />
      </Menu>
    </div>}
    {data.proposal && <Proposal key={data.proposal.key} chat={chat} proposal={data.proposal} />}
  </>
}

function Proposal({ chat, proposal }: { chat: string; proposal: NonNullable<MemoryChat['proposal']> }) {
  const [text, setText] = useState(proposal.text)
  const [editing, edit] = useState(false)
  const [busy, setBusy] = useState(false)
  const act = useMemoryAction()
  const { showToast } = useController()
  const secret = privateMemory(text)
  const save = async () => {
    if (busy) return
    setBusy(true)
    await act({ kind: 'save', proposalKey: proposal.key, note: { source: chat, text, title: memoryTitle(text) } }, () => showToast('Saved to memory'))
    setBusy(false)
  }
  return <section data-memory-card className="mb-3 max-h-[35vh] overflow-auto rounded-[14px] bg-raised p-4 text-[14px] text-fg">
    <h3 className="flex items-center gap-2 font-medium"><Bookmark size={16} /> Remember this?</h3>
    {editing ? <textarea autoFocus aria-label="Edit memory" className="selectable mt-2 w-full resize-y rounded-lg bg-app p-2" value={text} onChange={e => setText(e.target.value)} />
      : <p className="selectable mt-2 max-h-[12vh] overflow-auto leading-[21px] whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</p>}
    {secret && <p role="alert" className="text-[13px] text-red">{PRIVATE_MEMORY}</p>}
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
      <span className="mr-auto min-w-0 flex-1 text-[12px] leading-[17px] text-fg3 [overflow-wrap:anywhere]">{proposal.why || 'New chats will use this note.'}</span>
      <Button tone="ghost" disabled={busy} onClick={() => void act({ kind: 'dismiss', chat, key: proposal.key })}>No</Button>
      {!editing && <Button disabled={busy} onClick={() => edit(true)}>Edit</Button>}
      <Button tone="primary" disabled={busy || secret || !text.trim()} onClick={() => void save()}>Save</Button>
    </div>
  </section>
}
