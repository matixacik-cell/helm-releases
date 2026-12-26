import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryStepTitle, privateMemory, rememberText, type MemoryChat } from '@shared/memory'
import type { Engine } from '@shared/engine'
import { ChatManager } from '../chat-manager'
import { createClaudeEngine } from '../engines/claude'
import { EventLog, FakeChild, fakeSpawner, loadSegments } from '../engines/claude/test-helpers'
import { CliEngine } from '../engines/cli'
import { createPiEngine } from '../engines/pi'
import * as pi from '../engines/pi/testing/fake-pi'
import { MemoryService } from './service'
import { memoryBlock } from './store'

// `deaf` = a folder watch that reports nothing, as macOS does for a change made while the watch is still starting.
const watching = vi.hoisted(() => ({ deaf: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const watch = (path: string, options: object, listener: () => void) => fs.watch(path, options, () => { if (!watching.deaf) listener() })
  return { ...fs, default: { ...fs, watch }, watch }
})
// Only a backstop: a busy Mac may answer late, an idle one answers in milliseconds.
const soon = { timeout: 10_000, interval: 20 }
vi.setConfig({ testTimeout: 30_000 })

let dir: string
let memory: MemoryService
const chat = 'ZZ-TEST-chat'
const note = { title: 'ZZ-TEST writing', text: 'Use brief sentences in my reports.', source: chat }
const status = async () => await memory.action({ kind: 'chat', chat }) as MemoryChat
const list = () => memory.store.list().notes
const save = () => memory.action({ kind: 'save', note })

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ZZ-TEST-memory-'))
  memory = new MemoryService(dir, () => {})
  await memory.start()
})
afterEach(async () => {
  watching.deaf = false
  memory.stop()
  await memory.store.run(async () => {})
  rmSync(dir, { recursive: true, force: true })
})

