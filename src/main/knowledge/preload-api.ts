/**
 * Builds `window.helm.knowledge` for the preload script (one line in
 * src/preload/index.ts, `knowledge: HelmKnowledgeApi` in HelmApi).
 */
import type { IpcRenderer, IpcRendererEvent } from 'electron'
import { KNOWLEDGE_IPC, type HelmKnowledgeApi, type KnowledgeBaseInfo } from '../../shared/knowledge'

export function createKnowledgePreloadApi(ipc: IpcRenderer): HelmKnowledgeApi {
  const K = KNOWLEDGE_IPC
  return {
    list: () => ipc.invoke(K.list),
    create: (name, icon) => ipc.invoke(K.create, { name, icon }),
    update: (id, patch) => ipc.invoke(K.update, { id, ...patch }),
    remove: (id) => ipc.invoke(K.remove, id),
    addPaths: (id, paths) => ipc.invoke(K.addPaths, { id, paths }),
    addUrl: (id, url) => ipc.invoke(K.addUrl, { id, url }),
    addNote: (id, title, text) => ipc.invoke(K.addNote, { id, title, text }),
    removeSource: (id, sourceId) => ipc.invoke(K.removeSource, { id, sourceId }),
    preview: (id, sourceId) => ipc.invoke(K.preview, { id, sourceId }),
    attachWorkspace: (id, dir, on) => ipc.invoke(K.attachWorkspace, { id, dir, on }),
    attachChat: (id, chatId, on) => ipc.invoke(K.attachChat, { id, chatId, on }),
    search: (query, ids) => ipc.invoke(K.search, { query, ...(ids ? { ids } : {}) }),
    reveal: (id, sourceId) => ipc.invoke(K.reveal, { id, ...(sourceId ? { sourceId } : {}) }),
    openSource: (base, path) => ipc.invoke(K.openSource, { base, path }),
    pick: (mode) => ipc.invoke(K.pick, mode),
    onChanged: (listener) => {
      const handler = (_e: IpcRendererEvent, bases: KnowledgeBaseInfo[]) => listener(bases)
      ipc.on(K.changed, handler)
      return () => {
        ipc.removeListener(K.changed, handler)
      }
    }
  }
}
