import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import PAGE_AGENT from './page-agent.js?raw'
import { formatSnapshot, type PageSnapshot } from './snapshot-format'

const FIXTURE = readFileSync(join(__dirname, 'e2e', 'fixtures', 'app.html'), 'utf8')

interface Agent {
  snapshot(): PageSnapshot
  resolve(t: { ref?: string; text?: string }): { ok: boolean; ref?: string; name?: string; error?: string; matches?: number }
  focusField(ref: string, text?: string): { ok: boolean; error?: string; done?: boolean; value?: string }
  readValue(ref: string): string | null
  domClick(ref: string): { ok: boolean; error?: string }
  point(ref: string): { ok: boolean; clear?: boolean; disabled?: boolean; error?: string }
  watchClick(ref: string): { ok: boolean; error?: string }
  clickSeen(): { ok: boolean; armed: boolean; got?: boolean; on?: boolean; other?: string }
  find(text: string | null, selector: string | null): { ok: boolean; found?: boolean; error?: string }
  pageText(from?: number, max?: number): { ok: boolean; title: string; url: string; text: string; from: number; to: number; total: number; next: number | null }
  version: number
}

function load(html = FIXTURE): { dom: JSDOM; agent: Agent; run: (code: string) => unknown } {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'http://127.0.0.1:4000/app.html' })
  const run = (code: string) => (dom.window as unknown as { eval(c: string): unknown }).eval(code)
  run(PAGE_AGENT)
  return { dom, run, agent: (dom.window as unknown as { __helmAgent: Agent }).__helmAgent }
}

describe('page agent snapshot', () => {
  it('reads title, url, visible text and interactive elements', () => {
    const { agent } = load()
    const s = agent.snapshot()
    expect(s.title).toBe('Helm test page')
    expect(s.url).toBe('http://127.0.0.1:4000/app.html')
    expect(s.text).toContain('Sign up for the newsletter')
    const summary = s.elements.map((e) => `${e.role}:${e.name}`)
    expect(summary).toEqual([
      'textbox:Your name',
      'textbox:Password',
      'combobox:Plan',
      'checkbox:I agree to the terms',
      'button:Say hello',
      'button:Count',
      'link:Go to page two',
      'link:Back to top'
    ])
    expect(s.elements.every((e) => /^e\d+$/.test(e.ref))).toBe(true)
    expect(s.elements.find((e) => e.name === 'Plan')?.value).toBe('Free')
    expect(s.elements.find((e) => e.role === 'checkbox')?.checked).toBe(false)
    expect(s.elements.find((e) => e.role === 'link')?.href).toBe('page2.html')
  })

  it('leaves out hidden elements (display:none, aria-hidden)', () => {
    const { agent } = load()
    const names = agent.snapshot().elements.map((e) => e.name)
    expect(names).not.toContain('Secret hidden button')
    expect(names).not.toContain('Hidden from screen readers')
  })

  it('keeps refs stable across snapshots and gives new elements new refs', () => {
    const { agent, dom } = load()
    const first = agent.snapshot().elements
    const btn = dom.window.document.createElement('button')
    btn.textContent = 'Brand new'
    dom.window.document.body.prepend(btn)
    const second = agent.snapshot().elements
    for (const e of first) expect(second.find((x) => x.name === e.name)?.ref).toBe(e.ref)
    const fresh = second.find((x) => x.name === 'Brand new')
    expect(fresh?.ref).toBe(`e${first.length + 1}`)
  })

  it('masks password values', () => {
    const { agent, dom } = load()
    ;(dom.window.document.getElementById('pw') as HTMLInputElement).value = 'hunter2'
    const pw = agent.snapshot().elements.find((e) => e.name === 'Password')
    expect(pw?.value).toBe('••••')
  })

  it('running the agent script twice keeps the same state', () => {
    const { agent, run, dom } = load()
    const ref = agent.snapshot().elements[0]?.ref
    run(PAGE_AGENT)
    expect((dom.window as unknown as { __helmAgent: Agent }).__helmAgent).toBe(agent)
    expect(agent.snapshot().elements[0]?.ref).toBe(ref)
  })

  it('formats a readable snapshot for the AI', () => {
    const { agent } = load()
    const text = formatSnapshot(agent.snapshot())
    expect(text).toContain('Page: Helm test page')
    expect(text).toContain('[e1] textbox "Your name" value=""')
    expect(text).toContain('[e4] checkbox "I agree to the terms" (not checked)')
    expect(text).toContain('[e7] link "Go to page two" -> page2.html')
    expect(text).toContain('Page text (all of it):')
  })

  it('a long page: the snapshot says where the rest is (page_text), never only "visible text"', () => {
    const long = `<!doctype html><title>Program</title><body>${Array.from({ length: 400 }, (_, i) => `<p>Film ${i}: showing at 19:${String(i % 60).padStart(2, '0')}</p>`).join('')}</body>`
    const text = formatSnapshot(load(long).agent.snapshot())
    expect(text).toContain('Page text (the start; page_text reads all of it):')
    expect(text).toContain('page_text reads the whole page in one step')
  })
})

