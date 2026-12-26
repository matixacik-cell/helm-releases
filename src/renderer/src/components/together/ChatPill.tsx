/**
 * One small pill per window, top right of the chat area, with what friends' Helms are doing, however
 * many split panes are open. Hover or click for more: what each is doing, the files they are editing,
 * the last sync. It gets the open chats as one string and reads presence itself, so presence updates
 * re-render only the pill, never a message list.
 *
 * LockWaitHint is the one per-pane part: a quiet line above the composer of the chat that is waiting.
 */
import { memo, useMemo, useRef, useState } from 'react'
import { useController, type HostBridge } from '../../state/controller'
import type { Chat } from '../../types'
import { useTogether } from '../../features/together/api'
import { projectName, syncTrouble, syncWords } from '../../features/together/sync'
import { cx } from '../ui/cx'
import { Avatar, useNow } from './Avatars'
import { doing, pillLine } from './people'
import { chatWaiting, pillModel, type OpenChat } from './pill-model'
import { SyncNotice } from './SyncNotice'

/** The pill sits top right; every composer is below it and to the left. */
const LOOK_AT_COMPOSER = { face: { yaw: -24, pitch: -26 } }

const waitLine = (w: { by: string; file: string }) => `Waiting for ${w.by} to finish ${w.file}`

export const ChatPresencePill = memo(function ChatPresencePill({ open, multi, host }: { open: string; multi: boolean; host: Pick<HostBridge, 'revealFile'> }) {
  const { projects, lockWaits } = useTogether()
  const now = useNow(20_000)
  const chats = useMemo(() => JSON.parse(open) as OpenChat[], [open])
  const [hover, setHover] = useState(false)
  const [pinned, setPinned] = useState(false)
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null)
  const model = pillModel(projects, chats, lockWaits, now)
  if (!model) return null
  const { groups, friends, lead, waiting, trouble } = model
  const shownOpen = hover || pinned
  const enter = () => {
    if (leaving.current) clearTimeout(leaving.current)
    setHover(true)
  }
  const leave = () => {
    leaving.current = setTimeout(() => setHover(false), 120)
  }
  return (
    <div className={cx('absolute right-[18px] z-[25]', multi ? 'top-[46px]' : 'top-[10px]')} onMouseEnter={enter} onMouseLeave={leave} data-together-strip data-together-pill={trouble ? 'trouble' : waiting ? 'waiting' : 'idle'}>
      <button type="button" onClick={() => setPinned((p) => !p)} aria-expanded={shownOpen} className={cx(
          'tg-raise flex h-[32px] max-w-[320px] items-center gap-[8px] rounded-[16px] border bg-pop pr-[12px] text-[12px]',
          friends.length > 0 ? 'pl-[7px]' : 'pl-[12px]',
          trouble ? (trouble.tone === 'bad' ? 'border-err/45 text-err' : 'border-amber/50 text-amber') : 'border-line2 text-fg2'
        )}
      >
        {friends.length > 0 && (
          <span className="flex shrink-0 items-center -space-x-[6px]">
            {friends.slice(0, 3).map((p) => (
              <Avatar key={`${p.id}-${waiting ? 'w' : 'i'}`} person={p} size={22} now={now} tabbable={false} {...(waiting && p.name === waiting.by ? { pose: LOOK_AT_COMPOSER, live: false } : {})} />
            ))}
          </span>
        )}
        {/* A share that needs the user beats everything else on the pill's face: it is the one thing nobody else can fix. */}
        <span className="min-w-0 truncate" data-pill-line>
          {trouble ? trouble.short : waiting ? waitLine(waiting) : lead ? pillLine(lead, now) : ''}
        </span>
      </button>
      {shownOpen && (
        <div className={cx('tg-raise absolute top-[38px] right-0 max-h-[60vh] overflow-y-auto rounded-[12px] border border-line2 bg-pop p-[12px]', trouble ? 'w-[320px]' : 'w-[280px]')} data-pill-card>
          {groups.map((g, n) => {
            const sep = g.project.workspace.includes('\\') ? '\\' : '/'
            return (
              <section key={g.project.workspace} className={cx(n > 0 && 'mt-[12px] border-t border-line2 pt-[12px]')} data-pill-group>
                {groups.length > 1 && <h3 className="mb-[8px] truncate text-[12px] font-medium text-fg3">{projectName(g.project.workspace)}</h3>}
                {g.friends.map((p, i) => (
                  <div key={p.id} className={cx(i > 0 && 'mt-[10px] border-t border-line pt-[10px]')} data-pill-friend={p.name}>
                    <div className="flex items-center gap-[8px]">
                      <Avatar person={p} size={26} now={now} tabbable={false} />
                      <span className="min-w-0 truncate text-[13px] text-fg">{p.name}</span>
                    </div>
                    <p className="mt-[6px] text-[12.5px] leading-[18px] text-fg2" data-pill-doing>
                      {doing(p)}
                    </p>
                    {p.editing && p.editing.length > 0 && (
                      <ul className="mt-[6px] space-y-[3px]" data-pill-files>
                        {p.editing.slice(0, 6).map((f) => (
                          <li key={f} className="flex items-center justify-between gap-[10px] text-[12px] text-fg3">
                            <span className="min-w-0 truncate font-mono" title={f}>
                              {f}
                            </span>
                            <button type="button" className="shrink-0 text-fg2 underline-offset-2 hover:text-fg hover:underline" onClick={() => void host.revealFile?.(`${g.project.workspace}${sep}${f.replace(/\//g, sep)}`)}>
                              open
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
                <SyncNotice project={g.project} compact className={cx(g.friends.length > 0 && 'mt-[10px]')} />
                {/* The notice says it all; the quiet sync line is for when nothing needs the user. */}
                {!syncTrouble(g.project) && (
                  <p className={cx('text-[12px] text-fg4', g.friends.length > 0 && 'mt-[10px] border-t border-line pt-[8px]')} data-pill-sync>
                    {syncWords(g.project, now).text}
                  </p>
                )}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
})

/** Above the composer of the chat whose edit was refused, and only that one. */
export function LockWaitHint({ chat }: { chat: Chat }) {
  const { dirOf } = useController()
  const { projects, lockWaits } = useTogether()
  const now = useNow(20_000)
  const waiting = chatWaiting(projects, dirOf(chat), lockWaits[chat.id], now)
  if (!waiting) return null
  return (
    <p className="mb-[6px] truncate px-[8px] text-[12px] text-fg3" data-lock-hint>
      {waitLine(waiting)}
    </p>
  )
}
