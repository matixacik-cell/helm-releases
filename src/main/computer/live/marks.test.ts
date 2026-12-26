import { gateReply } from './model-fixture'
import { expect, it, vi } from 'vitest'
import { GATE_MODEL_ID } from '@shared/providers'
import { gateModels } from './model'
import { decide } from './decision'
import { parseTool, reversible } from './tools'
import { overlayRetry, parseOverlay, retryMark } from './overlay'
import { LiveTrace } from './timing'

it.each([
  { window: 'e4 button "Export"' },
  { window: undefined },
  { window: undefined, pending: 'open Notes', final: false },
  { window: undefined, pending: 'read Finder', final: false }
])('offers marks even before a window read or during another action %j', async state => {
  const [model] = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }, async (_, init) => {
    const { allowed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    return allowed.includes('overlay')
      ? gateReply('overlay', { risk: false, target: 'circle e4', say: 'I’ll circle Export.' })
      : gateReply('unavailable', { say: 'Marking is unavailable.' })
  }, ['Notes'])
  const out = { tool: vi.fn(() => true), speech: vi.fn() }
  await decide([model!], JSON.stringify({ words: 'Circle Export.', final: true, ...state }), undefined,
    new AbortController().signal, new LiveTrace('marks', 'none', () => {}), out)
  expect(out.speech).not.toHaveBeenCalledWith('Marking is unavailable.')
  expect(out.tool).toHaveBeenCalledWith(state.window ? 'circle e4' : 'readForOverlay')
})

it.each([
  ['circle e2', { shape: 'circle' }],
  ['highlight e2', { shape: 'highlight' }],
  ['box e2', { shape: 'box' }],
  ['underline e2', { shape: 'underline' }],
  ['spotlight e2', { shape: 'spotlight' }],
  ['arrow e1 e2', { type: 'arrow', target: { id: 'e2' } }],
  ['label e2 Next', { style: 'label', text: 'Next' }],
  ['note One two three', { style: 'note', text: 'One two three' }],
  ['banner Call home', { style: 'banner', text: 'Call home' }],
  ['list Apples;Pears', { body: { kind: 'list', lines: ['Apples','Pears'] } }],
  ['steps Wash;Dry', { body: { kind: 'steps', lines: ['Wash','Dry'] } }],
  ['timer 300', { style: 'timer', text: '300' }],
  ['badges e2 e3', { style: 'badge', text: '2', target: { id: 'e3' } }]
] as const)('parses %s as a mark and never a desktop action', (line, expected) => {
  const tool = parseTool(line, { names: [] })
  expect(tool?.kind).toBe('overlay')
  if (tool?.kind === 'overlay') expect(tool.overlay.items.at(-1)).toMatchObject(expected)
})

it('cannot commit dictated text from partial speech or smuggle a command into a batch', () => {
  for (const line of ['note Take', 'banner Do', 'label e9 Stop', 'steps Pack;Leave'])
    expect(reversible(parseTool(line, { names: [] })!)).toBe(false)
  for (const line of ['timer -2', 'timer 0', 'timer NaN', '@tag c e4', 'box e4 | c e2',
    'list Milk;;Eggs', 'badges e2 e2', 'clear | t foo', 'note ' + 'x'.repeat(1025)])
    expect(parseTool(line, { names: [] })).toBeUndefined()
})

it('retargets only a unique identical control on retry', () => {
  const mark = parseOverlay('box e4')!
  const before = { app: 'Finder', pid: 3, front: 'Finder', tree: 'e4 button "Sort"' }
  const changed = { ...before, tree: 'e4 button "Share"\ne8 button "Sort"' }
  expect(retryMark(mark, before, changed).mark?.items[0]?.target).toEqual({ id: 'e8' })
  expect(retryMark(mark, before, { ...changed, tree: changed.tree + '\ne9 button "Sort"' }).mark).toBeUndefined()
  expect(retryMark(mark, before, { ...changed, pid: 4 }).mark).toBeUndefined()
})

it('keeps a mark-only menu while acquiring real IDs or correcting invalid tool syntax', async () => {
  const calls = ['circle e4', 'box e9 | c e2', 'clear|highlight e9']
  const menus: string[][] = []
  const models = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }, async (_, init) => {
    const { allowed } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    menus.push(allowed)
    return gateReply('overlay', { target: calls.shift(), say: 'I am marking that.' })
  }, ['Finder'])
  const out = { tool: vi.fn(() => true), speech: vi.fn() }
  const view = { window: 'e9 button "Sort"', toolsUsed: ['readForOverlay'] }
  for (const context of [{}, view, { ...view, toolsUsed: ['read'], result: overlayRetry }])
    await decide(models, JSON.stringify({ words: 'Mark Sort.', final: true, ...context }), undefined,
      new AbortController().signal, new LiveTrace('mark', 'none', () => {}), out)
  expect(menus.slice(1)).toEqual([['overlay', 'clarify'], ['overlay', 'clarify']])
  expect(out.tool.mock.calls).toEqual([['readForOverlay'], ['retryOverlay'], ['clear|highlight e9']])
  expect(out.speech).toHaveBeenCalledTimes(2)
  expect(parseTool('readForOverlay', { names: [] })).toEqual({ kind: 'read' })
})

it('waits for the final shape and ends after an acknowledged batch', async () => {
  const models = gateModels({ baseUrl: 'https://gate.invalid', model: GATE_MODEL_ID, key: 'test' }, async (_, init) => {
    const { final } = JSON.parse(JSON.parse(String(init?.body)).messages[1].content)
    return gateReply('overlay', { risk: false, target: final ? 'highlight e7' : 'box e7', say: 'Marking it.' })
  }, ['Finder'])
  const out = { tool: vi.fn(() => true), speech: vi.fn() }
  for (const final of [false, true]) {
    const decision = await decide(models, JSON.stringify({ window: 'e7 button "Save"', final, words: 'Mark Save.' }),
      undefined, new AbortController().signal, new LiveTrace('mark', 'none', () => {}), out)
    expect(decision?.wait).toBe(!final)
    expect(decision?.more).toBe(false)
  }
  expect(out.tool.mock.calls).toEqual([['highlight e7']])
  expect(out.speech).toHaveBeenCalledTimes(1)
})
