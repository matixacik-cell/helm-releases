/** The set-up chat's own parts: the steps under its last message, and the way back to the page while no AI is there. */
import { useEffect, useRef } from 'react'
import { useController } from '../../state/controller'
import type { Chat } from '../../types'
import { Button } from '../settings/ui'
import { changeWelcome, useWelcome, type Answer } from './draft'
import { answer, answerLabel, offered, tellConnected } from './setup-chat'
import { KeyField, LIST, SourceRow } from './SourceRow'
import { connectedSources, foundKeys, keyMaker, sourceLook, useScan } from './sources'

export function SetupActions({ chat }: { chat: Chat }) {
  const ctl = useController()
  const draft = useWelcome()
  const setup = draft?.chat?.id === chat.id ? draft.chat : undefined
  const scan = useScan()
  const live = useRef(ctl)
  live.current = ctl
  const connected = connectedSources(ctl.brains)
  const found = foundKeys(scan).filter((s) => !connected.includes(s))
  // Never into the middle of an answer that is still being written.
  useEffect(() => {
    if (draft && setup && ctl.brains && !chat.running) tellConnected(live.current, draft, setup, chat, found)
  }, [connected.join(), chat.running, setup?.known.join(), !ctl.brains])
  if (!setup || chat.running) return null
  const ai = setup.known.length > 0
  const rows = ai ? offered(chat, setup, connected, found) : setup.rows.filter((s) => !connected.includes(s))
  const click = (a: Answer) => (a === 'done' ? changeWelcome({ step: 'hero' }) : answer(ctl, setup, a))
  const field = setup.keyFor
  const maker = field && field !== 'any' ? keyMaker(field) : undefined
  return (
    <div className="card-enter mt-[14px] max-w-[460px] px-[8px]" data-setup-actions>
      {field ? (
        <div className={`${LIST} p-[12px]`}>
          {maker && <p className="mb-[8px] text-[14.5px] font-medium text-fg">{sourceLook(field as `key:${typeof maker}`).name}</p>}
          <KeyField maker={maker} />
        </div>
      ) : rows.length > 0 && <div className={LIST}>{rows.map((id, i) => <SourceRow key={id} id={id} lead={i === 0 && !found.includes(id)} />)}</div>}
      <div className="mt-[10px] flex flex-wrap gap-[8px]">
        {setup.answers.map((a) => <Button key={a} onClick={() => click(a)} data-setup-answer={a}>{answerLabel(a)}</Button>)}
      </div>
    </div>
  )
}

/** No AI is connected: nothing could answer a typed message, so there is no message box until the first one is. */
export function SetupByHand() {
  return <div className="flex justify-center pt-[10px] pb-[24px]" data-setup-by-hand><Button tone="ghost" onClick={() => changeWelcome({ step: 'connect' })}>Connect by hand</Button></div>
}
