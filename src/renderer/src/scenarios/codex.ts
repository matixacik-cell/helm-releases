/**
 * ChatGPT (Codex) screenshots: a picture Codex made, shown in the chat, and the Fast switch
 * next to the model button (off, on, and with the model menu open). The picture is the app icon, loaded through `setGeneratedImageLoader`.
 */
import icon from '../../../../build/icon.png?inline'
import { localFakeBackend } from '../lib/backend'
import { setGeneratedImageLoader } from '../lib/generated-image'
import type { HostBridge } from '../state/controller'
import type { AppState } from '../state/store'
import type { Chat } from '../types'
import type { BrainSetup } from '@shared/providers'
import type { Scenario } from './index'

export const CODEX_SCENARIOS = ['codex-image', 'codex-image-making', 'codex-fast-off', 'codex-fast-on', 'codex-fast-menu'] as const

const PICTURE = '/Users/you/.codex/generated_images/thr_1/exec-icon.png'
const PROMPT = 'Show the Tinihero icon on a light background.'

const FAST = { id: 'priority', speed: '2x', moreUsage: true }

/** Codex 0.173's live models as Helm lists them (codexModels: Codex's order, older ones last), with the Fast speed. */
export const CODEX_LIVE_MODELS: NonNullable<NonNullable<BrainSetup['subscriptions']>['chatgpt']>['models'] = [
  { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', hint: 'Strong everyday model', fast: FAST },
  { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', hint: 'Smartest', fast: FAST },
  { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', hint: 'Fast', fast: { id: 'priority', speed: '1.5x', moreUsage: false } },
  { id: 'gpt-6-luna', label: 'GPT-6 Luna', hint: 'Quickest, for easy jobs', fast: { id: 'priority', speed: '1.5x', moreUsage: false } },
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', hint: 'Older', fast: FAST }
]

/** ChatGPT connected, its live models. */
const subscriptions: BrainSetup['subscriptions'] = {
  chatgpt: { installed: true, connected: true, account: 'morgan@example.com', plan: 'plus', models: CODEX_LIVE_MODELS }
}

function iconChat(now: number, opts: { fast: boolean; making?: boolean }): Chat {
  const t = now - 2 * 60_000
  const user = { kind: 'user' as const, id: 'u1', text: 'Show the Tinihero icon on a light background.', at: t }
  const base: Chat = {
    id: 'c_icon',
    projectId: null,
    dir: '/Users/you/Helm/Chats/2026-12-01/app-icon',
    title: 'App icon',
    brain: 'cli',
    access: 'full',
    model: 'chatgpt/gpt-6.2-sol',
    effort: 'medium',
    ...(opts.fast ? { fast: true } : {}),
    running: !!opts.making,
    needsYou: false,
    createdAt: t,
    updatedAt: now - 60_000,
    timeline: []
  }
  if (opts.making)
    return {
      ...base,
      timeline: [
        user,
        { kind: 'text', id: 'x0', text: 'I will make the picture with the image tool.', done: true },
        { kind: 'tools', id: 't1', startedAt: now - 9000, steps: [{ id: 'img1', kind: 'other', title: 'Making an image', tool: 'image_generation', status: 'running', detail: PROMPT }] }
      ]
    }
  return {
    ...base,
    timeline: [
      user,
      { kind: 'text', id: 'x0', text: 'I will make the picture with the image tool.', done: true },
      { kind: 'tools', id: 't1', startedAt: t + 2000, endedAt: t + 17_000, steps: [{ id: 'img1', kind: 'other', title: 'Made an image', tool: 'image_generation', status: 'ok', detail: PROMPT }] },
      { kind: 'generated-image', id: 'img1', path: PICTURE },
      { kind: 'text', id: 'x1', text: 'Here is the light version. Would you like the dark version too?', done: true },
      { kind: 'worked', id: 'w1', ms: 19_000 }
    ]
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Hover the Fast switch so its tooltip shows (it appears once the brain setup has loaded). */
async function hoverFast(): Promise<void> {
  let el: HTMLElement | null = null
  for (let i = 0; i < 40 && !el; i++) {
    el = document.querySelector<HTMLElement>('[data-fast-switch]')
    if (!el) await wait(100)
  }
  // Let the composer row settle (the model label loads with the brain setup) before the tip is placed.
  await wait(1200)
  // React's onMouseEnter is built from mouseover/mouseout.
  el?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: el }))
  el?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }))
  await wait(800)
}

export async function buildCodex(
  name: string,
  h: { fullSidebar: () => Promise<AppState>; friendHost: (over?: Partial<BrainSetup>) => HostBridge }
): Promise<Scenario | null> {
  if (!(CODEX_SCENARIOS as readonly string[]).includes(name)) return null
  setGeneratedImageLoader(async () => icon)
  const now = Date.now()
  const base = await h.fullSidebar()
  const chat = iconChat(now, { fast: name !== 'codex-fast-off', making: name === 'codex-image-making' })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, selectedChatId: chat.id },
    ...(name === 'codex-fast-menu' ? { flags: { openMenu: 'brain' as const } } : {}),
    host: h.friendHost({ subscriptions }),
    run: async () => {
      if (name === 'codex-fast-off' || name === 'codex-fast-on') await hoverFast()
      else await wait(500)
      if (name === 'codex-fast-menu') {
        document.querySelector<HTMLElement>('[data-provider="openai"]')?.click()
        await wait(300)
      }
    }
  }
}
