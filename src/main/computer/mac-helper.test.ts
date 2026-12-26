import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { helperCommand } from './helper'
import { helperAllowedAgain, helperRenamed, installMacHelper, retireOldHelper } from './mac-helper'

let root: string, source: string, data: string, binary: string
const app = 'Tinihero Computer.app'
const exe = 'Contents/MacOS/tinihero-computer'
const tools = {
  copy: vi.fn((from: string, to: string) => cp(from, to, { recursive: true })),
  verify: vi.fn(async (_app: string) => {})
}
const install = () => installMacHelper(source, data, tools)

beforeEach(async () => {
  vi.clearAllMocks()
  root = await mkdtemp(join(tmpdir(), 'helm-helper-'))
  data = join(root, 'Application Support', 'Helm')
  source = join(root, 'Helm.app', 'Contents', 'Resources')
  binary = join(source, app, exe)
  await mkdir(data, { recursive: true })
  await mkdir(join(source, app, 'Contents/MacOS'), { recursive: true })
  await writeFile(binary, 'v7')
  await writeFile(join(source, app, 'Contents/Info.plist'), '6')
})
afterEach(() => rm(root, { recursive: true, force: true }))

it('selects only the standalone copy, verifies again on reuse, and replaces a changed executable even with a stale plist', async () => {
  const path = await install()
  expect(path.endsWith(join('Computer', app, exe))).toBe(true)
  expect(path).not.toContain('Helm.app')
  const options = { env: {}, nodeRunner: '', platform: 'darwin' as const }
  expect(helperCommand(options)).toBeNull()
  expect(helperCommand({ ...options, macHelper: path })?.command).toBe(path)
  expect(await install()).toBe(path)
  expect(tools.copy).toHaveBeenCalledTimes(1)
  expect(tools.verify).toHaveBeenCalledTimes(2)
  await writeFile(binary, 'v8')
  expect(await install()).toBe(path)
  expect(await readFile(path, 'utf8')).toBe('v8')
  await writeFile(join(source, app, 'Contents/Info.plist'), '9')
  await install()
  expect(tools.copy).toHaveBeenCalledTimes(3)
})

it('repairs invalid resources and refuses an unverifiable upgrade without replacing the old copy', async () => {
  const path = await install()
  tools.verify.mockRejectedValueOnce(Error('broken seal'))
  await install()
  expect(tools.copy).toHaveBeenCalledTimes(2)
  await writeFile(binary, 'v8')
  tools.verify.mockRejectedValueOnce(Error('bad signature'))
  await expect(install()).rejects.toThrow('bad signature')
  expect(await readFile(path, 'utf8')).toBe('v7')
})

it.runIf(process.platform === 'darwin')('replaces a link into Helm.app without touching the source', async () => {
  await mkdir(join(data, 'Computer'))
  await symlink(join(source, app), join(data, 'Computer', app))
  const path = await install()
  await writeFile(path, 'changed')
  expect(await readFile(binary, 'utf8')).toBe('v7')
})

const OURS = 'com.matixacik.helm.computer 84e0c29b9c0cc04565f4aa4124c0e66bc72e47d4'
async function oldCopy() {
  const old = join(data, 'Computer', 'Helm Computer.app')
  await mkdir(old, { recursive: true })
  return old
}
const oldTools = (identity: string, allowed: boolean) => ({ identity: async () => identity, allowed: async () => allowed, forget: async () => {} })

it('takes the copy with the old name away and remembers that it had been allowed, until the new one is', async () => {
  const old = await oldCopy()
  expect(await retireOldHelper(data, oldTools(OURS, true))).toBe(true)
  expect(existsSync(old)).toBe(false)
  expect(helperRenamed(data)).toBe(true)
  helperAllowedAgain(data)
  expect(helperRenamed(data)).toBe(false)
  expect(await retireOldHelper(data, oldTools(OURS, true))).toBe(false)
  expect(helperRenamed(data)).toBe(false)
})

it('says nothing to somebody who never allowed the old one', async () => {
  await oldCopy()
  expect(await retireOldHelper(data, oldTools(OURS, false))).toBe(true)
  expect(helperRenamed(data)).toBe(false)
})

it('never deletes an app that is not provably the old helper', async () => {
  const old = await oldCopy()
  for (const id of ['com.matixacik.helm.computer ' + '0'.repeat(40), OURS.replace('.helm.', '.other.'), 'undefined undefined'])
    expect(await retireOldHelper(data, oldTools(id, true))).toBe(false)
  await expect(retireOldHelper(data, { ...oldTools(OURS, true), identity: async () => { throw Error('broken seal') } })).rejects.toThrow('broken seal')
  expect(existsSync(old)).toBe(true)
  expect(helperRenamed(data)).toBe(false)
})

// Opt-in, headless. Never request permission, enumerate windows or take a picture.
it.runIf(process.platform === 'darwin' && process.env.HELM_HELPER_PREFLIGHT === '1')('preflights the verified standalone helper', async () => {
  const { HelperProcess } = await import('./helper')
  const start = Date.now()
  const macHelper = await installMacHelper(join(__dirname, '../../../build/computer'), data)
  const helper = new HelperProcess(() => helperCommand({ macHelper, env: { HOME: root, PATH: '/usr/bin:/bin' }, nodeRunner: '' }))
  try {
    const { bundleId, responsible, version, accessibility, screenRecording } = await helper.call('perms')
    console.log(JSON.stringify({ bundleId, responsible, version, accessibility, screenRecording, helper_ready_ms: Date.now() - start }))
    expect(bundleId).toBe('com.matixacik.helm.tinihero.computer')
    expect(responsible).toBe('self')
    expect(typeof accessibility).toBe('boolean')
    expect(typeof screenRecording).toBe('boolean')
  } finally {
    await helper.shutdown()
  }
})
