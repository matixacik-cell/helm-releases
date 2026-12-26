import { describe, expect, it } from 'vitest'
import { ChromeRunner, NOT_CONNECTED, type ChromeLink } from './runner'

/** A fake Chrome: one page with a form, tabs 1 (the user's) and new ones from open. */
function fakeChrome(connected = true) {
  const ops: { op: string; args: Record<string, unknown> }[] = []
  let next = 10
  const tabs = new Map<number, { url: string; title: string }>([[1, { url: 'https://mail.example/', title: 'Inbox' }]])
  const link: ChromeLink = {
    connected,
    isStopped: false,
    async request<T>(op: string, args: Record<string, unknown> = {}): Promise<T> {
      ops.push({ op, args })
      const tab = tabs.get(Number(args.tabId))
      switch (op) {
        case 'open': { const id = next++; tabs.set(id, { url: String(args.url), title: 'Form' }); return { tabId: id, url: String(args.url), title: 'Form' } as T }
        case 'navigate': tab!.url = String(args.url); return { tabId: args.tabId, ...tab } as T
        case 'info': if (!tab) throw new Error('No tab with id'); return { tabId: args.tabId, ...tab, loading: false } as T
        case 'attach': return { tabId: args.tabId, ...tab } as T
        case 'tabs': return [...tabs].map(([id, t]) => ({ tabId: id, ...t, active: id === 1, helm: id !== 1 })) as T
        case 'insert': return { ok: true } as T
        case 'agent': {
          const call = String(args.call)
          if (call === 'snapshot') return { ok: true, url: tab!.url, title: tab!.title, text: 'Sign up', elements: [{ ref: 'e1', role: 'textbox', name: 'Email' }, { ref: 'e2', role: 'textbox', name: 'Password', value: '••••' }] } as T
          if (call === 'resolve') { const t = (args.args as { ref?: string; text?: string }[])[0]!; const ref = t.ref ?? (t.text === 'Password' ? 'e2' : 'e1'); return { ok: true, ref, name: ref === 'e2' ? 'Password' : 'Email', role: 'textbox' } as T }
          if (call === 'readValue') return ((args.args as string[])[0] === 'e2' ? null : 'amy@example.com') as T
          return { ok: true } as T
        }
        default: return { ok: true } as T
      }
    }
  }
  return { link, ops, tabs }
}

describe('ChromeRunner', () => {
  it('each chat works in its own Chrome tab: navigate opens it once, then reuses it', async () => {
    const { link, ops } = fakeChrome()
    const r = new ChromeRunner(link)
    expect(await r.run('chat-a', { name: 'navigate', url: 'localhost:4321/form' })).toEqual({ url: 'http://localhost:4321/form', title: 'Form' })
    await r.run('chat-a', { name: 'navigate', url: 'localhost:4321/other' })
    await r.run('chat-b', { name: 'navigate', url: 'localhost:4321/form' })
    expect(ops.filter((o) => o.op === 'open').length).toBe(2)
    expect(ops.find((o) => o.op === 'navigate')?.args).toMatchObject({ tabId: 10, url: 'http://localhost:4321/other' })
  })

  it('snapshot reads like the built-in browser; a password is typed but never read back', async () => {
    const { link } = fakeChrome()
    const r = new ChromeRunner(link)
    await r.run('c', { name: 'navigate', url: 'localhost:4321/form' })
    const snap = (await r.run('c', { name: 'snapshot' })) as { formatted: string }
    expect(snap.formatted).toContain('[e1]')
    expect(snap.formatted).not.toContain('hunter2')
    expect(await r.run('c', { name: 'type', target: { ref: 'e1' }, text: 'amy@example.com', submit: false })).toMatchObject({ typed: { ref: 'e1' }, value: 'amy@example.com' })
    const pw = (await r.run('c', { name: 'type', target: { text: 'Password' }, text: 'hunter2', submit: true })) as Record<string, unknown>
    expect(pw).toMatchObject({ typed: { ref: 'e2', name: 'Password' }, submitted: true })
    expect(pw.value).toBeUndefined()
    expect(JSON.stringify(pw)).not.toContain('hunter2')
  })

  it("the user's own tabs: list them, switch to one, and the next command works there", async () => {
    const { link, ops } = fakeChrome()
    const r = new ChromeRunner(link)
    const list = (await r.extra('c', 'tabs', {})) as { tabs: { id: number; title: string }[] }
    expect(list.tabs).toEqual([expect.objectContaining({ id: 1, title: 'Inbox' })])
    expect(await r.extra('c', 'switch_tab', { id: 1 })).toEqual({ id: 1, url: 'https://mail.example/', title: 'Inbox' })
    await r.run('c', { name: 'snapshot' })
    expect(ops.at(-1)).toMatchObject({ op: 'agent', args: { tabId: 1, call: 'snapshot' } })
    expect(r.extra('c', 'something_else', {})).toBeNull()
  })

  it('says plainly when Chrome is not connected, or no tab is open yet', async () => {
    await expect(new ChromeRunner(fakeChrome(false).link).run('c', { name: 'navigate', url: 'example.com' })).rejects.toThrow(NOT_CONNECTED)
    await expect(new ChromeRunner(fakeChrome().link).run('c', { name: 'snapshot' })).rejects.toThrow(/Use navigate first/)
  })
})
