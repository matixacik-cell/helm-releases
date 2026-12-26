import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FRONT_TEXT, FrontView, frontWindow, plainFront, type FrontWindow } from './front-view'

const same = (text: string) => text
const shop = ['Safari · window "Drums and more" · focused e2', 'e1 toolbar', '  e2 textfield "Address and search bar" = "drums.example"',
  'e3 webarea "Drums and more" url "https://drums.example/offers?session=abc#top"', '  e4 heading "Hand drums"', '  e5 link "Oak frame drum, 89 €"',
  '  e6 textfield "Search the shop" = ""', '  e7 text "' + 'a'.repeat(79) + '…"', '  e8 textarea "Note" = "' + 'b'.repeat(119) + '…"', '  e9 text "So far…"', 'e10 button "Reload"'].join('\n')

it('reads a page without its browser or the secret half of its address', () => {
  expect(frontWindow('Safari', 'Drums and more', shop, same)).toEqual({
    app: 'Safari', title: 'Drums and more', address: 'https://drums.example/offers',
    text: ['Drums and more', 'Hand drums', 'e5 link: Oak frame drum, 89 €', 'e6 field Search the shop: empty',
      'a'.repeat(79) + ' [cut]', 'e8 field Note: ' + 'b'.repeat(119) + ' [cut]', 'e9 text: So far…'].join('\n')
  })
})

it('keeps nothing of a window with a password on it', () => {
  expect(frontWindow('Safari', 'Sign in to Bank', shop + '\n  e11 password "Password" (password field)', same)).toEqual({ app: 'Safari', private: true, signIn: true })
})

it('keeps the ID and current state of visible controls', () => {
  const tree = 'Mail · window "Settings"\ne7 switch "Show contact photos" off\ne8 checkbox "Pin welcome" on focused\ne9 button "Star invoice" on'
  expect(frontWindow('Mail', 'Settings', tree, same).text).toBe('e7 switch: Show contact photos (off)\ne8 checkbox: Pin welcome (on)\ne9 button: Star invoice (on)')
})

it('masks saved details, leaves out card numbers, and says where it stops', () => {
  const long = ['Notes · window "List"', 'e1 text "Call Petra"', 'e2 text "4111 1111 1111 1111"', ...Array.from({ length: 200 }, (_, i) => `e${i + 3} text "Line ${i} of a long list"`)].join('\n')
  const view = frontWindow('Notes', 'Petra', long, text => text.replace('Petra', '•••'))
  expect(view.title).toBe('•••')
  expect(view.text).toContain('e1 text: Call •••\ne3 text: Line 0')
  expect(view.text).not.toContain('4111')
  expect(view.text!.length).toBeLessThanOrEqual(FRONT_TEXT)
  expect(view.cut).toBe(true)
  expect(frontWindow('Notes', '', 'Notes · window ""\ne1 text "Hi"\n… more not shown (list cut at 300 items: ask for one window, or max_nodes up to 1500)', same).cut).toBe(true)
})

const article = (paragraph: string) => ['Safari · window "Rivers"', 'e1 webarea "Rivers" url "https://rivers.example/"', '  e2 text "' + paragraph.slice(0, 79) + '…"',
  '  e3 link "Part two"', '  e4 button "Share"', '  e5 text "Last line"'].join('\n')

it('takes the whole words of a text the list cut short, and only of a text', () => {
  const words = 'The bend grows because the water outside runs faster, and that is why the old mill stands dry today.'
  const view = frontWindow('Safari', '', article(words), same, new Map([['e2', words], ['e4', 'Send everything now']]))
  expect(view.text).toBe(['Rivers', words, 'e3 link: Part two', 'e4 button: Share', 'e5 text: Last line'].join('\n'))
  expect(view).not.toHaveProperty('cut')
})

it('a long article hides no link, and is cut between words', () => {
  const words = Array.from({ length: 900 }, (_, i) => 'word' + i).join(' ')
  const view = frontWindow('Safari', '', article(words), same, new Map([['e2', words]]))
  const lines = view.text!.split('\n')
  expect(lines[1]).toMatch(/ word\d+ \[cut\]$/)
  expect(words).toContain(lines[1]!.replace(' [cut]', ' '))
  expect(lines.slice(2)).toEqual(['e3 link: Part two', 'e4 button: Share', 'e5 text: Last line'])
  expect(view.text!.length).toBeLessThanOrEqual(FRONT_TEXT)
  expect(view.cut).toBe(true)
})

