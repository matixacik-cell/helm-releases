/** HELM_FAKE_TOGETHER's stand-in answers the shared contract (no network, no git). */
import { describe, expect, it } from 'vitest'
import { TOGETHER_IPC, type SharedProject } from '@shared/together'
import { startFakeTogether } from './together-fake'
import { FAKE_APP_DIR, fakeDecode } from '@shared/together-fake'

function start() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const sent: [string, unknown][] = []
  const fake = startFakeTogether({ ipcMain: { handle: (c: string, fn: never) => void handlers.set(c, fn) } as never, emit: (c, p) => void sent.push([c, p]), gitDir: '/w/site' })
  return { fake, sent, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) }
}

describe('fake Together', () => {
  it('lists two projects, two people each', async () => {
    const { call } = start()
    const list = (await call(TOGETHER_IPC.list)) as SharedProject[]
    expect(list.map((p) => p.workspace)).toEqual([FAKE_APP_DIR, '/w/site'])
    expect(list.every((p) => p.people.length === 2 && p.people[0]!.me)).toBe(true)
  })
  it('share makes a real code once per folder; join decodes the code like the Join sheet', async () => {
    const { call, fake } = start()
    const a = (await call(TOGETHER_IPC.share, { workspace: '/w/new' })) as { code: string; link: string }
    expect(a.code).toMatch(/^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/)
    expect(fakeDecode(a.link)?.info).toMatchObject({ repo: 'https://github.com/acme/new' })
    expect(((await call(TOGETHER_IPC.share, { workspace: '/w/new' })) as { code: string }).code).toBe(a.code)
    await expect(call(TOGETHER_IPC.join, { code: 'nope' })).rejects.toThrow(/typo/)
    const code = fake.newCode('https://github.com/acme/joined')
    const j = (await call(TOGETHER_IPC.join, { code: code.toLowerCase() })) as SharedProject
    expect(j).toMatchObject({ code, repo: 'https://github.com/acme/joined', workspace: '/Users/you/Helm/Projects/joined' })
    expect(fake.list()).toHaveLength(4)
  })
  it('sync goes syncing -> idle and pushes both; leave and resolve are recorded', async () => {
    const { call, fake, sent } = start()
    fake.syncMs(0)
    await call(TOGETHER_IPC.syncNow, { workspace: '/w/site' })
    const states = sent.filter(([c]) => c === TOGETHER_IPC.changed).map(([, p]) => (p as SharedProject[]).find((x) => x.workspace === '/w/site')!.sync.state)
    expect(states).toEqual(['syncing', 'idle'])
    await call(TOGETHER_IPC.resolve, { workspace: '/w/site' })
    await call(TOGETHER_IPC.leave, { workspace: '/w/site' })
    expect(fake.calls()).toEqual(['sync:/w/site', 'resolve:/w/site', 'leave:/w/site'])
    expect(fake.list()).toHaveLength(1)
  })
})
