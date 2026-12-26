import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import type { EngineEvent } from '@shared/engine'
import { StateStore } from '../state-store'
import { ChatManager } from '../chat-manager'
import { CliEngine } from '../engines/cli'
import { buildClaudeArgs } from '../engines/claude/launch'
import { createPiEngine } from '../engines/pi'
import { fakeSpawner } from '../engines/pi/testing/fake-pi'
import { ChatSearch } from './service'
import { indexBatch, prepareIndex } from './index-db'

it('gives Claude two read tools on both platforms, with no passage or token on the command line', () => {
  for (const nodePath of ['/ZZ-TEST/node', undefined]) {
    const chatSearch = { nodePath: '/ZZ-TEST/node', script: '/ZZ-TEST/chats.mjs' }
    const args = buildClaudeArgs({ access: 'ask', systemPrompt: 'ZZ-TEST', chatSearch, nodePath })
    expect(JSON.parse(args[args.indexOf('--mcp-config') + 1]!).mcpServers['helm-chats']).toMatchObject({
      command: chatSearch.nodePath, args: [chatSearch.script], alwaysLoad: true, env: { ELECTRON_RUN_AS_NODE: '1' }
    })
    expect(args[args.indexOf('--allowedTools') + 1]).toContain('mcp__helm-chats__search_chats,mcp__helm-chats__read_chat_passage')
    expect(args.join(' ')).not.toContain('HELM_CHATS_TOKEN')
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe('ZZ-TEST')
  }
})

it('gives a chat on an API key model the same two read tools, and its access only in a private file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-chat-search-pi-'))
  const fake = fakeSpawner(() => ({}))
  const model = 'moonshotai/kimi-k3.1-pro'
  const engine = createPiEngine({
    agentDir: join(dir, 'pi'), spawn: fake.spawn, env: { HOME: dir },
    providers: {
      key: () => 'ZZ-TEST-key', custom: () => null,
      apiKeys: () => [{ provider: 'moonshotai', tail: 'TEST', models: [{ id: 'kimi-k3.1-pro', label: '', hint: '' }] }],
      launcher: () => ({ launcher: { kind: 'node', path: '/ZZ-TEST/pi.js' }, nodePath: '/ZZ-TEST/node' })
    }
  })
  const access = vi.fn((_chat: string) => ({ nodePath: '/ZZ-TEST/node', script: '/ZZ-TEST/chats.mjs', socket: '/ZZ-TEST/sock', token: 'ZZ-TEST$token' }))
  const manager = new ChatManager(() => engine, () => {}, { chatSearch: () => ({ access, reset: () => {}, sources: () => [] }) })
  try {
    await manager.start({ chatId: 'ZZ-TEST', projectDir: dir, brain: 'deepseek', model, keyModel: model, access: 'ask' })
    expect(access).toHaveBeenCalledWith('ZZ-TEST')
    const { args, env } = fake.calls[0]!
    expect(args[args.indexOf('--tools') + 1]).toContain('mcp__*')
    expect(JSON.stringify([args, env])).not.toContain('ZZ-TEST$token')
    const { servers } = JSON.parse(readFileSync(env.HELM_MCP_FILE!, 'utf8'))
    expect(servers['helm-chats']).toMatchObject({
      command: '/ZZ-TEST/node', args: ['/ZZ-TEST/chats.mjs'], exposure: 'direct',
      // Pi reads a lone `$` as a variable, so it is doubled.
      env: { ELECTRON_RUN_AS_NODE: '1', HELM_CHATS_SOCKET: '/ZZ-TEST/sock', HELM_CHATS_TOKEN: 'ZZ-TEST$$token' }
    })
    await manager.start({ chatId: 'ZZ-TEST-off', projectDir: dir, brain: 'deepseek', model, keyModel: model, access: 'ask', noKnowledgeAdd: true })
    expect(access).toHaveBeenCalledTimes(1)
  } finally {
    await manager.disposeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('FakeCodex runs both real MCP calls and streams an answer citing the original message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-chat-search-'))
  const home = join(dir, '.codex')
  mkdirSync(home)
  writeFileSync(join(home, 'fake-auth.json'), JSON.stringify({ email: 'ZZ-TEST@example.com', plan: 'plus' }))
  const file = join(dir, 'helm-state.sqlite')
  const store = new StateStore(file)
  const chatId = 'ZZ-TEST-new'
  const source = 'ZZ-TEST-old'
  const answer = 'ZZ-TEST ships on Friday.'
  const base = { createdAt: Date.now(), title: 'ZZ-TEST', projectId: null }
  store.save({ chats: {
    [chatId]: JSON.stringify({ ...base, id: chatId, timeline: [] }),
    [source]: JSON.stringify({ ...base, id: source, timeline: [
      { id: 'm', kind: 'user', text: 'When is the orchard launch?' },
      { id: 'a', kind: 'text', text: answer, done: true }
    ] })
  } })
  const db = new DatabaseSync(file)
  prepareIndex(db)
  indexBatch(db)
  db.close()
  let enabled = true
  const service = new ChatSearch({
    file, nodePath: process.execPath, script: join(__dirname, 'bin/chats.mjs'), enabled: () => enabled, shared: () => []
  })
  const engine = new CliEngine({
    codex: () => ({
      program: { launcher: { kind: 'node', path: resolve(__dirname, '../../../scripts/lib/fake-codex.mjs') }, helmOwned: false },
      env: { HOME: dir, CODEX_HOME: home, PATH: process.env.PATH ?? '' },
      nodeRunner: process.execPath
    }),
    state: async () => ({ installed: true, connected: true })
  })
  const events: EngineEvent[] = []
  const manager = new ChatManager(() => engine, event => events.push(event), { chatSearch: () => service })
  try {
    await vi.waitFor(() => expect(service.access(chatId)).toBeDefined())
    await manager.start({ chatId, projectDir: dir, brain: 'cli', model: 'chatgpt/gpt-6.1-sol', access: 'ask' })
    await manager.send(chatId, { text: 'ZZ-TEST recall' })
    expect(events.some(e => e.type === 'text-delta')).toBe(true)
    const result = events.find(e => e.type === 'message-done')
    expect(result?.text).toContain(answer)
    expect(result?.chatSources).toEqual([{ chatId: source, itemId: 'm', match: [12, 26] }])
    expect(service.sources('another', result!.text)).toEqual([])
    // A running process must lose access without waiting for a model restart.
    const { socket, token } = service.access(chatId)!
    const call = (name: string, args: object) => new Promise<string>((resolve, reject) => {
      const conn = createConnection(socket)
      let response = ''
      conn.setEncoding('utf8').on('data', chunk => { response += chunk })
      conn.on('error', reject).on('end', () => resolve(response))
      conn.write(JSON.stringify({ token, name, args }) + '\n')
    })
    enabled = false
    const id = result!.text.match(/chat:(\w+)/)![1]
    expect(await call('read_chat_passage', { id })).toContain('unavailable')
    expect(await call('search_chats', { query: 'orchard' })).toContain('unavailable')
    enabled = true
    service.reset(chatId)
    expect(await call('read_chat_passage', { id })).toContain('unavailable')
    expect(service.sources(chatId, result!.text)).toEqual([])
  } finally {
    await manager.disposeAll()
    await engine.dispose()
    service.close()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
