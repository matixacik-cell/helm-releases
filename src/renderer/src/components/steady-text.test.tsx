// @vitest-environment jsdom
/**
 * Whatever letters arrive, in whatever
 * pieces, the words already drawn stay the very same words in the same places on the page: nothing is taken away,
 * rebuilt (which would play its entrance again) or put into another shape, and the end of the answer only adds.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Markdown, StreamStyle } from './Markdown'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as never
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const DOCS: Record<string, string> = {
  paragraphs: 'The page is fine on a computer.\nIt breaks on a phone.\n\nThe hours run into the address, so I moved them. 5 * 3 is 15 and 2 ~ 3 days.\n\nDone.',
  bold: 'The **opening hours and the address** run together. **Bold at the start** of it, ***both*** here, *a lean word* and __more bold__, then **“quoted” words** end.',
  'bold that never closes': 'It has **two stars that never close and\ngoes on here.\n\nNext **one.',
  'long italics': '*Note: this whole sentence is lean and it is much longer than the wait, because a disclaimer usually is.* After it.',
  'stars that are nothing': 'Prices* are net. Use *.js files and snake_case_names or __init__.py now. 2 ** 3 is 8.\n\n*Prices exclude tax.',
  code: 'Run `npm run build` in `src/main`, not `` a `tick` inside ``. A lone ` stays, and so does it here.\n\nAfter `that',
  strikethrough: '~~Old plan here.~~ New plan. About ~5 minutes, or ~10 at most.',
  links: 'See [the guide for phones](https://example.com/a_(b)) and https://example.com/a_b_c, then ![a map](map.png) here. An [unfinished one and [1] stay.\n\nThe [end](https://example.com/x)',
  headings: '# Title\n\nText\n## Second one\nMore text\n### Third **bold** here\n\n#hashtag stays text',
  'a list under a line': 'Three things:\n- the hours\n- the map is `1.8 MB`\n- the **phone number**\n\n- one after a gap\n\nThen text.',
  'numbered list': 'Do this:\n\n1. Wrap the row.\n2. Fix the map **before it loads**.\n   It has two lines.\n\n3. After a gap.\n   - inside one\n   - inside two\n\nIn 2024. That was it.\n\n1.5 kg is fine',
  tasks: '- [ ] Wrap the row\n- [x] Fix the map\n- [link](https://example.com) here\n',
  rules: 'Above\n---\nBelow\n\n***\n\nEnd\n===\nof it\n- - -\nlast',
  quote: '> Quoted **words** here\n> and more\n>\n> - an item\n\nAfter it.\n> again',
  'code block': 'Here:\n```css\n.hours-row {\n  display: flex;\n\n  gap: 8px;\n}\n```\nAfter it.\n\n~~~\nplain ``` inside\n~~~\n\nEnd.',
  'code block in a list': '1. First:\n   ```sh\n   npm run build\n   ```\n2. Second.\n',
  table: 'Before:\n\n| Check | Before | After **it** |\n| --- | :---: | --- |\n| Hours | Cut off | One line each |\n| Map | Pushes the text down a lot | Has its `place` |\n\nThe end.',
  'table right under a line': 'Before:\n| A | B |\n|---|---|\n| 1 | 2 |\nThe last row has no bars\n\nEnd.',
  'bars that are no table': '| just a line with a bar\nand another\n\n| a | b |\nnot a divider\n\na | b in a sentence.',
  footnotes: 'It is slow[^1] and heavy.\n\n[^1]: Measured on a phone.\n\nMore text here.',
  'link definitions': 'See [the page] now.\n\n[the page]: https://example.com\n\nMore text.',
  html: 'A <b>tag</b> inside, a < b, x <y.\n\n<details>\n<summary>More</summary>\n\nHidden text\n\n</details>\n\n<custom-tag and words\n\nEnd.',
  'indented code': 'Look:\n\n    foo[1] = *a\n    b_c_d\n\nAfter.',
  'line breaks': 'One line  \nand the next\\\nand a third.\n\nA path C:\\\\ and 3 \\* 4.',
  'no spaces between words': '这个页面在手机上有问题。开放时间和地址重叠了。\n\n- 第一项\n- 第二项',
  mixed: 'I looked. The **hours** sit in `hours.html`.\n\n## Found\n\nText with *lean* and [a link](https://example.com).\nThree:\n- **One**: yes\n- Two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst a = 1\n```\n\nWant me to do it as well?'
}

/** Every drawn thing in order: its node, what it is inside of, and its letters. */
function drawn(): { node: Node; at: string; text: string }[] {
  const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  const out: { node: Node; at: string; text: string }[] = []
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    if (!n.data.trim() || n.parentElement!.closest('[data-find-skip], .reply-card')) continue
    let at = ''
    for (let e: Element | null = n.parentElement; e && e !== host; e = e.parentElement) at = `${e.tagName} ${at}`
    out.push({ node: n, at, text: n.data })
  }
  return out
}

