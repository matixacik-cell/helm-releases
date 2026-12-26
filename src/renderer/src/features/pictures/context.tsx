/**
 * The picture viewer for one chat (ChatView wraps its rows in this). Any picture in the chat
 * opens it with `usePictureOpener(key)`; the arrows step through every picture of that chat
 * (`chatPictures`). Outside a chat (the task monitor, the Together page) there is no viewer
 * and the opener is null, so those places keep their own click.
 */
import { createContext, use, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Chat } from '../../types'
import { visibleItems } from '../../lib/chat-window'
import { chatPictures, type ChatPicture } from './chat-pictures'
import { PictureViewer } from './Viewer'

interface Opener {
  open: (key: string, from: HTMLElement | null) => void
}

const Ctx = createContext<Opener | null>(null)

interface Open {
  pictures: ChatPicture[]
  index: number
  from: HTMLElement | null
  root: ParentNode
}

export function PictureViewerProvider({ chat, children }: { chat: Chat; children: ReactNode }) {
  const chatRef = useRef(chat)
  chatRef.current = chat
  const [open, setOpen] = useState<Open | null>(null)
  const api = useMemo<Opener>(
    () => ({
      open: (key, from) => {
        const pictures = chatPictures(visibleItems(chatRef.current))
        const index = pictures.findIndex((p) => p.key === key)
        if (index < 0) return
        setOpen({ pictures, index, from, root: from?.closest('[data-chat-id]') ?? document })
      }
    }),
    []
  )
  return (
    <Ctx value={api}>
      {children}
      {open && createPortal(<PictureViewer pictures={open.pictures} start={open.index} from={open.from} root={open.root} onClosed={() => setOpen(null)} />, document.body)}
    </Ctx>
  )
}

/** Click handler that opens the viewer at this picture; null outside a chat. */
export function usePictureOpener(key: string): ((e: { currentTarget: HTMLElement }) => void) | null {
  const ctx = use(Ctx)
  return useMemo(() => (ctx ? (e: { currentTarget: HTMLElement }) => ctx.open(key, e.currentTarget) : null), [ctx, key])
}
