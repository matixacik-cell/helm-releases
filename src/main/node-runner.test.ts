/**
 * Node-mode children (Pi, the browser + helper tools) must run on the macOS
 * background helper, else each one puts a blank "exec" icon in the Dock.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { nodeRunnerPath, type FsProbe } from './platform'

const fs = (files: string[]): FsProbe => ({ isFile: (p) => files.includes(p), read: () => undefined })
const APP = '/Applications/Helm.app/Contents/MacOS/Helm'
const HELPER = '/Applications/Helm.app/Contents/Frameworks/Helm Helper.app/Contents/MacOS/Helm Helper'

describe('nodeRunnerPath', () => {
  it('uses the background helper of a packaged Mac app', () => {
    expect(nodeRunnerPath(APP, 'darwin', fs([HELPER]))).toBe(HELPER)
  })
  it('finds the helper of a renamed app: the program is still Helm, its helpers are called Tinihero', () => {
    const renamed = '/Applications/Helm.app/Contents/Frameworks/Tinihero Helper.app/Contents/MacOS/Tinihero Helper'
    expect(nodeRunnerPath(APP, 'darwin', fs([renamed]))).toBe(renamed)
  })
  it('uses the dev Electron helper', () => {
    const dev = '/r/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'
    const help = '/r/node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper'
    expect(nodeRunnerPath(dev, 'darwin', fs([help]))).toBe(help)
  })
  it('falls back to execPath when there is no helper, off macOS, or outside an .app', () => {
    expect(nodeRunnerPath(APP, 'darwin', fs([]))).toBe(APP)
    expect(nodeRunnerPath('C:\\Helm\\Helm.exe', 'win32', fs([HELPER]))).toBe('C:\\Helm\\Helm.exe')
    expect(nodeRunnerPath('/usr/local/bin/node', 'darwin', fs([HELPER]))).toBe('/usr/local/bin/node')
  })

  const realHelper = resolve('node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Helper.app/Contents/MacOS/Electron Helper')
  it.runIf(process.platform === 'darwin' && existsSync(realHelper))('the real Electron helper runs as Node', () => {
    const exe = nodeRunnerPath(resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'))
    expect(exe).toBe(realHelper)
    const r = spawnSync(exe, ['-e', 'process.stdout.write(String(!!process.versions.node))'], { env: { ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 20_000 })
    expect(r.stdout).toBe('true')
  })
})
