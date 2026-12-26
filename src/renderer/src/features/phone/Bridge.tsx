/**
 * Connects the user's paired phones to the app (Settings > Phone): main's phone messages into the
 * publisher (./publisher.ts), the chats and dots out. What the phone does goes through the same
 * paths as the user's clicks here: send / queue / steer, Allow / Deny, the model picker, Stop, a new
 * chat, Ask for approval / Bypass permissions, a dot's setup cards and asks, its memory.
 */
import { useEffect, useRef } from 'react'
import { BRAIN_READY, nearestEffort, normalizeChoice, parseEffort } from '@shared/models'
import type { TurnRequest } from '@shared/ipc'
import { planChatsOnly } from '@shared/api-key-providers'
import { billsKey, planOf } from '@shared/providers'
import { useController } from '../../state/controller'
import { dotIdOfChat, dotChatId } from '@shared/dots'
import { canArchive, choiceOf, isArchived, isDotChat, newConversation, newDotChat, type AppState } from '../../state/store'
import type { Project } from '../../types'
import { findWorkspace } from '../../lib/add-workspace'
import { noProjectNote, projectInText } from './pick-project'
import { projectFromPath } from '../../state/controller'
import { dotsRemoteApi } from '../dots/remote'
import { setupChoice } from '../dots/choices'
import { createDotFromPhone, dotsApi, dotsState, realDot, reportSetupAnswers, saveLook, sendToDot, setPinned, useDots } from '../dots/store'
import { avatarLook, type AvatarLook } from '@shared/avatar'
import { useTogether } from '../together/api'
import { sitesApi } from '../sites/api'
import { phoneApi } from './api'
import { currentCard, phoneDot, phoneOptions } from './dots'
import { PhonePublisher } from './publisher'
import { DOT_NAME } from '@shared/edition'

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

const changesApi = (): { diff(req: TurnRequest): Promise<string> } | null =>
  (
    window as unknown as {
      helm?: { changes?: { diff(req: TurnRequest): Promise<string> } }
    }
  ).helm?.changes ?? null

/** The user's workspaces, the one with the newest chat first. */
function newestProjects(s: AppState): Project[] {
  const last = new Map<string, number>()
  for (const c of Object.values(s.chats)) if (c.projectId) last.set(c.projectId, Math.max(last.get(c.projectId) ?? 0, c.updatedAt))
  return [...s.projects].sort((a, b) => (last.get(b.id) ?? 0) - (last.get(a.id) ?? 0))
}

