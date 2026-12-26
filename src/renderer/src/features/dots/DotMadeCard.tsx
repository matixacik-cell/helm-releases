/**
 * What a dot made or changed with its tools: the
 * new dot's face (or a group's bots), one line, Open to go there, Undo to put it back. Never an approval: it all
 * stays inside Helm. Undo uses the same calls as the user's own buttons (remove a dot, edit a group, its old job
 * back).
 */
import { useState } from 'react'
import type { DotMade } from '@shared/dots'
import { cx } from '../../components/ui/cx'
import { useController } from '../../state/controller'
import type { Chat, TimelineItem } from '../../types'
import { DotAvatar } from './parts'
import { StackedAvatars } from './GroupChat'
import { dotsApi, openDotsView, useDots } from './store'
import type { Dot } from './data'

type Made = Extract<TimelineItem, { kind: 'dot-made' }>

/** The card's one line ("Created Lead Finder", "Updated Writer: its job", "Made the group Cold email team"). Pure. */
export function madeLine(m: DotMade): string {
  switch (m.kind) {
    case 'dot':
      return `Created ${m.name}`
    case 'update':
      return `Updated ${m.name}: ${m.what}`
    case 'group':
      return `Made the group ${m.name}`
    case 'member':
      return `${m.what} ${m.what.startsWith('Added') ? 'to' : 'from'} ${m.name}`
  }
}

async function undo(m: DotMade): Promise<void> {
  const api = dotsApi()
  if (!api) return
  switch (m.kind) {
    case 'dot':
      return api.remove(m.undo.remove)
    case 'update': {
      if (m.undo.name !== undefined || m.undo.model !== undefined) await api.update({ id: m.id, ...(m.undo.name !== undefined ? { name: m.undo.name } : {}), ...(m.undo.model !== undefined ? { model: m.undo.model, brain: m.undo.brain, keyModel: m.undo.keyModel } : {}) })
      if (m.undo.instructions !== undefined) await api.saveNote(m.id, 'instructions.md', m.undo.instructions)
      return
    }
    case 'group':
      return api.groupEdit({ id: m.undo.removeGroup, remove: true })
    case 'member':
      return api.groupEdit({ id: m.id, members: m.undo.members })
  }
}

export function DotMadeCard({ chat, item }: { chat: Chat; item: Made }) {
  const { dispatch, showToast } = useController()
  const { dots, groups } = useDots()
  const [busy, setBusy] = useState(false)
  const m = item.made
  const isGroup = m.kind === 'group' || m.kind === 'member'
  const live = isGroup ? groups.find((g) => g.id === m.id) : dots.find((d) => d.id === m.id)
  const faces = m.kind === 'group' || m.kind === 'member' ? m.members.map((n) => dots.find((d) => d.name === n)).filter((d): d is NonNullable<typeof d> => !!d) : []
  const open = () => openDotsView(isGroup ? { kind: 'group', id: m.id } : { kind: 'chat', id: m.id, panel: null })
  const pressUndo = () => {
    if (busy) return
    setBusy(true)
    void undo(m)
      .then(() => dispatch({ type: 'chat/dot-made-undone', id: chat.id, itemId: item.id }))
      .catch(() => showToast('That could not be undone.'))
      .finally(() => setBusy(false))
  }
  return (
    <div className={cx('dot-made-card flex w-full max-w-[520px] items-center gap-[10px] rounded-[14px] bg-raised py-[9px] pr-[10px] pl-[11px]', item.undone && 'opacity-60')} data-dot-made={m.kind}>
      <span className="flex shrink-0" aria-hidden>
        {isGroup ? (faces.length >= 2 ? <StackedAvatars dots={faces} size={26} /> : null) : <DotAvatar dot={{ id: m.id, look: m.look as Dot['look'], status: 'idle' }} size={30} live={false} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] leading-[19px] font-medium text-fg" data-dot-made-line>{madeLine(m)}</span>
        {item.undone ? (
          <span className="block text-[12.5px] leading-[17px] text-fg3">Undone</span>
        ) : (m.kind === 'group' || m.kind === 'member') ? (
          <span className="block truncate text-[12.5px] leading-[17px] text-fg3">{m.members.join(', ')}</span>
        ) : null}
      </span>
      {!item.undone && live && (
        <button type="button" onClick={open} className="dots-share-pill h-[28px] shrink-0 rounded-full px-[12px] text-[13px]" data-dot-made-open>
          Open
        </button>
      )}
      {!item.undone && (
        <button type="button" onClick={pressUndo} disabled={busy} className="h-[28px] shrink-0 rounded-[8px] px-[8px] text-[12.5px] text-fg3 hover:text-fg disabled:opacity-50" data-dot-made-undo>
          Undo
        </button>
      )}
    </div>
  )
}
