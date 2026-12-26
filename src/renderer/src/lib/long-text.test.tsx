// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodeBlock } from '../components/Markdown'
import { KEEP_CHARS, KEEP_LINES, LONG_CHARS, LONG_LINES, firstDiffLines, longTextCut } from './long-text'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const lines = (n: number, width = 10) => Array.from({ length: n }, (_, i) => String(i).padEnd(width, 'x')).join('\n')

describe('where long text stops being drawn', () => {
  it('short text is drawn whole', () => {
    expect(longTextCut('hi')).toBeNull()
    expect(longTextCut(lines(LONG_LINES))).toBeNull()
  })
  it('too many lines: the first ones stay', () => {
    const text = lines(LONG_LINES + 1)
    const cut = longTextCut(text)!
    expect(cut.lines).toBe(LONG_LINES + 1)
    expect(text.slice(0, cut.at).split('\n').length - 1).toBe(KEEP_LINES)
    expect(text[cut.at - 1]).toBe('\n')
  })
  it('too many characters counts too', () => {
    const cut = longTextCut(lines(100, 200))!
    expect(cut.lines).toBe(100)
    expect(cut.at).toBeLessThanOrEqual(KEEP_CHARS)
  })
  it('one giant line is cut by size', () => {
    const cut = longTextCut('x'.repeat(LONG_CHARS + 1))!
    expect(cut).toEqual({ at: KEEP_CHARS, lines: 1 })
  })
  it('just under both limits is drawn whole', () => {
    expect(longTextCut('x'.repeat(LONG_CHARS))).toBeNull()
  })
})

describe('first lines of a diff', () => {
  const h = (n: number) => ({ header: '@@', lines: Array.from({ length: n }, (_, i) => i) })
  it('whole hunks while they fit, then part of one, then none', () => {
    const out = firstDiffLines([h(3), h(5), h(9)], 5)
    expect(out.map((x) => x.lines.length)).toEqual([3, 2])
  })
  it('keeps the hunk itself when it fits', () => {
    const a = h(2)
    expect(firstDiffLines([a], 5)[0]).toBe(a)
  })
})

describe('a huge code block', () => {
  let box: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    box = document.createElement('div')
    document.body.appendChild(box)
    root = createRoot(box)
  })
  afterEach(() => {
    act(() => root.unmount())
    box.remove()
  })
  const draw = (code: string) => act(async () => root.render(<CodeBlock code={code} />))
  const showAll = () => box.querySelector<HTMLButtonElement>('[data-show-all-lines]')
  it('only its first lines are in the page', async () => {
    await draw(lines(500))
    expect(box.querySelector('pre')!.textContent!.trimEnd().split('\n')).toHaveLength(KEEP_LINES)
    expect(showAll()!.textContent).toBe('Show all 500 lines')
  })
  it('over 80 lines counts as long, 80 does not', async () => {
    await draw(lines(81))
    expect(showAll()).not.toBeNull()
    await draw(lines(80))
    expect(showAll()).toBeNull()
  })
  it('Show all makes it one normal block', async () => {
    const code = lines(500)
    await draw(code)
    await act(async () => showAll()!.click())
    expect(showAll()).toBeNull()
    expect(box.querySelector('pre')!.textContent).toBe(code)
  })
  it('a normal block is left alone', async () => {
    await draw(lines(40))
    expect(box.querySelector('pre')!.textContent).toBe(lines(40))
    expect(showAll()).toBeNull()
  })
})
