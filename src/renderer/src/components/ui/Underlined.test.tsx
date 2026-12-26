// @vitest-environment jsdom
/**
 * The pen stroke under a heading's word.
 * The stroke took the pointer, so with the pointer on it every redraw left and re-entered the word and drew again.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DiscoveryHero } from './DiscoveryHero'
import { Underlined } from './Underlined'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const stroke = () => host.querySelector('.underlined svg')!
const enter = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body })) })

describe('Underlined', () => {
  it('the stroke never catches the pointer', () => {
    act(() => root.render(<Underlined again>attention</Underlined>))
    expect((stroke() as SVGElement).style.pointerEvents).toBe('none')
  })
  it('draws once: a new render or the pointer does not draw it again', () => {
    act(() => root.render(<Underlined>tools</Underlined>))
    const first = stroke()
    act(() => root.render(<Underlined>tools</Underlined>))
    enter(host.querySelector('.underlined')!)
    expect(stroke()).toBe(first)
  })
  it('with `again`, coming onto the word draws it one more time', () => {
    act(() => root.render(<Underlined again>attention</Underlined>))
    const first = stroke()
    enter(host.querySelector('.underlined')!)
    expect(stroke()).not.toBe(first)
    expect(host.querySelectorAll('svg')).toHaveLength(1)
  })
})

describe('the Discovery header’s list', () => {
  it('names every phrase and moves the one stroke to the phrase the pointer reaches', () => {
    act(() => root.render(<DiscoveryHero icon={null} area="Skills" subtitle="With" phrases={['Office', 'Design', 'Coding']} art={null} />))
    const line = host.querySelector('[data-discovery-phrases]')!
    expect(line.textContent).toBe('With Office, Design, Coding')
    expect(host.querySelector('.underlined')!.textContent).toBe('Office')
    enter(line.querySelectorAll('[data-phrase]')[1]!)
    expect(host.querySelectorAll('.underlined')).toHaveLength(1)
    expect(host.querySelector('.underlined')!.textContent).toBe('Design')
  })
})
