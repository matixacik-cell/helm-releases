import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { dayTotal, familiesOf, localDay, modelFamily, piSpendOf, shortTokens, tokenLevel, tokenTip } from '@shared/token-activity'
import { emptyCache, loadCache, parseClaudeLine, recentDays, saveCache, scanTokens, type TokenSources } from './scan'
import { readClaudeOneShot } from '../engines/claude/index'
import { readPiOneShot } from '../engines/pi/index'
import { MIN_SCAN_GAP_MS, TokenActivityService, claudeHistoryDir, type ScanThread } from './service'

let root: string
let sources: TokenSources
const at = (h: number, day = 8): string => new Date(2026, 10, day, h, 30).toISOString()
const NOV8 = '2026-11-08'

const claude = (id: string, usage: Record<string, number>, timestamp = at(12), model = 'claude-opus-5-5'): string =>
  `${JSON.stringify({ type: 'assistant', timestamp, message: { id, model, role: 'assistant', content: [{ type: 'text', text: 'SECRET-WORDS' }], usage } })}\n`
const U = (input: number, cw: number, output: number, cacheRead = 999_999): Record<string, number> => ({ input_tokens: input, cache_creation_input_tokens: cw, output_tokens: output, cache_read_input_tokens: cacheRead })

const projects = (): string => join(sources.claudeDir!, 'projects')
const transcript = (name: string): string => {
  const p = join(projects(), name)
  mkdirSync(join(p, '..'), { recursive: true })
  return p
}
const piMessage = (timestamp: number, input = 10, output = 5, model = 'deepseek-v4-flash') => ({ role: 'assistant', model, timestamp, content: [{ type: 'text', text: 'SECRET-WORDS' }], usage: { input, output, cacheRead: 88_888, cacheWrite: 2, totalTokens: 1 } })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'helm-tokens-'))
  sources = { claudeDir: join(root, 'claude'), piSessionsDir: join(root, 'pi-sessions'), ledgerFile: join(root, 'ledger.jsonl') }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('parsing and the formula', () => {
  it('reads tokens, model and time, never content', () => {
    const row = parseClaudeLine(Buffer.from(claude('m1', U(3, 40, 500))))!
    expect(row).toMatchObject({ key: 'c:m1', model: 'claude-opus-5-5', input: 3, cacheWrite: 40, output: 500 })
    expect(JSON.stringify(row)).not.toContain('SECRET')
  })
  it('counts input + cache writes + output, never cache reads', () => {
    writeFileSync(transcript('a/s.jsonl'), claude('m1', U(3, 40, 500)))
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(cache.days[NOV8]).toEqual({ 'claude-opus-5-5': 543 })
  })
  it('skips other lines and broken JSON', () => {
    writeFileSync(transcript('a/s.jsonl'), `not json "usage"\n${JSON.stringify({ type: 'user', message: { usage: {} } })}\n${claude('m1', U(1, 0, 1))}`)
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(2)
  })
  it('puts a reply on the local day of its timestamp', () => {
    const late = at(23)
    const early = new Date(2026, 10, 9, 0, 30).toISOString()
    writeFileSync(transcript('a/s.jsonl'), claude('m1', U(1, 0, 0), late) + claude('m2', U(2, 0, 0), early))
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(1)
    expect(dayTotal(cache.days['2026-11-09'])).toBe(2)
  })
  it('a Pi message: same formula, zero-token replies are nothing', () => {
    expect(piSpendOf(piMessage(1000))).toMatchObject({ input: 10, cacheWrite: 2, output: 5 })
    expect(piSpendOf(piMessage(1000, 0, 0))).toMatchObject({ cacheWrite: 2 })
    expect(piSpendOf({ ...piMessage(1000), usage: { input: 0, output: 0, cacheRead: 5, cacheWrite: 0 } })).toBeNull()
    expect(piSpendOf({ role: 'user', usage: {} })).toBeNull()
  })
})

