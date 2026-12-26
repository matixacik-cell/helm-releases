// @vitest-environment jsdom
/**
 * Together through the real controller and a fake bridge: sync words, the
 * shared-project cards, Sync now answers at once,
 * Let Helm merge, Leave, Share (code + copy) and Join (bad code, good code),
 * avatars in the sidebar row (max 3 + "+N"), and an arriving
 * friend's avatar hatching in.
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NO_GIT_MESSAGE, OLDER_CODE_MESSAGE, type SharedProject } from '@shared/together'
import { fakeCode, fakeDecode, fakeSharedProjects, fakeTogetherPeople, FAKE_APP_DIR, FAKE_GIT_DIR } from '@shared/together-fake'
import { TogetherSheets } from '../../components/together/TogetherBridge'
import { closeTogetherSheet, openJoinSheet, setSharedProjects } from '../../components/together/store'
import { localFakeBackend } from '../../lib/backend'
import { ControllerProvider } from '../../state/controller'
import { INITIAL_STATE } from '../../state/store'
import type { Chat, Project } from '../../types'
import { SharedAvatars } from '../../components/together/SharedAvatars'
import { AvatarsRow } from '../../components/together/Avatars'
import { ChatPresencePill } from '../../components/together/ChatPill'
import { resetTogetherStore, setTogetherApi } from './api'
import { fakeTogetherApi, type FakeTogetherApi } from './fake'
import TogetherPage from './Page'
import oldStore from '@shared/fixtures/roblox-mode/together.json'
import { PEOPLE_ONLY_WORDS, sharedFor, shortCode, sinceShort, syncTrouble, syncWords } from './sync'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = 1_800_000_000_000
/** The code of a game an older version shared (saved by that version). */
const OLD_GAME_CODE = oldStore.projects[0]!.code
const proj = (p: Partial<SharedProject>): SharedProject => ({ ...fakeSharedProjects(NOW)[1]!, ...p })

