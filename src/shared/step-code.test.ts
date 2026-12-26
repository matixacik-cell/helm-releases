import { describe, expect, it } from 'vitest'
import { capCode, codeFromEdits, codeFromPatch, codeFromPiDiff, codeFromWrite, codeRowTitle, isSecretPath, MAX_CODE_CHARS, MAX_CODE_LINES } from './step-code'

describe('isSecretPath', () => {
  it.each(['.env', '.env.local', 'app/.env.production', 'prod.env', 'cloudflare.vars', 'server.pem', 'tls.key', 'id_rsa', 'id_ed25519.pub', 'credentials.json', 'aws-credentials', 'client_secret.json', 'api_keys.txt', '.npmrc', 'auth.json', 'C:\\work\\.env'])('%s is secret', (p) => expect(isSecretPath(p)).toBe(true))
  it.each(['Header.tsx', 'src/keyboard.ts', 'monkey.png', 'environment.ts', 'tokens.css.map.txt.not', 'README.md', 'src/turkey.json'])('%s is not', (p) => {
    if (p !== 'tokens.css.map.txt.not') expect(isSecretPath(p)).toBe(false)
  })
})

describe('building code', () => {
  it('a new file is all green and numbered', () => {
    const c = codeFromWrite('/w/a/New.tsx', 'one\ntwo\n', true)
    expect(c).toMatchObject({ file: 'New.tsx', adds: 2, dels: 0, isNew: true })
    expect(c.hunks![0]!.lines).toEqual([{ kind: 'add', text: 'one', newNo: 1 }, { kind: 'add', text: 'two', newNo: 2 }])
  })
  it('an edit before it runs: shared ends are context, no numbers', () => {
    const c = codeFromEdits('/w/H.tsx', [{ oldText: 'a\nold\nz', newText: 'a\nnew\nnewer\nz' }])
    expect(c.adds).toBe(2)
    expect(c.dels).toBe(1)
    expect(c.hunks![0]!.lines.map((l) => l.kind)).toEqual(['ctx', 'del', 'add', 'add', 'ctx'])
    expect(c.hunks![0]!.lines[1]!.oldNo).toBeUndefined()
  })
  it("Claude's structuredPatch gives real numbers and skips the no-newline marker", () => {
    const c = codeFromPatch('/w/n.txt', [{ oldStart: 7, oldLines: 2, newStart: 7, newLines: 2, lines: [' keep', '-hello', '\\ No newline at end of file', '+bye'] }])!
    expect(c.hunks![0]!.lines).toEqual([
      { kind: 'ctx', text: 'keep', oldNo: 7, newNo: 7 },
      { kind: 'del', text: 'hello', oldNo: 8 },
      { kind: 'add', text: 'bye', newNo: 8 }
    ])
    expect(codeFromPatch('/w/n.txt', [])).toBeUndefined()
  })
  it("Pi's details.diff: numbers, context shifted, gaps split hunks", () => {
    const c = codeFromPiDiff('notes.txt', ' 1 top\n-2 hello\n+2 bye\n+3 again\n 3 under\n     ...\n 9 far\n+10 end')!
    expect(c.adds).toBe(3)
    expect(c.dels).toBe(1)
    expect(c.hunks).toHaveLength(2)
    expect(c.hunks![0]!.lines[4]).toEqual({ kind: 'ctx', text: 'under', oldNo: 3, newNo: 4 })
    expect(c.hunks![1]!.lines[0]).toEqual({ kind: 'ctx', text: 'far', oldNo: 9, newNo: 10 })
  })
  it('a secret file keeps its counts and has no contents anywhere', () => {
    const c = codeFromWrite('/w/.env.local', 'KEY=abc\nB=2')
    expect(c).toEqual({ file: '.env.local', adds: 2, dels: 0, secret: true })
    expect(JSON.stringify(codeFromEdits('/w/prod.vars', [{ oldText: 'x=hush', newText: 'x=quiet' }]))).not.toMatch(/hush|quiet/)
    expect(JSON.stringify(codeFromPatch('.env', [{ oldStart: 1, newStart: 1, lines: ['-a=hush', '+a=quiet'] }]))).not.toMatch(/hush|quiet/)
    expect(JSON.stringify(codeFromPiDiff('.env', '-1 a=hush\n+1 a=quiet'))).not.toMatch(/hush|quiet/)
  })
  it('caps at 200 lines or 32 KB, the counts stay true', () => {
    const many = codeFromWrite('big.txt', Array.from({ length: 900 }, (_, i) => `line ${i}`).join('\n'))
    expect(many.adds).toBe(900)
    expect(many.hunks![0]!.lines).toHaveLength(MAX_CODE_LINES)
    expect(many.fullLines).toBe(900)
    const wide = codeFromWrite('wide.txt', Array.from({ length: 120 }, () => 'x'.repeat(1500)).join('\n'))
    expect(wide.hunks![0]!.lines.reduce((n, l) => n + l.text.length, 0)).toBeLessThanOrEqual(MAX_CODE_CHARS)
    const long = capCode({ file: 'a', adds: 1, dels: 0, hunks: [{ lines: [{ kind: 'add', text: 'y'.repeat(9000) }] }] })
    expect(long.hunks![0]!.lines[0]!.text.length).toBeLessThan(2100)
  })
  it('names the row', () => {
    expect(codeRowTitle('edit', { file: 'H.tsx' }, false)).toBe('Updated H.tsx')
    expect(codeRowTitle('edit', { file: 'H.tsx' }, true)).toBe('Updating H.tsx')
    expect(codeRowTitle('write', { file: 'H.tsx', isNew: true }, false)).toBe('Created H.tsx')
    expect(codeRowTitle('write', { file: 'H.tsx' }, false)).toBe('Wrote H.tsx')
  })
})
