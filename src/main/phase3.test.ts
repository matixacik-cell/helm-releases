import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ShotCache, type ShotImage } from './browser/shot-cache'
import { helmToolsName, linkNativeTools, withNativeTools } from './native-tools'
import { findGitBash } from './platform'

const binary = join(process.cwd(), 'native', 'helm-tools', 'target', 'release', helmToolsName())

describe('the native tools on PATH', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'helm-links-'))
  })
  afterEach(() => {
    linkNativeTools(dir, undefined)
    rmSync(dir, { recursive: true, force: true })
  })
  const tool = (name: string) => join(dir, 'bin', process.platform === 'win32' ? `${name}.exe` : name)

  it('no binary: no links, and PATH is left alone', () => {
    expect(linkNativeTools(join(dir, 'bin'), undefined)).toBeUndefined()
    expect(existsSync(join(dir, 'bin'))).toBe(false)
    expect(withNativeTools('/a:/b', 'darwin')).toBe('/a:/b')
  })
  it('PATH gets the folder first, once', () => {
    const exe = join(dir, 'exe')
    writeFileSync(exe, 'x')
    const bin = linkNativeTools(join(dir, 'bin'), exe)!
    expect(withNativeTools('/a:/b', 'darwin').endsWith(':/a:/b')).toBe(true)
    expect(withNativeTools(`C:\\a;${bin};C:\\b`, 'win32')).toBe(`${bin};C:\\a;C:\\b`)
    expect(withNativeTools('C:\\a;C:\\b', 'win32')).toBe(`${bin};C:\\a;C:\\b`)
  })
  it('a hardlink of each tool, kept when right and renewed when the binary changes', () => {
    const exe = join(dir, 'exe')
    writeFileSync(exe, 'one')
    linkNativeTools(join(dir, 'bin'), exe)
    for (const t of ['helm-browser', 'helm-sites', 'helm-knowledge']) expect(readFileSync(tool(t), 'utf8')).toBe('one')
    const before = statSync(tool('helm-browser'), { bigint: true }).mtimeMs
    linkNativeTools(join(dir, 'bin'), exe)
    expect(statSync(tool('helm-browser'), { bigint: true }).mtimeMs).toBe(before)
    rmSync(exe)
    writeFileSync(exe, 'a newer binary')
    linkNativeTools(join(dir, 'bin'), exe)
    expect(readFileSync(tool('helm-sites'), 'utf8')).toBe('a newer binary')
  })
  it.skipIf(!existsSync(binary))('a link acts as its tool', () => {
    linkNativeTools(join(dir, 'bin'), binary)
    expect(spawnSync(tool('helm-sites'), ['help'], { encoding: 'utf8' }).stdout).toContain('helm-sites: run website dev servers')
    expect(spawnSync(tool('helm-knowledge'), ['help'], { encoding: 'utf8' }).stdout).toContain('helm-knowledge: search')
  })
  const bash = process.platform === 'win32' ? findGitBash(process.env) : '/bin/sh'
  it.skipIf(!existsSync(binary) || !bash)('in a real shell the link beats a shim further along PATH', () => {
    const bin = linkNativeTools(join(dir, 'bin'), binary)!
    const shims = join(process.cwd(), 'src', 'main', 'browser', 'bin')
    const sep = process.platform === 'win32' ? ';' : ':'
    const r = spawnSync(bash!, ['-c', 'command -v helm-browser; helm-browser help'], { encoding: 'utf8', env: { ...process.env, PATH: [bin, shims, process.env.PATH].join(sep), HELM_TOOLS_BIN: '', HELM_BROWSER_NODE: join(dir, 'none') } })
    expect(r.stdout.split('\n')[0]).toMatch(/native|helm-browser(\.exe)?$/)
    expect(r.stdout.split('\n')[0]).not.toContain('browser/bin')
    expect(r.stdout).toContain("helm-browser: drive Tinihero's built-in browser")
  })
})

describe('ShotCache', () => {
  const image = (pixels: string, width = 2000): ShotImage & { encoded: () => number } => {
    let encoded = 0
    const self: ShotImage & { encoded: () => number } = {
      getSize: () => ({ width, height: 100 }),
      toBitmap: () => Buffer.from(pixels),
      resize: ({ width: w }) => ({ ...image(pixels, w), toPNG: () => (encoded++, Buffer.from(`${pixels}@${w}`)) }),
      toPNG: () => (encoded++, Buffer.from(pixels)),
      encoded: () => encoded
    }
    return self
  }
  it('resizes wide pictures and reports the final size', () => {
    expect(new ShotCache().encode(image('a'), 1280)).toEqual({ pngBase64: Buffer.from('a@1280').toString('base64'), width: 1280, height: 100 })
  })
  it('the same picture is not encoded again', () => {
    const c = new ShotCache()
    const first = image('same')
    const second = image('same')
    const a = c.encode(first, 1280)
    expect(c.encode(second, 1280)).toBe(a)
    expect(first.encoded() + second.encoded()).toBe(1)
  })
  it('a different picture or size is encoded', () => {
    const c = new ShotCache()
    expect(c.encode(image('one', 100), 1280).pngBase64).not.toBe(c.encode(image('two', 100), 1280).pngBase64)
    const s = c.encode(image('two', 100), 1280)
    expect(c.encode(image('two', 200), 1280)).not.toBe(s)
  })
})