describe('page agent: the whole page as text (page_text)', () => {
  // A cinema's program, longer than a snapshot's 8,000 characters.
  const PROGRAM = `<!doctype html><title>What's on</title><body><header><a href="/">Home</a></header>
    <main>${Array.from({ length: 300 }, (_, i) => `<article><h2>Film ${i}</h2><p>A long night in a small town, presented in a new restoration.</p><a href="/b?${i}">19:${String(i % 60).padStart(2, '0')}</a></article>`).join('\n')}
    <article><h2>Midnight Lanterns</h2><a href="/b?last">23:45</a></article></main>
    <form><input type="password" value="hunter2"><input value="typed by the user"></form>
    <div style="display:none">hidden menu</div></body>`

  it('reads all of it in one step, down to the last film; never a password or a hidden menu', () => {
    const { agent } = load(PROGRAM)
    expect(agent.snapshot().textTruncated).toBe(true)
    const p = agent.pageText()
    expect(p).toMatchObject({ ok: true, title: "What's on", from: 0, next: null })
    expect(p.to).toBe(p.total)
    expect(p.text).toContain('Film 0')
    expect(p.text).toContain('Midnight Lanterns')
    expect(p.text).toContain('23:45')
    expect(p.text.length).toBeGreaterThan(8000)
    expect(p.text).not.toContain('hunter2')
    expect(p.text).not.toContain('typed by the user')
  })

  it('a very long page comes in parts that join up exactly, each cut at a line end', () => {
    const { agent } = load(PROGRAM)
    const whole = agent.pageText().text
    let from = 0
    let joined = ''
    for (let i = 0; i < 50; i++) {
      const part = agent.pageText(from, 5000)
      expect(part.from).toBe(from)
      expect(part.text.length).toBeLessThanOrEqual(5000)
      joined += part.text
      if (part.next === null) break
      expect(part.text.endsWith('\n')).toBe(true)
      from = part.next
    }
    expect(joined).toBe(whole)
  })

  it('an older agent left in a live page is replaced by this one (its new tools work)', () => {
    const { run, dom } = load('<!doctype html><title>x</title><body>hi</body>')
    const win = dom.window as unknown as { __helmAgent: Agent }
    win.__helmAgent = { version: 1 } as Agent
    run(PAGE_AGENT)
    expect(win.__helmAgent.version).toBeGreaterThanOrEqual(2)
    expect(win.__helmAgent.pageText().text).toBe('hi')
  })
})