describe('sync words', () => {
  it('idle / syncing / conflict / offline / error, one action at most', () => {
    expect(syncWords(proj({ sync: { state: 'idle', lastAt: NOW - 20_000 } }), NOW)).toEqual({ text: 'Synced 20 s ago', tone: 'quiet' })
    expect(syncWords(proj({ sync: { state: 'idle', lastAt: null } }), NOW).text).toBe('Not synced yet')
    expect(syncWords(proj({ sync: { state: 'syncing', lastAt: null } }), NOW).text).toBe('Syncing…')
    const c = syncWords(proj({ sync: { state: 'conflict', lastAt: null } }), NOW)
    expect(c.text).toBe('Parker changed the same lines')
    expect(c.action).toEqual({ kind: 'resolve', label: 'Let Tinihero merge' })
    expect(syncWords(proj({ sync: { state: 'conflict', lastAt: null, message: 'Parker changed the same lines in Hero.tsx' } }), NOW).text).toBe('Parker changed the same lines in Hero.tsx')
    expect(syncWords(proj({ sync: { state: 'offline', lastAt: null } }), NOW).text).toMatch(/^Offline/)
    expect(syncWords(proj({ sync: { state: 'error', lastAt: null, message: 'git push failed' } }), NOW)).toMatchObject({ text: 'git push failed', action: { kind: 'sync' } })
  })
  it('held files and a stuck send: a few words on the line, the sentence and the buttons in the notice', () => {
    const held = { count: 2263, bytes: 130 * 1024 * 1024, where: ['.taste-skill/chrome-cons/run-3302-mwawtgws/'] }
    const fresh = proj({ sync: { state: 'idle', lastAt: NOW - 20_000, held: { ...held, committed: false } } })
    // Not sent yet but nothing is blocked: the line stays calm, the notice asks.
    expect(syncWords(fresh, NOW)).toEqual({ text: 'Synced 20 s ago', tone: 'quiet' })
    expect(syncTrouble(fresh)).toMatchObject({ kind: 'held', tone: 'warn', short: '2,263 new files (130 MB) not shared', share: 'Share them', keep: 'Keep private' })
    const saved = proj({ sync: { state: 'error', lastAt: NOW, message: 'x', held: { ...held, committed: true } } })
    expect(syncWords(saved, NOW)).toEqual({ text: 'Not sent: 2,263 new files (130 MB)', tone: 'bad' })
    expect(syncTrouble(saved)).toMatchObject({ tone: 'bad', share: 'Send anyway', keep: 'Leave them out' })
    expect(syncTrouble(saved)!.text).toBe('Not sent: your saved changes add 2,263 new files (130 MB), mostly in .taste-skill/chrome-cons/run-3302-mwawtgws/. That is a lot for one share, so Tinihero is asking first.')
    const stuck = proj({ sync: { state: 'error', lastAt: NOW, message: "Can't send 130 MB to GitHub, so the share is stuck. Parker is not getting your changes. It did not finish in 23 min.", stuck: { bytes: 1, tries: 2, since: NOW } } })
    expect(syncWords(stuck, NOW)).toEqual({ text: 'The share is stuck', tone: 'bad' })
    expect(syncTrouble(stuck)).toMatchObject({ kind: 'stuck', retry: 'Try again', text: expect.stringMatching(/^Can't send 130 MB to GitHub/) })
    // A long send says what it is doing instead of a bare "Syncing…".
    expect(syncWords(proj({ sync: { state: 'syncing', lastAt: null, message: 'Sending 130 MB to GitHub. This can take a few minutes.' } }), NOW).text).toBe('Sending 130 MB to GitHub. This can take a few minutes.')
    expect(syncTrouble(proj({ sync: { state: 'idle', lastAt: NOW } }))).toBeNull()
  })
  it('a long share code shows its first group', () => {
    expect(shortCode('HELM-04FK-0GAJ-CDT8-B5N7')).toBe('HELM-04FK…')
    expect(shortCode('HELM-04FK')).toBe('HELM-04FK')
  })
  it('short times', () => {
    expect(sinceShort(NOW - 2000, NOW)).toBe('just now')
    expect(sinceShort(NOW - 59_000, NOW)).toBe('59 s ago')
    expect(sinceShort(NOW - 120_000, NOW)).toBe('2 min ago')
  })
  it('finds the shared project of its own folder only: a workspace inside a shared folder is private', () => {
    const ps = fakeSharedProjects(NOW)
    expect(sharedFor(ps, FAKE_GIT_DIR)?.workspace).toBe(FAKE_GIT_DIR)
    expect(sharedFor(ps, `${FAKE_GIT_DIR}/`)?.workspace).toBe(FAKE_GIT_DIR)
    expect(sharedFor(ps, FAKE_APP_DIR)?.workspace).toBe(FAKE_APP_DIR)
    expect(sharedFor(ps, `${FAKE_APP_DIR}/src/server`)).toBeNull()
    expect(sharedFor(ps, `${FAKE_GIT_DIR}/SignalProMax test copy`)).toBeNull()
    expect(sharedFor(ps, '/Users/you/Projects/acme-site-old')).toBeNull()
    expect(sharedFor(ps, null)).toBeNull()
  })
})

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setTogetherApi(null)
  resetTogetherStore()
  act(() => closeTogetherSheet())
  setWindowTogether(null)
})

/** Work together's own sheets read `window.helm.together`. */
function setWindowTogether(api: FakeTogetherApi | null): void {
  ;(globalThis as { helm?: unknown }).helm = api ? { together: api } : undefined
}

const tick = (ms = 10) => act(async () => new Promise((r) => setTimeout(r, ms)))
const $ = (sel: string) => container.querySelector<HTMLElement>(sel)
const $$ = (sel: string) => [...container.querySelectorAll<HTMLElement>(sel)]
const click = async (sel: string, ms = 10) => {
  const el = $(sel)
  if (!el) throw new Error(`not found: ${sel}`)
  await act(async () => el.click())
  await tick(ms)
}
const projects: Project[] = [{ id: 'p1', name: 'acme-site', path: FAKE_GIT_DIR, color: '#5ba4f7' }, { id: 'p2', name: 'lead-engine', path: '/Users/you/Projects/lead-engine', color: '#e7a74e' }]

async function mount(api: FakeTogetherApi | null, node = <TogetherPage />, chats: Record<string, Chat> = {}, state: Partial<typeof INITIAL_STATE> = {}) {
  setTogetherApi(api)
  const copied: string[] = []
  await act(async () => {
    root.render(
      <ControllerProvider backend={localFakeBackend({ stepMs: 0 })} host={{ copyText: async (t: string) => void copied.push(t) }} initialState={{ ...INITIAL_STATE, projects, chats, settings: { ...INITIAL_STATE.settings, profile: { ...INITIAL_STATE.settings.profile, avatarPrompted: true } }, ...state }}>
        {node}
      </ControllerProvider>
    )
  })
  await tick(20)
  return { copied }
}

describe('Together page', () => {
  it('lists the shared projects, each with who is doing what and its sync', async () => {
    await mount(fakeTogetherApi(fakeSharedProjects()))
    expect($$('[data-shared-project]').map((e) => e.getAttribute('data-shared-project'))).toEqual(['rescue-animals', 'acme-site'])
    expect($('[data-shared-project="rescue-animals"] [data-activity]')!.textContent).toBe("Parker's Tinihero: making the boss slower · 1 min ago")
    expect($('[data-shared-project="acme-site"] [data-sync-state]')!.textContent).toMatch(/^Synced \d+ s ago$/)
  })
  it('a share an older version made without files: people yes, no Sync now, and one line says how to sync', async () => {
    const [app, site] = fakeSharedProjects()
    // What the older version cached in this window: a kind this version does not know, and no `peopleOnly`.
    localStorage.setItem('helm.together.v1', JSON.stringify([{ ...app!, kind: 'roblox', placeId: 123456789 }, { ...site!, kind: 'git', placeId: null }]))
    localStorage.setItem('helm.together.readiness.v1', JSON.stringify({ [FAKE_APP_DIR]: { workspace: FAKE_APP_DIR, kind: 'roblox', repo: null, problem: null } }))
    const api = fakeTogetherApi([])
    api.list = () => new Promise(() => undefined)
    setWindowTogether(api) // the app's own bridge: only that one draws from the cache first
    await mount(null)
    const card = $('[data-shared-project="rescue-animals"]')!
    expect(card.hasAttribute('data-people-only')).toBe(true)
    expect(card.querySelector('[data-sync-now]')).toBeNull()
    expect(card.querySelector('[data-sync-state]')!.textContent).toBe('Files are not synced')
    expect(card.querySelector('[data-people-only-words]')!.textContent).toBe(PEOPLE_ONLY_WORDS)
    expect(card.querySelector('[data-avatar-id="u-parker"]')).not.toBeNull()
    expect(card.querySelector('[data-leave]')).not.toBeNull()
    expect($('[data-shared-project="acme-site"] [data-sync-now]')).not.toBeNull()
    localStorage.clear()
  })
  it('a code from an older kind of share is refused in plain words, before anything is asked', async () => {
    const api = fakeTogetherApi([])
    setWindowTogether(api)
    await mount(api, <TogetherSheets />)
    act(() => openJoinSheet(OLD_GAME_CODE))
    await tick(20)
    expect(document.querySelector('[data-join-error]')!.textContent).toBe(OLDER_CODE_MESSAGE)
    expect(document.querySelector('[data-join-preview]')).toBeNull()
    expect((document.querySelector('[data-join-confirm]') as HTMLButtonElement).disabled).toBe(true)
    expect(api.calls).toEqual([])
  })
  const buttonsLabelled = (label: string) => $$('[data-page="together"] button').filter((b) => b.textContent?.trim() === label)
  it('nothing shared: the three steps, no collapsed link, your projects with Share', async () => {
    await mount(fakeTogetherApi([]))
    expect($$('[data-how-step]').map((e) => e.textContent)).toEqual(['1Share a project', '2Send the code', '3Work live'])
    expect($('[data-how-steps]')!.closest('[data-you-card]')).toBeNull()
    expect($$('[data-workspace-row]').map((e) => e.getAttribute('data-workspace-row'))).toEqual(['acme-site', 'lead-engine'])
    expect($('[data-workspace-row="lead-engine"] [data-readiness]')!.textContent).toBe('On GitHub: acme/lead-engine')
    expect($('[data-workspace-row="lead-engine"] [data-workspace-kind]')!.textContent).toBe('Git project')
    expect($$('[data-shared-project]')).toHaveLength(0)
    expect($('[data-shared-section]')).toBeNull()
  })
  it('the header buttons appear once, empty or shared', async () => {
    await mount(fakeTogetherApi([]))
    expect(buttonsLabelled('Join with a code')).toHaveLength(1)
    expect(buttonsLabelled('Share a project')).toHaveLength(1)
    act(() => root.render(<></>))
    await mount(fakeTogetherApi(fakeSharedProjects()))
    expect(buttonsLabelled('Join with a code')).toHaveLength(1)
    expect(buttonsLabelled('Share a project')).toHaveLength(1)
  })
  it('the first open offers the character picker once; Save keeps the picked shape and colour', async () => {
    await mount(fakeTogetherApi([]), <TogetherPage />, {}, { settings: { ...INITIAL_STATE.settings, profile: { ...INITIAL_STATE.settings.profile, name: 'Parker', avatarPrompted: false } } })
    const sheet = document.querySelector('[data-avatar-picker]')!
    expect(sheet.querySelectorAll('[data-avatar-color-option]')).toHaveLength(0)
    expect(sheet.querySelectorAll('[data-character-option]')).toHaveLength(0)
    expect([...sheet.querySelectorAll('[data-color-option]')].map((b) => b.getAttribute('data-color-option'))).toEqual(['white', 'brown', 'red', 'orange', 'amber', 'yellow', 'sky', 'blue', 'lavender', 'purple', 'pink', 'grey'])
    expect(sheet.querySelectorAll('[data-shape-option]')).toHaveLength(13)
    await act(async () => document.querySelector<HTMLElement>('[data-color-option="lavender"]')!.click())
    await act(async () => document.querySelector<HTMLElement>('[data-shape-option="flower"]')!.click())
    expect(document.querySelector('[data-color-option="lavender"]')!.getAttribute('aria-checked')).toBe('true')
    expect(document.querySelector('[data-shape-option="flower"]')!.getAttribute('aria-checked')).toBe('true')
    expect(document.querySelector('[data-avatar-preview] [data-blob]')!.getAttribute('data-blob')).toBe('lavender')
    expect(document.querySelector('[data-avatar-preview] [data-blob]')!.getAttribute('data-blob-shape')).toBe('flower')
    // The colour tiles show the picked shape, the shape tiles the picked colour.
    expect(document.querySelector('[data-color-option="red"] [data-blob]')!.getAttribute('data-blob-shape')).toBe('flower')
    expect(document.querySelector('[data-shape-option="egg"] [data-blob]')!.getAttribute('data-blob')).toBe('lavender')
    // The big character has no star.
    expect(document.querySelector('[data-avatar-preview] [data-blob-badge]')).toBeNull()
    await act(async () => document.querySelector<HTMLElement>('[data-avatar-save]')!.click())
    await tick(20)
    expect(document.querySelector('[data-avatar-picker]')).toBeNull()
    expect($('[data-you-card] [data-blob]')!.getAttribute('data-blob')).toBe('lavender')
    expect($('[data-you-card] [data-blob]')!.getAttribute('data-blob-shape')).toBe('flower')
    expect($('[data-you-card] svg[data-dot-ball]')).toBeNull()
  })
  it('something shared: the 3-step line is gone (nothing else takes its place)', async () => {
    await mount(fakeTogetherApi(fakeSharedProjects()))
    expect($('[data-how-steps]')).toBeNull()
    expect($('[data-you-card] button')).toBeNull()
  })
  it('the You card says the live channel in words, and updates when it changes', async () => {
    const api = fakeTogetherApi([], { channel: 'offline' })
    await mount(api)
    expect($('[data-channel-words]')!.textContent).toBe('Offline: check your internet')
    expect($('[data-you-card] [data-avatar]')).not.toBeNull()
    await act(async () => api.setChannel('not-set-up'))
    expect($('[data-channel-words]')!.textContent).toBe('Not set up')
    await act(async () => api.setChannel('online'))
    expect($('[data-channel-words]')!.textContent).toBe('Online')
  })
  it('the name is the Settings > Profile name', async () => {
    await mount(fakeTogetherApi([]), <TogetherPage />, {}, { settings: { ...INITIAL_STATE.settings, profile: { ...INITIAL_STATE.settings.profile, avatarPrompted: true, name: 'Parker' } } })
    expect($('[data-you-name]')!.textContent).toBe('Parker')
  })
  it('a shared workspace row: Shared + the code, Copy code, Stop sharing (never Share)', async () => {
    const api = fakeTogetherApi(fakeSharedProjects())
    const m = await mount(api)
    const code = api.current().find((p) => p.workspace === FAKE_GIT_DIR)!.code
    expect($('[data-workspace-row="acme-site"] [data-shared-tag]')!.textContent).toBe(`Shared · ${code.split('-').slice(0, 2).join('-')}`)
    expect($('[data-workspace-row="acme-site"] [data-row-share]')).toBeNull()
    await click('[data-workspace-row="acme-site"] [data-copy-code]')
    expect(m.copied).toEqual([code])
    await click('[data-workspace-row="acme-site"] [data-stop-sharing]')
    expect(api.calls).toContain(`leave:${FAKE_GIT_DIR}`)
  })
  it('one click on a row Share opens the share sheet for it', async () => {
    const api = fakeTogetherApi([])
    setWindowTogether(api)
    await mount(api, <><TogetherPage /><TogetherSheets /></>)
    await click('[data-workspace-row="lead-engine"] [data-row-share]', 60)
    expect(document.querySelector('[data-share-sheet="/Users/you/Projects/lead-engine"]')).not.toBeNull()
    expect(api.calls).toContain('share:/Users/you/Projects/lead-engine')
  })
  it('a folder without a GitHub repo says so, and its button makes the repo', async () => {
    const notes: Project = { id: 'p3', name: 'class-notes', path: '/Users/you/Projects/class-notes', color: '#5ba4f7' }
    await mount(fakeTogetherApi([]), <TogetherPage />, {}, { projects: [notes] })
    const row = $('[data-workspace-row="class-notes"]')!
    expect(row.querySelector('[data-readiness]')!.textContent).toMatch(/^Needs a GitHub repo\. /)
    expect(row.querySelector('[data-row-share]')).toBeNull()
    expect(row.querySelector('[data-row-github]')!.textContent).toContain('Put it on GitHub')
  })
  it('Sync now says Syncing… at once, then Synced', async () => {
    const api = fakeTogetherApi(fakeSharedProjects(), { syncMs: 60 })
    await mount(api)
    await act(async () => $('[data-shared-project="acme-site"] [data-sync-now]')!.click())
    expect($('[data-shared-project="acme-site"] [data-sync-state]')!.getAttribute('data-sync-state')).toBe('syncing')
    expect(($('[data-shared-project="acme-site"] [data-sync-now]') as HTMLButtonElement).disabled).toBe(true)
    await tick(100)
    expect($('[data-shared-project="acme-site"] [data-sync-state]')!.textContent).toBe('Synced just now')
  })
  it('a conflict offers Let Tinihero merge', async () => {
    const api = fakeTogetherApi(fakeSharedProjects(Date.now(), { gitSync: 'conflict' }))
    await mount(api)
    expect($('[data-shared-project="acme-site"] [data-sync-state]')!.textContent).toContain('Parker changed the same lines')
    await click('[data-shared-project="acme-site"] [data-resolve]')
    expect(api.calls).toContain(`resolve:${FAKE_GIT_DIR}`)
  })
  it('held files: the card says how many and where, with Share them and Keep private; an answer clears it', async () => {
    const ps = fakeSharedProjects().map((p) => (p.workspace === FAKE_GIT_DIR ? { ...p, sync: { state: 'idle' as const, lastAt: Date.now(), held: { count: 412, bytes: 96 * 1024 * 1024, where: ['public/renders/'], committed: false } } } : p))
    const api = fakeTogetherApi(ps)
    await mount(api)
    expect($('[data-shared-project="rescue-animals"] [data-sync-notice]')).toBeNull()
    const notice = $('[data-shared-project="acme-site"] [data-sync-notice="held"]')!
    expect(notice.getAttribute('data-sync-notice-tone')).toBe('warn')
    expect(notice.querySelector('[data-sync-notice-text]')!.textContent).toBe('412 new files (96 MB) in public/renders/ stayed on this computer. That is a lot for one share, so Tinihero is asking first.')
    expect([...notice.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Keep private', 'Share them'])
    await click('[data-shared-project="acme-site"] [data-held-share]', 30)
    expect(api.calls).toContain(`held:share:${FAKE_GIT_DIR}`)
    expect($('[data-shared-project="acme-site"] [data-sync-notice]')).toBeNull()
  })
  it('saved changes that were not sent: Leave them out and Send anyway', async () => {
    const ps = fakeSharedProjects().map((p) => (p.workspace === FAKE_GIT_DIR ? { ...p, sync: { state: 'error' as const, lastAt: Date.now(), message: 'x', held: { count: 2263, bytes: 130 * 1024 * 1024, where: ['.taste-skill/chrome-cons/run-3302-mwawtgws/'], committed: true } } } : p))
    const api = fakeTogetherApi(ps)
    await mount(api)
    expect($('[data-shared-project="acme-site"] [data-sync-state]')!.textContent).toBe('Not sent: 2,263 new files (130 MB)')
    expect($$('[data-shared-project="acme-site"] [data-sync-notice] button').map((b) => b.textContent)).toEqual(['Leave them out', 'Send anyway'])
    await click('[data-shared-project="acme-site"] [data-held-keep]', 30)
    expect(api.calls).toContain(`held:private:${FAKE_GIT_DIR}`)
  })
  it('a stuck send: the plain sentence stays on the card with Try again', async () => {
    const message = "Can't send 130 MB to GitHub, so the share is stuck. Parker is not getting your changes. It did not finish in 23 min."
    const ps = fakeSharedProjects().map((p) => (p.workspace === FAKE_GIT_DIR ? { ...p, sync: { state: 'error' as const, lastAt: Date.now(), message, stuck: { bytes: 130 * 1024 * 1024, tries: 2, since: Date.now() } } } : p))
    const api = fakeTogetherApi(ps, { syncMs: 20 })
    await mount(api)
    expect($('[data-shared-project="acme-site"] [data-sync-state]')!.textContent).toBe('The share is stuck')
    expect($('[data-shared-project="acme-site"] [data-sync-notice="stuck"] [data-sync-notice-text]')!.textContent).toBe(message)
    await click('[data-shared-project="acme-site"] [data-sync-retry]', 60)
    expect(api.calls).toContain(`sync:${FAKE_GIT_DIR}`)
  })
  it('the chat pill puts a stuck share on its face, and its card has the sentence and Try again', async () => {
    const dir = fakeSharedProjects()[1]!.workspace
    const message = "Can't send 130 MB to GitHub, so the share is stuck. Parker is not getting your changes. It did not finish in 23 min."
    const ps = fakeSharedProjects().map((p) => (p.workspace === FAKE_GIT_DIR ? { ...p, sync: { state: 'error' as const, lastAt: Date.now(), message, stuck: { bytes: 1, tries: 2, since: Date.now() } } } : p))
    await mount(fakeTogetherApi(ps), <ChatPresencePill open={JSON.stringify([{ id: 'c1', dir }])} multi={false} host={{}} />)
    expect($('[data-together-pill]')!.getAttribute('data-together-pill')).toBe('trouble')
    expect($('[data-pill-line]')!.textContent).toBe('The share is stuck')
    await click('[data-together-pill] > button')
    expect($('[data-pill-card] [data-sync-notice-text]')!.textContent).toBe(message)
    expect($('[data-pill-card] [data-sync-retry]')!.textContent).toBe('Try again')
    expect($('[data-pill-card] [data-pill-sync]')).toBeNull()
  })
  it("Share: pick a workspace -> Work together's Share sheet with the code, Copy", async () => {
    const api = fakeTogetherApi([])
    setWindowTogether(api)
    const m = await mount(api, <><TogetherPage /><TogetherSheets /></>)
    await click('[data-share-open]')
    await click('[data-share-workspace="lead-engine"]', 60)
    expect($('[data-share-pick]')).toBeNull()
    const code = document.querySelector('[data-share-sheet] [data-share-code]')!.getAttribute('data-share-code')!
    expect(code).toMatch(/^HELM-[2-9A-Z]{4}-[2-9A-Z]{3}$/)
    expect(fakeDecode(api.current()[0]!.code)?.info.repo).toBe('https://github.com/acme/lead-engine')
    await act(async () => document.querySelector<HTMLElement>('[data-share-copy]')!.click())
    expect(m.copied).toEqual([code])
  })
  it("Join with a code opens Work together's Join sheet; a typo says so, a real code joins", async () => {
    const api = fakeTogetherApi([])
    setWindowTogether(api)
    await mount(api, <><TogetherPage /><TogetherSheets /></>)
    await click('[data-join-open]')
    expect(document.querySelector('[data-join-sheet]')).not.toBeNull()
    const input = document.querySelector('[data-join-sheet] input, [data-join-sheet] textarea') as HTMLInputElement
    const type = (v: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, v)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    await type('HELM-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE-NOPE')
    expect(document.querySelector('[data-join-error]')).not.toBeNull()
    await type(fakeCode({ repo: 'https://github.com/acme/yoga-site' }, 33))
    await act(async () => document.querySelector<HTMLElement>('[data-join-confirm]')!.click())
    await tick(80)
    expect($$('[data-shared-project]').map((e) => e.getAttribute('data-shared-project'))).toEqual(['yoga-site'])
  })
  const joinWith = async (api: FakeTogetherApi, ms = 40) => {
    setWindowTogether(api)
    await mount(api, <><TogetherPage /><TogetherSheets /></>)
    await click('[data-join-open]')
    const input = document.querySelector('[data-join-sheet] textarea') as HTMLTextAreaElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, fakeCode({ repo: 'https://github.com/acme/yoga-site' }, 33))
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await tick(ms)
  }
  it('no Git: Join says so with the install button; Try again joins without a restart', async () => {
    const api = fakeTogetherApi([], { joinError: NO_GIT_MESSAGE })
    await joinWith(api)
    await act(async () => document.querySelector<HTMLElement>('[data-join-confirm]')!.click())
    await tick(40)
    expect(document.querySelector('[data-join-error]')!.textContent).toBe(NO_GIT_MESSAGE)
    expect(document.querySelector('[data-install-git]')).not.toBeNull()
    await act(async () => document.querySelector<HTMLElement>('[data-git-retry]')!.click())
    await tick(80)
    expect($$('[data-shared-project]').map((e) => e.getAttribute('data-shared-project'))).toEqual(['yoga-site'])
  })
  it('a GitHub sign-in is explained before Join is pressed, and the wait is not silent', async () => {
    const api = fakeTogetherApi([], { signIn: true })
    await joinWith(api)
    expect(document.querySelector('[data-join-signin]')!.textContent).toContain('A GitHub sign-in window will open. Sign in with your GitHub account.')
    await act(async () => document.querySelector<HTMLElement>('[data-join-confirm]')!.click())
    expect(document.querySelector('[data-join-busy]')!.textContent).toContain('Finish it in your browser')
    await tick(80)
  })
  it('a Share that opens the sign-in says so; the access nudge offers the GitHub page', async () => {
    const api = fakeTogetherApi([], { signIn: true })
    setWindowTogether(api)
    await mount(api, <><TogetherPage /><TogetherSheets /></>)
    await click('[data-workspace-row="lead-engine"] [data-row-share]', 80)
    await act(async () => setSharedProjects(api.current())) // the bridge does this in the app
    const sheet = document.querySelector('[data-share-sheet]')!
    expect(sheet.querySelector('[data-share-signin]')!.textContent).toContain('A GitHub sign-in window will open')
    expect(sheet.textContent).toContain('Your friend needs access to the repo.')
    expect(sheet.querySelector('[data-share-github]')).not.toBeNull()
    expect(sheet.querySelector('[data-share-people-only]')).toBeNull()
    // A share an older version made without files says so here too.
    await act(async () => setSharedProjects(api.current().map((p) => ({ ...p, peopleOnly: true as const }))))
    expect(sheet.querySelector('[data-share-people-only]')!.textContent).toContain('files are not synced')
  })
  it('no Git on the Share side: the same install button, and Try again works', async () => {
    const api = fakeTogetherApi([], { shareError: NO_GIT_MESSAGE })
    setWindowTogether(api)
    await mount(api, <><TogetherPage /><TogetherSheets /></>)
    await click('[data-workspace-row="lead-engine"] [data-row-share]', 60)
    expect(document.querySelector('[data-share-error]')!.textContent).toBe(NO_GIT_MESSAGE)
    await act(async () => document.querySelector<HTMLElement>('[data-git-retry]')!.click())
    await tick(80)
    expect(document.querySelector('[data-share-code]')!.getAttribute('data-share-code')).toMatch(/^HELM-/)
  })
  const notes: Project = { id: 'p3', name: 'class-notes', path: '/Users/you/Projects/class-notes', color: '#5ba4f7' }
  const sheetBtn = (sel: string) => act(async () => document.querySelector<HTMLElement>(sel)!.click())
  it('no projects at all: a real Add button, and the Share sheet has the drop zone', async () => {
    const api = fakeTogetherApi([])
    await mount(api, <><TogetherPage /><TogetherSheets /></>, {}, { projects: [] })
    expect($('[data-add-project]')!.textContent).toContain('Add a project folder')
    await click('[data-share-open]')
    expect(document.querySelector('[data-share-drop]')).not.toBeNull()
    expect(document.querySelector('[data-share-pick]')).toBeNull()
  })
  it('with projects: the list, and the drop zone for another folder', async () => {
    await mount(fakeTogetherApi([]), <><TogetherPage /><TogetherSheets /></>)
    await click('[data-share-open]')
    expect(document.querySelectorAll('[data-share-workspace]')).toHaveLength(2)
    expect(document.querySelector('[data-share-drop]')!.textContent).toContain('another folder')
  })
  it('Put it on GitHub: publishes, then the code screen with the invite message', async () => {
    const api = fakeTogetherApi([])
    setWindowTogether(api)
    const m = await mount(api, <><TogetherPage /><TogetherSheets /></>, {}, { projects: [notes] })
    await click('[data-workspace-row="class-notes"] [data-row-github]', 30)
    expect(document.querySelector('[data-share-github-step="ready"]')).not.toBeNull()
    await sheetBtn('[data-publish-github]')
    await tick(80)
    expect(api.calls).toContain(`publish:${notes.path}`)
    const code = document.querySelector('[data-share-sheet] [data-share-code]')!.getAttribute('data-share-code')!
    expect(document.querySelector('[data-share-big]')!.textContent).toBe(code)
    expect(document.querySelector('[data-share-steps]')!.textContent).toContain('Discord, iMessage')
    await sheetBtn('[data-share-invite]')
    expect(m.copied.at(-1)).toMatch(/helm:\/\/join\/HELM-/)
    expect(m.copied.at(-1)).toContain(code)
    expect(m.copied.at(-1)).toContain('tinihero/releases/latest')
  })
  it('no gh: says so in one line, with Open GitHub and check again', async () => {
    const api = fakeTogetherApi([], { gh: 'no-gh' })
    await mount(api, <><TogetherPage /><TogetherSheets /></>, {}, { projects: [notes] })
    await click('[data-workspace-row="class-notes"] [data-row-github]', 30)
    expect(document.querySelector('[data-publish-manual]')!.textContent).toContain('not installed')
    expect(document.querySelector('[data-open-github]')).not.toBeNull()
    expect(document.querySelector('[data-check-github]')).not.toBeNull()
    expect(document.querySelector('[data-publish-github]')).toBeNull()
  })
  it('Leave takes the card away at once', async () => {
    const api = fakeTogetherApi(fakeSharedProjects())
    await mount(api)
    await click('[data-shared-project="acme-site"] [data-leave]')
    expect($$('[data-shared-project]')).toHaveLength(1)
    expect(api.calls).toContain(`leave:${FAKE_GIT_DIR}`)
  })
})

describe('avatars elsewhere', () => {
  it('sidebar row: at most 3 avatars + "+N", only for a shared folder', async () => {
    const many = fakeSharedProjects(Date.now()).map((p) => ({
      ...p,
      people: [...p.people, ...['Ana', 'Bo', 'Cy'].map((n, i) => ({ ...fakeTogetherPeople(Date.now())[1]!, id: `x${i}`, name: n, initial: n[0]!, working: false }))]
    }))
    await mount(
      fakeTogetherApi(many),
      <>
        <div data-row="shared">
          <SharedAvatars dir={FAKE_GIT_DIR} />
        </div>
        <div data-row="plain">
          <SharedAvatars dir="/Users/you/Projects/lead-engine" />
        </div>
      </>
    )
    expect(container.querySelectorAll('[data-row="shared"] [data-avatar]')).toHaveLength(3)
    expect($('[data-row="shared"] [data-avatars-more]')!.textContent).toBe('+2')
    expect($('[data-row="plain"]')!.children).toHaveLength(0)
  })
  it('a chat in a shared workspace shows the avatars and the activity line', async () => {
    const chat: Chat = { id: 'c1', projectId: 'p1', title: 'Hero', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: 0, updatedAt: 0, timeline: [] }
    await mount(fakeTogetherApi(fakeSharedProjects(Date.now(), {})), <ChatPresencePill open={JSON.stringify([{ id: chat.id, dir: fakeSharedProjects(Date.now(), {})[0]!.workspace }])} multi={false} host={{}} />, { c1: chat })
    expect($('[data-together-strip]')).not.toBeNull()
    expect($$('[data-together-strip] [data-avatar]').map((e) => e.getAttribute('data-avatar'))).toEqual(['Parker'])
    expect($('[data-pill-line]')!.textContent).toBe('Parker · making the boss slower')
  })
  it('four panes on one shared project: exactly one pill, each friend once', async () => {
    const dir = fakeSharedProjects(Date.now(), {})[0]!.workspace
    const open = JSON.stringify(['a', 'b', 'c', 'd'].map((id) => ({ id, dir })))
    await mount(fakeTogetherApi(fakeSharedProjects(Date.now(), {})), <ChatPresencePill open={open} multi host={{}} />)
    expect($$('[data-together-pill]')).toHaveLength(1)
    expect($$('[data-together-pill] [data-avatar]').map((e) => e.getAttribute('data-avatar'))).toEqual(['Parker'])
  })
  it('a chat in a workspace made inside a shared folder shows no friend pill', async () => {
    const dir = fakeSharedProjects(Date.now(), {})[0]!.workspace
    const open = JSON.stringify([{ id: 'a', dir: `${dir}/SignalProMax test copy` }])
    await mount(fakeTogetherApi(fakeSharedProjects(Date.now(), {})), <ChatPresencePill open={open} multi={false} host={{}} />)
    expect($$('[data-together-pill] [data-avatar]')).toHaveLength(0)
  })
  it('a friend who arrives hatches in once; the first ones never do', async () => {
    const now = Date.now()
    const two = fakeTogetherPeople(now)
    await act(async () => root.render(<AvatarsRow people={two.slice(0, 1)} />))
    expect($('.avatar-arrive')).toBeNull()
    await act(async () => root.render(<AvatarsRow people={two} />))
    expect($('[data-avatar="Parker"]')!.classList.contains('avatar-arrive')).toBe(true)
    expect($('[data-avatar="Morgan"]')!.classList.contains('avatar-arrive')).toBe(false)
  })
})