async function call(name: string, args: object, bearer = memory.access(chat)) {
  const response = await fetch(bearer!.url, {
    method: 'POST', headers: { ...bearer!.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  })
  const json = await response.json() as { result: { content: { text: string }[]; isError?: boolean } }
  return json.result
}

describe('personal notes', () => {
  it('round trips a plain file, preserves custom fields, sees outside edits and refuses a stale delete', async () => {
    await save()
    const folder = memory.store.folder
    const path = join(folder, readdirSync(folder)[0]!)
    const raw = readFileSync(path, 'utf8')
    expect(raw).toMatch(/^---\ntitle: "ZZ-TEST writing"\ncreated: .+\nsource: "ZZ-TEST-chat"\n---/)
    expect(list()[0]).toMatchObject(note)
    const old = list()[0]!
    writeFileSync(path, raw.replace('title:', 'tags: [writing]\ntitle:').replace(note.text, 'Outside changes'))
    await vi.waitFor(() => expect(list()[0]?.text).toBe('Outside changes'), soon)
    await expect(memory.action({ kind: 'remove', ...old })).rejects.toThrow('changed')
    await memory.action({ kind: 'save', note: { ...list()[0]!, text: 'New text' } })
    expect(readFileSync(path, 'utf8')).toContain('tags: [writing]')
    expect(list()[0]).toMatchObject({ created: old.created, source: chat, text: 'New text' })
    await memory.action({ kind: 'remove', ...list()[0]! })
    expect(readdirSync(folder)).toEqual([])
    await expect(memory.store.remove('../steal', 'x')).rejects.toThrow()
  })

  it('watches a chosen folder, skips links and sensitive files, and remembers the folder', async () => {
    const folder = join(dir, 'ZZ-TEST-vault')
    mkdirSync(folder)
    await memory.store.choose(folder)
    writeFileSync(join(dir, 'elsewhere.md'), 'Do not read')
    if (process.platform !== 'win32') symlinkSync(join(dir, 'elsewhere.md'), join(folder, 'link.md'))
    writeFileSync(join(folder, 'Secret.md'), 'my password is ZZ-TEST')
    writeFileSync(join(folder, 'Outside.md'), 'A note without front matter')
    await vi.waitFor(() => expect(list().map(n => n.title)).toEqual(['Outside']), soon)
    memory.stop()
    memory = new MemoryService(dir, () => {})
    await memory.start()
    expect(memory.store.folder).toBe(folder)
    expect(await memory.enter(chat, true)).toContain('A note without front matter')
  })

  it('still finds a note the folder watch never reported: right after choosing, and when the page opens', async () => {
    const folder = join(dir, 'ZZ-TEST-vault')
    mkdirSync(folder)
    watching.deaf = true
    await memory.store.choose(folder)
    writeFileSync(join(folder, 'First.md'), 'Written while the watch was starting')
    await vi.waitFor(() => expect(list().map(n => n.title)).toEqual(['First']), soon)
    writeFileSync(join(folder, 'Second.md'), 'Missed later')
    const page = await memory.action({ kind: 'list' }) as ReturnType<typeof memory.store.list>
    expect(page.notes.map(n => n.title).sort()).toEqual(['First', 'Second'])
  })

  it('ranks by use then date, budgets even titles, and recalls only an id given to this chat', async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ ...note, id: String(i), version: 'v', created: i, uses: i === 1 ? 2 : 0 }))
    const block = memoryBlock(many)
    expect(Buffer.byteLength(block.text)).toBeLessThanOrEqual(5400)
    expect(block.refs.slice(0, 3).map(r => r.id)).toEqual(['1', '299', '298'])
    // Past the cap: whole notes on top, then only titles, then a count of the rest.
    expect(block.refs.slice(0, 3).some(r => r.titleOnly)).toBe(false)
    const firstTitle = block.refs.findIndex(r => r.titleOnly)
    expect(firstTitle).toBeGreaterThan(5)
    expect(block.refs.slice(firstTitle).every(r => r.titleOnly)).toBe(true)
    expect(block.text).toContain(`${300 - block.refs.length} more notes are not listed.`)
    expect(memoryBlock(many.slice(0, 20)).refs.some(r => r.titleOnly)).toBe(false)
    await save()
    await memory.action({ kind: 'save', note: { title: 'Long note', text: 'Details '.repeat(1000) } })
    const prompt = await memory.enter(chat, true)
    expect(prompt).toContain('Long note')
    expect(prompt).not.toContain('Details')
    const ref = (await status()).given.find(n => n.titleOnly)!
    expect((await call('read_memory', { id: ref.id })).content[0]?.text).toContain('Details')
    // Only a note the model asked for moves up: every chat gets the others anyway.
    expect(Object.fromEntries(list().map(n => [n.title, n.uses]))).toEqual({ 'ZZ-TEST writing': 0, 'Long note': 1 })
    expect(list().every(n => n.lastUsed)).toBe(true)
    expect((await status()).given.some(n => n.titleOnly)).toBe(false)
    expect((await call('read_memory', { id: '../z' })).isError).toBe(true)
    expect(await memory.enter(chat, false)).toBe('')
    memory.leave(chat)
    expect((await call('read_memory', { id: ref.id })).isError).toBe(true)
  })

  it('offers only a temporary draft, dismisses, saves the edit once, rejects writes from tools', async () => {
    await memory.enter(chat, true)
    const args = { text: note.text, why: 'Preferred style' }
    expect((await call('propose_memory', args)).isError).toBeUndefined()
    const draft = (await status()).proposal!
    expect(draft).toMatchObject(args)
    expect(readdirSync(memory.store.folder)).toEqual([])
    await memory.action({ kind: 'dismiss', chat, key: draft.key })
    expect((await status()).proposal).toBeUndefined()
    expect(readdirSync(memory.store.folder)).toEqual([])
    expect((await call('save_memory', args)).isError).toBe(true)
    await memory.action({ kind: 'offer', chat, text: note.text })
    const proposalKey = (await status()).proposal!.key
    const edited = { kind: 'save' as const, proposalKey, note: { ...note, text: 'Edited' } }
    await memory.action(edited)
    await expect(memory.action(edited)).rejects.toThrow('expired')
    expect(list().map(n => n.text)).toEqual(['Edited'])
    // The model cannot replace a waiting suggestion, the user can.
    await call('propose_memory', args)
    expect((await call('propose_memory', { ...args, text: 'Second' })).isError).toBe(true)
    await memory.action({ kind: 'offer', chat, text: 'His own words' })
    expect((await status()).proposal?.text).toBe('His own words')
  })

  it('a branch keeps the list and the switch of its first chat, a deleted chat leaves nothing', async () => {
    await save()
    await memory.enter(chat, true)
    await memory.action({ kind: 'branch', chat: 'ZZ-TEST-branch', from: chat })
    expect((await memory.action({ kind: 'chat', chat: 'ZZ-TEST-branch' }) as MemoryChat).given).toEqual((await status()).given)
    await memory.action({ kind: 'toggle', chat, enabled: false })
    await memory.forget(chat)
    expect(readFileSync(join(dir, 'memory-state.json'), 'utf8')).not.toContain(chat)
    expect(list()).toHaveLength(1)
  })

  it('names its steps in plain words on every engine', () => {
    expect(memoryStepTitle('mcp__helm-memory__read_memory')).toBe('Read a memory note')
    expect(memoryStepTitle('mcp__helm_memory__propose_memory')).toBe('Suggested a memory note')
    expect(memoryStepTitle('mcp__figma__read_memory')).toBeUndefined()
  })

  it('takes a plain "remember that" as a note, and leaves questions and longer requests to the model', () => {
    expect(rememberText('Remember that I dictate. Ask one short question before editing.')).toBe('I dictate. Ask one short question before editing.')
    expect(rememberText('please remember that: dates go day first')).toBe('dates go day first')
    expect(rememberText('Remember that bug we fixed? Fix it again')).toBeUndefined()
    expect(rememberText('Remember that I dictate.\n\nNow fix the header.')).toBeUndefined()
    expect(rememberText('Do you remember that page')).toBeUndefined()
  })

  it('refuses secrets in proposals, their reasons, manual saves and edits', async () => {
    await memory.enter(chat, true)
    for (const secret of ['password is ZZ-TEST', 'API_KEY=ZZ-TEST', 'token: ZZ-TEST', 'Bearer ZZ-TEST-ABC', '4111 1111 1111 1111', 'sk-ZZTESTABC', '-----BEGIN PRIVATE KEY-----', 'cvv: 123', 'password hunter2', 'my pin 4821', 'sk_live_ZZTESTabc', 'the login code is 482913', 'ZZTEST0a1b2c3d4e5f6a7b8c9d0e1f', 'SK31 1200 0000 1987 4263 7541']) {
      const text = 'ZZ-TEST intro\n' + secret + '\nmy preference'
      expect(privateMemory(text)).toBe(true)
      expect((await call('propose_memory', { text: 'Fine', why: text })).isError).toBe(true)
      await expect(memory.action({ kind: 'offer', chat, text })).rejects.toThrow('passwords')
      await expect(memory.action({ kind: 'save', note: { ...note, text } })).rejects.toThrow('passwords')
    }
    expect((await status()).proposal).toBeUndefined()
    expect(list()).toEqual([])
    for (const fine of ['Use the colour #242624 for cards.', 'I keep logins in a password manager.', 'The key is to answer first.', 'Pin my projects to the top.', 'My budget is 250000 a year.', 'Write dates as 22.12.2026, 17:08.'])
      expect([fine, privateMemory(fine)]).toEqual([fine, false])
  })

  it('checks both switches at call time and persists them across a restart', async () => {
    await save()
    const access = memory.access(chat)
    await memory.enter(chat, true)
    await memory.action({ kind: 'toggle', chat, enabled: false })
    expect(await memory.enter(chat, true)).toBe('')
    expect(memory.access(chat)).toBeUndefined()
    expect((await call('read_memory', { id: list()[0]!.id }, access)).isError).toBe(true)
    expect(await memory.enter('ZZ-TEST-other', true)).toContain(note.text)
    await memory.action({ kind: 'toggle', enabled: false })
    memory.stop()
    memory = new MemoryService(dir, () => {})
    await memory.start()
    expect(await memory.enter('ZZ-TEST-other', true)).toBe('')
    await memory.action({ kind: 'toggle', enabled: true })
    expect(await memory.enter(chat, true)).toBe('')
  })
})