/** Only the very last thing may still gain letters (a code block's next line, a word of a script without spaces). */
function expectOnlyAdded(before: ReturnType<typeof drawn>, now: ReturnType<typeof drawn>, received: string): void {
  before.forEach((was, i) => {
    const is = now[i]
    const where = `${JSON.stringify(received.slice(-60))}: "${was.text}" (${was.at}) became "${is?.text}" (${is?.at})`
    expect(is?.at, where).toBe(was.at)
    if (i < before.length - 1) expect(is?.text, where).toBe(was.text)
    else expect(is?.text.startsWith(was.text.trimEnd()), where).toBe(true)
    if (is?.text === was.text) expect(is?.node === was.node, `rebuilt: ${where}`).toBe(true)
    else expect(is?.node.parentNode === was.node.parentNode, `drawn again: ${where}`).toBe(true)
  })
}

const show = (text: string, done: boolean, style: 'words' | 'sentences') =>
  act(() => root.render(<StreamStyle.Provider value={style}><Markdown text={text} cache={done} /></StreamStyle.Provider>))

function sizes(kind: string, length: number): number[] {
  if (kind === 'one letter at a time') return Array.from({ length }, () => 1)
  const out: number[] = []
  let a = 3
  for (let sum = 0; sum < length; sum += out.at(-1)!) out.push((a = (a * 7 + 5) % 23) + 1)
  return out
}

for (const style of ['words', 'sentences'] as const) {
  describe(style === 'words' ? 'a Code chat' : 'a dot chat', () => {
    for (const kind of ['one letter at a time', 'uneven pieces']) {
      it.each(Object.keys(DOCS))(`${kind}: %s`, (name) => {
        const doc = DOCS[name]!
        let before: ReturnType<typeof drawn> = []
        let at = 0
        for (const size of sizes(kind, doc.length)) {
          at = Math.min(doc.length, at + size)
          show(doc.slice(0, at), false, style)
          const now = drawn()
          expectOnlyAdded(before, now, doc.slice(0, at))
          before = now
        }
        show(doc, true, style)
        expectOnlyAdded(before, drawn(), `${doc} (the end)`)
      })
    }
  })
}

it('stopped at any letter, the answer only gains what was still waiting', () => {
  const doc = DOCS.mixed!
  for (let n = 1; n < doc.length; n += 3) {
    show(doc.slice(0, n), false, 'words')
    const before = drawn()
    show(doc.slice(0, n), true, 'words')
    expectOnlyAdded(before, drawn(), doc.slice(0, n))
    act(() => root.render(<></>))
  }
})

it('a word plays its entrance once: afterwards nothing is left that could play it again', () => {
  show('The hours fit now ', false, 'words')
  const word = host.querySelector('.word-reveal')!
  expect(word.textContent).toBe('The')
  // jsdom has no animations; React then listens for the older name.
  act(() => ['animationend', 'webkitAnimationEnd'].forEach((name) => word.dispatchEvent(new Event(name, { bubbles: true }))))
  expect(word.classList.contains('word-reveal')).toBe(false)
  show('The hours fit now on one line ', false, 'words')
  expect(host.querySelector('p span span')).toBe(word)
  expect(word.classList.contains('word-reveal')).toBe(false)
})

it('a word that gets its full stop later (a hidden source mark stood between them) does not come in again', () => {
  show('It was as we said ', false, 'words')
  const said = [...host.querySelectorAll('.word-reveal')].at(-1)!
  show('It was as we said. Then ', false, 'words')
  expect(said.isConnected).toBe(true)
  expect(said.textContent).toBe('said.')
})

it('coming back to an answer that is half written shows its words without playing them all again; new ones still enter', () => {
  const half = 'The hours fit on one line now. '.repeat(20)
  show(half, false, 'words')
  expect(host.querySelectorAll('.word-reveal')).toHaveLength(0)
  show(`${half}And more `, false, 'words')
  expect([...host.querySelectorAll('.word-reveal')].map((w) => w.textContent)).toEqual(['And', 'more'])
})

it('a table keeps its columns: they come from the header alone', () => {
  const head = '| Check | Before | After the change |\n| --- | --- | --- |\n'
  const widths = () => [...host.querySelectorAll('col')].map((c) => (c as HTMLElement).style.width)
  show(head, false, 'words')
  const first = widths()
  expect(first).toHaveLength(3)
  show(`${head}| Map | ${'a very long cell '.repeat(6)}| x |\n`, false, 'words')
  expect(widths()).toEqual(first)
  expect((host.querySelector('table') as HTMLElement).style.tableLayout).toBe('fixed')
})

it('long code the user watched arrive is not cut when it passes 80 lines or when the answer ends', () => {
  const code = `\`\`\`js\n${Array.from({ length: 95 }, (_, i) => `line ${i}`).join('\n')}\n\`\`\`\n`
  show(code, false, 'words')
  expect(host.textContent).toContain('line 94')
  show(code, true, 'words')
  expect(host.textContent).toContain('line 94')
})