describe('never counted twice', () => {
  it('one message over many lines counts once, with its final numbers', () => {
    writeFileSync(transcript('a/s.jsonl'), claude('m1', U(10, 100, 1)) + claude('m1', U(10, 100, 1)) + claude('m1', U(10, 100, 700)))
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(810)
  })
  it('a fork, resume copy or subagent file repeating an id does not add it again', () => {
    writeFileSync(transcript('a/original.jsonl'), claude('m1', U(10, 0, 10)))
    writeFileSync(transcript('a/fork.jsonl'), claude('m1', U(10, 0, 10)) + claude('m2', U(5, 0, 5)))
    writeFileSync(transcript('a/original/subagents/agent-1.jsonl'), claude('m3', U(1, 0, 1)))
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(32)
  })
  it('a Pi reply in the live ledger and its saved session counts once', () => {
    const t = new Date(2026, 10, 8, 12).getTime()
    const spend = piSpendOf(piMessage(t))!
    writeFileSync(sources.ledgerFile, `${JSON.stringify(spend)}\n`)
    mkdirSync(sources.piSessionsDir, { recursive: true })
    writeFileSync(join(sources.piSessionsDir, 's.jsonl'), `${JSON.stringify({ type: 'session', id: 'x' })}\n${JSON.stringify({ type: 'message', id: 'a1', timestamp: at(12), message: piMessage(t) })}\n`)
    writeFileSync(join(sources.piSessionsDir, 'forked.jsonl'), `${JSON.stringify({ type: 'message', id: 'a1', timestamp: at(12), message: piMessage(t) })}\n`)
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(cache.days[NOV8]).toEqual({ 'deepseek-v4-flash': 17 })
  })
  it('the past of Pi sessions fills in with no ledger at all', () => {
    const t = new Date(2026, 9, 1, 12).getTime()
    mkdirSync(sources.piSessionsDir, { recursive: true })
    writeFileSync(join(sources.piSessionsDir, 'old.jsonl'), `${JSON.stringify({ type: 'message', timestamp: 'x', message: piMessage(t) })}\n`)
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[localDay(t)])).toBe(17)
  })
})

describe('incremental', () => {
  it('a second run reads only new bytes and adds only new replies', () => {
    const f = transcript('a/s.jsonl')
    writeFileSync(f, claude('m1', U(10, 0, 0)))
    const path = join(root, 'cache.json')
    let cache = emptyCache()
    expect(scanTokens(cache, sources).filesRead).toBe(1)
    saveCache(path, cache)

    cache = loadCache(path)
    expect(scanTokens(cache, sources)).toMatchObject({ filesRead: 0, bytesRead: 0, changed: false })
    expect(dayTotal(cache.days[NOV8])).toBe(10)

    const line = claude('m2', U(7, 0, 0))
    appendFileSync(f, line)
    cache = loadCache(path)
    const stats = scanTokens(cache, sources)
    expect(stats).toMatchObject({ filesRead: 1, changed: true })
    expect(stats.bytesRead).toBe(Buffer.byteLength(line))
    expect(dayTotal(cache.days[NOV8])).toBe(17)
  })
  it('a half-written last line waits for its newline', () => {
    const f = transcript('a/s.jsonl')
    const line = claude('m1', U(10, 0, 0))
    writeFileSync(f, line.slice(0, 40))
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(cache.days[NOV8]).toBeUndefined()
    appendFileSync(f, line.slice(40))
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(10)
  })
  it('a message still being written when a run stopped adds only the growth', () => {
    const f = transcript('a/s.jsonl')
    writeFileSync(f, claude('m1', U(10, 0, 1)))
    const path = join(root, 'cache.json')
    let cache = emptyCache()
    scanTokens(cache, sources)
    saveCache(path, cache)
    appendFileSync(f, claude('m1', U(10, 0, 300)))
    cache = loadCache(path)
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(310)
  })
  it('a rewritten (shorter) file is read again without double counting; a deleted file keeps its totals', () => {
    const f = transcript('a/s.jsonl')
    writeFileSync(f, claude('m1', U(10, 0, 0)) + claude('m2', U(20, 0, 0)))
    const cache = emptyCache()
    scanTokens(cache, sources)
    truncateSync(f, statSync(f).size - Buffer.byteLength(claude('m2', U(20, 0, 0))))
    appendFileSync(f, 'x')
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(30)
    rmSync(f)
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[NOV8])).toBe(30)
  })
  it('the cache holds numbers and hashes, no content, no paths', () => {
    writeFileSync(transcript('private-project/s.jsonl'), claude('m1', U(10, 0, 0)))
    const path = join(root, 'cache.json')
    const cache = emptyCache()
    scanTokens(cache, sources)
    saveCache(path, cache)
    const text = JSON.stringify(loadCache(path).files)
    expect(text).not.toContain('private-project')
    expect(text).not.toContain('SECRET')
    expect(loadCache(path).seen.size).toBe(1)
  })
  it('no Claude folder at all (a new install) is fine; a corrupt cache starts fresh', () => {
    const cache = emptyCache()
    expect(scanTokens(cache, { ...sources, claudeDir: null })).toMatchObject({ files: 0 })
    expect(scanTokens(cache, sources)).toMatchObject({ files: 0, changed: false })
    writeFileSync(join(root, 'bad.json'), '{nope')
    expect(loadCache(join(root, 'bad.json')).days).toEqual({})
    expect(loadCache(join(root, 'missing.json')).days).toEqual({})
  })
  it('only the days the grid shows go to the screen', () => {
    const now = new Date(2026, 10, 8, 12).getTime()
    expect(Object.keys(recentDays({ '2024-01-01': { a: 1 }, [NOV8]: { a: 1 } }, now))).toEqual([NOV8])
  })
})