it('never shows a saved detail or a card number out of a long paragraph', () => {
  const filler = 'Some ordinary words about the garden. '.repeat(2)
  const street = 'We meet at ' + '12 Mill Lane, Dry Harbour' + ' at noon.'
  const mask = (text: string) => text.replaceAll('12 Mill Lane, Dry Harbour', '•••')
  const view = frontWindow('Mail', '', article(filler + street), mask, new Map([['e2', filler + street]]))
  expect(view.text).toContain('We meet at ••• at noon.')
  const card = frontWindow('Mail', '', article(filler), same, new Map([['e2', filler + 'Use 4111 1111 1111 1111 for it.']]))
  expect(card.text).not.toMatch(/4111|1111/)
})

it('leaves no gap between links, so the second one stays the second one', () => {
  const tree = ['Safari · window "Links"', ...Array.from({ length: 120 }, (_, i) => `e${i + 1} link "${i % 2 ? 'Short ' + i : 'A rather long link about topic number ' + i}"`)].join('\n')
  const shown = frontWindow('Safari', '', tree, same).text!.split('\n').map(line => Number(/^e(\d+)/.exec(line)![1]))
  expect(shown).toEqual(shown.map((_, i) => i + 1))
})

it('gives a message or a file that is bare text an ID to open it by, and no long text', () => {
  const tree = ['Mail · window "Inbox"', 'e1 heading "Inbox"', 'e2 text "Ida Holm: Boiler service"', 'e3 text "Ida Holm: Boiler service"', 'e4 text "' + 'a'.repeat(79) + '…"', 'e5 link "More"', 'e6 link "More"'].join('\n')
  const { text } = frontWindow('Mail', 'Inbox', tree, same)
  expect(text!.split('\n')).toEqual(['Inbox', 'e2 text: Ida Holm: Boiler service', 'a'.repeat(79) + ' [cut]', 'e5 link: More', 'e6 link: More'])
  expect(plainFront(text)).not.toMatch(/e\d+ |text: /)
})

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function watch(cost = 30) {
  let view: FrontWindow | undefined = { app: 'Notes', text: '1' }
  let free = true
  const reads: number[] = []
  const start = Date.now()
  const front = new FrontView(async () => {
    reads.push(Date.now() - start)
    await new Promise(resolve => setTimeout(resolve, cost))
    return view
  }, () => free)
  return { front, reads, show: (v: typeof view) => { view = v }, busy: (b: boolean) => { free = !b } }
}

it('looks seldom while nothing changes, and at once when the user speaks', async () => {
  const f = watch()
  void f.front.look()
  await vi.advanceTimersByTimeAsync(60_000)
  const calm = f.reads.length
  expect(calm).toBeLessThan(8)
  expect(f.front.current).toBeUndefined()
  void f.front.look()
  await vi.advanceTimersByTimeAsync(30)
  expect(f.reads).toHaveLength(calm + 1)
  expect(f.front.current).toEqual({ app: 'Notes', text: '1' })
  await vi.advanceTimersByTimeAsync(3000)
  expect(f.front.current).toBeUndefined()
  f.front.close()
})

it('spends at most a fiftieth of the time on a slow app that keeps changing', async () => {
  const f = watch(1000)
  let n = 0
  const change = setInterval(() => f.show({ app: 'Notes', text: String(++n) }), 500)
  void f.front.look()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(f.reads.length).toBeLessThanOrEqual(6)
  clearInterval(change)
  f.front.close()
})

it('stays away while Tinihero works, forgets what Tinihero changed, and ends with the call', async () => {
  const f = watch()
  f.busy(true)
  void f.front.look()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.reads).toEqual([])
  f.busy(false)
  void f.front.look()
  await vi.advanceTimersByTimeAsync(30)
  expect(f.front.current).toBeDefined()
  f.front.forget()
  expect(f.front.current).toBeUndefined()
  const reading = f.front.look()
  f.front.close()
  await vi.advanceTimersByTimeAsync(60_000)
  await reading
  expect(f.front.current).toBeUndefined()
  expect(f.reads).toHaveLength(2)
})
