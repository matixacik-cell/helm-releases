/**
 * Connects the window to main's Work together service: keeps the shared-projects
 * snapshot, adds a newly joined folder as a workspace (once: removing it later is the user's
 * choice), opens the Join sheet for helm:// links, and starts the Resolve task through
 * the normal chat flow (same brain, save points, everything).
 */
import { pulledNote } from './people'
import { useEffect, useRef } from 'react'
import type { SharedProject } from '@shared/together'
import { useController } from '../../state/controller'
import { newChat } from '../../state/store'
import { JoinSheet } from './JoinSheet'
import { ShareSheet } from './ShareSheet'
import { ensureWorkspace, openJoinSheet, setSharedProjects, togetherApi, useTogetherSheet } from './store'

const until = async (ok: () => boolean, ms = 3000) => {
  const t0 = Date.now()
  while (!ok() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 16))
  return ok()
}

export function TogetherBridge() {
  const ctl = useController()
  const ref = useRef(ctl)
  ref.current = ctl
  useEffect(() => {
    const api = togetherApi()
    if (!api) return
    let seen: Set<string> | null = null
    const onList = (list: SharedProject[]) => {
      setSharedProjects(list)
      if (!seen) {
        seen = new Set(list.map((p) => p.workspace))
        return
      }
      for (const p of list) {
        if (seen.has(p.workspace)) continue
        seen.add(p.workspace)
        ensureWorkspace(ref.current.state.projects, ref.current.dispatch, p.workspace)
      }
    }
    void api.list().then(onList, () => undefined)
    const offChanged = api.onChanged(onList)
    const offJoin = api.onOpenJoin(({ code }) => openJoinSheet(code))
    const offPulled = api.onPulled(({ workspace, by, files }) => {
      const c = ref.current
      const inFolder = (dir: string | undefined | null) => !!dir && (dir === workspace || dir.startsWith(`${workspace}/`) || dir.startsWith(`${workspace}\\`))
      const ids = Object.values(c.state.chats)
        .filter((chat) => inFolder(c.dirOf(chat)) && chat.timeline.some((i) => i.kind === 'changes' && i.files.some((f) => files.includes(f.path))))
        .map((chat) => chat.id)
      if (ids.length) c.dispatch({ type: 'chat/together-note', ids, text: pulledNote(by, files), noteId: `tg-${Date.now()}` })
    })
    const offChat = api.onStartChat(async (req) => {
      const c = ref.current
      const projectId = ensureWorkspace(c.state.projects, c.dispatch, req.workspace)
      if (!(await until(() => ref.current.state.projects.some((p) => p.id === projectId)))) return
      const s = ref.current.state
      const chat = newChat(projectId, s.draft, req.title, Date.now(), s.settings.models[s.draft.brain])
      ref.current.setUi({ sidebarMode: 'all', query: '', inbox: false, page: null })
      ref.current.dispatch({ type: 'chat/create', chat })
      if (!(await until(() => !!ref.current.state.chats[chat.id]))) return
      void ref.current.send(req.prompt, undefined, { chatId: chat.id })
    })
    void api.takePendingJoin().then((code) => code && openJoinSheet(code), () => undefined)
    return () => {
      offChanged()
      offJoin()
      offPulled()
      offChat()
    }
  }, [])
  return null
}

/** The open Work together sheet, if any. */
export function TogetherSheets() {
  const sheet = useTogetherSheet()
  if (!sheet) return null
  return sheet.kind === 'share' ? <ShareSheet key={sheet.workspace} workspace={sheet.workspace} /> : <JoinSheet key={sheet.code || 'join'} code={sheet.code} />
}
