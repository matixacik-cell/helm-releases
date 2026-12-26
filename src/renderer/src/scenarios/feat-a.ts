/**
 * Screenshot scenarios for: paste / drag screenshots, queue + steer, the
 * step rows + live timer + status capsule, artifact card + reply action row,
 * the Needs you inbox and the General settings. `npm run shots -- <name>`.
 */
import type { EngineEvent, FileChange } from '@shared/engine'
import type { FakeStep } from '@shared/fake-engine'
import { localFakeBackend } from '../lib/backend'
import { INITIAL_STATE, type AppState } from '../state/store'
import type { Controller } from '../state/controller'
import type { Chat } from '../types'
import { busyChats, DARK_MODE_ASK, DARK_MODE_CHANGES, folderlessChats, PROJECTS, RICH_SCRIPT } from './fixtures'
import type { Scenario } from './index'

export const FEAT_A_SCENARIOS = ['paste', 'paste-sent', 'queue', 'steer', 'tools-live', 'turn-done', 'inbox'] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function sidebarState(selected: string | null = null, without: string[] = ['c_dark']): Promise<AppState> {
  const chats: Chat[] = [...(await busyChats()), ...(await folderlessChats())].filter((c) => !without.includes(c.id))
  return {
    ...INITIAL_STATE,
    activeProjectId: 'p_site',
    chats: Object.fromEntries(chats.map((c) => [c.id, c])),
    selectedChatId: selected,
    projects: PROJECTS.map((p) => ({ ...p, collapsed: p.id === 'p_habit' }))
  }
}

/** A believable phone screenshot of a site with a cut-off button, drawn on a canvas. */
async function mockScreenshot(variant: 0 | 1): Promise<Blob> {
  const c = document.createElement('canvas')
  c.width = 390
  c.height = 640
  const g = c.getContext('2d')!
  g.fillStyle = variant ? '#0b0b0c' : '#faf7f2'
  g.fillRect(0, 0, 390, 640)
  g.fillStyle = variant ? '#18181b' : '#2a2118'
  g.fillRect(0, 0, 390, 150)
  g.fillStyle = '#faf7f2'
  g.font = '600 30px -apple-system, sans-serif'
  g.fillText('Acme', 24, 72)
  g.font = '16px -apple-system, sans-serif'
  g.fillText('Websites that work as hard as you do', 24, 106)
  g.fillStyle = variant ? '#3f3f46' : '#d9cfc2'
  for (let i = 0; i < 5; i++) g.fillRect(24, 190 + i * 34, 300 - (i % 2) * 70, 14)
  g.fillStyle = '#c8642c'
  g.fillRect(250, 400, 180, 52) // the cut-off button
  g.fillStyle = '#ffffff'
  g.font = '600 17px -apple-system, sans-serif'
  g.fillText('Book a call', 272, 432)
  return new Promise((r) => c.toBlob((b) => r(b!), 'image/png'))
}

const textarea = () => {
  const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
  if (!ta) throw new Error('composer not found')
  return ta
}

async function type(text: string) {
  const ta = textarea()
  ta.focus()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, text)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  await wait(60)
}

async function press(key: string, meta = false) {
  textarea().dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: meta, bubbles: true, cancelable: true }))
  await wait(120)
}

/** Paste two screenshots (⌘V) and drop a PDF on the box, the way the user would. */
async function pasteAndDrop() {
  const shots = [await mockScreenshot(0), await mockScreenshot(1)]
  for (const b of shots) {
    const dt = new DataTransfer()
    dt.items.add(new File([b], 'image.png', { type: 'image/png' }))
    textarea().dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    await wait(150)
  }
  const drop = new DataTransfer()
  drop.items.add(new File(['%PDF-1.4 brief'], 'Acme brief.pdf', { type: 'application/pdf' }))
  const box = document.querySelector<HTMLElement>('[data-composer]')!
  box.dispatchEvent(new DragEvent('drop', { dataTransfer: drop, bubbles: true, cancelable: true }))
  await wait(250)
}

