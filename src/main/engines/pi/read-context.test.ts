import { beforeAll, describe, expect, it } from 'vitest'
import { READ_CONTEXT_EXTENSION_SOURCE } from './read-context'

type Message = Record<string, unknown> & { content: unknown[] }
type Handler = (event: { messages: Message[] }) => { messages: Message[] } | undefined

const contents = 'Release checklist and signup hours\n'.repeat(200)
const read = (id: string, path = 'checklist.md', offset?: number, name = 'read'): Message => ({
  role: 'assistant', content: [{ type: 'toolCall', id, name, arguments: { path, offset } }]
})
const result = (id: string, text = contents, overrides: Record<string, unknown> = {}): Message => ({
  role: 'toolResult', toolCallId: id, toolName: 'read', content: [{ type: 'text', text }], isError: false, ...overrides
})

describe('Pi read context', () => {
  let onContext: Handler
  beforeAll(async () => {
    const url = `data:text/javascript,${encodeURIComponent(READ_CONTEXT_EXTENSION_SOURCE)}`
    const module = await import(/* @vite-ignore */ url) as { default: (pi: { on: (name: string, handler: Handler) => void }) => void }
    module.default({ on: (name, handler) => { if (name === 'context') onContext = handler } })
  })

  it('keeps the first full result for an identical read and leaves the stored messages intact', () => {
    const first = result('one')
    const second = result('two')
    const messages = [read('one'), first, read('two'), second]
    const context = onContext({ messages })?.messages
    expect(context?.[1]).toBe(first)
    expect(context?.[3]).toMatchObject({ toolCallId: 'two', content: [{ type: 'text', text: expect.stringContaining('tool call one') }] })
    expect(second.content).toEqual([{ type: 'text', text: contents }])
  })

  it('keeps changed files, different ranges, errors and structured results', () => {
    const messages = [
      read('one'), result('one'),
      read('two', 'checklist.md', 2), result('two'),
      read('three', 'other.md'), result('three'),
      read('four'), result('four', contents, { isError: true }),
      read('five'), result('five'),
      read('six'), result('six', contents, { details: { artifact: 'full output' } }),
      read('seven'), result('seven', `${contents}Updated.`)
    ]
    expect(onContext({ messages })).toBeUndefined()
  })
})