describe('words on the grid', () => {
  it('short numbers', () => {
    expect([0, 950, 1_500, 950_000, 999_950, 11_120_000, 1_234_000_000, 123_400_000].map(shortTokens)).toEqual(['0', '950', '1.5k', '950k', '1M', '11.1M', '1.2B', '123M'])
  })
  it('the tooltip has the total and only the models used', () => {
    expect(tokenTip('Nov 8', { 'claude-opus-5-5': 7_000_000, 'claude-haiku-4-5': 2_800_000, 'deepseek-v4-flash': 1_300_000 })).toBe('Nov 8: 11.1M tokens, Claude 9.8M, DeepSeek 1.3M')
    expect(tokenTip('Nov 8', {})).toBe('Nov 8: no tokens')
    expect(tokenTip('Nov 8', undefined)).toBe('Nov 8: no tokens')
  })
  it('model families, by maker', () => {
    expect(['claude-sonnet-5-5', 'anthropic/claude-opus', 'deepseek-v4-pro', 'gemini-3-pro', 'gpt-5', 'openai/o3', 'qwen-coder', 'bleeding_edge'].map(modelFamily)).toEqual(['Claude', 'Claude', 'DeepSeek', 'Gemini', 'OpenAI', 'OpenAI', 'Qwen', 'Other'])
    expect(familiesOf({ a: 0, 'gpt-5': 5 })).toEqual([{ family: 'OpenAI', tokens: 5 }])
  })
  it('one huge day cannot flatten the other days', () => {
    const sorted = [1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 900_000_000]
    expect(sorted.map((n) => tokenLevel(n, sorted))).toEqual([1, 1, 2, 2, 3, 3, 4, 4])
    expect(tokenLevel(0, sorted)).toBe(0)
    expect(tokenLevel(5, [5])).toBe(4)
  })
})

