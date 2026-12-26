// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BuddyPack } from '@shared/buddy'
import { AttentionPage } from '../AttentionPage'
import { BuddyPictureRow } from '../BuddyPicture'
import { loadBuddyPacks } from './Buddy'
import { drawPose } from './draw'

const appearance = { buddyPicture: '', reduceMotion: false }
vi.mock('../../state/controller', () => ({ useController: () => ({ state: { chats: {}, settings: { appearance } }, dispatch: () => {} }) }))
vi.mock('../Avatar', () => ({ Avatar: () => <i data-size="76" /> }))

const file = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">${inside}</svg>`
const pack = (poses: Record<string, string>): BuddyPack => ({ name: 'ZZ-TEST shapes', default: 'square', box: [10, 20, 40, 80], colors: { '#102030': 'line', '#aabbcc': 'glow' }, poses })
const shapes = pack({
  square: file('<rect width="9" height="9" fill="#102030"/>'),
  inbox: file('<style>.idle .dot { animation: turn 2s infinite } @keyframes turn { to { transform: rotate(9deg) } }</style><circle class="dot" r="4" fill="#AABBCC" stroke="#102030"/>')
})

// The real files, as main reads them.
const HERO = '../../../../../build/hero/'
const files = import.meta.glob<string>('../../../../../build/hero/*', { query: '?raw', import: 'default', eager: true })
const manifest = JSON.parse(files[HERO + 'pack.json']!)
const builtIn: BuddyPack = { ...manifest, poses: Object.fromEntries(Object.entries<string>(manifest.poses).map(([pose, name]) => [pose, files[HERO + name]!])) }

let root: Root
let next: BuddyPack | null
let hero: BuddyPack | null
let started: { finished: Promise<void>; effect: { getComputedTiming: () => { endTime: number } } }[]
const buddyPackRemove = vi.fn(async () => {})
const show = async (node: React.ReactNode) => { await act(async () => { await loadBuddyPacks(); root.render(node) }) }
const drawing = () => document.querySelector('[data-buddy] > div')!.shadowRoot!.querySelector<HTMLElement>(':scope > div, div')!

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  started = []
  Object.assign(HTMLElement.prototype, { getAnimations: () => [...started] })
  vi.stubGlobal('helm', { settings: { buddyPack: async () => ({ own: next, hero }), buddyPackRemove } })
  next = shapes
  hero = null
  appearance.reduceMotion = false
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('draws the pose of the place and falls back to the default one', async () => {
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  expect(document.querySelector('[data-buddy]')?.getAttribute('data-buddy')).toBe('inbox')
  expect(document.querySelector('[data-size="76"]')).toBeNull()
  act(() => document.querySelectorAll<HTMLButtonElement>('[role=tab]')[1]!.click())
  expect(document.querySelector('[data-buddy]')?.getAttribute('data-buddy')).toBe('square')
  expect(drawing().querySelector('rect')).toBeTruthy()
})

it('shows the avatar with no hero when there is no pack or its drawing cannot be read', async () => {
  next = null
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  expect(document.querySelector('.attention-empty > span[aria-hidden] > [data-size="76"]')).toBeTruthy()
  next = pack({ square: 'not a drawing' })
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  expect(document.querySelector('[data-size="76"]')).toBeTruthy()
})

