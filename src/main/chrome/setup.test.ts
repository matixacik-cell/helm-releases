import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { EXTENSION_ID, chromeLinkConfig, prepareExtension } from './setup'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const SOURCE = resolve(__dirname, 'extension')

describe('Tinihero for Chrome setup', () => {
  it('the extension id is the one its manifest key makes (the bridge checks it)', () => {
    const key = (JSON.parse(readFileSync(join(SOURCE, 'manifest.json'), 'utf8')) as { key: string }).key
    const hex = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
    expect([...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')).toBe(EXTENSION_ID)
  })

  it('one port and secret per install, kept; the user copy gets them, the page agent, and no placeholder', () => {
    const userData = mkdtempSync(join(tmpdir(), 'helm-chrome-setup-'))
    dirs.push(userData)
    const a = chromeLinkConfig(userData, () => 0.5)
    expect(a.port).toBeGreaterThan(47_000)
    expect(a.secret).toMatch(/^[0-9a-f]{64}$/)
    expect(chromeLinkConfig(userData, () => 0.1)).toEqual(a)
    if (process.platform !== 'win32') expect(statSync(join(userData, 'chrome-bridge.json')).mode & 0o777).toBe(0o600)
    const dir = prepareExtension({ userData, source: SOURCE, pageAgent: '/* agent */', config: a })
    expect(readFileSync(join(dir, 'config.js'), 'utf8')).toContain(`"port":${a.port}`)
    expect(readFileSync(join(dir, 'config.js'), 'utf8')).toContain(a.secret)
    expect(readFileSync(join(dir, 'page-agent.js'), 'utf8')).toBe('/* agent */')
    for (const f of ['manifest.json', 'background.js', 'popup.html', 'popup.js', 'icon-128.png']) expect(existsSync(join(dir, f))).toBe(true)
  })
})