describe('one-shots leave no transcript, so they report their own tokens', () => {
  it('Claude: the answer and the same formula', () => {
    const out = JSON.stringify({ type: 'result', is_error: false, result: ' Done. ', usage: { input_tokens: 5, cache_creation_input_tokens: 20, cache_read_input_tokens: 900, output_tokens: 7 }, modelUsage: { 'claude-haiku-4-5': {} } })
    const { text, spend } = readClaudeOneShot(out, 'haiku', 42)
    expect(text).toBe('Done.')
    expect(spend).toMatchObject({ at: 42, model: 'claude-haiku-4-5', input: 5, cacheWrite: 20, output: 7 })
  })
  it('Claude: an array of events, plain text and an error', () => {
    expect(readClaudeOneShot(JSON.stringify([{ type: 'system' }, { type: 'result', result: 'x', usage: { output_tokens: 1 } }]), 'haiku').text).toBe('x')
    expect(readClaudeOneShot('plain answer\n', 'haiku')).toEqual({ text: 'plain answer', spend: null })
    expect(() => readClaudeOneShot(JSON.stringify({ is_error: true, result: 'nope' }), 'haiku')).toThrow('nope')
  })
  it('Pi: the last reply of the event stream, with the key its session would have', () => {
    const lines = [{ type: 'session', id: 'x' }, { type: 'message_end', message: { role: 'user', content: [] } }, { type: 'message_end', message: { ...piMessage(9000), content: [{ type: 'text', text: 'Recap.' }] } }]
    const { text, spend } = readPiOneShot(`noise\n${lines.map((l) => JSON.stringify(l)).join('\n')}\n`)
    expect(text).toBe('Recap.')
    expect(spend).toEqual(piSpendOf(piMessage(9000)))
  })
  it('Pi: a failed reply is an error, no reply is empty', () => {
    expect(() => readPiOneShot(JSON.stringify({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'bad key', content: [] } }))).toThrow('bad key')
    expect(readPiOneShot('')).toEqual({ text: '', spend: null })
  })
})

describe('the service', () => {
  class FakeThread implements ScanThread {
    handlers: Record<string, ((v: never) => void)[]> = {}
    on(event: string, fn: (v: never) => void): this {
      ;(this.handlers[event] ??= []).push(fn)
      return this
    }
    fire(event: string, v: unknown): void {
      for (const fn of this.handlers[event] ?? []) fn(v as never)
    }
  }
  const make = () => {
    const threads: FakeThread[] = []
    const changes: unknown[] = []
    let t = 1_000_000
    const service = new TokenActivityService({
      cachePath: join(root, 'c.json'),
      sources,
      startThread: () => {
        const thread = new FakeThread()
        threads.push(thread)
        return thread
      },
      onChange: (a) => changes.push(a),
      now: () => t
    })
    return { service, threads, changes, advance: (ms: number) => (t += ms) }
  }
  it('answers at once, reads behind it, one read at a time, then fills in', () => {
    const { service, threads, changes } = make()
    expect(service.get()).toEqual({ days: {}, scanning: true })
    service.get()
    expect(threads).toHaveLength(1)
    threads[0]!.fire('message', { type: 'cached', days: { d: { a: 1 } } })
    expect(changes.at(-1)).toEqual({ days: { d: { a: 1 } }, scanning: true })
    threads[0]!.fire('message', { type: 'done', days: { d: { a: 2 } } })
    expect(changes.at(-1)).toEqual({ days: { d: { a: 2 } }, scanning: false })
  })
  it('a later open only reads again after the gap; a crashed thread never leaves it stuck', () => {
    const { service, threads, advance } = make()
    service.get()
    threads[0]!.fire('exit', 1)
    expect(service.get().scanning).toBe(false)
    expect(threads).toHaveLength(1)
    advance(MIN_SCAN_GAP_MS)
    service.get()
    expect(threads).toHaveLength(2)
  })
  it('records one ledger line per reply, numbers only, never throwing', () => {
    const { service } = make()
    service.record(piSpendOf(piMessage(5000))!)
    const cache = emptyCache()
    scanTokens(cache, sources)
    expect(dayTotal(cache.days[localDay(5000)])).toBe(17)
    const bad = new TokenActivityService({ cachePath: 'x', sources: { ...sources, ledgerFile: '/dev/null/nope/x.jsonl' }, startThread: () => new FakeThread(), onChange: () => undefined })
    expect(() => bad.record(piSpendOf(piMessage(1))!)).not.toThrow()
  })
  it('hidden runs read only a scratch Claude folder they name', () => {
    expect(claudeHistoryDir({}, true)).toBeNull()
    expect(claudeHistoryDir({ HELM_CLAUDE_DIR: '/scratch' }, true)).toBe('/scratch')
    expect(claudeHistoryDir({}, false, '/home/x')).toBe(join('/home/x', '.claude'))
  })
})
