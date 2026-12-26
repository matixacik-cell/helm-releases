import { expect, it } from 'vitest'
import { settle } from './arrival'

const top = 'Browser · window "Class"\ne1 web "Class"\n'
const page = (rows: string, on = 'Overview') => top + ['Overview', 'Files'].map((t, i) => 'e' + (2 + i) + ' tab "' + t + '"' + (t === on ? ' selected' : '')).join('\n') + '\n' + rows
const old = 'e5 button "Welcome letter"\ne6 text "Seen 12 times"'
const list = 'e8 button "Trip form"\ne9 button "Reading list"'
// Each look takes 40 ms, as a small window does.
async function run(id: string, steps: [at: number, tree: string][], { before = page(old), patient = false } = {}) {
  let t = 0
  const got = await settle({ tree: before, id, at: 0 }, async () => { t += 40; return { tree: steps.filter(([at]) => at <= t).at(-1)![1] } },
    () => false, async ms => { t += ms }, patient, () => t)
  return { at: t, arrived: got.arrived, tree: got.state.tree }
}

it('costs one look when the content is there at once', async () => {
  expect(await run('e3', [[0, page(list, 'Files')]])).toMatchObject({ at: 40, arrived: true })
})

it.each([300, 800, 1500, 3000])('goes on right after content that comes %i ms later', async ms => {
  for (const between of [page(old, 'Files'), page('', 'Files'), page('e7 text "Loading…"', 'Files')]) {
    const got = await run('e3', [[0, between], [ms, page(list, 'Files')]])
    expect(got.arrived).toBe(true)
    expect(got.tree).toContain('Trip form')
    expect(got.at - ms).toBeLessThanOrEqual(320)
  }
})

it('takes the rest of a list that comes in parts', async () => {
  const got = await run('e3', [[0, page(old, 'Files')], [500, page('e8 button "Trip form"', 'Files')], [600, page(list, 'Files')]])
  expect(got.tree).toContain('Reading list')
})

it('does not take a clock, a counter or a heading for the content', async () => {
  const got = await run('e3', [[0, page('e5 button "Welcome letter"\ne6 text "Seen 13 times"\ne7 heading "Files"', 'Files')], [900, page(list, 'Files')]])
  expect(got.tree).toContain('Trip form')
})

it('stops waiting when nothing comes', async () => {
  const dead = await run('e3', [[0, page(old, 'Files')]])
  expect(dead.arrived).toBe(false)
  expect(dead.at).toBeLessThan(4300)
  // A button that does nothing visible gets a moment, and more only if nothing fitted.
  expect((await run('e5', [[0, page(old)]])).at).toBeLessThan(400)
  const asked = await run('e5', [[0, page(old)]], { patient: true })
  expect(asked.at).toBeGreaterThan(1400)
  expect(asked.at).toBeLessThan(1800)
  // A link that shows no sign at all.
  expect((await run('e4', [[0, page('e4 link "Top"')]], { before: page('e4 link "Top"') })).at).toBeLessThan(1800)
})

it('a chosen row is not yet its content', async () => {
  const inbox = page('e5 row "Letters"'), chosen = 'e5 row "Letters" selected'
  expect(await run('e5', [[0, page(chosen)]], { before: inbox })).toMatchObject({ arrived: false })
  const got = await run('e5', [[0, page(chosen)], [2000, page(chosen + '\n' + list)]], { before: inbox, patient: true })
  expect(got.tree).toContain('Trip form')
})

it('does not wait for what has answered or was open already', async () => {
  const pin = page('e5 button "Pin"'), unpin = page('e5 button "Unpin"')
  expect((await run('e5', [[0, unpin]], { before: pin })).at).toBe(40)
  const box = page('e5 checkbox "Wi-Fi" off'), on = page('e5 checkbox "Wi-Fi" on')
  expect((await run('e5', [[0, on]], { before: box })).at).toBe(40)
  expect(await run('e2', [[0, page(old)]])).toMatchObject({ at: 40, arrived: false })
})
