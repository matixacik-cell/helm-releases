/**
 * The window's side of setting up the Heroes' own computer (shared/hero-computer.ts): main holds the
 * state and does the work, this keeps a copy for whoever draws it (the Heroes computer page, the welcome).
 */
import { useEffect, useSyncExternalStore } from 'react'
import { SETUP_STEPS, type HeroComputerAction, type HeroComputerApi, type HeroComputerState, type SetupHow, type SetupStepId } from '@shared/hero-computer'

let preview: HeroComputerApi | null = null
/** Screenshot runs: a stand-in. */
export const setPreviewHeroComputer = (api: HeroComputerApi | null): void => {
  preview = api
  state = null
  hooked = null
}
const api = (): HeroComputerApi | undefined => preview ?? (typeof window !== 'undefined' ? window.helm?.heroComputer : undefined)

let state: HeroComputerState | null = null
let hooked: HeroComputerApi | null = null
const listeners = new Set<() => void>()
const put = (s: HeroComputerState): void => {
  state = s
  for (const l of listeners) l()
}

const plain = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export function useHeroComputer(): HeroComputerState | null {
  useEffect(() => {
    const a = api()
    if (!a || hooked === a) return
    hooked = a
    a.onChange((s) => hooked === a && put(s))
    void a.state().then((s) => hooked === a && put(s)).catch(() => undefined)
  }, [])
  return useSyncExternalStore((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }, () => state)
}

/** Nothing waits on the answer: what happened arrives as the next state. */
export async function heroComputerAct(action: HeroComputerAction): Promise<void> {
  const a = api()
  if (!a) return
  try {
    put(await a.act(action))
  } catch (e) {
    if (state) put({ ...state, busy: false, problem: plain(e) })
  }
}

/** A stand-in that walks through a whole setup by itself (screenshots, tests, trying the screens). */
export function fakeHeroComputer(first: Partial<HeroComputerState> = {}, tickMs = 350): HeroComputerApi {
  let s: HeroComputerState = { phase: 'start', canRent: true, ...first }
  const subs = new Set<(s: HeroComputerState) => void>()
  let timer: ReturnType<typeof setInterval> | null = null
  const set = (next: Partial<HeroComputerState>): HeroComputerState => {
    s = { ...s, ...next }
    for (const l of subs) l(s)
    return s
  }
  const words: Record<SetupStepId, string> = {
    create: 'DigitalOcean is making the computer',
    check: 'Looking at the computer',
    copy: 'Bringing Tinihero over',
    install: 'Installing what Heroes need',
    connect: 'Connecting'
  }
  const work = (how: SetupHow): HeroComputerState => {
    const steps = SETUP_STEPS[how]
    let percent = 0
    if (timer) clearInterval(timer)
    timer = setInterval(() => {
      percent += 4
      const step = steps[Math.min(steps.length - 1, Math.floor((percent / 100) * steps.length))]!
      if (percent < 100) return void set({ percent, step, line: words[step] })
      if (timer) clearInterval(timer)
      set({
        phase: 'subscriptions', percent: 100,
        subscriptions: [{ id: 'claude', label: 'Claude', state: 'off' }, { id: 'chatgpt', label: 'ChatGPT', state: 'off' }],
        keys: [{ id: 'deepseek', label: 'DeepSeek', tail: '4f2a', saved: false }]
      })
    }, tickMs)
    return set({ phase: 'working', how, percent: 0, step: steps[0]!, line: words[steps[0]!], problem: undefined, ...(how === 'rent' ? { machine: { name: 'tinihero-heroes', monthly: 24 } } : {}) })
  }
  return {
    state: async () => s,
    onChange: (l) => {
      subs.add(l)
      return () => subs.delete(l)
    },
    act: async (a) => {
      switch (a.do) {
        case 'own-find':
          return set({ phase: 'own', how: 'own', own: { address: a.address, user: a.user, fingerprint: 'SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM', publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExample tinihero' } })
        case 'own-connect':
          return work('own')
        case 'rent-signin':
          return set({
            phase: 'offer', how: 'rent',
            offer: {
              size: 's-2vcpu-4gb', place: 'fra1',
              sizes: [
                { id: 's-1vcpu-2gb', memoryMb: 2048, cpus: 1, diskGb: 50, monthly: 12, places: ['fra1', 'nyc3'] },
                { id: 's-2vcpu-4gb', memoryMb: 4096, cpus: 2, diskGb: 80, monthly: 24, places: ['fra1', 'nyc3'] },
                { id: 's-4vcpu-8gb', memoryMb: 8192, cpus: 4, diskGb: 160, monthly: 48, places: ['fra1', 'nyc3'] }
              ],
              places: [{ id: 'fra1', name: 'Frankfurt' }, { id: 'nyc3', name: 'New York' }]
            }
          })
        case 'rent-buy':
          return work('rent')
        case 'continue':
          return work(s.how ?? 'own')
        case 'delete-machine':
        case 'start-over':
        case 'finish':
          return set({ phase: a.do === 'finish' ? 'done' : 'start', machine: undefined, problem: undefined, how: undefined })
        case 'subscription':
          return set({ subscriptions: s.subscriptions?.map((x) => (x.id !== a.id ? x : a.id === 'claude' ? { ...x, state: 'waiting', wantsCode: true, url: 'https://claude.ai/' } : { ...x, state: 'waiting', code: 'QXJ4-7P2MD', url: 'https://auth.openai.com/codex/device' })) })
        case 'subscription-code':
        case 'subscription-stop':
          return set({ subscriptions: s.subscriptions?.map((x) => (x.id !== a.id ? x : { id: x.id, label: x.label, state: a.do === 'subscription-code' ? 'on' : 'off' })) })
        case 'key':
          return set({ keys: s.keys?.map((k) => (k.id === a.id ? { ...k, saved: true } : k)) })
        default:
          return s
      }
    }
  }
}
