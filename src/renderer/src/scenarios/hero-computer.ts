/** Every screen of the Heroes' own computer setup (features/dots/ComputerSetup.tsx), on a stand-in. */
import type { HeroComputerState } from '@shared/hero-computer'
import { fakeHeroComputer, setPreviewHeroComputer } from '../features/dots/computer-setup'

export const HERO_COMPUTER_SCENARIOS = [
  'hero-computer-start', 'hero-computer-start-own-only', 'hero-computer-address', 'hero-computer-own', 'hero-computer-own-key', 'hero-computer-own-wrong', 'hero-computer-signin', 'hero-computer-offer',
  'hero-computer-working', 'hero-computer-problem', 'hero-computer-delete', 'hero-computer-subscriptions', 'hero-computer-signing-in', 'hero-computer-done'
] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const press = async (selector: string): Promise<void> => {
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`not found: ${selector}`)
  el.click()
  await wait(260)
}
const type = async (selector: string, text: string): Promise<void> => {
  const el = document.querySelector<HTMLInputElement>(selector)
  if (!el) throw new Error(`not found: ${selector}`)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await wait(60)
}

const machine = { name: 'tinihero-heroes-7k2m', address: '203.0.113.7', monthly: 24 }
const subscriptions: HeroComputerState['subscriptions'] = [
  { id: 'claude', label: 'Claude', state: 'on' },
  { id: 'chatgpt', label: 'ChatGPT', state: 'off' },
  { id: 'kimi', label: 'Kimi', state: 'off' }
]
const keys: HeroComputerState['keys'] = [{ id: 'deepseek', label: 'DeepSeek', tail: '4f2a', saved: true }, { id: 'openrouter', label: 'OpenRouter', tail: '91bc', saved: false }]

const STATES: Partial<Record<(typeof HERO_COMPUTER_SCENARIOS)[number], Partial<HeroComputerState>>> = {
  'hero-computer-start-own-only': { canRent: false },
  'hero-computer-signin': { phase: 'signin', how: 'rent' },
  'hero-computer-working': { phase: 'working', how: 'rent', step: 'install', percent: 58, line: 'Installing the browser', machine },
  'hero-computer-problem': { phase: 'problem', how: 'rent', step: 'install', percent: 58, machine, problem: 'The connection to the computer dropped and did not come back. Check your internet, then press Continue.' },
  'hero-computer-delete': { phase: 'problem', how: 'rent', step: 'install', percent: 58, machine },
  'hero-computer-subscriptions': { phase: 'subscriptions', how: 'rent', machine, subscriptions, keys },
  'hero-computer-signing-in': {
    phase: 'subscriptions', how: 'rent', machine, keys: [],
    subscriptions: [{ id: 'claude', label: 'Claude', state: 'waiting', wantsCode: true, url: 'https://claude.ai/' }, { id: 'chatgpt', label: 'ChatGPT', state: 'waiting', code: 'QXJ4-7P2MD', url: 'https://auth.openai.com/codex/device' }]
  },
  'hero-computer-done': { phase: 'done', how: 'rent', machine }
}

/** The same pages inside the welcome. */
const own = { how: 'own' as const }
const WELCOME: Record<string, Partial<HeroComputerState>> = {
  'welcome-computer-choice': {},
  'welcome-computer-offer': {},
  'welcome-computer-own': { canRent: false },
  'welcome-computer-found': { canRent: false },
  'welcome-computer-key': { canRent: false },
  'welcome-computer-moving-in': { canRent: false, phase: 'working', ...own, step: 'install', percent: 58, line: 'Installing the browser' },
  'welcome-computer-problem': { canRent: false, phase: 'problem', ...own, step: 'install', percent: 58, problem: 'The connection to the computer dropped and did not come back. Check your internet, then press Continue.' },
  'welcome-computer-sign-ins': { canRent: false, phase: 'subscriptions', ...own, subscriptions, keys },
  'welcome-computer-ready': { canRent: false, phase: 'done', ...own }
}
export const WELCOME_COMPUTER_SCENARIOS = Object.keys(WELCOME)

export async function driveWelcomeComputer(name: string): Promise<void> {
  await press('[data-welcome-place="own"]')
  await wait(400)
  if (name === 'welcome-computer-offer') await press('[data-hero-computer-way="rent"]')
  if (!/-(own|found|key)$/.test(name)) return
  await type('[data-hero-computer-address]', '203.0.113.7')
  if (name === 'welcome-computer-key') await press('[role="radio"][aria-checked="false"]')
  else await type('[data-hero-computer-password]', 'not a real one')
  if (name !== 'welcome-computer-own') await press('[data-hero-computer-find]')
}

export function previewHeroComputer(name: string): void {
  // The welcome's pages have the same states, on their own computer.
  const state = STATES[name as keyof typeof STATES] ?? {}
  setPreviewHeroComputer(fakeHeroComputer(name.startsWith('welcome-computer-') ? WELCOME[name] ?? {} : state, 60_000))
}

export async function driveHeroComputer(name: string): Promise<void> {
  if (name === 'hero-computer-start-own-only') return
  if (name === 'hero-computer-address' || name.startsWith('hero-computer-own')) {
    await press('[data-hero-computer-way="own"]')
    await type('[data-hero-computer-address]', '203.0.113.7')
    await type('[data-hero-computer-user]', 'root')
    if (name === 'hero-computer-own-key') await press('[role="radio"][aria-checked="false"]')
    else await type('[data-hero-computer-password]', 'not a real one')
    if (name === 'hero-computer-address') return
    await press('[data-hero-computer-find]')
  }
  if (name === 'hero-computer-offer') await press('[data-hero-computer-way="rent"]')
  if (name === 'hero-computer-delete') await press('[data-hero-computer-delete]')
}
