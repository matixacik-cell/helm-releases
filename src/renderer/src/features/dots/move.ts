import { DOT_CHAT_PREFIX } from '@shared/dots'
import type { useController } from '../../state/controller'
import { dotsRemoteApi, setRemoteStatus } from './remote'

/** Move this computer's Heroes to their own computer: chats, notes and schedules. Their folders stay here. */
export async function moveHeroesThere(ctl: ReturnType<typeof useController>): Promise<{ moved: number; skipped: number }> {
  const api = dotsRemoteApi()
  if (!api) return { moved: 0, skipped: 0 }
  const chats = Object.values(ctl.state.chats).filter((c) => c.id.startsWith(DOT_CHAT_PREFIX) && !c.remote)
  const r = await api.move(chats)
  // They arrived: this computer's copies of their chats go.
  for (const c of chats) ctl.deleteChat(c.id)
  setRemoteStatus(await api.status())
  return r
}
