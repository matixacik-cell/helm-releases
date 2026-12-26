/**
 * Preload of Helm's sign-in box (src/main/logins/box.ts): only `window.helmLogin` (LoginBoxApi in
 * src/shared/logins.ts). The page never gets `window.helm`, and there is no way to read a login back.
 */
import { contextBridge, ipcRenderer } from 'electron'
import { LOGIN_BOX, type LoginBoxApi } from '@shared/logins'

const api: LoginBoxApi = {
  current: () => ipcRenderer.invoke(LOGIN_BOX.current),
  save: (username, password) => ipcRenderer.invoke(LOGIN_BOX.save, username, password),
  close: () => ipcRenderer.send(LOGIN_BOX.close),
  size: height => ipcRenderer.send(LOGIN_BOX.size, height)
}

contextBridge.exposeInMainWorld('helmLogin', api)
