/**
 * The user's own copy of Helm for Chrome: Helm copies ./extension (shipped in the app) to
 * <userData>/chrome-extension, adds the page agent and writes config.js with this install's
 * port and secret (<userData>/chrome-bridge.json, 0600). The user loads that folder in Chrome
 * (chrome://extensions > Developer mode > Load unpacked) until the Chrome Web Store has it.
 */
import { randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Fixed by the manifest's public `key`, so the bridge can tell Helm's extension from any other. */
export const EXTENSION_ID = 'penmecbckcpkiaonnhmmjjhclgdajlmk'

/** Ports Helm picks from (high, unregistered); the choice is kept, so the user's copy keeps working. */
const PORT_BASE = 47_811
const PORT_SPAN = 600

export interface ChromeLinkConfig {
  port: number
  secret: string
}

export function chromeLinkConfig(userData: string, rand: () => number = Math.random): ChromeLinkConfig {
  const file = join(userData, 'chrome-bridge.json')
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as Partial<ChromeLinkConfig>
    if (Number.isInteger(j.port) && typeof j.secret === 'string' && /^[0-9a-f]{64}$/.test(j.secret)) return { port: j.port!, secret: j.secret }
  } catch {
    // First time: make one.
  }
  const config = { port: PORT_BASE + Math.floor(rand() * PORT_SPAN), secret: randomBytes(32).toString('hex') }
  mkdirSync(userData, { recursive: true })
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
  return config
}

/** A new port (the old one was taken): the user reloads the extension once. */
export function moveChromeLinkPort(userData: string, rand: () => number = Math.random): ChromeLinkConfig {
  const old = chromeLinkConfig(userData)
  const config = { ...old, port: PORT_BASE + Math.floor(rand() * PORT_SPAN) }
  writeFileSync(join(userData, 'chrome-bridge.json'), JSON.stringify(config), { mode: 0o600 })
  return config
}

/** (Re)write the user's copy: the shipped files, the page agent, this install's config. Returns its folder. */
export function prepareExtension(o: { userData: string; source: string; pageAgent: string; config: ChromeLinkConfig }): string {
  const dir = join(o.userData, 'chrome-extension')
  if (!existsSync(join(o.source, 'manifest.json'))) throw new Error('Tinihero for Chrome is missing from this install. Reinstall Tinihero.')
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  cpSync(o.source, dir, { recursive: true, filter: (src) => !/\.test\.|config\.js$/.test(src) })
  writeFileSync(join(dir, 'page-agent.js'), o.pageAgent)
  writeFileSync(join(dir, 'config.js'), `// Written by Tinihero for this computer only. Do not share this folder.\nexport const HELM = ${JSON.stringify({ port: o.config.port, secret: o.config.secret })}\n`, { mode: 0o600 })
  try {
    chmodSync(join(dir, 'config.js'), 0o600)
  } catch {
    // Windows: the folder is the user's own.
  }
  return dir
}
