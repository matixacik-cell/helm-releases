/**
 * The Windows port + friends' setup: finding Claude / Git Bash / Pi on each
 * platform, the child envs, provider keys and readiness, the model catalog.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { childPath, claudeFromNpmPackage, findClaude, findGitBash, launchCommand, type FsProbe } from './platform'
import { buildChildEnv, buildClaudeArgs, mcpConfig } from './engines/claude/launch'
import { readProviderKeys } from './env-file'
import { buildModelsJson, buildPiEnv, buildSettingsJson } from './engines/pi/config'
import { anyBrainReady, claudeReady, piModelProvider, piModels, type BrainSetup } from '@shared/providers'
import { applyBrainSetup, BRAIN_READY, MODELS, normalizeChoice, readyBrain } from '@shared/models'
import { BRAINS } from '@shared/engine'
import { renderStarterNote, STARTER_NOTE } from '@shared/starter-note'
import { Brains } from './brains'
import { DEFAULT_SETTINGS } from '@shared/settings'

const fakeFs = (files: Record<string, string | true>): FsProbe => ({
  isFile: (p) => p in files,
  read: (p) => (typeof files[p] === 'string' ? (files[p] as string) : undefined)
})

describe('finding Claude Code', () => {
  it('Windows: the native installer first, then npm global (exe or cli.js), then PATH', () => {
    const env = { USERPROFILE: 'C:\\Users\\you', APPDATA: 'C:\\Users\\you\\AppData\\Roaming', PATH: 'C:\\x' }
    expect(findClaude(env, 'win32', fakeFs({ [win32.join('C:\\Users\\you', '.local', 'bin', 'claude.exe')]: true }))).toEqual({
      kind: 'exe',
      path: win32.join('C:\\Users\\you', '.local', 'bin', 'claude.exe')
    })
    const pkg = win32.join('C:\\Users\\you\\AppData\\Roaming', 'npm', 'node_modules', '@anthropic-ai', 'claude-code')
    const npmJs = fakeFs({ [win32.join(pkg, 'package.json')]: JSON.stringify({ bin: { claude: 'cli.js' } }), [win32.join(pkg, 'cli.js')]: true })
    expect(findClaude(env, 'win32', npmJs)).toEqual({ kind: 'node', path: win32.join(pkg, 'cli.js') })
    const npmExe = fakeFs({ [win32.join(pkg, 'package.json')]: JSON.stringify({ bin: { claude: 'bin/claude.exe' } }), [win32.join(pkg, 'bin', 'claude.exe')]: true })
    expect(findClaude(env, 'win32', npmExe)).toEqual({ kind: 'exe', path: win32.join(pkg, 'bin', 'claude.exe') })
    expect(findClaude(env, 'win32', fakeFs({}))).toBeNull()
  })
  it('Mac: Homebrew, ~/.local/bin, then npm global', () => {
    expect(findClaude({ HOME: '/Users/you' }, 'darwin', fakeFs({ '/opt/homebrew/bin/claude': true }))?.path).toBe('/opt/homebrew/bin/claude')
    expect(findClaude({ HOME: '/Users/you' }, 'darwin', fakeFs({ '/Users/you/.local/bin/claude': true }))?.path).toBe('/Users/you/.local/bin/claude')
    expect(findClaude({ HELM_CLAUDE_PATH: '/x/cli.js' }, 'darwin', fakeFs({}))).toEqual({ kind: 'node', path: '/x/cli.js' })
  })
  it('an npm package without a runnable file is not Claude', () => {
    expect(claudeFromNpmPackage('/p', 'darwin', fakeFs({ '/p/package.json': '{}' }))).toBeNull()
  })
  it('a JS launcher runs on Tinihero’s Electron as Node', () => {
    expect(launchCommand({ kind: 'node', path: '/a/cli.js' }, ['--version'], '/E')).toEqual({ command: '/E', args: ['/a/cli.js', '--version'], env: { ELECTRON_RUN_AS_NODE: '1' } })
    expect(launchCommand({ kind: 'exe', path: '/c' }, ['-p'], '/E')).toEqual({ command: '/c', args: ['-p'], env: {} })
  })
})

describe('Git Bash (Windows)', () => {
  it('Program Files, then next to git.exe on PATH, then CLAUDE_CODE_GIT_BASH_PATH', () => {
    const pf = win32.join('C:\\Program Files', 'Git', 'bin', 'bash.exe')
    expect(findGitBash({ ProgramFiles: 'C:\\Program Files' }, fakeFs({ [pf]: true }))).toBe(pf)
    const viaPath = win32.join('D:\\Tools\\Git', 'bin', 'bash.exe')
    expect(findGitBash({ PATH: 'D:\\Tools\\Git\\cmd' }, fakeFs({ [win32.join('D:\\Tools\\Git\\cmd', 'git.exe')]: true, [viaPath]: true }))).toBe(viaPath)
    expect(findGitBash({}, fakeFs({}))).toBeNull()
  })
  it('the child PATH keeps the user’s PATH and adds Git’s folders', () => {
    const p = childPath({ PATH: 'C:\\Windows;C:\\node' }, 'win32', 'C:\\Git\\bin\\bash.exe')
    expect(p.split(';')).toEqual(['C:\\Windows', 'C:\\node', win32.join('C:\\Git', 'cmd'), win32.join('C:\\Git', 'usr', 'bin')])
  })
})

describe('Claude child env', () => {
  it('login: never an API key, even if Tinihero was started with one', () => {
    const env = buildChildEnv({ HOME: '/h', ANTHROPIC_API_KEY: 'sk-shell' }, undefined, { windows: false })
    expect(env.ANTHROPIC_API_KEY).toBeUndefined()
  })
  it('the user chose an Anthropic key: it goes in (and only that one)', () => {
    const env = buildChildEnv({ HOME: '/h', ANTHROPIC_API_KEY: 'sk-shell', ANTHROPIC_AUTH_TOKEN: 't' }, undefined, { windows: false, apiKey: 'sk-mine' })
    expect(env.ANTHROPIC_API_KEY).toBe('sk-mine')
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
  })
  it('Windows: the base variables, the user PATH and CLAUDE_CODE_GIT_BASH_PATH; no zsh', () => {
    const env = buildChildEnv(
      { SystemRoot: 'C:\\Windows', TEMP: 'C:\\T', APPDATA: 'C:\\A', USERPROFILE: 'C:\\Users\\you', Path: 'C:\\Windows', SECRET_THING: 'x' },
      undefined,
      { windows: true, gitBash: 'C:\\Git\\bin\\bash.exe' }
    )
    expect(env.SystemRoot).toBe('C:\\Windows')
    expect(env.USERPROFILE).toBe('C:\\Users\\you')
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBe('C:\\Git\\bin\\bash.exe')
    expect(env.SHELL).toBeUndefined()
    expect(env.SECRET_THING).toBeUndefined()
    expect(env.PATH?.startsWith('C:\\Windows;')).toBe(true)
  })
  it('Windows: the system prompt goes as a file, MCP servers run their .mjs on Electron', () => {
    const args = buildClaudeArgs({ access: 'full', systemPrompt: 'x'.repeat(40_000), systemPromptFile: 'C:\\p\\c.md' })
    expect(args).toContain('--append-system-prompt-file')
    expect(args.join(' ').length).toBeLessThan(5000)
    const cfg = JSON.parse(mcpConfig({ browserBinDir: 'C:\\bin', nodePath: 'C:\\Helm\\Helm.exe' })) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> }
    const s = cfg.mcpServers['helm-browser']!
    expect(s.command).toBe('C:\\Helm\\Helm.exe')
    expect(s.args[0]).toMatch(/helm-browser-mcp\.mjs$/)
    expect(s.env.ELECTRON_RUN_AS_NODE).toBe('1')
  })
})

describe('provider keys', () => {
  it('only from Tinihero’s own .env, never the shell', () => {
    const files: Record<string, string> = { '/a/.env': 'OPENAI_API_KEY=sk-a\nDEEPSEEK_GATE_TOKEN=g\n', '/b/.env': 'OPENAI_API_KEY=sk-b\nGEMINI_API_KEY=gk' }
    expect(readProviderKeys(['/a/.env', '/b/.env'], (p) => files[p])).toEqual({ OPENAI_API_KEY: 'sk-a', GEMINI_API_KEY: 'gk' })
  })
  it('Brains reads legacy provider keys without returning them or accepting plaintext writes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-brains-'))
    const file = join(dir, '.env')
    const b = new Brains({ envFiles: () => [file], writeFile: file, settings: () => DEFAULT_SETTINGS, nodePath: process.execPath, env: { HOME: dir, PATH: '' } })
    expect(b.configuredProviders()).toEqual([])
    writeFileSync(file, 'OPENAI_API_KEY=sk-ZZ-TEST-123\n')
    b.reloadKeys()
    expect(b.configuredProviders()).toEqual(['openai'])
    expect(b.key('openai')).toBe('sk-ZZ-TEST-123')
    const setup = await b.setup()
    expect(JSON.stringify(setup)).not.toContain('sk-ZZ-TEST-123')
    expect(setup.keys).toEqual(['openai'])
    await expect(b.saveKey('openai', 'ZZ-TEST-another')).rejects.toThrow('Add key')
    writeFileSync(file, '')
    b.reloadKeys()
    expect(b.key('openai')).toBeUndefined()
  })
  it('Test connection: one free request with the key, plain-English answers', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, headers: init.headers })
      return url.includes('openai') ? Response.json({ data: [{ id: 'ZZ-TEST-chat' }] }) : new Response(null, { status: 401 })
    }) as unknown as typeof fetch
    const dir = mkdtempSync(join(tmpdir(), 'helm-brains-'))
    writeFileSync(join(dir, '.env'), '')
    const b = new Brains({ envFiles: () => [join(dir, '.env')], writeFile: join(dir, '.env'), settings: () => DEFAULT_SETTINGS, nodePath: '', env: {}, fetchImpl })
    expect((await b.test('openai', 'sk-ZZ-TEST-1')).ok).toBe(true)
    expect(seen[0]!.url).toBe('https://api.openai.com/v1/models')
    expect(seen[0]!.headers.authorization).toBe('Bearer sk-ZZ-TEST-1')
    const bad = await b.test('anthropic', 'sk-ant-x')
    expect(bad).toEqual({ ok: false, detail: expect.stringContaining('rejected') })
    expect(seen[1]!.headers['x-api-key']).toBe('sk-ant-x')
    expect((await b.test('google')).detail).toBe('Paste a key first.')
  })
})

const setup = (over: Partial<BrainSetup> = {}): BrainSetup => ({
  claude: { path: null, loggedIn: false, auth: 'login' },
  keys: [],
  gate: false,
  custom: null,
  pi: true,
  gitBash: true,
  ...over
})

describe('which brains are ready', () => {
  it('a friend with only an OpenAI key: no Claude, OpenAI models, no private server anywhere', () => {
    const s = setup({ keys: ['openai'] })
    expect(claudeReady(s)).toBe(false)
    expect(piModels(s).slice(0, 4).map((m) => m.id)).toEqual(['openai/gpt-6.3-astra', 'openai/gpt-6.2-sol', 'openai/gpt-6.1-terra', 'openai/gpt-6-luna'])
    expect(piModels(s).every((m) => m.provider === 'openai')).toBe(true)
    expect(JSON.stringify(piModels(s))).not.toMatch(/DeepSeek-V4\.1|private|own server/i)
    expect(anyBrainReady(s)).toBe(true)
  })
  it('Claude Code uses a login only. A legacy key choice cannot fall back to it', () => {
    expect(claudeReady(setup({ claude: { path: '/c', loggedIn: true, auth: 'login' } }))).toBe(true)
    expect(claudeReady(setup({ claude: { path: '/c', loggedIn: false, auth: 'apiKey' }, keys: ['anthropic'] }))).toBe(false)
    expect(claudeReady(setup({ claude: { path: '/c', loggedIn: true, auth: 'apiKey' } }))).toBe(false)
  })
  it('an Anthropic key without Claude Code runs Claude models through Pi', () => {
    expect(piModels(setup({ keys: ['anthropic'] })).map((m) => m.id)).toContain('anthropic/claude-sonnet-5-5')
    expect(piModels(setup({ keys: ['anthropic'], claude: { path: '/c', loggedIn: false, auth: 'apiKey' } }))[0]?.provider).toBe('anthropic')
  })
  it('the private gate only where it is configured; custom servers by name', () => {
    expect(piModels(setup({ gate: true }))[0]!.id).toBe('DeepSeek-V4.1-Flash')
    expect(piModels(setup({ keys: ['custom'], custom: { baseUrl: 'http://127.0.0.1:9/v1', model: 'qwen' } }))[0]).toMatchObject({ id: 'helm-custom/qwen', provider: 'custom' })
    expect(piModelProvider('helm-custom/qwen')).toBe('custom')
    expect(piModelProvider('openrouter/anthropic/claude-sonnet-5')).toBe('openrouter')
  })
  it('updating the catalog cannot choose a key model or change billing', () => {
    applyBrainSetup(setup({ keys: ['deepseek'] }))
    expect(BRAIN_READY).toEqual({ claude: false, deepseek: true, cli: false })
    expect(MODELS.deepseek.defaultModel).toBe('DeepSeek-V4.1-Flash')
    expect(BRAINS.find((b) => b.id === 'deepseek')!.label).toBe('DeepSeek')
    expect(readyBrain('claude')).toBe('claude')
    expect(normalizeChoice('deepseek', { model: 'openai/gpt-5.5', effort: 'low' }).model).toBe('openai/gpt-5.5')
    applyBrainSetup(setup({ keys: ['openai', 'google'] }))
    expect(BRAINS.find((b) => b.id === 'deepseek')!.label).toBe('AI')
    applyBrainSetup(setup({ gate: true, claude: { path: '/c', loggedIn: true, auth: 'login' } }))
    expect(BRAIN_READY).toEqual({ claude: true, deepseek: true, cli: false })
    expect(BRAINS.find((b) => b.id === 'deepseek')!.label).toBe('DeepSeek')
  })
})

describe('Pi config for friends', () => {
  it('no gate configured: models.json has no private server and settings no default', () => {
    // Only the newest models Pi does not know yet, effort corrections, and three makers' public addresses: no key, no gate.
    const plain = buildModelsJson('', { gate: false }) as { providers: Record<string, Record<string, unknown>> }
    expect(Object.keys(plain.providers).sort()).toEqual(['anthropic', 'cerebras', 'fireworks', 'google', 'minimax', 'mistral', 'moonshotai', 'openai', 'perplexity', 'qwen', 'together', 'xai', 'zai'])
    expect(Object.keys(plain.providers.openai!)).toEqual(['models'])
    expect(Object.keys(plain.providers.google!).sort()).toEqual(['modelOverrides', 'models'])
    // Makers Pi already knows: only newer models and effort corrections, no address and no key at either level.
    for (const id of ['anthropic', 'moonshotai', 'together', 'xai', 'mistral', 'cerebras', 'fireworks']) {
      expect(Object.keys(plain.providers[id]!).filter((k) => k !== 'modelOverrides' && k !== 'models'), id).toEqual([])
    }
    for (const p of Object.values(plain.providers)) {
      for (const fix of Object.values((p.modelOverrides ?? {}) as Record<string, object>)) {
        expect(Object.keys(fix).filter((k) => k !== 'thinkingLevelMap' && k !== 'compat')).toEqual([])
      }
    }
    expect(JSON.stringify(plain)).not.toMatch(/helm-deepseek|DEEPSEEK_GATE/)
    expect(Object.values(plain.providers).flatMap((p) => p.baseUrl ?? []).sort()).toEqual(['https://api.perplexity.ai/orchestrator/v1', 'https://api.z.ai/api/paas/v4', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'])
    // The name of a key's variable, never a key.
    expect(Object.values(plain.providers).flatMap((p) => p.apiKey ?? []).sort()).toEqual(['$DASHSCOPE_API_KEY', '$PERPLEXITY_API_KEY'])
    const st = buildSettingsJson(undefined, { gate: false, shellPath: 'C:\\Git\\bin\\bash.exe' }) as Record<string, unknown>
    expect(st.defaultProvider).toBeUndefined()
    expect(st.shellPath).toBe('C:\\Git\\bin\\bash.exe')
    const custom = buildModelsJson('', { gate: false, custom: { baseUrl: 'http://127.0.0.1:8/v1/', model: 'm' } }) as { providers: Record<string, { baseUrl: string; apiKey: string }> }
    expect(custom.providers['helm-custom']).toMatchObject({ baseUrl: 'http://127.0.0.1:8/v1', apiKey: '$HELM_CUSTOM_API_KEY' })
  })
  it('the Pi child gets only the chosen provider’s key', () => {
    const env = buildPiEnv({ source: { HOME: '/h', OPENAI_API_KEY: 'shell' }, agentDir: '/a', token: '', key: { envName: 'GEMINI_API_KEY', value: 'g' }, chatId: 'c' })
    expect(env.GEMINI_API_KEY).toBe('g')
    expect(env.OPENAI_API_KEY).toBeUndefined()
    expect(env.DEEPSEEK_GATE_TOKEN).toBeUndefined()
  })
})

describe('generic instructions', () => {
  it('the default is for "the user"; a name and "about you" fill it in; nothing personal ships', () => {
    expect(STARTER_NOTE).toContain("You are Tinihero, the user's coding helper")
    expect(STARTER_NOTE).not.toMatch(/Morgan|Acme|Max plan/)
    const mine = renderStarterNote('Amy', 'I build shops.\n- Short answers please')
    expect(mine).toContain("You are Tinihero, Amy's coding helper")
    expect(mine).toContain('- I build shops.\n- Short answers please')
    expect(mine).not.toContain('{name}')
  })
})