/** Fake host for pasted files: remembers the preview of each "saved" file by its path. */
function pasteHost() {
  const previews = new Map<string, string>()
  let n = 0
  return {
    saveAttachment: async (name: string, data: Uint8Array) => {
      const path = `/Users/you/Library/Application Support/Helm/attachments/2026-11-07/${name.replace(/\d\d\.\d\d\.\d\d/, `23.41.0${++n}`)}`
      if (/\.png$/.test(name)) {
        const url = await new Promise<string>((r) => {
          const fr = new FileReader()
          fr.onload = () => r(String(fr.result))
          fr.readAsDataURL(new Blob([data.slice()], { type: 'image/png' }))
        })
        previews.set(path, url)
      }
      return path
    },
    thumbnail: async (path: string) => previews.get(path) ?? null,
    pathForFile: () => ''
  }
}

const IMAGE_REPLY: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 8_200 },
  { do: 'text', text: 'I can see it: on the phone screenshot the orange **Book a call** button runs off the right edge, so half of it is cut off.\n\n' },
  { do: 'text', text: 'The dark one has the same problem. I will make the button full width on small screens.' },
  { do: 'message-done' },
  { do: 'tool', kind: 'read', title: 'Read Hero.tsx', detail: 'src/components/Hero.tsx', summary: '64 lines' },
  { do: 'tool', kind: 'edit', title: 'Edited Hero.tsx', detail: 'src/components/Hero.tsx', summary: '+3 -1' },
  { do: 'text', text: 'Done. The button now fits on every phone width.' },
  { do: 'message-done' }
]

/** A long-running turn: three quick steps, then a slow one (the moment we photograph). */
const LONG_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 9_800 },
  { do: 'text', text: "Sure. I'll look at how the site is built first, so the toggle matches what is already there." },
  { do: 'message-done' },
  { do: 'tool', kind: 'search', title: 'Searched the project', detail: 'rg -n "theme" src', summary: '6 matches in 3 files' },
  { do: 'tool', kind: 'read', title: 'Read Header.tsx', detail: 'src/components/Header.tsx', summary: '112 lines' },
  { do: 'tool', kind: 'edit', title: 'Edited Header.tsx', detail: 'src/components/Header.tsx', summary: '+14 -2' },
  { do: 'tool', kind: 'write', title: 'Created ThemeToggle.tsx', detail: 'src/components/ThemeToggle.tsx', summary: '41 lines' },
  { do: 'tool', kind: 'bash', title: 'Ran the tests', detail: 'npm test -- --run src/components', summary: '12 passed' },
  ...RICH_SCRIPT.slice(-9)
]

const isBash = (e: EngineEvent) => e.type === 'tool-start' && e.kind === 'bash'

const NOTES_MD: FileChange = { path: 'docs/dark-mode.md', name: 'docs/dark-mode.md', status: 'added', adds: 18, dels: 0 }

