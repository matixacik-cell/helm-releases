import { execFile, spawn } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { HELPER_APP_NAME } from '@shared/computer'

import { LSREGISTER } from '../updater/handoff'

const exec = promisify(execFile)
const bundle = HELPER_APP_NAME + '.app'
const executable = join('Contents', 'MacOS', 'tinihero-computer')
const files = [executable, join('Contents', 'Info.plist')]

const mac = {
  copy: (from: string, to: string) => exec('/usr/bin/ditto', [from, to], { timeout: 15_000 }),
  verify: (app: string) => exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { timeout: 10_000 })
}

// Older bundles reused CFBundleVersion 6. Compare the signed
// executable itself (all architectures) and metadata, not a version stamp.
// A valid ad-hoc signature alone would also accept a different program.
export async function installMacHelper(sourceDir: string, dataDir: string, tools: {
  copy(from: string, to: string): Promise<unknown>
  verify(app: string): Promise<unknown>
} = mac): Promise<string> {
  const source = join(sourceDir, bundle)
  const expected = await Promise.all(files.map(file => readFile(join(source, file))))
  const dir = join(await realpath(dataDir), 'Computer')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (await realpath(dir) !== dir || /\.app\//i.test(dir)) throw Error('Invalid computer helper directory')
  const target = join(dir, bundle)
  const valid = async (app: string) => {
    for (const [i, file] of files.entries()) {
      const path = join(app, file)
      if (await realpath(path) !== path || !(await readFile(path)).equals(expected[i]!)) return false
    }
    await tools.verify(app)
    return true
  }
  if (await valid(target).catch(() => false)) return join(target, executable)

  // Never merge files into an existing bundle. Only publish a verified copy,
  // and keep the previous one intact if copying or verification fails.
  const stage = await mkdtemp(join(dir, '.install-'))
  const next = join(stage, bundle)
  const old = join(stage, 'previous')
  try {
    await tools.copy(source, next)
    if (!await valid(next)) throw Error('Computer helper copy does not match the bundle')
    await rename(target, old).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
    })
    try {
      await rename(next, target)
    } catch (error) {
      await rename(old, target).catch(() => {})
      throw error
    }
    return join(target, executable)
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

/* ---------------------------------------------------------------- the helper's old name */

const OLD_BUNDLE = 'Helm Computer.app'
const OLD_ID = 'com.matixacik.helm.computer'
/** Every signature the old copy ever had (git log build/computer/cdhash.txt). Anything else is left alone. */
const OLD_CDHASHES = new Set([
  '84e0c29b9c0cc04565f4aa4124c0e66bc72e47d4', 'a55893fd5c04b840f36ce6668ba8d8ec2d4ee4e6', '52691daa5b4a08d28f359e189e54decf069458d0',
  'deea5be01f4fad1d0e45a84c4efdf64edec62daa', 'ef3cd54f02cde7106b51de67e71aaacb3d27fbeb', '38e2ff3dbe5432d7606a45a0c1f0bbdaf263031a',
  '98c31e645be1d4c88050e63c10ee0f2d222cac1a', '9166256955977696683363baba8f6152f8b304c3', '1365cca7173385bb39191fffb1e5e40088cb4049',
  '0808a9beb97d75eed3e88164c03361f9a849cc0a', 'f6a6dc9e3b3cbf853076c7aa28f0fd079ff12fa8', '26f0a3193ca85790c4666df9b2d243c54e37a8ce',
  '0aab916925bdadfbcf1509738dcba61f26e85f29', '8e1c41bd36248f7d8e1a000df8f93d3ed9df3e12'
])

const oldTools = {
  /** "<identifier> <cdhash>" of a bundle whose seal holds. */
  identity: async (app: string) => {
    await mac.verify(app)
    const { stderr } = await exec('/usr/bin/codesign', ['-dvvv', app], { timeout: 10_000 })
    return `${/^Identifier=(.+)$/m.exec(stderr)?.[1]} ${/^CDHash=([0-9a-f]+)$/m.exec(stderr)?.[1]}`
  },
  /** Asks the old helper what macOS allows it. It only reads, no dialog. */
  allowed: (program: string) =>
    new Promise<boolean>((resolve) => {
      const child = spawn(program, [], { env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'], timeout: 5000 })
      let out = ''
      child.stdout.on('data', (d) => (out += String(d)))
      child.on('error', () => resolve(false))
      child.on('close', () => resolve(/"(accessibility|screenRecording)":\s*true/.test(out)))
      child.stdin.on('error', () => undefined)
      child.stdin.end('{"id":1,"cmd":"perms"}\n')
    }),
  forget: (app: string) => exec(LSREGISTER, ['-u', app], { timeout: 10_000 })
}

const marker = (dataDir: string) => join(dataDir, 'Computer', 'allow-again')

/**
 * Takes away the copy with the old name, once the new one is in place, so System Settings has no app left to list
 * under it. If macOS had allowed it something, a note stays until the new helper is allowed (helperRenamed).
 */
export async function retireOldHelper(dataDir: string, only: Partial<{ identity(app: string): Promise<string>; allowed(program: string): Promise<boolean>; forget(app: string): Promise<unknown> }> = {}): Promise<boolean> {
  const tools = { ...oldTools, ...only }

  const old = join(dataDir, 'Computer', OLD_BUNDLE)
  if (!existsSync(old)) return false
  const [id, cdhash] = (await tools.identity(old)).split(' ')
  if (id !== OLD_ID || !OLD_CDHASHES.has(cdhash ?? '')) return false
  if (await tools.allowed(join(old, 'Contents', 'MacOS', 'helm-computer'))) await writeFile(marker(dataDir), '')
  await tools.forget(old).catch(() => undefined)
  await rm(old, { recursive: true, force: true })
  return true
}

/** The new helper still waits for the permissions the old one had. */
export const helperRenamed = (dataDir: string): boolean => existsSync(marker(dataDir))
export const helperAllowedAgain = (dataDir: string): void => rmSync(marker(dataDir), { force: true })
