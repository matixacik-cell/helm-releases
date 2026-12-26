import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, normalizeSettings } from './settings'
import { firstGrapheme, normalizeIcon } from './project-icon'

describe('settings', () => {
  it('nothing / garbage -> the defaults (launch at login OFF, Claude Opus High, Bypass permissions)', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings('nope')).toEqual(DEFAULT_SETTINGS)
    expect(DEFAULT_SETTINGS.general.launchAtLogin).toBe(false)
    expect(DEFAULT_SETTINGS.models.claude).toEqual({ model: 'opus', effort: 'high' })
    expect(DEFAULT_SETTINGS.general.defaultAccess).toBe('full')
  })

  it('ignores the old "ask before sending" switch', () => {
    expect(normalizeSettings({ computer: { askSends: true } }).computer).toEqual(DEFAULT_SETTINGS.computer)
  })

  it('keeps a Live voice ID and falls back to the default for empty or unsafe values', () => {
    const voice = (liveVoiceId: unknown) => normalizeSettings({ computer: { liveVoiceId } }).computer.liveVoiceId
    const id = 'aBcDeF0123456789GhIj'
    expect(voice(' ' + id + ' ')).toBe(id)
    for (const value of [undefined, null, 42, '', 'short', '../' + id, id + '?x']) expect(voice(value)).toBe('')
  })

  it('keeps valid values, clamps numbers, drops bad ones', () => {
    const s = normalizeSettings({
      general: { defaultBrain: 'deepseek', defaultAccess: 'ask', chatsDir: '/Users/you/Work/', launchAtLogin: true, enterWhileRunning: 'steer', notifications: false },
      models: { claude: { model: 'sonnet', effort: 'max' }, deepseek: { model: 'x', effort: 'high' } },
      commands: { disabledSkills: ['a', 'a', 3, ''], disabledCommands: 'nope' },
      browser: { homePage: 'javascript:alert(1)' },
      helpers: { enabled: false, maxConcurrent: 99 },
      appearance: { sidebarWidth: 10, textSize: 'huge', compact: 'yes' },
      extra: 1
    })
    expect(s.general).toEqual({
      defaultBrain: 'deepseek',
      defaultAccess: 'ask',
      chatsDir: '/Users/you/Work',
      launchAtLogin: true,
      enterWhileRunning: 'steer',
      notifications: false,
      notifyFinished: true,
      notifyApprovals: true,
      dockBadge: true,
      chatSearch: true,
      autoCompactTokens: 50_000
    })
    expect(normalizeSettings({}).general).toMatchObject({ enterWhileRunning: 'steer', notifications: true })
    expect(normalizeSettings({ general: { enterWhileRunning: 'queue' } }).general.enterWhileRunning).toBe('queue')
    expect(s.models).toEqual({ claude: { model: 'sonnet', effort: 'max' }, deepseek: { model: 'DeepSeek-V4.1-Flash', effort: 'high' }, cli: { model: 'chatgpt/gpt-6.2-sol', effort: 'medium' } })
    expect(s.commands).toEqual({ disabledSkills: ['a'], disabledCommands: [] })
    expect(s.browser.homePage).toBe('')
    expect(s).not.toHaveProperty('helpers') // Helm Helpers are gone; their old values are ignored
    expect(s.appearance).toEqual({
      sidebarWidth: 252,
      textSize: 'default',
      compact: false,
      theme: 'dark',
      colorway: 'codex',
      chatFont: 'sans',
      contentWidth: 'standard',
      fileIcons: 'colored',
      buddyPicture: '',
      reduceMotion: false,
      layout: 'codex',
      desktopMode: 'code',
      look: 'codex'
    })
    // Look: Classic ('standard') is kept, anything else falls back to Helm outline (the default).
    expect(normalizeSettings({ appearance: { look: 'standard' } }).appearance.look).toBe('standard')
    expect(normalizeSettings({ appearance: { look: 'helm-outline' } }).appearance.look).toBe('helm-outline')
    expect(normalizeSettings({ appearance: { look: 'neon' } }).appearance.look).toBe('codex')
    // The test builds' old default moves to the new one.
    expect(normalizeSettings({ appearance: { look: 'outline' } }).appearance.look).toBe('codex')
    // Layout: Classic is kept, anything else falls back to Codex (the default).
    expect(normalizeSettings({ appearance: { layout: 'classic' } }).appearance.layout).toBe('classic')
    expect(normalizeSettings({ appearance: { layout: 'grid' } }).appearance.layout).toBe('codex')
    expect(normalizeSettings({ appearance: { desktopMode: 'dots' } }).appearance.desktopMode).toBe('dots')
    expect(normalizeSettings({ appearance: { desktopMode: 'unknown' } }).appearance.desktopMode).toBe('code')
    expect(normalizeSettings({ general: { chatsDir: 'relative/path' } }).general.chatsDir).toBeNull()
    // Appearance (polish pass): every choice kept, anything else falls back.
    const a = normalizeSettings({
      appearance: { theme: 'light', colorway: 'ember', chatFont: 'serif', contentWidth: 'full', reduceMotion: true }
    }).appearance
    expect(a).toMatchObject({ theme: 'light', colorway: 'ember', chatFont: 'serif', contentWidth: 'full', reduceMotion: true })
    expect(normalizeSettings({ appearance: { theme: 'neon', colorway: 'pink', contentWidth: 9 } }).appearance).toMatchObject({ theme: 'dark', colorway: 'codex', contentWidth: 'standard' })
  })
})

describe('workspace icons', () => {
  it('validates every kind', () => {
    expect(normalizeIcon({ kind: 'folder', color: '#ec5b56' })).toEqual({ kind: 'folder', color: '#ec5b56' })
    expect(normalizeIcon({ kind: 'folder', color: 'red' })).toBeUndefined()
    expect(normalizeIcon({ kind: 'lucide', name: 'gamepad-2', color: '#5ba4f7' })).toEqual({ kind: 'lucide', name: 'gamepad-2', color: '#5ba4f7' })
    expect(normalizeIcon({ kind: 'lucide', name: 'skull', color: '#5ba4f7' })).toBeUndefined()
    expect(normalizeIcon({ kind: 'emoji', emoji: '🚀 extra' })).toEqual({ kind: 'emoji', emoji: '🚀' })
    expect(normalizeIcon({ kind: 'emoji', emoji: '  ' })).toBeUndefined()
    expect(normalizeIcon({ kind: 'image', src: 'data:image/png;base64,AAAA' })).toEqual({ kind: 'image', src: 'data:image/png;base64,AAAA' })
    expect(normalizeIcon({ kind: 'image', src: 'file:///etc/passwd' })).toBeUndefined()
    expect(normalizeIcon(null)).toBeUndefined()
  })

  it('keeps an emoji with a skin tone or flag whole', () => {
    expect(firstGrapheme('👍🏽ok')).toBe('👍🏽')
    expect(firstGrapheme('🇨🇦')).toBe('🇨🇦')
  })
})

describe('"Other (OpenAI-compatible)" can see images', () => {
  it('kept only when it is exactly true; off by default', () => {
    const custom = (c: Record<string, unknown>) => normalizeSettings({ brains: { custom: { baseUrl: 'http://localhost:1234/v1', model: 'qwen-vl', ...c } } }).brains.custom
    expect(custom({})).toEqual({ baseUrl: 'http://localhost:1234/v1', model: 'qwen-vl' })
    expect(custom({ images: true })).toEqual({ baseUrl: 'http://localhost:1234/v1', model: 'qwen-vl', images: true })
    expect(custom({ images: 'yes' })!.images).toBeUndefined()
  })
})