it('takes the theme colours and keeps the motion', () => {
  const { stage, css } = drawPose(shapes, 'inbox')!
  const dot = stage.querySelector('circle')!
  expect(dot.getAttribute('fill')).toBe('var(--buddy-glow)')
  expect(dot.getAttribute('stroke')).toBe('var(--buddy-line)')
  expect(css).toMatch(/\.idle \.dot\s*\{animation/)
  expect(css).toMatch(/@keyframes turn\s*\{(to|100%)\{transform:\s*rotate\(9deg\)/)
})

it('gives a moving group a box of its own, in the drawing order, with the colours it inherits', () => {
  const { stage } = drawPose(pack({
    square: file('<g class="all" fill="#102030"><rect/><circle/><g class="hop"><rect/><g transform="rotate(4)"><g class="dot"><circle/></g></g></g><line/></g>')
  }), 'square')!
  const all = stage.firstElementChild as HTMLElement
  expect([...all.children].map((e) => `${e.localName}.${e.getAttribute('class') ?? ''}`)).toEqual(['svg.', 'div.hop', 'svg.'])
  expect(all.style.getPropertyValue('fill')).toBe('var(--buddy-line)')
  expect(all.querySelector('.hop > svg > g[transform] > g.dot > circle')).toBeTruthy()
})

it('lets no script, handler, link, image, foreign content or loading style through', () => {
  const hostile = pack({
    square: file(`
      <script>globalThis.hit = 1</script><g onclick="hit()" style="fill:red" id="x"><rect width="9" height="9" onload="hit()" fill="url(https://example.com/a)"/></g>
      <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="hit()"/></body></foreignObject>
      <a xlink:href="javascript:hit()"><circle r="1"/></a><use xlink:href="https://example.com/b.svg#c"/><image href="https://example.com/d.png"/>
      <animate attributeName="href" to="javascript:hit()"/><set attributeName="onclick" to="hit()"/><h:script xmlns:h="http://www.w3.org/1999/xhtml">hit()</h:script>`),
    layout: file('<style>rect { position: fixed; width: 900px; background: red; opacity: .5; filter: blur(9px) }</style><rect/>'),
    loads: file('<style>@import "https://example.com/e.css"; rect { opacity: .5 }</style><rect/>'),
    escaped: file('<style>rect { opacity: .5; background: u\\72l(https://example.com/f) }</style><rect/>'),
    entity: '<!DOCTYPE svg [<!ENTITY a "b">]>' + file('<rect/>')
  })
  const { stage } = drawPose(hostile, 'square')!
  expect([...stage.querySelectorAll('*')].map((e) => e.localName)).toEqual(['svg', 'g', 'rect'])
  expect(stage.outerHTML).not.toMatch(/script|hit|example|javascript|style|\son|url/i)
  expect(drawPose(hostile, 'layout')!.css.trim()).toMatch(/^rect\{opacity:\s*0?\.5\}$/)
  expect(drawPose(hostile, 'loads')!.css.trim()).toBe('')
  expect(drawPose(hostile, 'escaped')!.css.trim()).toBe('')
  expect(drawPose(hostile, 'entity')).toBeNull()
})

it('plays the hover once per entry, and moving inside never starts it again', async () => {
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  await act(async () => {})
  expect(drawing().classList.contains('idle')).toBe(true)
  expect(drawing().classList.contains('enter')).toBe(false)
  const slot = document.querySelector('[data-buddy]')!
  let end = () => {}
  const add = vi.spyOn(drawing().classList, 'add').mockImplementation(function (this: DOMTokenList, name: string) {
    this.value += ` ${name}`
    started.push({ finished: new Promise<void>((done) => { end = done }), effect: { getComputedTiming: () => ({ endTime: 700 }) } })
  })
  const over = (from: Element | null) => act(() => { slot.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: from })) })
  over(document.body)
  expect(drawing().classList.contains('hover')).toBe(true)
  for (let i = 0; i < 5; i++) act(() => { slot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })) })
  expect(add).toHaveBeenCalledTimes(1)
  await act(async () => end())
  expect(drawing().classList.contains('hover')).toBe(false)
  for (let i = 0; i < 5; i++) act(() => { slot.dispatchEvent(new MouseEvent('pointermove', { bubbles: true })) })
  expect(add).toHaveBeenCalledTimes(1)
  over(document.body)
  expect(add).toHaveBeenCalledTimes(2)
})

it('stands still with reduced motion and pauses while the window is hidden', async () => {
  appearance.reduceMotion = true
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  const host = document.querySelector('[data-buddy] > div')!
  expect(host.hasAttribute('data-still')).toBe(true)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(host.hasAttribute('data-paused')).toBe(true)
  hidden.mockReturnValue(false)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(host.hasAttribute('data-paused')).toBe(false)
  hidden.mockRestore()
})

it('names the pack in Settings and goes back to the hero once it is removed', async () => {
  hero = builtIn
  await show(<BuddyPictureRow />)
  expect(document.body.textContent).toContain('You see your own drawings on the home page and when Needs you is empty: ZZ-TEST shapes, 2 poses.')
  expect(document.body.textContent).toContain('Remove them to get Tinihero’s buddy back.')
  expect(document.querySelector('[data-buddy="square"]')).toBeTruthy()
  await act(async () => document.querySelector('button')!.click())
  expect(buddyPackRemove).toHaveBeenCalledOnce()
  expect(document.body.textContent).toContain('You see Tinihero’s buddy')
  expect(document.body.textContent).toContain('Choose picture')
  expect(document.querySelector('[data-buddy="classic"]')).toBeTruthy()
})

it('shows the hero with no pack, lets an own pack win, and stands in for an own drawing that cannot be read', async () => {
  hero = builtIn
  next = null
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  const shown = () => drawing().querySelectorAll('path').length
  expect(document.querySelector('[data-buddy]')?.getAttribute('data-buddy')).toBe('classic')
  expect(document.querySelector('[data-size="76"]')).toBeNull()
  expect(shown()).toBe(1)
  next = shapes
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  expect(shown()).toBe(0)
  next = pack({ square: 'not a drawing' })
  await show(<AttentionPage empty waiting={0}>{null}</AttentionPage>)
  expect(shown()).toBe(1)
})

it.each(Object.keys(builtIn.poses))('the hero pose %s loses nothing in the cleaning', (pose) => {
  const { stage, css } = drawPose(builtIn, pose)!
  // Every shape with every attribute, in order; only the colours become the theme's.
  const parts = (from: Element, themed: boolean) => [...from.querySelectorAll('path, rect, circle, ellipse, line, polyline, polygon')].map((e) => [e.localName, ...[...e.attributes].map(({ name, value }) => {
    const role = themed && (name === 'fill' || name === 'stroke') ? builtIn.colors[value.toLowerCase()] : undefined
    return `${name}=${role ? `var(--buddy-${role})` : value}`
  })])
  const source = new DOMParser().parseFromString(builtIn.poses[pose]!, 'image/svg+xml').documentElement
  expect([...new Set([source, ...source.querySelectorAll('*')].map((e) => e.localName))].filter((n) => !['svg', 'style', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'].includes(n))).toEqual([])
  expect(parts(stage, false)).toEqual(parts(source, true))
  const names = (text: string) => [...text.matchAll(/@keyframes ([\w-]+)/g)].map((m) => m[1])
  expect(names(css)).toEqual(names(source.querySelector('style')?.textContent ?? ''))
})
