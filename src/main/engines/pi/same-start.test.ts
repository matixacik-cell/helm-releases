import { beforeAll, describe, expect, it } from 'vitest'
import { SAME_START_EXTENSION_SOURCE } from './same-start'

type Payload = { model: string; messages: { role: string; content: unknown }[] }
type Handler = (event: { payload: unknown }) => Payload | undefined

const request = (dir: string, content: unknown = 'Hello'): Payload => ({
  model: 'zz-test',
  messages: [{ role: 'system', content: `You are a coding assistant.\n\n<rules>\n- Be short\n</rules>\n\n<cwd>\n${dir}\n</cwd>` }, { role: 'user', content }]
})

describe('requests of different chats start with the same text', () => {
  let handle: Handler
  beforeAll(async () => {
    const module = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(SAME_START_EXTENSION_SOURCE)}`) as { default: (pi: { on: (name: string, handler: Handler) => void }) => void }
    module.default({ on: (name, handler) => { if (name === 'before_provider_request') handle = handler } })
  })

  it('the folder moves from the system prompt to the first message, word for word', () => {
    const a = handle({ payload: request('/zz/one') })!
    const b = handle({ payload: request('/zz/two') })!
    expect(a.messages[0]).toEqual({ role: 'system', content: 'You are a coding assistant.\n\n<rules>\n- Be short\n</rules>' })
    expect(b.messages[0]).toEqual(a.messages[0])
    expect(a.messages[1]!.content).toBe('<cwd>\n/zz/one\n</cwd>\n\nHello')
    expect(a.model).toBe('zz-test')
  })

  it('a message with a picture keeps its parts, and the next request repeats the first one exactly', () => {
    const picture = { type: 'image_url', image_url: { url: 'data:zz' } }
    const first = request('/zz/one', [{ type: 'text', text: 'Look' }, picture])
    const sent = handle({ payload: first })!
    expect(sent.messages[1]!.content).toEqual([{ type: 'text', text: '<cwd>\n/zz/one\n</cwd>' }, { type: 'text', text: 'Look' }, picture])
    const later = handle({ payload: { ...first, messages: [...first.messages, { role: 'assistant', content: 'Yes' }, { role: 'user', content: 'More' }] } })!
    expect(later.messages.slice(0, 2)).toEqual(sent.messages)
    expect(later.messages[3]).toEqual({ role: 'user', content: 'More' })
  })

  it('with a connector on, Pi\'s list of connectors moves along with the folder', () => {
    const list = (about: string) => `<mcp_servers>\nMCP servers whose tools are not declared to you.\n- mcp__fake (tool_search)${about}\n</mcp_servers>`
    const withList = (dir: string, about = '') => {
      const p = request(dir)
      p.messages[0]!.content += `\n\n${list(about)}`
      return handle({ payload: p })!
    }
    const a = withList('/zz/one')
    expect(a.messages[0]).toEqual(withList('/zz/two', ': what it says about itself once connected').messages[0])
    expect(a.messages[0]).toEqual(handle({ payload: request('/zz/one') })!.messages[0])
    expect(a.messages[1]!.content).toBe(`<cwd>\n/zz/one\n</cwd>\n\n${list('')}\n\nHello`)
  })

  it('the tool search says what it is for; every other tool goes out untouched', () => {
    const tool = (name: string, description = 'What it does') => ({ type: 'function', function: { name, description } })
    const tools = [tool('bash'), tool('tool_search', '# Tool discovery'), tool('mcp__helm_computer__computer')]
    const sent = handle({ payload: { ...request('/zz/one'), tools } as Payload }) as unknown as { tools: typeof tools }
    expect(sent.tools[0]).toBe(tools[0])
    expect(sent.tools[2]).toBe(tools[2])
    expect(sent.tools[1]!.function.description).toMatch(/^# Tool discovery\n\nOnly for tools of the <mcp_servers> list\. .*never search for it\.$/)
    expect(tools[1]!.function.description).toBe('# Tool discovery')
    expect(handle({ payload: request('/zz/one') })).not.toHaveProperty('tools')
  })

  it('anything it does not know stays as it is', () => {
    expect(handle({ payload: { model: 'm', messages: [{ role: 'user', content: 'Hi' }] } })).toBeUndefined()
    expect(handle({ payload: { model: 'm', messages: [{ role: 'system', content: 'No folder here' }, { role: 'user', content: 'Hi' }] } })).toBeUndefined()
    expect(handle({ payload: { contents: [] } })).toBeUndefined()
    // The user's own instructions may talk about a folder tag: only the one Pi wrote at the end moves.
    const said = request('/zz/one')
    said.messages[0]!.content = `Write <cwd>\n/his/words\n</cwd> as it is.\n\n${String(said.messages[0]!.content)}`
    expect(handle({ payload: said })!.messages[0]!.content).toContain('/his/words')
  })
})
