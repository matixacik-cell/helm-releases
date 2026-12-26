import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cutOffFrom, cutOffLabel } from '@shared/step-titles'
import { toolSummary as claudeSummary } from '../claude/tools'
import { buildPiArgs } from './config'
import { SHELL_LIMIT_DEFAULT_S, SHELL_LIMIT_EXTENSION_SOURCE, SHELL_LIMIT_MAX_S, SHELL_LIMIT_PAGE_CHECK_S, SHELL_LIMIT_WAITER_S } from './shell-limit'
import { toolSummary } from './tools'

type Handler = (event: Record<string, unknown>) => Promise<unknown>

describe('the time limit on every Pi shell command', () => {
  let dir: string
  const on = {} as { tool_call: Handler; tool_result: Handler }
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'helm-shell-limit-'))
    const file = join(dir, 'ext.mjs')
    writeFileSync(file, SHELL_LIMIT_EXTENSION_SOURCE)
    vi.stubEnv('HELM_SHELL_LIMIT_S', '')
    const mod = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as { default: (pi: unknown) => void }
    mod.default({ on: (name: keyof typeof on, h: Handler) => (on[name] = h) })
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  const limitFor = async (input: Record<string, unknown>, id = 'a') => {
    await on.tool_call({ toolName: 'bash', toolCallId: id, input })
    return input.timeout
  }

  it('fills in 2 minutes, keeps a longer ask, and caps it at 10', async () => {
    expect(await limitFor({ command: 'npm test' })).toBe(SHELL_LIMIT_DEFAULT_S)
    expect(await limitFor({ command: 'npm test', timeout: 300 })).toBe(300)
    expect(await limitFor({ command: 'npm test', timeout: 5000 })).toBe(SHELL_LIMIT_MAX_S)
    expect(await limitFor({ command: 'npm test', timeout: -1 })).toBe(SHELL_LIMIT_DEFAULT_S)
  })

  it("gives Tinihero's own waiting tools a long limit, never none", async () => {
    expect(await limitFor({ command: 'helm-computer click 3' })).toBe(SHELL_LIMIT_WAITER_S)
    expect(await limitFor({ command: 'helm-computers-fake' })).toBe(SHELL_LIMIT_DEFAULT_S)
    expect(await limitFor({ command: 'sleep 1000; helm-computer click 3' })).toBe(SHELL_LIMIT_DEFAULT_S)
  })

  it('gives a page check 5 minutes at most, asked or not (the user\'s frozen check sat behind a 600-second ask)', async () => {
    const his = 'cd /Users/you/test && SK=/Applications/Helm.app/Contents/Resources/skills/taste && node "$SK/scripts/consistency.mjs" index.html --widths 1440,1024,820,768,390 --profile .taste-skill/chrome-check'
    expect(await limitFor({ command: his, timeout: 600 })).toBe(SHELL_LIMIT_PAGE_CHECK_S)
    expect(await limitFor({ command: his })).toBe(SHELL_LIMIT_PAGE_CHECK_S)
    expect(await limitFor({ command: his, timeout: 90 })).toBe(90)
    expect(await limitFor({ command: 'node /x/skills/taste/scripts/gate.mjs index.html', timeout: 900 })).toBe(SHELL_LIMIT_PAGE_CHECK_S)
    expect(await limitFor({ command: 'node /x/skills/taste/assets/layout/check.mjs --url index.html', timeout: 900 })).toBe(SHELL_LIMIT_PAGE_CHECK_S)
    expect(await limitFor({ command: 'node scripts/check.mjs', timeout: 500 })).toBe(500)
    expect(SHELL_LIMIT_PAGE_CHECK_S).toBeLessThan(SHELL_LIMIT_MAX_S)
  })

  it('tells the AI what to do when a page check runs out of time', async () => {
    await limitFor({ command: 'node /x/skills/taste/scripts/consistency.mjs index.html', timeout: 600 }, 'pc')
    const out = (await on.tool_result({ toolName: 'bash', toolCallId: 'pc', isError: true, content: [{ type: 'text', text: 'Command timed out after 300 seconds' }] })) as { content: { text: string }[] }
    expect(out.content[0]!.text).toContain('A page check gets 300 seconds at most')
    expect(out.content[0]!.text).not.toContain('pass a longer timeout')
  })

  it('leaves other tools alone', async () => {
    const input: Record<string, unknown> = { path: 'a.txt' }
    await on.tool_call({ toolName: 'read', toolCallId: 'r', input })
    expect(input.timeout).toBeUndefined()
  })

  it('tells the AI plainly, keeps the output so far, and gives the row its words', async () => {
    await limitFor({ command: 'hang' }, 'cut')
    const out = (await on.tool_result({
      toolName: 'bash',
      toolCallId: 'cut',
      isError: true,
      content: [{ type: 'text', text: 'first line\nlast line\n\nCommand timed out after 120 seconds' }]
    })) as { content: Array<{ text: string }>; isError: boolean }
    const text = out.content[0]!.text
    expect(out.isError).toBe(true)
    expect(text).toContain('first line\nlast line')
    expect(text).toContain(cutOffLabel(120))
    expect(text).toMatch(/everything it started were stopped/)
    expect(toolSummary('bash', {}, { content: out.content }, true)).toBe('Cut off after 2m: it stopped responding')
  })

  it('does not touch a normal failure or a success', async () => {
    await limitFor({ command: 'false' }, 'f')
    expect(await on.tool_result({ toolName: 'bash', toolCallId: 'f', isError: true, content: [{ type: 'text', text: 'Command exited with code 1' }] })).toBeUndefined()
    await limitFor({ command: 'true' }, 'ok')
    expect(await on.tool_result({ toolName: 'bash', toolCallId: 'ok', isError: false, content: [] })).toBeUndefined()
  })

  it('is on for every Pi chat that passes it', () => {
    const args = buildPiArgs({ sessionDir: '/s', access: 'full', systemPrompt: '', shellLimitExtension: '/x/helm-shell-limit.js' })
    expect(args[args.indexOf('/x/helm-shell-limit.js') - 1]).toBe('--extension')
  })
})

describe('the row of a step that hit its limit', () => {
  it('reads in plain words at any length', () => {
    expect(cutOffLabel(2)).toBe('Cut off after 2s: it stopped responding')
    expect(cutOffLabel(120)).toBe('Cut off after 2m: it stopped responding')
    expect(cutOffLabel(90)).toBe('Cut off after 1m 30s: it stopped responding')
    expect(cutOffFrom('nothing like it')).toBeUndefined()
  })

  it("says so for Claude's words, seen from the real CLI", () => {
    const text = 'Command did not complete within its 120s timeout and was moved to the background (ID: abc). Output is being written to: /tmp/x.'
    expect(claudeSummary('Bash', true, undefined, text)).toBe('Still running after 2m: moved to the background')
  })
})
