/**
 * Builds `window.helm.browser` for the preload script. Integration adds ONE line
 * to src/preload/index.ts:  `browser: createBrowserPreloadApi(ipcRenderer),`
 * (and `browser: HelmBrowserApi` to HelmApi in src/shared/ipc.ts).
 */
import type { IpcRenderer, IpcRendererEvent } from 'electron'
import { BROWSER_IPC, type BrowserState, type HelmBrowserApi } from '../../shared/browser'
import type { Annotation } from '../../shared/annotate'

export function createBrowserPreloadApi(ipc: IpcRenderer): HelmBrowserApi {
  return {
    show: (chatId, bounds) => ipc.invoke(BROWSER_IPC.show, { chatId, bounds }),
    setBounds: (chatId, bounds) => ipc.send(BROWSER_IPC.bounds, { chatId, bounds }),
    hide: (chatId) => ipc.invoke(BROWSER_IPC.hide, chatId),
    navigate: (chatId, input) => ipc.invoke(BROWSER_IPC.navigate, { chatId, input }),
    action: (chatId, action) => ipc.invoke(BROWSER_IPC.action, { chatId, action }),
    state: (chatId) => ipc.invoke(BROWSER_IPC.state, chatId),
    dispose: (chatId) => ipc.invoke(BROWSER_IPC.dispose, chatId),
    annotate: (chatId, on) => ipc.invoke(BROWSER_IPC.annotate, { chatId, on }),
    onAnnotation: (listener) => {
      const handler = (_e: IpcRendererEvent, a: Annotation) => listener(a)
      ipc.on(BROWSER_IPC.annotation, handler)
      return () => {
        ipc.removeListener(BROWSER_IPC.annotation, handler)
      }
    },
    onAnnotateState: (listener) => {
      const handler = (_e: IpcRendererEvent, s: { chatId: string; on: boolean; forAi: boolean }) => listener(s)
      ipc.on(BROWSER_IPC.annotateState, handler)
      return () => {
        ipc.removeListener(BROWSER_IPC.annotateState, handler)
      }
    },
    onState: (listener) => {
      const handler = (_e: IpcRendererEvent, state: BrowserState) => listener(state)
      ipc.on(BROWSER_IPC.event, handler)
      return () => {
        ipc.removeListener(BROWSER_IPC.event, handler)
      }
    }
  }
}
