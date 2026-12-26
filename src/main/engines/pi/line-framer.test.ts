import { describe, expect, it } from 'vitest'
import { LineFramer, parseJsonLine } from './line-framer'

describe('LineFramer', () => {
  it('joins partial lines across chunks', () => {
    const f = new LineFramer()
    expect(f.push(Buffer.from('{"a":'))).toEqual([])
    expect(f.push(Buffer.from('1}\n{"b"'))).toEqual(['{"a":1}'])
    expect(f.push(Buffer.from(':2}\n'))).toEqual(['{"b":2}'])
    expect(f.end()).toEqual([])
  })

  it('keeps multi-byte UTF-8 characters split across chunks intact', () => {
    const text = '{"t":"17 × 23 = 391 — ok 🚀"}\n'
    const bytes = Buffer.from(text, 'utf8')
    // Feed one byte at a time: every multi-byte character gets split.
    const f = new LineFramer()
    const out: string[] = []
    for (let i = 0; i < bytes.length; i++) out.push(...f.push(bytes.subarray(i, i + 1)))
    expect(out).toEqual([text.trimEnd()])
    expect(parseJsonLine(out[0]!)).toEqual({ t: '17 × 23 = 391 — ok 🚀' })
  })

  it('splits on LF only (U+2028/U+2029 stay inside the line) and strips CR', () => {
    const f = new LineFramer()
    const line = JSON.stringify({ t: 'a b c' })
    expect(f.push(`${line}\r\n{"x":1}\n`)).toEqual([line, '{"x":1}'])
  })

  it('returns an unterminated last line at end()', () => {
    const f = new LineFramer()
    f.push('{"x":1}\n{"y":')
    f.push('2}')
    expect(f.end()).toEqual(['{"y":2}'])
  })

  it('parseJsonLine ignores junk', () => {
    expect(parseJsonLine('')).toBeUndefined()
    expect(parseJsonLine('Warning: something')).toBeUndefined()
    expect(parseJsonLine('[1,2]')).toBeUndefined()
    expect(parseJsonLine('{broken')).toBeUndefined()
    expect(parseJsonLine(' {"ok":true} ')).toEqual({ ok: true })
  })
})
