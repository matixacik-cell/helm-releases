/**
 * Picture viewer screenshots: a chat with a screenshot the user attached, two versions of the app icon, opened in the viewer from the picture,
 * from the user's attachment, and zoomed in. The attached "screenshot" is drawn on a canvas here,
 * so no file is read; the host hands the viewer these pictures instead of main.
 */
import icon from '../../../../build/icon.png?inline'
import darkIcon from '../../../../build/icon-dark.png?inline'
import { localFakeBackend } from '../lib/backend'
import { setGeneratedImageLoader } from '../lib/generated-image'
import type { HostBridge } from '../state/controller'
import type { AppState } from '../state/store'
import type { Chat } from '../types'
import type { Scenario } from './index'

export const PICTURE_SCENARIOS = ['picture-viewer', 'picture-viewer-attached', 'picture-viewer-zoom', 'picture-viewer-chat'] as const

const SHOT = '/Users/you/Library/Application Support/Helm/attachments/2026-12-04/Pasted image 14.02.11.png'
const ICON = '/Users/you/.codex/generated_images/thr_1/exec-icon.png'
const ICON2 = '/Users/you/.codex/generated_images/thr_1/exec-icon-dark.png'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** A plain landing-page screenshot (what the user would paste): flat shapes, real words. */
function drawSite(): string {
  const c = document.createElement('canvas')
  c.width = 1600
  c.height = 1000
  const g = c.getContext('2d')!
  g.fillStyle = '#f6f4ef'
  g.fillRect(0, 0, 1600, 1000)
  g.fillStyle = '#1b1c1d'
  g.font = '600 30px -apple-system, Helvetica, sans-serif'
  g.fillText('Acme', 80, 78)
  g.font = '400 22px -apple-system, Helvetica, sans-serif'
  g.fillStyle = '#5b5d60'
  ;['Work', 'Pricing', 'About', 'Contact'].forEach((t, i) => g.fillText(t, 980 + i * 130, 78))
  g.fillStyle = '#1b1c1d'
  g.font = '700 84px -apple-system, Helvetica, sans-serif'
  g.fillText('Websites that', 80, 330)
  g.fillText('bring in work.', 80, 430)
  g.font = '400 28px -apple-system, Helvetica, sans-serif'
  g.fillStyle = '#5b5d60'
  g.fillText('Fast sites for local shops, built in two weeks.', 80, 510)
  g.fillStyle = '#1b1c1d'
  g.beginPath()
  g.roundRect(80, 570, 250, 72, 14)
  g.fill()
  g.fillStyle = '#f6f4ef'
  g.font = '600 24px -apple-system, Helvetica, sans-serif'
  g.fillText('Book a call', 135, 615)
  g.fillStyle = '#d8d3c8'
  g.beginPath()
  g.roundRect(900, 180, 620, 620, 28)
  g.fill()
  g.fillStyle = '#c0533f'
  g.beginPath()
  g.arc(1210, 440, 150, 0, Math.PI * 2)
  g.fill()
  g.fillStyle = '#e9e5dc'
  g.fillRect(0, 880, 1600, 120)
  return c.toDataURL('image/png')
}

function pictureChat(now: number): Chat {
  const t = now - 4 * 60_000
  return {
    id: 'c_pics',
    projectId: null,
    dir: '/Users/you/Helm/Chats/2026-12-04/icon-pictures',
    title: 'App icons',
    brain: 'cli',
    access: 'full',
    model: 'chatgpt/gpt-6.2-sol',
    effort: 'medium',
    running: false,
    needsYou: false,
    createdAt: t,
    updatedAt: now - 60_000,
    timeline: [
      { kind: 'user', id: 'u1', text: 'Show me the light app icon for this page.', attachments: [SHOT], at: t },
      { kind: 'tools', id: 't1', startedAt: t + 2000, endedAt: t + 17_000, steps: [{ id: 'img1', kind: 'other', title: 'Made an image', tool: 'image_generation', status: 'ok' }] },
      { kind: 'generated-image', id: 'img1', path: ICON },
      { kind: 'text', id: 'x1', text: 'Here is the light version.', done: true },
      { kind: 'user', id: 'u2', text: 'And the dark one?', at: t + 60_000 },
      { kind: 'generated-image', id: 'img2', path: ICON2 },
      { kind: 'text', id: 'x2', text: 'Here is the dark version.', done: true },
      { kind: 'worked', id: 'w1', ms: 21_000 }
    ]
  }
}

async function until(sel: string, ms = 4000): Promise<HTMLElement | null> {
  for (let i = 0; i < ms / 50; i++) {
    const el = document.querySelector<HTMLElement>(sel)
    if (el) return el
    await wait(50)
  }
  return null
}

export async function buildPictures(name: string, h: { fullSidebar: () => Promise<AppState>; friendHost: () => HostBridge }): Promise<Scenario | null> {
  if (!(PICTURE_SCENARIOS as readonly string[]).includes(name)) return null
  const site = drawSite()
  const files: Record<string, string> = { [SHOT]: site, [ICON]: icon, [ICON2]: darkIcon }
  setGeneratedImageLoader(async (p) => files[p] ?? null)
  const sizeOf = async (url: string) => {
    const i = new Image()
    i.src = url
    await i.decode()
    return { width: i.naturalWidth, height: i.naturalHeight }
  }
  const base = await h.fullSidebar()
  const chat = pictureChat(Date.now())
  const host: HostBridge = {
    ...h.friendHost(),
    thumbnail: async (p) => files[p] ?? null,
    loadPicture: async (p) => (files[p] ? { url: files[p]!, ...(await sizeOf(files[p]!)) } : null),
    copyPicture: async () => true,
    savePicture: async () => null,
    revealFile: async () => undefined
  }
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, selectedChatId: chat.id },
    host,
    run: async () => {
      if (name === 'picture-viewer-chat') return void (await until('[data-generated-image="shown"] img'), await wait(400))
      const target = name === 'picture-viewer-attached' ? '[data-attachment-image] img' : '[data-generated-image="shown"] img'
      const img = await until(target)
      await wait(300)
      img?.closest<HTMLElement>('button')?.click()
      await until('[data-picture-full="yes"]')
      await wait(700)
      if (name === 'picture-viewer-zoom') {
        const pic = document.querySelector<HTMLElement>('[data-picture-image]')
        const r = pic?.getBoundingClientRect()
        if (pic && r) pic.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: r.left + r.width * 0.42, clientY: r.top + r.height * 0.55 }))
        await wait(450)
      }
    }
  }
}
