import { describe, expect, it } from 'vitest'
import { LineSplitter } from './engines/claude/line-splitter'
import { LineFramer } from './engines/pi/line-framer'
import { LineAccumulator } from './line-accumulator'

describe('LineAccumulator', () => {
  it('finds lines, keeps the unfinished one, keeps empty lines', () => {
    const a = new LineAccumulator()
    expect(a.push('one\ntw')).toEqual(['one'])
    expect(a.push('o')).toEqual([])
    expect(a.push('\n\nthree\n')).toEqual(['two', '', 'three'])
    expect(a.push('end')).toEqual([])
    expect(a.take()).toBe('end')
    expect(a.take()).toBe('')
  })
  it('gives the same lines however the text is cut', () => {
    const text = 'a\r\n\nbb\nccc\n\n d\ne'
    const whole = text.split('\n')
    for (let cut = 0; cut <= text.length; cut++) {
      for (let size = 1; size <= 4; size++) {
        const a = new LineAccumulator()
        const got = [...a.push(text.slice(0, cut))]
        for (let i = cut; i < text.length; i += size) got.push(...a.push(text.slice(i, i + size)))
        got.push(a.take())
        expect(got).toEqual(whole)
      }
    }
  })
  it('a 32 MB line in small chunks takes linear time', () => {
    const chunk = 'x'.repeat(16 * 1024)
    const a = new LineAccumulator()
    const t = performance.now()
    for (let i = 0; i < 2048; i++) expect(a.push(chunk).length).toBe(0)
    const [line] = a.push('\n')
    expect(line!.length).toBe(32 * 1024 * 1024)
    expect(performance.now() - t).toBeLessThan(500)
  })
})

describe('the parsers keep their behaviour', () => {
  const bytes = Buffer.from('café \u{1F600}\r\n\nnext line\nlast\r', 'utf8')
  const feed = (p: { push(c: Buffer): string[]; end(): string[] }) => {
    const lines: string[] = []
    for (const b of bytes) lines.push(...p.push(Buffer.from([b])))
    lines.push(...p.end())
    return lines
  }
  it('LineSplitter: bytes cut anywhere, CR stripped, empty lines dropped, only LF splits', () => {
    expect(feed(new LineSplitter())).toEqual(['café \u{1F600}', 'next line', 'last'])
  })
  it('LineFramer: the same, and it keeps empty lines', () => {
    expect(feed(new LineFramer())).toEqual(['café \u{1F600}', '', 'next line', 'last'])
  })
})
