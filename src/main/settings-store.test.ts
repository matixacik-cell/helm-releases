import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/settings'
import { loadSettings, saveSettings, withTestCompact, withTestLayout } from './settings-store'

describe('settings file', () => {
  it('missing or broken file = defaults; save validates and persists', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'helm-set-')), 'a', 'settings.json')
    expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS)
    const saved = saveSettings(file, { ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, textSize: 'large', chatFont: 'x' as never } })
    expect(saved.appearance).toEqual({ ...DEFAULT_SETTINGS.appearance, textSize: 'large' })
    expect(loadSettings(file)).toEqual(saved)
    expect(JSON.parse(readFileSync(file, 'utf8')).appearance.textSize).toBe('large')
    writeFileSync(file, '{not json')
    expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS)
  })
  it('pins old project switches on first startup only, even when an entry was missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-pins-'))
    const file = join(dir, 'settings.json')
    const config = join(dir, '.mcp.json')
    writeFileSync(file, JSON.stringify({ connectors: { projects: { [dir]: ['local', 'missing'] } }, older: true }))
    writeFileSync(config, JSON.stringify({ mcpServers: { local: { command: 'original' }, off: { command: 'other' } } }))
    const first = loadSettings(file)
    expect(first.connectors.projectPins).toEqual({ [dir]: { local: expect.stringMatching(/^[a-f0-9]{64}$/) } })
    const saved = readFileSync(file, 'utf8')
    expect(JSON.parse(saved).older).toBe(true)
    expect(saved).not.toContain('original')
    writeFileSync(config, JSON.stringify({ mcpServers: { local: { command: 'changed' }, missing: { command: 'new' } } }))
    expect(loadSettings(file).connectors).toEqual(first.connectors)
    saveSettings(file, first)
    expect(loadSettings(file).connectors).toEqual(first.connectors)
  })
  it('settings an older version saved for its Roblox mode are not read, and stay in the file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'helm-settings-old-')), 'settings.json')
    const saved = readFileSync(join(process.cwd(), 'src/shared/fixtures/roblox-mode/settings.json'), 'utf8')
    writeFileSync(file, saved)
    const settings = loadSettings(file)
    expect(settings).not.toHaveProperty('roblox')
    saveSettings(file, { ...settings, profile: { ...settings.profile, name: 'Parker' } })
    const after = JSON.parse(readFileSync(file, 'utf8'))
    expect(after.roblox).toEqual(JSON.parse(saved).roblox)
    expect(after.profile.name).toBe('Parker')
  })
  it('hidden runs keep Classic unless the profile or HELM_TEST_LAYOUT says otherwise', () => {
    expect(withTestLayout(undefined, {})).toBeUndefined()
    expect(withTestLayout(undefined, { HELM_HIDDEN: '1' })).toEqual({ appearance: { layout: 'classic' } })
    expect(withTestLayout({ appearance: { compact: true } }, { HELM_HIDDEN: '1', HELM_TEST_LAYOUT: 'codex' })).toEqual({ appearance: { compact: true, layout: 'codex' } })
    expect(withTestLayout({ appearance: { layout: 'codex' } }, { HELM_HIDDEN: '1' })).toEqual({ appearance: { layout: 'codex' } })
  })
})

/** Everything an older version could have saved, each away from its default. */
const OLD = {
  general: { autoCompactTokens: 0, defaultAccess: 'ask' },
  browser: { homePage: 'http://localhost:3000' },
  computer: { fast: true, showCursor: false },
  taskMonitor: { mode: 'floating', showByDefault: true, openOnLongJobs: false, sections: { plan: false, steps: false } },
  appearance: { sidebarWidth: 340, compact: true, fileIcons: 'plain', textSize: 'large' },
  island: { enabled: true, showIdle: false, size: 'large', otherDisplays: true }
}

describe('choices Settings no longer offers', () => {
  it('saving leaves the old values in his file, and a broken one is no error', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'helm-less-')), 'settings.json')
    writeFileSync(file, JSON.stringify(OLD))
    const loaded = loadSettings(file)
    const saved = saveSettings(file, { ...loaded, appearance: { ...loaded.appearance, textSize: 'small' } })
    expect(saved.appearance.compact).toBe(false)
    const after = JSON.parse(readFileSync(file, 'utf8'))
    expect(after).toMatchObject({ ...OLD, appearance: { ...OLD.appearance, textSize: 'small' } })
    expect(loadSettings(file)).toEqual(saved)
    writeFileSync(file, JSON.stringify({ taskMonitor: 'x', island: null, appearance: [1] }))
    expect(loadSettings(file)).toEqual(DEFAULT_SETTINGS)
  })

  it('a start is never on Heroes, also when the app was closed there', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'helm-start-')), 'settings.json')
    saveSettings(file, { appearance: { layout: 'codex', desktopMode: 'dots' } })
    expect(loadSettings(file).appearance.desktopMode).toBe('code')
  })

  it('only a hidden test run can move the size at which a chat compacts itself', () => {
    const at = (env: NodeJS.ProcessEnv) => withTestCompact(DEFAULT_SETTINGS, env).general.autoCompactTokens
    expect(at({ HELM_AUTO_COMPACT_TOKENS: '0' })).toBe(50_000)
    expect(at({ HELM_HIDDEN: '1' })).toBe(50_000)
    expect(at({ HELM_HIDDEN: '1', HELM_AUTO_COMPACT_TOKENS: '0' })).toBe(0)
    expect(at({ HELM_HIDDEN: '1', HELM_AUTO_COMPACT_TOKENS: '30000' })).toBe(30_000)
  })
})
