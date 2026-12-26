/** How saved files are searched for keys, on made-up git output. Every key here is made up. */
import { describe, expect, it } from 'vitest'
import { keyFinder } from './secrets'

// Put together here, so this file has no key shape in it.
const KEY = ['sk', 'ant', 'madeup0'.repeat(5)].join('-')

describe("reading git's saved files in parts", () => {
  const [x, y, z] = ['1'.repeat(40), '2'.repeat(40), '3'.repeat(40)]
  const print = (...of: [string, string][]) => Buffer.from(of.map(([id, text]) => `${id} blob ${Buffer.byteLength(text, 'latin1')}\n${text}\n`).join(''), 'latin1')
  const find = (out: Buffer, ids: string[], step: number) => {
    const f = keyFinder(ids)
    for (let i = 0; i < out.length; i += step) f.onData(out.subarray(i, i + step))
    return [...f.end()]
  }
  it('finds a key wherever a part ends, and in no file next to it', () => {
    const MB = 1024 * 1024
    for (const at of [0, 10, MB - KEY.length - 5, MB - 20, MB - 1, MB, MB + 1, 2 * MB - 4096, 2 * MB - 30]) {
      const text = `${'a '.repeat(at / 2 + 1).slice(0, Math.max(0, at - 1))}${at ? '\n' : ''}${KEY}${' b'.repeat(MB)}`
      for (const step of [65536, 1_000_003]) expect(find(print([x, 'x\n'], [y, text], [z, '']), [x, y, z], step), `${at} ${step}`).toEqual([y])
    }
    expect(find(print([x, 'x'], [y, KEY]), [x, y], 7)).toEqual([y])
  })
  it('a part that ends in the middle of a word makes no key of it', () => {
    // Without the cut being marked, "...task-<32 letters>" would look like a line that starts with the key.
    const word = `ta${`sk-${'0a'.repeat(16)}`}`
    const MB = 1024 * 1024
    // One of these puts the start of the overlap right before "sk-".
    for (let shift = 0; shift < 80; shift++) expect(find(print([x, `${'q'.repeat(MB - 80 + shift)}${word}${'q'.repeat(5000)}`]), [x], 4096)).toEqual([])
  })
  it('anything but exactly those files is an error', () => {
    expect(() => find(Buffer.from(`${x} missing\n`), [x], 99)).toThrow(/could not read/)
    expect(() => find(print([y, 'a']), [x], 99)).toThrow(/could not read/)
    expect(() => find(print([x, 'a']), [x, y], 99)).toThrow(/could not read/)
    expect(() => find(print([x, 'abc']).subarray(0, -2), [x], 99)).toThrow(/could not read/)
    expect(() => find(Buffer.alloc(0), [x], 99)).toThrow(/could not read/)
  })
})
