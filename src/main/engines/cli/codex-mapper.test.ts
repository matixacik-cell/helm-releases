import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CodexMapper, fileChangeTitle, generatedImagePath, itemStep, plainError, unwrapShell } from './codex-mapper'

const m = () => new CodexMapper({ chatId: 'c1', model: 'gpt-6.1-sol', now: () => 42 })

describe('unwrapShell', () => {
  it('drops the login shell Codex wraps commands in', () => {
    expect(unwrapShell("/bin/zsh -lc 'npm test'")).toBe('npm test')
    expect(unwrapShell('bash -lc "ls -la"')).toBe('ls -la')
    expect(unwrapShell("/bin/bash -lc 'echo '\\''hi'\\'''")).toBe("echo 'hi'")
    expect(unwrapShell('git status')).toBe('git status')
  })
})

describe('itemStep', () => {
  it('names a command in plain words and keeps the command as detail', () => {
    const s = itemStep({ type: 'commandExecution', id: 'a', command: "/bin/zsh -lc 'cat package.json'", commandActions: [{ type: 'read', command: 'cat package.json', name: 'package.json', path: 'package.json' }] })
    expect(s).toMatchObject({ kind: 'read', title: 'Read package.json', detail: 'cat package.json', tool: 'shell' })
  })
  it('a search command is a search step', () => {
    expect(itemStep({ type: 'commandExecution', id: 'a', command: "rg -n 'foo' src", commandActions: [{ type: 'search', command: 'rg', query: 'foo', path: 'src' }] })?.kind).toBe('search')
  })
  it('file changes: created / edited / several', () => {
    expect(fileChangeTitle({ changes: [{ path: 'src/a.ts', kind: { type: 'add' } }] })).toMatchObject({ title: 'Created a.ts', kind: 'write' })
    expect(fileChangeTitle({ changes: [{ path: 'src/a.ts', kind: { type: 'update', move_path: null } }] })).toMatchObject({ title: 'Edited a.ts', kind: 'edit' })
    expect(fileChangeTitle({ changes: [{ path: 'a', kind: { type: 'update' } }, { path: 'b', kind: { type: 'add' } }] }).title).toBe('Edited 2 files')
  })
  it('web search and MCP tools', () => {
    expect(itemStep({ type: 'webSearch', id: 'w', query: 'vite 8 release', action: { type: 'search', query: 'vite 8 release', queries: null } })?.title).toMatch(/Searched the web for "vite 8 release"/)
    expect(itemStep({ type: 'mcpToolCall', id: 'x', server: 'github', tool: 'list_issues' })?.title).toBe('Used github: list_issues')
  })
  it('reasoning and messages are not steps', () => {
    expect(itemStep({ type: 'reasoning', id: 'r' })).toBeUndefined()
    expect(itemStep({ type: 'agentMessage', id: 'r' })).toBeUndefined()
  })
  it('image generation is a step, and only a real image path is shown', () => {
    expect(itemStep({ type: 'imageGeneration', id: 'g', revisedPrompt: 'a blue whale' })).toMatchObject({ title: 'Making an image', tool: 'image_generation', detail: 'a blue whale' })
    expect(generatedImagePath({ savedPath: '/tmp/whale.png' })).toBe('/tmp/whale.png')
    expect(generatedImagePath({ savedPath: 'whale.png' })).toBeUndefined()
    expect(generatedImagePath({ savedPath: '/tmp/notes.txt' })).toBeUndefined()
  })
})

