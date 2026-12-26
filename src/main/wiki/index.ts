/**
 * Repo Wiki in the app: the service, its writers' own ChatManager, IPC
 * (`helm:wiki:*`) and Auto Update's clock (when Helm gets focus, and every
 * few minutes while it runs).
 */
import { existsSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import type { IpcMain } from 'electron'
import { ChatManager, type EngineLookup } from '../chat-manager'
import { WIKI_IPC, type WikiBrain, type WikiEvent, type WikiGenerateRequest, type WikiOptions } from '@shared/wiki'
import { BRAINS, type BrainId } from '@shared/engine'
import { WIKI_LANGUAGES } from '@shared/wiki'
import type { WikiKnowledge } from './knowledge-adapter'
import { insideWorkspace } from './scanner'
import { WikiService } from './service'
import { ChatWriters } from './writers'

export const AUTO_UPDATE_EVERY_MS = 5 * 60_000
/** Focus checks at most this often. */
const FOCUS_MIN_GAP_MS = 60_000

export interface StartWikiOptions {
  ipcMain: IpcMain
  getEngine: EngineLookup
  /** ~/Helm/Wiki */
  root: () => string
  /** The user's instructions (the writers get the same starter note as every chat). */
  instructions?: () => string | undefined
  emit: (e: WikiEvent) => void
  /** Show a file in Finder / Explorer (hidden runs only record it). */
  reveal: (path: string) => Promise<void> | void
  /** Open a folder (Helm's copy of the wiki). */
  openFolder: (path: string) => Promise<void> | void
  /** Knowledge search for Citation (`knowledgeAdapter` over helm-knowledge). */
  knowledge: WikiKnowledge
  /** Called on window focus (index.ts wires app's browser-window-focus). */
  onFocus?: (listener: () => void) => void
  /** No Auto Update clock (shots). */
  noClock?: boolean
}

export interface HelmWiki {
  service: WikiService
  writers: ChatWriters
  knowledge: WikiKnowledge
  stop(): Promise<void>
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

function dirArg(v: unknown): string {
  const d = str((v as { dir?: unknown } | null)?.dir ?? v)
  if (!d || !isAbsolute(d)) throw new Error('Pick a workspace folder first.')
  return normalize(d)
}

function brainArg(v: unknown): WikiBrain {
  const b = (v ?? {}) as Partial<WikiBrain>
  const brain = BRAINS.some((x) => x.id === b.brain) ? (b.brain as BrainId) : 'claude'
  return { brain, ...(typeof b.model === 'string' && b.model ? { model: b.model } : {}), ...(typeof b.effort === 'string' && b.effort ? { effort: b.effort } : {}) }
}

export function startWiki(o: StartWikiOptions): HelmWiki {
  let writers: ChatWriters | null = null
  // The writers' own chats: never shown in the sidebar, never save points, never the browser.
  const chats = new ChatManager(o.getEngine, (e) => writers?.observe(e), { ...(o.instructions ? { instructions: o.instructions } : {}) })
  writers = new ChatWriters(chats)
  const knowledge = o.knowledge
  const service = new WikiService({ root: o.root, writer: writers, knowledge, emit: o.emit })

  const h = o.ipcMain
  h.handle(WIKI_IPC.get, (_e, a) => service.get(dirArg(a)))
  h.handle(WIKI_IPC.list, () => service.list())
  h.handle(WIKI_IPC.estimate, (_e, a) => {
    const lang = str((a as { language?: unknown })?.language)
    return service.estimate(dirArg(a), WIKI_LANGUAGES.some((l) => l.id === lang) ? (lang as 'en' | 'sk') : 'en')
  })
  h.handle(WIKI_IPC.generate, (_e, a: WikiGenerateRequest) => {
    const lang = WIKI_LANGUAGES.some((l) => l.id === a?.language) ? a.language : 'en'
    return service.generate({ dir: dirArg(a), language: lang, options: (a?.options ?? {}) as WikiOptions, brain: brainArg(a?.brain) })
  })
  h.handle(WIKI_IPC.regeneratePage, (_e, a) => service.regeneratePage(dirArg(a), str((a as { pageId?: unknown })?.pageId)))
  h.handle(WIKI_IPC.update, (_e, a) => service.update(dirArg(a)))
  h.handle(WIKI_IPC.cancel, (_e, a) => service.cancel(dirArg(a)))
  h.handle(WIKI_IPC.page, (_e, a) => service.page(dirArg(a), str((a as { pageId?: unknown })?.pageId)))
  h.handle(WIKI_IPC.setOptions, (_e, a) => service.setOptions(dirArg(a), ((a as { options?: unknown })?.options ?? {}) as Partial<WikiOptions>))
  h.handle(WIKI_IPC.search, (_e, a) => service.search(dirArg(a), str((a as { query?: unknown })?.query).slice(0, 200)))
  h.handle(WIKI_IPC.exportNow, (_e, a) => service.exportNow(dirArg(a)))
  h.handle(WIKI_IPC.revealFile, async (_e, a) => {
    const dir = dirArg(a)
    const rel = str((a as { path?: unknown })?.path).replace(/^\.\//, '')
    if (!rel || isAbsolute(rel) || !insideWorkspace(dir, rel)) throw new Error('That file is not in this workspace.')
    const abs = join(dir, rel)
    if (!existsSync(abs)) throw new Error('That file is gone (it may have been moved since the wiki was written).')
    await o.reveal(abs)
  })
  h.handle(WIKI_IPC.revealWiki, async (_e, a) => {
    const folder = service.store.folder(dirArg(a))
    if (!existsSync(folder)) throw new Error('This wiki has not been written yet.')
    await o.openFolder(folder)
  })

  // Auto Update: on focus (at most once a minute) and every few minutes.
  let last = 0
  let ticking = false
  const tick = () => {
    if (ticking) return
    ticking = true
    last = Date.now()
    void service.autoTick().finally(() => (ticking = false))
  }
  const timer = o.noClock ? null : setInterval(tick, AUTO_UPDATE_EVERY_MS)
  timer?.unref?.()
  o.onFocus?.(() => {
    if (!o.noClock && Date.now() - last > FOCUS_MIN_GAP_MS) tick()
  })

  return {
    service,
    writers,
    knowledge,
    async stop() {
      if (timer) clearInterval(timer)
      await service.stopAll()
      await chats.disposeAll()
    }
  }
}
