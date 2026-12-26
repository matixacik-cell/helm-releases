/** Wires dictation into main: the helper, the service, and its IPC. */
import type { IpcMain } from 'electron'
import { statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { DICTATION_IPC as D, SMART_MODEL, SPEECH_MODEL, type DictationEvent, type DictationStart, type ModelKind, type SpeechModelStatus } from '@shared/dictation'
import { DictationHelper, dictationCommand, smartCommand } from './helper'
import { ModelManager, type ModelFile } from './model'
import { DictationService } from './service'

export interface StartDictation {
  ipcMain: IpcMain
  emit: (e: DictationEvent) => void
  openExternal: (url: string) => Promise<void>
  beforeStart?: () => Promise<boolean>
  enabled: () => boolean
  smartEnabled: () => boolean
  packaged: boolean
  resourcesPath: string
  appPath: string
  nodeRunner: string
  log?: (e: Record<string, unknown>) => void
  /** <userData>, where the Windows speech model lives. */
  userData: string
  emitModel: (kind: ModelKind, s: SpeechModelStatus) => void
  fetch: (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>
}

/** Tests point the download at a local server and a small file. */
function smartFile(): ModelFile {
  const { HELM_DICTATION_SMART_URL: url, HELM_DICTATION_SMART_SHA: sha256, HELM_DICTATION_SMART_BYTES: bytes } = process.env
  return url && sha256 && bytes ? { ...SMART_MODEL, url, sha256, bytes: Number(bytes) } : SMART_MODEL
}

function modelFile(): ModelFile {
  const { HELM_DICTATION_MODEL_URL: url, HELM_DICTATION_MODEL_SHA: sha256, HELM_DICTATION_MODEL_BYTES: bytes } = process.env
  return url && sha256 && bytes ? { ...SPEECH_MODEL, url, sha256, bytes: Number(bytes) } : SPEECH_MODEL
}

export function startDictation(o: StartDictation): DictationService {
  const helper = new DictationHelper(() => dictationCommand({ env: process.env, packaged: o.packaged, resourcesPath: o.resourcesPath, appPath: o.appPath, nodeRunner: o.nodeRunner }))
  const modelsDir = process.env.HELM_DICTATION_MODELS_DIR || join(o.userData, 'dictation', 'models')
  const freeBytes = async (dir: string): Promise<number> => {
    const s = await statfs(dir).catch(() => null)
    return s ? s.bavail * s.bsize : Number.MAX_SAFE_INTEGER
  }
  const usesModel = process.platform === 'win32' && !process.env.HELM_DICTATION_NO_MODEL
  const model = usesModel
    ? new ModelManager({
        dir: modelsDir,
        model: modelFile(),
        fetch: o.fetch,
        emit: (s) => o.emitModel('speech', s),
        freeBytes
      })
    : undefined
  const smartHelper = usesModel ? new DictationHelper(() => smartCommand({ env: process.env, packaged: o.packaged, resourcesPath: o.resourcesPath, appPath: o.appPath })) : undefined
  const smartModel = usesModel && SMART_MODEL.sha256
    ? new ModelManager({ dir: modelsDir, model: smartFile(), fetch: o.fetch, emit: (s) => o.emitModel('smart', s), freeBytes })
    : undefined
  const service = new DictationService({
    helper,
    model,
    smartHelper,
    smartModel,
    emit: o.emit,
    openExternal: o.openExternal,
    enabled: o.enabled,
    smartEnabled: o.smartEnabled,
    fixture: process.env.HELM_DICTATION_FIXTURE || null,
    platform: process.platform,
    log: o.log
  })
  o.ipcMain.handle(D.status, (_e, fresh?: boolean) => service.status(fresh === true))
  o.ipcMain.handle(D.request, (_e, what: 'mic' | 'speech') => service.request(what))
  o.ipcMain.handle(D.openPrivacy, (_e, what: 'mic' | 'speech') => service.openPrivacy(what))
  o.ipcMain.handle(D.warm, (_e, language: string) => service.warm(language))
  o.ipcMain.handle(D.start, async (_e, s: DictationStart) => {
    if (o.beforeStart && !(await o.beforeStart())) return { ok: false, code: 'unavailable' }
    return service.start(s)
  })
  o.ipcMain.handle(D.stop, (_e, id: string) => service.stop(id))
  o.ipcMain.handle(D.cancel, (_e, id: string) => service.cancel(id))
  o.ipcMain.handle(D.smart, (_e, text: string, hints?: string[]) => service.smart(text, hints))
  o.ipcMain.handle(D.modelDownload, (_e, kind: ModelKind) => {
    void service.downloadModel(kind)
  })
  o.ipcMain.handle(D.modelCancel, (_e, kind: ModelKind) => service.cancelModel(kind))
  o.ipcMain.handle(D.modelRemove, (_e, kind: ModelKind) => service.removeModel(kind))
  return service
}
