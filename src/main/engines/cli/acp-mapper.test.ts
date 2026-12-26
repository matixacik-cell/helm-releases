import { describe, expect, it } from 'vitest'
import { AcpMapper, acpKind, acpPlainError, acpTitle } from './acp-mapper'

describe('acpTitle / acpKind', () => {
  it('a shell step is named in plain words, the command kept as detail', () => {
    expect(acpTitle({ kind: 'execute', title: 'cat package.json', rawInput: { command: 'cat package.json' } })).toEqual({ title: 'Read package.json', detail: 'cat package.json' })
  })
  it('edits and reads name the file', () => {
    expect(acpTitle({ kind: 'edit', title: 'WriteFile', locations: [{ path: '/p/src/notes.md' }] })).toEqual({ title: 'Edited notes.md', detail: '/p/src/notes.md' })
    expect(acpTitle({ kind: 'read', title: 'ReadFile', locations: [{ path: '/p/a.ts' }] }).title).toBe('Read a.ts')
    expect(acpTitle({ kind: 'search', title: "Searching for 'foo' in src" }).title).toBe("Searching for 'foo' in src")
  })
  it('kinds', () => {
    expect(['read', 'edit', 'delete', 'search', 'fetch', 'execute', 'think', 'other'].map(acpKind)).toEqual(['read', 'edit', 'edit', 'search', 'search', 'bash', 'other', 'other'])
  })
})

describe('AcpMapper', () => {
  it('text chunks stream into one message; a tool step in between starts a new one', () => {
    const m = new AcpMapper('c1')
    m.beginTurn()
    const a = m.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Looking ' } })
    expect(a).toEqual([{ type: 'text-delta', chatId: 'c1', messageId: 'acp-1-1', text: 'Looking ' }])
    const t = m.map({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'ls', kind: 'execute', status: 'in_progress', rawInput: { command: 'ls' } })
    expect(t.map((e) => e.type)).toEqual(['message-done', 'tool-start'])
    expect(m.map({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })).toEqual([{ type: 'tool-end', chatId: 'c1', id: 't1', ok: true }])
    const b = m.map({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } })
    expect(b[0]).toMatchObject({ messageId: 'acp-1-2' })
    expect(m.endTurn()).toEqual([{ type: 'message-done', chatId: 'c1', messageId: 'acp-1-2', text: 'Done.' }])
    expect(m.lastMessage).toEqual({ id: 'acp-1-2', text: 'Done.' })
  })

  it('a refused step says Not allowed; a failed one its first line', () => {
    const m = new AcpMapper('c1')
    m.map({ sessionUpdate: 'tool_call', toolCallId: 'x', kind: 'execute', title: 'rm', status: 'pending' })
    expect(m.map({ sessionUpdate: 'tool_call_update', toolCallId: 'x', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Tool "run_shell_command" was canceled by the user.' } }] })).toEqual([
      { type: 'tool-end', chatId: 'c1', id: 'x', ok: false, summary: 'Not allowed' }
    ])
    m.map({ sessionUpdate: 'tool_call', toolCallId: 'y', kind: 'execute', title: 'npm test', status: 'pending' })
    expect(m.map({ sessionUpdate: 'tool_call_update', toolCallId: 'y', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'exit code 1\nmore' } }] })[0]).toMatchObject({ ok: false, summary: 'exit code 1' })
  })

  it('a step reported already finished starts and ends at once; ends only once', () => {
    const m = new AcpMapper('c1')
    const ev = m.map({ sessionUpdate: 'tool_call', toolCallId: 'z', kind: 'read', title: 'ReadFile', status: 'completed' })
    expect(ev.map((e) => e.type)).toEqual(['tool-start', 'tool-end'])
    expect(m.map({ sessionUpdate: 'tool_call_update', toolCallId: 'z', status: 'completed' })).toEqual([])
  })

  it('plan and usage', () => {
    const m = new AcpMapper('c1')
    expect(m.map({ sessionUpdate: 'plan', entries: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'in_progress' }] })).toEqual([
      { type: 'todos', chatId: 'c1', mode: 'replace', items: [{ id: 'p1', text: 'A', status: 'done' }, { id: 'p2', text: 'B', status: 'in_progress' }] }
    ])
    expect(m.map({ sessionUpdate: 'usage_update', used: 10, size: 100 })).toEqual([{ type: 'usage', chatId: 'c1', usedTokens: 10, limitTokens: 100 }])
    expect(m.map({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } })).toEqual([])
  })
})

describe('acpPlainError', () => {
  it('plan limits, sign-in and the rest', () => {
    expect(acpPlainError('Google AI', 'Quota exceeded for quota metric. RESOURCE_EXHAUSTED')).toBe('Your Google AI plan hit its usage limit for now. Try again later, or pick another model.')
    expect(acpPlainError('GitHub Copilot', 'Authentication required')).toBe('GitHub Copilot needs you to sign in again: Settings > Subscriptions > GitHub Copilot > Settings.')
    expect(acpPlainError('X', 'odd thing\nstack')).toBe('odd thing')
  })
})

describe('the computer step on ACP programs', () => {
  it("finds Tinihero's computer tool by Gemini's title or _meta, Copilot's input; a shell command never is it", async () => {
    const { isHelmComputerTool, computerToolInput } = await import('./acp-mapper')
    expect(isHelmComputerTool({ title: 'computer(action: apps)', kind: 'other' })).toBe(true)
    expect(isHelmComputerTool({ title: 'whatever', _meta: { 'gemini-cli': { mcp: { server_name: 'helm-computer', tool_name: 'computer' } } } })).toBe(true)
    expect(isHelmComputerTool({ title: 'computer', rawInput: { action: 'act', app: 'Notes' } })).toBe(true)
    expect(isHelmComputerTool({ title: 'helm-computer computer (MCP)' })).toBe(true)
    expect(isHelmComputerTool({ title: 'computer', kind: 'execute', rawInput: { command: 'computer apps' } })).toBe(false)
    expect(isHelmComputerTool({ title: 'ls -la', rawInput: { command: 'ls -la' } })).toBe(false)
    expect(isHelmComputerTool({ title: 'ReadFile notes.md', kind: 'read' })).toBe(false)
    expect(computerToolInput({ title: 'computer(action: act, app: TextEdit, actions: [2 items])' })).toEqual({ action: 'act', app: 'TextEdit' })
  })
  it('a computer row: kind computer, plain title, the result line as the real title', () => {
    const m = new AcpMapper('c1')
    m.beginTurn()
    const start = m.map({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'computer(action: apps)', kind: 'other', status: 'pending' })
    expect(start[0]).toMatchObject({ type: 'tool-start', kind: 'computer', title: 'Checked the open apps', tool: 'mcp__helm-computer__computer' })
    const end = m.map({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Checked the open apps\n3 apps open: Finder' } }] })
    expect(end).toEqual([{ type: 'tool-end', chatId: 'c1', id: 't1', ok: true, title: 'Checked the open apps', summary: '3 apps open: Finder' }])
  })
})
