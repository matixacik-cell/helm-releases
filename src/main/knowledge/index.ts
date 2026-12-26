/**
 * Knowledge bases, main-process entry. `startKnowledge()` wires the store
 * (~/Helm/Knowledge), the tools' control API, the IPC the Knowledge page uses
 * (`helm:knowledge:*`), and the hooks ChatManager calls (tools per chat,
 * restart on attach, citations).
 *
 * For other features (the Repo Wiki): `knowledge.syncFolder({id, name, dir,
 * workspaceDir})` makes / refreshes a base from a folder of markdown, attaches
 * it to a workspace (its chats then find it with knowledge_search) and refreshes
 * the Knowledge page.
 */
import type { IpcMain } from 'electron'
import {
  KNOWLEDGE_ICONS,
  KNOWLEDGE_IPC,
  type KnowledgeAccess,
  type KnowledgeBaseInfo,
  type KnowledgeIcon
} from '@shared/knowledge'
import type { ChatManagerOptions } from '../chat-manager'
import { KnowledgeControlServer } from './control-server'
import { join } from 'node:path'
import { knowledgeBinDir } from './engine-glue'
import { KnowledgeService } from './service'
import { KnowledgeStore } from './store'

export { KnowledgeStore } from './store'
export { KnowledgeService } from './service'

export interface StartKnowledgeOptions {
  ipcMain: IpcMain
  /** ~/Helm/Knowledge (HELM_HOME moves it; shots use a scratch folder). */
  root: string
  /** The unpacked app path (bin tools must be real files). */
  appPath: string
  nodePath: string
  /** The folder a chat works in (ChatManager's start request). */
  dirOf: (chatId: string) => string | undefined
  /** Helm's own profile folder: never saved to a knowledge base by talking. */
  profileDir?: string
  /** Native pickers and Finder; hidden test runs answer these without UI. */
  pickPaths: (mode: 'files' | 'folder') => Promise<string[]>
  reveal: (path: string) => void
  openPath: (path: string) => void
  /** Push the fresh list to the renderer after any change. */
  emit: (bases: KnowledgeBaseInfo[]) => void
}

export interface HelmKnowledge {
  store: KnowledgeStore
  service: KnowledgeService
  /** For ChatManagerOptions.knowledge. */
  chatHooks: NonNullable<ChatManagerOptions['knowledge']>
  /** Make or refresh a base from a folder of markdown (.md/.txt) and attach it to a workspace (Repo Wiki). */
  syncFolder(o: Parameters<KnowledgeStore['syncFolder']>[0]): Promise<KnowledgeBaseInfo>
  /** Delete a base made with syncFolder (no-op when it is gone). */
  removeFolder(id: string): void
  stop(): Promise<void>
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const icon = (v: unknown): KnowledgeIcon | undefined => (KNOWLEDGE_ICONS.includes(v as KnowledgeIcon) ? (v as KnowledgeIcon) : undefined)

export async function startKnowledge(o: StartKnowledgeOptions): Promise<HelmKnowledge> {
  const store = new KnowledgeStore({ root: o.root, workerFile: join(knowledgeBinDir(o.appPath), 'index-worker.mjs') })
  const service = new KnowledgeService({ store, dirOf: o.dirOf, blockedRoots: o.profileDir ? [o.profileDir, o.root] : [o.root], onChanged: () => o.emit(store.list()) })
  const server = new KnowledgeControlServer(service)
  const info = await server.start()
  const tools: Omit<KnowledgeAccess, 'bases'> = { url: info.url, token: info.token, binDir: knowledgeBinDir(o.appPath), nodePath: o.nodePath }

  const changed = <T>(r: T): T => {
    o.emit(store.list())
    return r
  }
  // Edits the user made in Finder since last time (in the background; the page refreshes when done).
  void store
    .rescanAll()
    .then((c) => c && o.emit(store.list()))
    .catch(() => undefined)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handlers: Record<string, (arg: any) => unknown> = {
    [KNOWLEDGE_IPC.list]: () => store.list(),
    [KNOWLEDGE_IPC.create]: (a) => changed(store.create(str(obj(a).name), icon(obj(a).icon))),
    [KNOWLEDGE_IPC.update]: (a) => {
      const x = obj(a)
      const ic = icon(x.icon)
      return changed(store.update(str(x.id), { ...(typeof x.name === 'string' ? { name: x.name } : {}), ...(ic ? { icon: ic } : {}) }))
    },
    [KNOWLEDGE_IPC.remove]: (id) => changed(store.remove(str(id))),
    [KNOWLEDGE_IPC.addPaths]: async (a) => {
      const paths = Array.isArray(obj(a).paths) ? (obj(a).paths as unknown[]).filter((p): p is string => typeof p === 'string') : []
      return changed(await store.addPaths(str(obj(a).id), paths))
    },
    [KNOWLEDGE_IPC.addUrl]: async (a) => changed(await store.addUrl(str(obj(a).id), str(obj(a).url))),
    [KNOWLEDGE_IPC.addNote]: async (a) => changed(await store.addNote(str(obj(a).id), str(obj(a).title), str(obj(a).text))),
    [KNOWLEDGE_IPC.removeSource]: (a) => changed(store.removeSource(str(obj(a).id), str(obj(a).sourceId))),
    [KNOWLEDGE_IPC.preview]: (a) => store.preview(str(obj(a).id), str(obj(a).sourceId)),
    [KNOWLEDGE_IPC.attachWorkspace]: (a) => changed(store.attachWorkspace(str(obj(a).id), str(obj(a).dir), obj(a).on === true)),
    [KNOWLEDGE_IPC.attachChat]: (a) => changed(store.attachChat(str(obj(a).id), str(obj(a).chatId), obj(a).on === true)),
    [KNOWLEDGE_IPC.search]: (a) => {
      const ids = Array.isArray(obj(a).ids) ? (obj(a).ids as unknown[]).filter((x): x is string => typeof x === 'string') : store.list().map((b) => b.id)
      return store.search(str(obj(a).query), ids, 20)
    },
    [KNOWLEDGE_IPC.reveal]: (a) => {
      const x = obj(a)
      const b = store.get(str(x.id))
      const file = x.sourceId ? store.fileOf(b.id, str(x.sourceId)) : null
      o.reveal(file ?? b.dir)
    },
    [KNOWLEDGE_IPC.openSource]: (a) => {
      const file = store.fileOf(str(obj(a).base), str(obj(a).path))
      if (!file) throw new Error('That source is gone.')
      o.openPath(file)
    },
    [KNOWLEDGE_IPC.pick]: (mode) => o.pickPaths(mode === 'folder' ? 'folder' : 'files')
  }
  for (const [channel, fn] of Object.entries(handlers)) o.ipcMain.handle(channel, (_e, arg: unknown) => fn(arg))

  return {
    store,
    service,
    chatHooks: {
      access: (chatId, dir, add) => service.access(chatId, dir, tools, add),
      key: (chatId, dir) => service.key(chatId, dir),
      citations: (chatId) => service.takeCitations(chatId)
    },
    syncFolder: async (x) => changed(await store.syncFolder(x)),
    removeFolder: (id) => {
      if (store.list().some((b) => b.id === id)) changed(store.remove(id))
    },
    stop: async () => {
      for (const channel of Object.keys(handlers)) o.ipcMain.removeHandler(channel)
      await server.stop()
      store.close()
    }
  }
}
