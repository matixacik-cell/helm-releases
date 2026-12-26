/** What an answer may show of the letters received so far: the hold-back rules, and how long anything waits. */
import { describe, expect, it } from 'vitest'
import { STYLE_WAIT_CHARS, fenceOpen, steadyMarkdown, wholeWords } from './steady-markdown'

const shown = (text: string) => steadyMarkdown(text).trimEnd()

describe('hold-back rules', () => {
  it.each([
    ['half a word waits', 'The hou', 'The'],
    ['a list marker waits for its words', 'Three things:\n- ', 'Three things:'],
    ['a numbered marker too', 'Do this:\n\n1. ', 'Do this:'],
    ['a heading mark too', 'Text\n\n## ', 'Text'],
    ['a list item shows as one from its first word', 'Three things:\n- The ', 'Three things:\n- The'],
    ['bold is bold from its first word', 'The **opening ', 'The **opening**'],
    ['two bare stars never show', 'The **', 'The'],
    ['a short code word waits for its end', 'Run `npm run ', 'Run'],
    ['a whole one shows', 'Run `npm run build` now ', 'Run `npm run build` now'],
    ['a half link never shows', 'See [the gui', 'See'],
    ['nor its address', 'See [the guide](https://example.com/very ', 'See'],
    ['a fence line waits', 'Here:\n\n```css', 'Here:'],
    ['then it opens as code', 'Here:\n\n```css\n.a { ', 'Here:\n\n```css\n.a {'],
    ['a table header waits for its divider', 'Text\n\n| A | B |\n| --- ', 'Text'],
    ['then rows come whole', '| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 ', '| A | B |\n| --- | --- |\n| 1 | 2 |'],
    ['dashes under a line do not turn it into a heading', 'Above\n---\nBelow ', 'Above\n\n---\nBelow'],
    ['a star that is nothing stays a star', '5 * 3 is 15 ', '5 \\* 3 is 15']
  ])('%s', (_name, received, expected) => expect(shown(received)).toBe(expected))

  it('waits at most one line, or STYLE_WAIT_CHARS inside one', () => {
    const plain = 'words and more words '.repeat(12)
    for (const opener of ['`', '*']) {
      const text = `Start ${opener}${plain}`
      expect(shown(text).length).toBeGreaterThan(text.length - 25)
      expect(shown(text.slice(0, STYLE_WAIT_CHARS))).toBe('Start')
    }
    expect(shown(`Start **${plain}`).length).toBeGreaterThan(plain.length)
    expect(shown(`Start [${plain}`).length).toBeGreaterThan(plain.length)
  })

  it('at the end everything that waited is let go, as plain characters', () => {
    expect(steadyMarkdown('Run `npm run', true)).toBe('Run \\`npm run')
    expect(steadyMarkdown('See [the gui', true)).toBe('See \\[the gui')
    expect(steadyMarkdown('Text\n\n| A | B |', true)).toBe('Text\n\n| A | B |')
  })

  it('code keeps every letter', () => {
    const code = '```js\nconst a = b[1] * c ** 2 // ~x_y_z\n\n| not | a table |\n- not a list\n```\n'
    expect(steadyMarkdown(code, true)).toBe(code)
  })

  it('a script without spaces does not wait for one', () => {
    expect(wholeWords('这个页面在手机上')).toBe('这个页面在手')
    expect(wholeWords('one two')).toBe('one ')
  })
})

it('knows whether the last code fence is still open', () => {
  expect(fenceOpen('```chart\n{')).toBe(true)
  expect(fenceOpen('```chart\n{}\n```')).toBe(false)
  expect(fenceOpen('1. a\n   ```sh\n   x\n   ```\n')).toBe(false)
  expect(fenceOpen('plain')).toBe(false)
})
