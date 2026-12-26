import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkClaudeHealth } from './health'
import { buildChildEnv, readProjectClaudeMd } from './launch'
import { LineSplitter } from './line-splitter'
import { ClaudeStreamMapper, usedTokensOf } from './mapper'
import { fixtureLines } from './test-helpers'
import { toolKind, toolSummary, toolTitle } from './tools'

describe('the Node stand-in for built-in skills', () => {
  it('goes last on PATH (a real Node wins) and points at Tinihero\'s own runner', () => {
    const env = buildChildEnv({ HOME: '/h', USER: 'u' }, undefined, { windows: false, nodeFallback: { binDir: '/app/skills-bin', nodePath: '/app/Helper' } })
    const parts = env.PATH!.split(':')
    expect(parts.at(-1)).toBe('/app/skills-bin')
    expect(parts.indexOf('/opt/homebrew/bin')).toBeLessThan(parts.length - 1)
    expect(env.HELM_SKILLS_NODE).toBe('/app/Helper')
  })
})

describe('LineSplitter', () => {
  it('joins partial lines and keeps multi-byte UTF-8 split across chunks intact', () => {
    const text = '{"t":"héllo — 👋"}\n{"t":"two"}\n{"t":"thr'
    const bytes = Buffer.from(text, 'utf8')
    const splitter = new LineSplitter()
    const lines: string[] = []
    for (let i = 0; i < bytes.length; i++) lines.push(...splitter.push(bytes.subarray(i, i + 1)))
    expect(lines).toEqual(['{"t":"héllo — 👋"}', '{"t":"two"}'])
    lines.push(...splitter.push(Buffer.from('ee"}')))
    expect(splitter.end()).toEqual(['{"t":"three"}'])
  })

  it('splits on \\n only (U+2028 inside a JSON string is not a line break)', () => {
    const splitter = new LineSplitter()
    expect(splitter.push('{"a":"x y"}\r\n\n{"b":1}\n')).toEqual(['{"a":"x y"}', '{"b":1}'])
  })
})

describe('mapper', () => {
  it('ignores sub-agent lines and counts usage as input + cache + output of one call', () => {
    const m = new ClaudeStreamMapper('c1')
    m.beginTurn()
    const out = m.handle({
      type: 'stream_event',
      parent_tool_use_id: 'toolu_x',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hidden' } }
    })
    expect(out.events).toEqual([])
    expect(usedTokensOf({ input_tokens: 2, cache_read_input_tokens: 7510, cache_creation_input_tokens: 314, output_tokens: 43 })).toBe(7869)
  })

  it('the whole 02 capture yields exactly one result per user turn', () => {
    const m = new ClaudeStreamMapper('c1')
    const results = fixtureLines('02-tools-and-followup-streaminput.jsonl')
      .map((l) => m.handle(l).result)
      .filter(Boolean)
    expect(results.map((r) => r!.reason)).toEqual(['complete', 'complete'])
  })
})

describe('tools', () => {
  it('maps kinds and friendly titles', () => {
    expect(toolKind('MultiEdit')).toBe('edit')
    expect(toolKind('Glob')).toBe('search')
    expect(toolKind('WebFetch')).toBe('other')
    expect(toolTitle('Bash', { command: 'npm test\necho more' })).toBe('Ran the tests')
    expect(toolTitle('Grep', { pattern: 'theme' })).toBe('Searched for "theme"')
    expect(toolTitle('Read', { file_path: '/a/b/index.html' })).toBe('Read index.html')
    expect(toolTitle('TodoWrite', {})).toBe('Used TodoWrite')
  })

  it('summarises failures from the tool_result text', () => {
    expect(toolSummary('Bash', false, 'Error: Exit code 1', 'Exit code 1\nnpm ERR! missing script')).toBe('Exit code 1')
    expect(toolSummary('Bash', true, { stdout: '', stderr: '' }, '')).toBe('No output')
  })
})

