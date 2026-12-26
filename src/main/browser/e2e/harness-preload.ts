/** Preload for the hidden browser harness: the real browser bridge + a few test hooks. */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { createBrowserPreloadApi } from '../preload-api'

const params = new URLSearchParams(location.search)

contextBridge.exposeInMainWorld('helm', { browser: createBrowserPreloadApi(ipcRenderer) })
contextBridge.exposeInMainWorld('harness', {
  chatId: params.get('chat') ?? 'chat-e2e',
  scenario: params.get('scenario') ?? 'e2e',
  onPreview: (cb: (url: string | null) => void) => {
    const h = (_e: IpcRendererEvent, url: string | null) => cb(url)
    ipcRenderer.on('harness:preview', h)
    return () => ipcRenderer.removeListener('harness:preview', h)
  },
  ready: () => ipcRenderer.send('harness:ready')
})