export async function buildFeatA(name: string): Promise<Scenario | null> {
  switch (name) {
    case 'paste': {
      const host = pasteHost()
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
        initialState: await sidebarState('c_dark', []),
        host,
        run: async () => {
          await wait(250)
          await type('The button is cut off on my phone, see these. Same on the dark version.')
          await pasteAndDrop()
        }
      }
    }
    case 'paste-sent': {
      const host = pasteHost()
      return {
        backend: localFakeBackend({ script: IMAGE_REPLY, changes: [{ path: 'src/components/Hero.tsx', name: 'src/components/Hero.tsx', status: 'modified', adds: 3, dels: 1 }] }),
        initialState: { ...(await sidebarState()), draft: { brain: 'deepseek', access: 'full' } },
        host,
        run: async () => {
          await wait(250)
          await type('The button is cut off on my phone, see these')
          await pasteAndDrop()
          await press('Enter')
          await wait(800)
        }
      }
    }
    case 'queue':
      return {
        backend: localFakeBackend({ stepMs: 40, script: LONG_SCRIPT, freezeAfter: isBash, liveChanges: [{ files: 1, adds: 14, dels: 2 }, { files: 2, adds: 55, dels: 2 }] }),
        initialState: await sidebarState(),
        run: async (ctl: Controller) => {
          void ctl.send(DARK_MODE_ASK)
          await wait(1200)
          await type('Also make the footer links green')
          await press('Enter')
          await type('And check it on a phone-sized window when you are done')
          await press('Enter')
          await wait(300)
        }
      }
    case 'steer': {
      let steered = false
      return {
        backend: localFakeBackend({
          stepMs: 90,
          script: LONG_SCRIPT,
          freezeAfter: (e) => {
            if (e.type === 'steered') steered = true
            return steered && isBash(e)
          },
          liveChanges: [{ files: 1, adds: 14, dels: 2 }, { files: 2, adds: 55, dels: 2 }]
        }),
        initialState: await sidebarState(),
        run: async (ctl: Controller) => {
          void ctl.send(DARK_MODE_ASK)
          await wait(700)
          await type('Make the toggle follow the Mac setting too')
          await press('Enter', true)
          await wait(2600)
        }
      }
    }
    case 'tools-live':
      return {
        backend: localFakeBackend({ stepMs: 160, script: LONG_SCRIPT, freezeAfter: isBash, liveChanges: [{ files: 1, adds: 68, dels: 1 }, { files: 2, adds: 109, dels: 1 }] }),
        initialState: await sidebarState(),
        run: async (ctl: Controller) => {
          void ctl.send(DARK_MODE_ASK)
          await wait(4200)
        }
      }
    case 'turn-done':
      return {
        backend: localFakeBackend({ stepMs: 25, script: LONG_SCRIPT, changes: [...DARK_MODE_CHANGES.slice(0, 2), NOTES_MD, ...DARK_MODE_CHANGES.slice(2)] }),
        initialState: await sidebarState(),
        run: async (ctl: Controller) => {
          await ctl.send(DARK_MODE_ASK)
          await wait(300)
          const scroller = document.querySelector<HTMLElement>('[data-chat-scroller]')
          if (scroller) scroller.scrollTop = scroller.scrollHeight
        }
      }
    case 'inbox': {
      const base = await sidebarState()
      const t0 = Date.UTC(2026, 10, 7, 9, 0)
      const done = (c: Chat, ms: number, files: FileChange[]): Chat => ({
        ...c,
        running: false,
        needsYou: true,
        timeline: [...c.timeline, { kind: 'worked', id: `${c.id}_w`, ms }, ...(files.length ? [{ kind: 'changes' as const, id: `${c.id}_t`, saved: true, files }] : [])]
      })
      const chats = { ...base.chats }
      chats.c_contact = done(chats.c_contact!, 74_000, [{ path: 'src/components/Contact.tsx', name: 'src/components/Contact.tsx', status: 'modified', adds: 1, dels: 1 }])
      chats.c_hello = done({ ...chats.c_hello!, updatedAt: t0 }, 4_000, [])
      chats.c_hero = done(chats.c_hero!, 192_000, DARK_MODE_CHANGES)
      return {
        backend: localFakeBackend({
          script: [
            { do: 'usage', usedTokens: 5_400 },
            { do: 'text', text: 'I will add the new opening hours to the footer.' },
            { do: 'message-done' },
            { do: 'approval-tool', kind: 'bash', title: 'Run npm install date-fns', detail: 'npm install date-fns@4.1.0', summary: 'added 1 package' },
            { do: 'message-done' }
          ]
        }),
        initialState: { ...base, chats, draft: { brain: 'claude', access: 'ask' } },
        run: async (ctl: Controller) => {
          void ctl.send('Put the new opening hours in the footer')
          await wait(400)
          ctl.setUi({ inbox: true })
          ctl.dispatch({ type: 'task/new' })
          await wait(300)
        }
      }
    }
    default:
      return null
  }
}