describe('page agent ref resolution', () => {
  it('resolves a ref from the last snapshot', () => {
    const { agent } = load()
    const s = agent.snapshot()
    const count = s.elements.find((e) => e.name === 'Count')!
    expect(agent.resolve({ ref: count.ref })).toMatchObject({ ok: true, ref: count.ref, name: 'Count' })
  })

  it('resolves by visible text, exact match before partial', () => {
    const { agent } = load()
    agent.snapshot()
    expect(agent.resolve({ text: 'say hello' })).toMatchObject({ ok: true, name: 'Say hello' })
    expect(agent.resolve({ text: 'page two' })).toMatchObject({ ok: true, name: 'Go to page two' })
  })

  it('works by text even without a prior snapshot', () => {
    const { agent } = load()
    expect(agent.resolve({ text: 'Count' }).ok).toBe(true)
  })

  it('rejects unknown refs and text with a helpful message', () => {
    const { agent } = load()
    agent.snapshot()
    expect(agent.resolve({ ref: 'e999' })).toMatchObject({ ok: false })
    expect(agent.resolve({ ref: 'e999' }).error).toMatch(/new snapshot/)
    expect(agent.resolve({ text: 'Launch rockets' }).error).toMatch(/Nothing clickable/)
  })

  it('rejects a ref whose element was removed from the page', () => {
    const { agent, dom } = load()
    const ref = agent.snapshot().elements.find((e) => e.name === 'Count')!.ref
    dom.window.document.getElementById('count-btn')!.remove()
    expect(agent.resolve({ ref }).ok).toBe(false)
  })

  it('focusField refuses things that are not text fields', () => {
    const { agent } = load()
    const s = agent.snapshot()
    const button = s.elements.find((e) => e.name === 'Count')!
    expect(agent.focusField(button.ref)).toMatchObject({ ok: false })
    const name = s.elements.find((e) => e.name === 'Your name')!
    expect(agent.focusField(name.ref).ok).toBe(true)
  })

  it('typing into a drop-down or a date field sets it, and the page hears it', () => {
    const { agent, dom } = load(`<form><label>Room <select name="room"><option value="">Choose a room</option><option value="attic">Attic (6 people)</option><option value="garden">Garden room (12 people)</option><option value="old" disabled>Old room</option></select></label>
      <label>Day <input name="day" type="date"></label><label>Start <input name="start" type="time"></label><label>Name <input name="name"></label></form>`)
    const el = (name: string) => dom.window.document.querySelector<HTMLInputElement>(`[name=${name}]`)!
    const ref = Object.fromEntries(agent.snapshot().elements.map((e) => [e.name.split(' ')[0]!, e.ref]))
    const heard: string[] = []
    for (const type of ['input', 'change']) dom.window.document.addEventListener(type, (e) => heard.push(`${type} ${(e.target as HTMLInputElement).name}`))
    expect(agent.focusField(ref.Room!, 'garden')).toEqual({ ok: true, done: true, value: 'Garden room (12 people)' })
    expect(el('room').value).toBe('garden')
    expect(agent.focusField(ref.Room!, 'attic (6 PEOPLE)').done).toBe(true)
    expect(el('room').value).toBe('attic')
    expect(agent.focusField(ref.Room!, 'people').error).toContain('more than one option like "people"')
    expect(agent.focusField(ref.Room!, 'Old room').error).toBe('"Room Choose a roomAttic (6 people)Garde…" has no option like "Old room". Its options: Choose a room, Attic (6 people), Garden room (12 people)')
    expect(el('room').value).toBe('attic')
    expect(agent.focusField(ref.Day!, '2031-06-14')).toEqual({ ok: true, done: true, value: '2031-06-14' })
    expect(agent.focusField(ref.Day!, '06/14/2031')).toEqual({ ok: false, error: '"Day" is a date field: give it as YYYY-MM-DD.' })
    expect(el('day').value).toBe('2031-06-14')
    expect(agent.focusField(ref.Start!, '09:40').done).toBe(true)
    expect(heard).toEqual(['input room', 'change room', 'input room', 'change room', 'input day', 'change day', 'input start', 'change start'])
    // A text field is still typed into with real input.
    expect(agent.focusField(ref.Name!, 'Zuzana').done).toBeUndefined()
    expect(el('name').value).toBe('')
  })

  it('domClick clicks and find sees the result', () => {
    const { agent, dom } = load()
    const s = agent.snapshot()
    // Inline onclick handlers do not run in jsdom (outside-only scripts), so wire one here.
    const btn = dom.window.document.getElementById('count-btn')!
    btn.addEventListener('click', () => {
      dom.window.document.getElementById('count')!.textContent = 'Clicked 1 times'
    })
    expect(agent.find('Clicked 1 times', null).found).toBe(false)
    expect(agent.domClick(s.elements.find((e) => e.name === 'Count')!.ref).ok).toBe(true)
    expect(agent.find('clicked 1 TIMES', null).found).toBe(true)
    expect(agent.find(null, '#greeting').found).toBe(true)
    expect(agent.find(null, '.hidden-thing').found).toBe(false)
    expect(agent.find(null, '[[[').ok).toBe(false)
  })
})

describe('page agent: "clicked" is only said when the page got the click', () => {
  it('a disabled button is named as disabled (point and the direct click)', () => {
    const { agent, dom } = load()
    const s = agent.snapshot()
    const ref = s.elements.find((e) => e.name === 'Count')!.ref
    expect(agent.point(ref).disabled).toBe(false)
    ;(dom.window.document.getElementById('count-btn') as unknown as { disabled: boolean }).disabled = true
    expect(agent.point(ref).disabled).toBe(true)
    const r = agent.domClick(ref)
    expect(r.ok).toBe(false)
    expect(r.error).toBe('"Count" is disabled right now, so a click does nothing.')
    expect(dom.window.document.getElementById('count')!.textContent).toBe('Clicked 0 times')
  })

  it('the click watch: nothing arrived = got:false; no watch (a new page) = armed:false; a click made by a script does not count', () => {
    const { agent, dom } = load()
    const ref = agent.snapshot().elements.find((e) => e.name === 'Count')!.ref
    expect(agent.clickSeen()).toEqual({ ok: true, armed: false })
    expect(agent.watchClick('e999').ok).toBe(false)
    expect(agent.watchClick(ref).ok).toBe(true)
    expect(agent.clickSeen()).toEqual({ ok: true, armed: true, got: false, on: false, other: '' })
    // The watch is over after it was read.
    expect(agent.clickSeen().armed).toBe(false)
    agent.watchClick(ref)
    dom.window.document.getElementById('count-btn')!.click()
    expect(agent.clickSeen()).toMatchObject({ armed: true, got: false })
  })
})
