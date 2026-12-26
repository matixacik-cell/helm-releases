import { afterEach, expect, it, vi } from 'vitest'
import { buildPiArgs } from './config'
import { DEEPSEEK_DOT_EXTENSION_SOURCE } from './deepseek-dot'

afterEach(() => vi.unstubAllEnvs())

// Exercise the exact extension loaded in Pi, including its escaped regexes.
async function extension(setup = true) {
  vi.stubEnv('HELM_DOT_SETUP', setup ? '1' : '0')
  const url = 'data:text/javascript;base64,' + Buffer.from(DEEPSEEK_DOT_EXTENSION_SOURCE).toString('base64')
  const mod = await import(/* @vite-ignore */ url)
  type Handler = (event: unknown, ctx?: unknown) => unknown
  const on: Record<string, Handler> = {}
  mod.default({ on: (name: string, handler: Handler) => { on[name] = handler }, getActiveTools: () => ['dot_setup'] })
  return {
    start: (prompt: string) => on.before_agent_start!({ prompt }),
    reply: (text: string) => on.message_end!({ message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } }),
    tool: (toolName: string, text: string, isError = false) => on.tool_result!({ toolName, input: { cards: [{}] }, content: [{ type: 'text', text }], isError }),
    settle: (outcome = 'completed') => on.agent_before_settle!({ outcome })
  }
}

it('asks once after an empty setup answer or failed tool and leaves a question if that also fails', async () => {
  const pi = await extension()
  pi.start('Gmail')
  pi.tool('dot_setup', 'Invalid options', true)
  pi.reply('Gmail noted.')
  expect(pi.settle()).toMatchObject({ continue: true, entries: [{ customType: 'helm-dot-setup', display: false }] })
  expect(pi.reply('')).toMatchObject({ message: { content: [{ text: '' }, { text: expect.stringMatching(/\?$/) }] } })
  expect(pi.settle()).toBeUndefined()
  pi.start('Draft replies')
  expect(pi.settle()).toMatchObject({ continue: true })
})

it('leaves greetings, other Dots, routines, real questions, cards, errors and Stop alone', async () => {
  const pi = await extension()
  for (const prompt of ['Hi!', '[Dot memory]\nA\n[/Dot memory]\n\nThanks!', '(Message from Scout:)', '(Dot trigger: your schedule)', '[Hero memory]\nA\n[/Hero memory]\n\nThanks!', '(Hero trigger: your schedule)']) {
    pi.start(prompt)
    expect(pi.settle()).toBeUndefined()
  }
  pi.start('Gmail')
  pi.reply('Which account?')
  expect(pi.settle()).toBeUndefined()
  for (const tool of ['bash', 'dot_setup']) {
    pi.start('Gmail')
    pi.tool(tool, 'The cards are on your owner’s screen and speak for themselves.')
    pi.reply('Gmail noted.')
    expect(pi.settle()).toBeUndefined()
  }
  pi.start('Gmail')
  expect(pi.settle('aborted')).toBeUndefined()
  expect(pi.settle('error')).toBeUndefined()
  const ready = await extension(false)
  ready.start('Read my inbox')
  expect(ready.settle()).toBeUndefined()
})

it('registers Dot tools only in tool-enabled Dot chats and keeps bash available', () => {
  const opts = { sessionDir: '/s', systemPrompt: 'Test Dot', access: 'ask' as const, dotToolsExtension: '/bin/pi-dot.mjs' }
  const args = buildPiArgs(opts)
  expect(args).toContain(opts.dotToolsExtension)
  expect(args[args.indexOf('--tools') + 1]).toMatch(/bash,.*dot_\*/)
  for (const mode of [{ cage: true }, { plan: true }, { chatOnly: true }, { readonlyExtension: '/bin/read.js' }]) {
    const restricted = buildPiArgs({ ...opts, ...mode })
    expect(restricted).not.toContain(opts.dotToolsExtension)
    expect(restricted.join(' ')).not.toContain('dot_*')
  }
})