describe('CodexMapper', () => {
  it('streams text deltas and finishes the message without repeating it', () => {
    const x = m()
    expect(x.map('item/agentMessage/delta', { itemId: 'm1', delta: 'Hel' }).events).toEqual([{ type: 'text-delta', chatId: 'c1', messageId: 'm1', text: 'Hel' }])
    x.map('item/agentMessage/delta', { itemId: 'm1', delta: 'lo' })
    const done = x.map('item/completed', { item: { type: 'agentMessage', id: 'm1', text: 'Hello' } }).events
    expect(done).toEqual([{ type: 'message-done', chatId: 'c1', messageId: 'm1', text: 'Hello' }])
    expect(x.answered).toBe(true)
  })

  it('a message with no deltas still shows its text', () => {
    const ev = m().map('item/completed', { item: { type: 'agentMessage', id: 'm2', text: 'Whole' } }).events
    expect(ev.map((e) => e.type)).toEqual(['text-delta', 'message-done'])
  })

  it('a command: tool-start then tool-end with a line count', () => {
    const x = m()
    const item = { type: 'commandExecution', id: 'c', command: "/bin/zsh -lc 'ls -la'", commandActions: [{ type: 'listFiles', command: 'ls -la', path: null }], status: 'inProgress' }
    const start = x.map('item/started', { item }).events
    expect(start).toEqual([{ type: 'tool-start', chatId: 'c1', id: 'c', kind: 'search', title: expect.any(String), detail: 'ls -la', tool: 'shell' }])
    const end = x.map('item/completed', { item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: 'a\nb\n' } }).events
    expect(end).toEqual([{ type: 'tool-end', chatId: 'c1', id: 'c', ok: true, summary: '2 lines' }])
  })

  it('a failed and a declined command', () => {
    const x = m()
    expect(x.map('item/completed', { item: { type: 'commandExecution', id: 'f', command: 'false', status: 'failed', exitCode: 1 } }).events.at(-1)).toMatchObject({ type: 'tool-end', ok: false, summary: 'exit 1' })
    expect(x.map('item/completed', { item: { type: 'commandExecution', id: 'd', command: 'rm x', status: 'declined' } }).events.at(-1)).toMatchObject({ type: 'tool-end', ok: false, summary: 'Not allowed' })
  })

  it('plan updates replace the checklist', () => {
    const ev = m().map('turn/plan/updated', { plan: [{ step: 'A', status: 'completed' }, { step: 'B', status: 'inProgress' }, { step: 'C', status: 'pending' }] }).events
    expect(ev).toEqual([
      {
        type: 'todos',
        chatId: 'c1',
        mode: 'replace',
        items: [
          { id: 'p1', text: 'A', status: 'done' },
          { id: 'p2', text: 'B', status: 'in_progress' },
          { id: 'p3', text: 'C', status: 'pending' }
        ]
      }
    ])
  })

  it('token usage feeds the context meter and one spend line per update', () => {
    const r = m().map('thread/tokenUsage/updated', {
      turnId: 't1',
      tokenUsage: { last: { inputTokens: 1200, cachedInputTokens: 200, cacheWriteInputTokens: 0, outputTokens: 330 }, total: {}, modelContextWindow: 400000 }
    })
    expect(r.events).toEqual([{ type: 'usage', chatId: 'c1', usedTokens: 1530, limitTokens: 400000 }])
    expect(r.spend).toEqual({ key: 'x:c1:t1:1', at: 42, model: 'gpt-6.1-sol', input: 1000, cacheWrite: 0, output: 330 })
  })

  it('counts the latest prompt and non-reasoning output for context, and all generated tokens for spend', () => {
    const r = m().map('thread/tokenUsage/updated', {
      turnId: 't5',
      tokenUsage: {
        last: { inputTokens: 27_568, cachedInputTokens: 26_624, outputTokens: 10_809, reasoningOutputTokens: 10_800, totalTokens: 38_377 },
        total: { totalTokens: 148_715 },
        modelContextWindow: 272_000
      }
    })
    expect(r.events).toEqual([{ type: 'usage', chatId: 'c1', usedTokens: 27_577, limitTokens: 272_000 }])
    expect(r.spend).toEqual({ key: 'x:c1:t5:1', at: 42, model: 'gpt-6.1-sol', input: 944, cacheWrite: 0, output: 10_809 })
  })

  it('errors: retries are quiet, a final one is one plain line', () => {
    const x = m()
    expect(x.map('error', { error: { message: 'stream disconnected' }, willRetry: true }).events).toEqual([])
    expect(x.map('error', { error: { message: "You've hit your usage limit." }, willRetry: false }).events).toEqual([
      { type: 'error', chatId: 'c1', message: 'Your ChatGPT plan hit its usage limit for now. Try again later, or pick another model.' }
    ])
  })

  it('a finished image is a step plus the picture; a failure is only the step', () => {
    const x = m()
    const start = x.map('item/started', { item: { type: 'imageGeneration', id: 'g', status: 'inProgress', revisedPrompt: null, failure: null, result: '' } }).events
    expect(start).toEqual([{ type: 'tool-start', chatId: 'c1', id: 'g', kind: 'other', title: 'Making an image', tool: 'image_generation' }])
    const done = x.map('item/completed', { item: { type: 'imageGeneration', id: 'g', status: 'completed', revisedPrompt: 'a blue whale', failure: null, savedPath: '/tmp/whale.png', result: 'abc' } }).events
    expect(done).toEqual([
      { type: 'tool-end', chatId: 'c1', id: 'g', ok: true, summary: 'image', title: 'Made an image' },
      { type: 'generated-image', chatId: 'c1', id: 'g', path: '/tmp/whale.png' }
    ])
    const failed = m().map('item/completed', {
      item: { type: 'imageGeneration', id: 'h', status: 'failed', failure: { type: 'usageLimitExceeded', limitId: 'img', resetsAt: null }, result: '' }
    }).events
    expect(failed).toEqual([
      { type: 'tool-start', chatId: 'c1', id: 'h', kind: 'other', title: 'Making an image', tool: 'image_generation' },
      { type: 'tool-end', chatId: 'c1', id: 'h', ok: false, summary: 'Image limit reached' }
    ])
  })

  it('a recorded real image turn (Codex 0.171): Making an image, then the saved picture', () => {
    // Trimmed from a real `codex app-server` turn: the 1.6 MB base64 swapped for a 1px png, the home folder for /Users/you.
    const lines = readFileSync(join(__dirname, 'fixtures', 'codex-image-generation.jsonl'), 'utf8').trim().split('\n')
    const x = m()
    const events = lines.flatMap((l) => {
      const { method, params } = JSON.parse(l) as { method: string; params: Record<string, unknown> }
      return x.map(method, params).events
    })
    const id = 'exec-0001'
    expect(events.find((e) => e.type === 'tool-start')).toEqual({ type: 'tool-start', chatId: 'c1', id, kind: 'other', title: 'Making an image', tool: 'image_generation' })
    expect(events.find((e) => e.type === 'tool-end')).toEqual({ type: 'tool-end', chatId: 'c1', id, ok: true, summary: 'image', title: 'Made an image' })
    expect(events.find((e) => e.type === 'generated-image')).toEqual({
      type: 'generated-image',
      chatId: 'c1',
      id,
      path: `/Users/you/.codex/generated_images/00000000-0000-4000-8000-0000000000d7/${id}.png`
    })
    expect(events.filter((e) => e.type === 'generated-image')).toHaveLength(1)
  })

  it('turn end: complete, interrupted, failed', () => {
    const x = m()
    expect(x.turnEnd({ turn: { status: 'completed' } })).toEqual({ reason: 'complete', events: [] })
    expect(x.turnEnd({ turn: { status: 'interrupted' } })).toEqual({ reason: 'cancelled', events: [] })
    expect(x.turnEnd({ turn: { status: 'failed', error: { message: '401 Unauthorized' } } })).toEqual({
      reason: 'error',
      events: [{ type: 'error', chatId: 'c1', message: 'ChatGPT needs you to sign in again: Settings > Subscriptions > ChatGPT > Add account.' }]
    })
  })
})

describe('plainError', () => {
  it('keeps the first line of anything else', () => {
    expect(plainError('Something odd\nstack...')).toBe('Something odd')
  })
})
