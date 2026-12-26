import { contextBridge, ipcRenderer } from 'electron'
import { VOICE, type VoiceBridge } from '@shared/live-voice'

contextBridge.exposeInMainWorld('voice', {
  init: () => ipcRenderer.invoke(VOICE.init),
  input: (bytes, at, generation) => ipcRenderer.send(VOICE.input, bytes, at, generation),
  event: e => ipcRenderer.send(VOICE.event, e),
  listen: fn => { ipcRenderer.on(VOICE.command, (_, command) => fn(command)) }
} satisfies VoiceBridge)