describe('interactive chat on recorded and fake streams', () => {
  it('memory switched on in a running chat: the next message has the tools, on the same session', async () => {
    const starts: { memory?: unknown; resume?: string }[] = []
    const engine = {
      startChat: async (o: { memory?: unknown; resumeSessionId?: string }) => {
        starts.push({ memory: o.memory, resume: o.resumeSessionId })
        return { send: async () => {}, steer: async () => false, cancel: async () => {}, dispose: async () => {}, respondToApproval: () => {} }
      }
    } as unknown as Engine
    await memory.action({ kind: 'toggle', chat, enabled: false })
    const manager = new ChatManager(() => engine, () => {}, { memory })
    try {
      await manager.start({ chatId: chat, projectDir: dir, brain: 'claude', access: 'full', resumeSessionId: 'ZZ-TEST-session' })
      await manager.send(chat, { text: 'ZZ-TEST off' }, undefined, 'continue')
      await memory.action({ kind: 'toggle', chat, enabled: true })
      await manager.send(chat, { text: 'ZZ-TEST on' }, undefined, 'continue')
      await manager.send(chat, { text: 'ZZ-TEST again' }, undefined, 'continue')
      expect(starts.map(s => [!!s.memory, s.resume])).toEqual([[false, 'ZZ-TEST-session'], [true, 'ZZ-TEST-session']])
    } finally { await manager.disposeAll() }
  })

  it.each(['claude', 'cli', 'deepseek'] as const)('gives %s the block with the first request and the scoped tools', async brain => {
    await save()
    const events = new EventLog()
    const child = new FakeChild({ segments: loadSegments('07-plain-lean-default-model.jsonl') })
    const claude = fakeSpawner([child])
    const fakePi = pi.fakeSpawner(() => ({ segments: pi.loadSegments('01-rpc-plain-tools-followup.jsonl') }))
    const log = join(dir, 'ZZ-TEST-codex.jsonl')
    writeFileSync(join(dir, 'fake-auth.json'), JSON.stringify({ email: 'ZZ-TEST@example.com', plan: 'plus' }))
    const env = { HOME: dir, CODEX_HOME: dir, PATH: process.env.PATH ?? '', HELM_FAKE_CODEX_LOG: log }
    const engine: Engine = brain === 'claude' ? createClaudeEngine({ spawn: claude.spawn, sourceEnv: env, claudePath: '/fake/claude' })
      : brain === 'cli' ? new CliEngine({
        state: async () => ({ installed: true, connected: true }),
        codex: () => ({ env, nodeRunner: process.execPath, program: { launcher: { kind: 'node', path: resolve(__dirname, '../../../scripts/lib/fake-codex.mjs') }, helmOwned: false } })
      }) : createPiEngine({ env, gateToken: 'ZZ-TEST', gateUrl: 'http://127.0.0.1:9/v1/', agentDir: join(dir, 'agent'), sessionDir: join(dir, 'sessions'), spawn: fakePi.spawn })
    const manager = new ChatManager(() => engine, events.emit, { memory })
    try {
      await manager.start({ chatId: chat, projectDir: dir, brain, access: 'full', ...(brain === 'cli' && { model: 'chatgpt/gpt-6.1-sol' }) })
      await manager.send(chat, { text: 'ZZ-TEST hello' }, undefined, 'first')
      expect(events.of('turn-done').at(-1)?.reason).toBe('complete')
      expect((await status()).given[0]?.title).toBe(note.title)
      if (brain === 'claude') {
        const args = claude.calls[0]!.args
        expect(args.join(' ')).not.toContain(note.text)
        expect(readFileSync(args[args.indexOf('--mcp-config') + 1]!, 'utf8')).toContain('helm-memory')
        expect(JSON.stringify(child.written)).toContain(note.text)
      } else if (brain === 'cli') {
        const lines = readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l))
        const params = lines.find(l => l.method === 'thread/start').params
        expect(params.config.mcp_servers['helm-memory'].url).toBe(memory.access(chat)?.url)
        expect(params.developerInstructions).not.toContain(note.text)
        expect(lines.find(l => l.method === 'turn/start').params.input[0].text).toContain(note.text)
      } else {
        const call = fakePi.calls[0]!
        expect(readFileSync(call.env.HELM_MCP_FILE!, 'utf8')).toContain('helm-memory')
        expect(call.child.commands.find(c => c.type === 'prompt')?.message).toContain(note.text)
      }
    } finally { await manager.disposeAll(); await engine.dispose?.() }
  })
})