describe('launch', () => {
  it('builds an allowlisted child env with no API keys or parent Claude vars', () => {
    const env = buildChildEnv({
      HOME: '/Users/you',
      USER: 'm',
      ANTHROPIC_API_KEY: 'x',
      ANTHROPIC_AUTH_TOKEN: 'y',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_OAUTH_TOKEN: 'z',
      DEEPSEEK_GATE_TOKEN: 'secret',
      NODE_OPTIONS: '--inspect'
    })
    expect(Object.keys(env).sort()).toEqual(
      [
        'CLAUDE_CODE_DISABLE_AUTO_MEMORY',
        'CLAUDE_CODE_DISABLE_CLAUDE_MDS',
        'CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS',
        'CLAUDE_CODE_MAX_RETRIES',
        'CLAUDE_CODE_UPFRONT_TOOLS',
        'HOME',
        'LANG',
        'LOGNAME',
        'PATH',
        'SHELL',
        'USER'
      ].sort()
    )
  })

  it('reads the project CLAUDE.md and inlines @imports from inside the project', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'helm-claude-md-'))
    try {
      expect(await readProjectClaudeMd(dir)).toBeUndefined()
      writeFileSync(join(dir, 'AGENTS.md'), '# Agents\nRun npm test.')
      writeFileSync(join(dir, 'CLAUDE.md'), '<!-- pointer -->\n@AGENTS.md\n@../outside.md')
      const text = await readProjectClaudeMd(dir)
      expect(text).toContain('Run npm test.')
      expect(text).toContain('@../outside.md') // outside the project: left as is
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('health (no model call)', () => {
  const env = { HOME: '/Users/you' }
  const yes = async () => true
  const statusOf = (obj: unknown) => async () => ({ stdout: JSON.stringify(obj), failed: false })

  it('ok when signed in with the claude.ai (Max) login', async () => {
    const h = await checkClaudeHealth('/c', env, statusOf({ loggedIn: true, authMethod: 'claude.ai' }), yes)
    expect(h.ok).toBe(true)
  })

  it('offline with plain reasons: not installed, signed out, API-key login', async () => {
    const missing = await checkClaudeHealth('/c', env, statusOf({}), async () => false)
    expect(missing).toMatchObject({ ok: false, detail: 'Claude Code is not installed (looked for /c)' })
    const out = await checkClaudeHealth('/c', env, statusOf({ loggedIn: false }), yes)
    expect(out.detail).toMatch(/not signed in/)
    const api = await checkClaudeHealth('/c', env, statusOf({ loggedIn: true, authMethod: 'api_key' }), yes)
    expect(api.ok).toBe(false)
    const broken = await checkClaudeHealth('/c', env, async () => ({ stdout: 'nope', failed: true }), yes)
    expect(broken.ok).toBe(false)
  })
})

describe('denied tool summary', () => {
  it('a step the user denied reads "Not allowed", not the message meant for the model', async () => {
    const { toolSummary } = await import('./tools')
    const { DENIED_MESSAGE } = await import('@shared/engine')
    expect(toolSummary('Bash', false, undefined, DENIED_MESSAGE)).toBe('Not allowed')
  })
})

describe('browser tool titles', () => {
  it('reads like plain English, never shows internal refs', async () => {
    const { toolTitle } = await import('./tools')
    expect(toolTitle('mcp__helm-browser__browser_navigate', { url: 'localhost:3000' })).toBe('Opened localhost:3000 in the browser')
    expect(toolTitle('mcp__helm-browser__browser_click', { ref: 'e1' })).toBe('Clicked a button or link in the browser')
    expect(toolTitle('mcp__helm-browser__browser_click', { element: 'Say hello' })).toBe('Clicked "Say hello" in the browser')
  })
})

describe('approval card detail', () => {
  it('shows what will be written / changed, not just the path', async () => {
    const { approvalDetail } = await import('./tools')
    expect(approvalDetail('Write', { file_path: '/p/a.txt', content: 'one\ntwo\n' })).toBe('one\ntwo')
    expect(approvalDetail('Edit', { file_path: '/p/a.txt', old_string: 'red', new_string: 'blue' })).toBe('- red\n+ blue')
    expect(approvalDetail('Bash', { command: 'npm test' })).toBe('npm test')
    expect(approvalDetail('Write', { file_path: '/p/a.txt', content: Array.from({ length: 9 }, (_, i) => `l${i}`).join('\n') })).toBe('l0\nl1\nl2\nl3\nl4\nl5\n…')
  })
})