export function PhoneBridge() {
  const ctl = useController()
  const ref = useRef(ctl)
  ref.current = ctl
  // The user's character as the Mac draws it (Avatar.tsx): the user's pick, else the default from the user's id.
  const { meId } = useTogether()
  const meRef = useRef(meId)
  meRef.current = meId
  const pub = useRef<PhonePublisher | null>(null)
  const host = useRef<string | null>(null)

  useEffect(() => {
    const api = phoneApi()
    if (!api) return
    /** Chats a phone message is starting right now (their `running` shows a render later). */
    const starting = new Set<string>()
    /** A folder as a workspace, as the controller's openFolder adds it (the one already open on it, if any). */
    const addWorkspace = (abs: string): string => {
      const c = ref.current
      const existing = findWorkspace(c.state.projects, abs)
      if (existing) return existing.id
      const p = projectFromPath(abs)
      c.dispatch({ type: 'project/add', project: { ...p, icon: { kind: 'folder', color: p.color } } })
      return p.id
    }
    const publisher = new PhonePublisher({
      send: (device, msg) => api.send({ device, msg }),
      chats: () =>
        Object.values(ref.current.state.chats)
          .filter((c) => !isArchived(c) && !isDotChat(c))
          .sort((a, b) => (a.pinned === b.pinned ? b.updatedAt - a.updatedAt : a.pinned ? -1 : 1)),
      workspaceOf: (chat) => (chat.projectId ? (ref.current.state.projects.find((p) => p.id === chat.projectId)?.name ?? '') : ''),
      choiceOf: (chat) => choiceOf(ref.current.state, chat),
      hasDir: (chat) => !!ref.current.dirOf(chat),
      prompt: (chat, text, steer, attachments) => {
        const c = ref.current
        const now = c.state.chats[chat.id]
        if (!now) return
        if (now.running || starting.has(chat.id)) {
          if (steer && now.running) void c.steer(text, attachments, { chatId: chat.id })
          else
            c.dispatch({
              type: 'queue/add',
              id: chat.id,
              item: {
                id: `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
                text,
                ...(attachments ? { attachments } : {})
              }
            })
          return
        }
        starting.add(chat.id)
        void c.send(text, attachments, { chatId: chat.id }).finally(() => starting.delete(chat.id))
      },
      respond: (chat, request, allow) => {
        const now = ref.current.state.chats[chat.id]
        if (!now?.timeline.some((i) => i.kind === 'approval' && i.id === request && i.state === 'waiting')) return false
        ref.current.respond(chat.id, request, allow)
        return true
      },
      setModel: (chat, brain, model) => {
        if (!BRAIN_READY[brain]) return 'That AI is not set up on this Mac.'
        if (normalizeChoice(brain, { model }).model !== model) return 'Tinihero on this Mac does not know that model.'
        // A Dot's model is the Dot's own: saved with it, its chat follows. A key needs the user's pick on the computer.
        const dot = dotIdOfChat(chat.id)
        const plan = planOf(model)
        // A plan key needs his pick on the computer; Kimi's login is a normal subscription in a chat.
        if (plan && (dot || brain === 'deepseek')) return dot ? `${planChatsOnly(plan)} Choose another model for this ${DOT_NAME.Dot}.` : 'That model runs on your monthly plan. Choose it in this chat on your computer.'
        if (dot) {
          if (brain === 'deepseek' && billsKey(ref.current.brains, model)) return `That model bills your API key. Choose it on your computer, in this ${DOT_NAME.Dot}’s details.`
          void dotsApi()?.update({ id: dot, brain, model }).catch((e: unknown) => ref.current.showToast(why(e)))
          return null
        }
        ref.current.dispatch({
          type: 'chat/set-model',
          id: chat.id,
          brain,
          model
        })
        return null
      },
      setEffort: (chat, effort) => {
        const now = ref.current.state.chats[chat.id] ?? chat
        const cur = choiceOf(ref.current.state, now)
        const level = parseEffort(now.brain, effort, cur.model)
        if (!level) return 'That model has no such effort level.'
        ref.current.dispatch({ type: 'chat/set-effort', id: chat.id, effort: level })
        const dot = dotIdOfChat(chat.id)
        if (dot) void dotsApi()?.update({ id: dot, effort: level }).catch(() => undefined)
        return null
      },
      stop: (chat) => ref.current.stopGoal(chat.id),
      diff: async (chat, turn, path) => {
        const dir = ref.current.dirOf(chat)
        const changes = changesApi()
        if (!dir || !changes) return null
        return changes.diff({
          dir,
          chatId: chat.id,
          turnId: turn,
          ...(path ? { path } : {})
        })
      },
      // The chat's dev server on this Mac (started if needed, only on this Mac), reached through
      // Helm on the Tailscale address (main's preview proxy): no firewall or "listen on the
      // network" flag of the dev server is in the way.
      preview: async (chat, device) => {
        const dir = ref.current.dirOf(chat)
        const sites = sitesApi()
        if (!dir || !sites) return { why: 'This chat has no folder, so there is no website to preview.' }
        if (!host.current) return { why: 'Tinihero is not reachable from your phone right now.' }
        let run
        try {
          run = await sites.start({ dir, phone: false })
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          if (/no website/i.test(msg)) return { why: "There is no website in this chat's folder yet. Ask Tinihero to make one, then try again." }
          return { why: msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
        }
        if (run.status === 'failed' || !run.port) return { why: run.error ? `The site did not start: ${run.error}` : 'The site did not start.' }
        const url = await api.previewUrl({ device, port: run.port })
        return url ? { url } : { why: 'Tinihero is not reachable from your phone right now.' }
      },
      workspaces: () => newestProjects(ref.current.state).map((p) => ({ id: p.id, name: p.name.slice(0, 120) })),
      newChat: (req) => {
        const c = ref.current
        const s = c.state
        if (req.workspace && !s.projects.some((p) => p.id === req.workspace)) return { why: 'That folder is not in Tinihero on this Mac any more.' }
        if (!BRAIN_READY[req.brain]) return { why: 'That AI is not set up on this Mac.' }
        const effort = req.effort || (s.settings.general.effort && nearestEffort(req.brain, s.settings.general.effort, req.model))
        const choice = normalizeChoice(req.brain, { model: req.model, ...(effort ? { effort } : {}) })
        if (choice.model !== req.model) return { why: 'Tinihero on this Mac does not know that model.' }
        // Home on the phone picks no folder: the project named in the user's words, else none, and the AI
        // gets the user's projects once to work it out (or ask the user once).
        let workspace = req.workspace ?? null
        let note: string | null = null
        if (!workspace) {
          const projects = newestProjects(s)
          workspace = projectInText(req.text, projects)
          if (!workspace) note = noProjectNote(projects)
        }
        const made = newConversation(workspace, { ...s.draft, brain: req.brain }, choice)
        const chat = note ? { ...made, pendingNote: note } : made
        starting.add(chat.id)
        void c.send(req.text, req.attachments, { chatId: chat.id, create: chat, openCreatedChat: true })
          .finally(() => starting.delete(chat.id))
        return { chat: chat.id }
      },
      allowImages: (refs) => void api.images(refs),
      dots: () => (dotsState().real ?? []).map((v) => phoneDot(v, ref.current.state.chats[dotChatId(v.id)])),
      me: () => {
        const p = ref.current.state.settings.profile
        const look = avatarLook({ id: meRef.current || 'me', color: p.avatarColor, shape: p.avatarShape, character: p.avatarCharacter })
        return { name: (p.name || 'You').slice(0, 60), look: { color: look.color, shape: look.shape, ...(look.character ? { character: look.character } : {}) } }
      },
      dotChats: () => Object.values(ref.current.state.chats).filter((c) => {
        const dot = dotIdOfChat(c.id)
        return dot && realDot(dot) && !isArchived(c)
      }),
      dotName: (chatId) => {
        const dot = dotIdOfChat(chatId)
        return dot ? (realDot(dot)?.name ?? '') : undefined
      },
      chatMenu: (chat, act) => {
        const c = ref.current
        if ('pin' in act) c.dispatch({ type: 'chat/pin', id: chat.id, pinned: act.pin })
        else if ('rename' in act) c.dispatch({ type: 'chat/rename', id: chat.id, title: act.rename.slice(0, 200) })
        else {
          if (!canArchive(chat)) return 'This chat cannot be archived while it works or waits for you.'
          c.archiveChat(chat.id)
        }
        return null
      },
      folders: async (path) => {
        const r = await api.folders(path)
        if ('why' in r) return r
        const projects = ref.current.state.projects
        return {
          path: r.path,
          ...(r.up !== undefined ? { up: r.up } : {}),
          folders: r.folders.map(({ abs, ...f }) => {
            const ws = findWorkspace(projects, abs)
            return ws ? { ...f, project: ws.id } : f
          })
        }
      },
      addProject: async (path) => {
        const abs = await api.resolveFolder(path)
        if (!abs) return { why: 'That folder is not on this Mac.' }
        return { workspace: addWorkspace(abs) }
      },
      newProject: async (name) => {
        const r = await api.newFolder(name)
        return 'why' in r ? r : { workspace: addWorkspace(r.abs) }
      },
      setAccess: (chat, access) => {
        ref.current.dispatch({ type: 'chat/set-access', id: chat.id, access })
        return null
      },
      dotSay: (dot, text, attachments) => {
        if (!realDot(dot)) return `That ${DOT_NAME.dot} is not on this Mac any more.`
        sendToDot(dot, text, undefined, attachments)
        return null
      },
      callCheckpoint: (dot, device, checkpoint, at) => {
        const c = ref.current
        const id = dotChatId(dot)
        const chat = c.state.chats[id]
        const v = realDot(dot)
        if (!v || chat?.remote || (chat && isArchived(chat))) return `Open the call on the computer that runs this ${DOT_NAME.dot}.`
        c.dispatch({ type: 'chat/dot-call', id, checkpoint, device, at, ...(chat ? {} : { create: newDotChat(v) }) })
        return null
      },
      sendCallTurn: async (chat, text) => {
        await ref.current.send(text, undefined, { chatId: chat.id })
      },
      // The same as Create in the New dot sheet here: the interview runs on the AI picked for new chats.
      newDot: async (name, look) => {
        try {
          const s = ref.current.state
          const brain = s.draft.brain
          const plan = planOf(s.settings.models[brain].model)
          if (plan) return { why: `${planChatsOnly(plan)} Make this ${DOT_NAME.Dot} on your computer and choose its AI there.` }
          if (brain === 'deepseek' && billsKey(ref.current.brains, s.settings.models[brain].model)) return { why: `Your model for new chats bills your API key. Make this ${DOT_NAME.Dot} on your computer and choose its AI there.` }
          return { dot: await createDotFromPhone(name.slice(0, 32), look as AvatarLook, { brain, ...s.settings.models[brain] }) }
        } catch (e) {
          return { why: why(e) }
        }
      },
      // The same as Pin to top / Unpin on the Dots home here.
      dotPin: async (dot, pinned) => {
        if (!realDot(dot)) return `That ${DOT_NAME.dot} is not on this Mac any more.`
        try {
          await setPinned(dot, pinned)
          return null
        } catch (e) {
          return why(e)
        }
      },
      dotMenu: async (dot, action) => {
        const api = dotsApi()
        if (!api || !realDot(dot)) return action.kind === 'remove' ? null : `That ${DOT_NAME.dot} is not on this Mac any more.`
        const id = dotChatId(dot)
        const c = ref.current
        const chat = c.state.chats[id]
        switch (action.kind) {
          case 'group': await api.update({ id: dot, group: action.group }); break
          case 'hidden': await api.update({ id: dot, hidden: action.hidden }); break
          case 'rename': await api.update({ id: dot, name: action.name }); break
          case 'primary': await api.update({ id: dot, primary: true }); break
          case 'initiative': await api.apply({ dotId: dot, initiative: action.item, action: action.action }); break
          case 'remove': await api.remove(dot); break
          case 'unread':
          case 'react': {
            if (!chat) return 'That conversation is no longer available.'
            if (chat.remote) {
              const remote = dotsRemoteApi()
              if (!remote) return `Your ${DOT_NAME.dots} computer is not connected.`
              return await remote.call('chatMenu', [dot, action]) as string | null
            }
            if (action.kind === 'unread') {
              c.dispatch({ type: action.unread ? 'chat/mark-unread' : 'chat/mark-done', id })
            } else {
              if (!chat.timeline.some((it) => it.id === action.item && it.kind === 'text' && it.done)) return 'That message is no longer available.'
              c.dispatch({ type: 'chat/dot-react', id, item: action.item, emoji: action.emoji })
            }
            break
          }
        }
        return null
      },
      // The same as Save in the dot's Customize sheet here (features/dots/EditLookSheet.tsx).
      dotLook: async (dot, look, name) => {
        const d = realDot(dot)
        if (!d) return `That ${DOT_NAME.dot} is not on this Mac any more.`
        try {
          await saveLook(dot, name?.trim() || d.name, look as AvatarLook)
          return null
        } catch (e) {
          return why(e)
        }
      },
      // The same as a click on the card here (features/dots/SetupProposal.tsx SetupQuestion).
      pick: async (chat, itemId, index, answer) => {
        const dotId = dotIdOfChat(chat.id)
        const v = dotId ? realDot(dotId) : undefined
        const item = chat.timeline.find((i) => i.kind === 'dot-setup' && i.id === itemId)
        if (!dotId || !v || !item || item.kind !== 'dot-setup') return 'That card is gone.'
        if (currentCard(item) !== index) return 'That card is already answered.'
        const card = item.proposal.cards[index]!
        const say = (a: string, sent = false) => ref.current.dispatch({ type: 'chat/dot-setup-answer', id: chat.id, itemId, index, answer: a, ...(sent ? { sent } : {}) })
        if ('text' in answer) {
          // Something else: a question's answer goes to the dot now; on a setup card it is told with the rest.
          if (card.kind === 'question') {
            say(answer.text, true)
            sendToDot(dotId, answer.text)
          } else say(`say:${answer.text}`)
          return null
        }
        const act = phoneOptions(setupChoice(card, v.name))[answer.option]?.act
        if (!act) return 'There is no such answer.'
        if (act.do === 'say') {
          say(act.text, true)
          sendToDot(dotId, act.text)
        } else if (act.do === 'no') say('no')
        else if (act.do === 'yes') {
          const dots = dotsApi()
          if (!dots) return `${DOT_NAME.Dots} are not on this Mac.`
          try {
            const r = await dots.apply({ dotId, card: act.card ?? card })
            say(r.missing ? 'missing' : 'yes')
          } catch (e) {
            return why(e)
          }
        } else return 'Pick that one on your Mac.'
        return null
      },
      change: (chat, request, text) => {
        const now = ref.current.state.chats[chat.id]
        const card = now?.timeline.find((i) => i.kind === 'approval' && i.id === request && i.state === 'waiting')
        const dotId = dotIdOfChat(chat.id)
        if (!card || card.kind !== 'approval' || !dotId) return false
        ref.current.respond(chat.id, request, false)
        // The user's words go to the dot (they run once its turn is over), like Make changes here.
        sendToDot(dotId, `(Not done: "${card.title}") ${text}`)
        return true
      },
      dotsPairTarget: async () => {
        const api = dotsRemoteApi()
        if (!api) throw new Error('Open the updated Tinihero app on your Mac.')
        return api.pairTarget()
      },
      notes: async (dot) => (realDot(dot) ? ((await dotsApi()?.notes(dot)) ?? null) : null),
      saveNote: async (dot, file, text) => {
        const dots = dotsApi()
        if (!dots || !realDot(dot)) return { why: `That ${DOT_NAME.dot} is not on this Mac any more.` }
        try {
          return { notes: await dots.saveNote(dot, file, text) }
        } catch (e) {
          return { why: why(e) }
        }
      }
    })
    pub.current = publisher
    const apply = (s: Awaited<ReturnType<typeof api.status>>) => {
      host.current = s.state === 'on' ? (s.host ?? null) : null
      publisher.setOnline(s.devices.filter((d) => d.online).map((d) => d.id))
    }
    const offStatus = api.onStatus(apply)
    const offMsg = api.onMessage(({ device, msg }) => publisher.onMessage(device, msg))
    void api.status().then(apply)
    return () => {
      offStatus()
      offMsg()
      publisher.stop()
      pub.current = null
    }
  }, [])

  const { chats, projects } = ctl.state
  const models = ctl.state.settings.models
  const dots = useDots().real
  useEffect(() => pub.current?.changed(), [chats, projects, models, dots])
  return null
}
