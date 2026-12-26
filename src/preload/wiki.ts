/**
 * `window.helm.wiki`: the Repo Wiki's IPC (src/shared/wiki.ts).
 */
import { ipcRenderer, type IpcRendererEvent } from 'electron'
import { WIKI_IPC, type WikiApi, type WikiEvent } from '@shared/wiki'

export function wikiPreloadApi(): WikiApi {
  return {
    get: (dir) => ipcRenderer.invoke(WIKI_IPC.get, { dir }),
    list: () => ipcRenderer.invoke(WIKI_IPC.list),
    estimate: (dir) => ipcRenderer.invoke(WIKI_IPC.estimate, { dir }),
    generate: (req) => ipcRenderer.invoke(WIKI_IPC.generate, req),
    regeneratePage: (dir, pageId) => ipcRenderer.invoke(WIKI_IPC.regeneratePage, { dir, pageId }),
    update: (dir) => ipcRenderer.invoke(WIKI_IPC.update, { dir }),
    cancel: (dir) => ipcRenderer.invoke(WIKI_IPC.cancel, { dir }),
    page: (dir, pageId) => ipcRenderer.invoke(WIKI_IPC.page, { dir, pageId }),
    setOptions: (dir, options) => ipcRenderer.invoke(WIKI_IPC.setOptions, { dir, options }),
    search: (dir, query) => ipcRenderer.invoke(WIKI_IPC.search, { dir, query }),
    exportNow: (dir) => ipcRenderer.invoke(WIKI_IPC.exportNow, { dir }),
    revealFile: (dir, path) => ipcRenderer.invoke(WIKI_IPC.revealFile, { dir, path }),
    revealWiki: (dir) => ipcRenderer.invoke(WIKI_IPC.revealWiki, { dir }),
    onEvent: (listener) => {
      const handler = (_e: IpcRendererEvent, event: WikiEvent) => listener(event)
      ipcRenderer.on(WIKI_IPC.event, handler)
      return () => {
        ipcRenderer.removeListener(WIKI_IPC.event, handler)
      }
    }
  }
}
