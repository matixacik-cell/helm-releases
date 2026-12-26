/**
 * The Heroes' own computer, set up by a person with no terminal (docs/HANDOFF-hero-computer.md):
 * "Use my own" (any Ubuntu or Debian computer they can sign in to) or "Get one for me"
 * (rented from DigitalOcean in their own account). Main does the work (src/main/hero-computer/),
 * the window draws this state and sends actions; it never gets a key, a token or a password back.
 *
 * Pure: types and validators only.
 */

export type SetupHow = 'own' | 'rent'

/** The plain steps while it works, in order. `create` only for a rented computer. */
export type SetupStepId = 'create' | 'check' | 'copy' | 'install' | 'connect'
export const SETUP_STEPS: Record<SetupHow, readonly SetupStepId[]> = {
  own: ['check', 'copy', 'install', 'connect'],
  rent: ['create', 'check', 'copy', 'install', 'connect']
}

export interface RentSize {
  /** DigitalOcean's own id ("s-2vcpu-4gb"). */
  id: string
  memoryMb: number
  cpus: number
  diskGb: number
  /** US dollars a month, as DigitalOcean's price list said just now. */
  monthly: number
  /** Places that have it. */
  places: string[]
}

export interface RentPlace {
  id: string
  name: string
}

export type ServerSubscriptionId = 'claude' | 'chatgpt' | 'copilot' | 'kimi'
export const SERVER_SUBSCRIPTIONS: readonly ServerSubscriptionId[] = ['claude', 'chatgpt', 'copilot', 'kimi']

export interface ServerSubscription {
  id: ServerSubscriptionId
  label: string
  state: 'off' | 'starting' | 'waiting' | 'on'
  /** The maker's sign-in page (opened in the person's browser, only on that maker's own site). */
  url?: string
  /** A code to type on that page. */
  code?: string
  /** The page hands out a code that goes back in here (Claude). */
  wantsCode?: boolean
  problem?: string
}

export interface ServerKey {
  id: string
  label: string
  /** The last four characters, as Settings shows them. */
  tail: string
  saved: boolean
}

export interface HeroComputerState {
  phase:
    /** Nothing chosen yet. */
    | 'start'
    /** Own: the computer answered; is it the right one, and how do you sign in? */
    | 'own'
    /** Rent: waiting for DigitalOcean's page in the browser. */
    | 'signin'
    /** Rent: size, place and price. Nothing exists yet. */
    | 'offer'
    | 'working'
    /** It stopped. Whatever is finished stays finished. */
    | 'problem'
    /** The computer works. Sign in to subscriptions there. */
    | 'subscriptions'
    | 'done'
  /** This build knows DigitalOcean (its app is registered). */
  canRent: boolean
  how?: SetupHow
  /** A button's work is running (the phase has not changed yet). */
  busy?: boolean
  own?: { address: string; user: string; fingerprint: string; publicKey: string }
  offer?: { sizes: RentSize[]; places: RentPlace[]; size: string; place: string }
  /** The sign-in page, in case the browser did not open. */
  signInUrl?: string
  step?: SetupStepId
  /** 0-100 over the whole setup. */
  percent?: number
  /** What it does right now, in plain words. */
  line?: string
  /** A rented computer that exists right now: DigitalOcean bills for it. */
  machine?: {
    name: string
    address?: string
    monthly?: number
    /** The order went out but no answer came back: it may exist. */
    unsure?: boolean
  }
  /** The connected computer is a rented one: its bill runs until it is deleted at DigitalOcean. */
  rented?: { name: string; monthly: number }
  /** The computer works; this Tinihero has a newer program for it. */
  update?: boolean
  /** What went wrong, in plain words (also shown in place on `start`, `own` and `offer`). */
  problem?: string
  subscriptions?: ServerSubscription[]
  keys?: ServerKey[]
}

export type HeroComputerAction =
  | { do: 'own-find'; address: string; user: string }
  | { do: 'own-connect'; password?: string }
  | { do: 'rent-signin' }
  | { do: 'rent-buy'; size: string; place: string; monthly: number }
  /** Carry on after a problem, a closed laptop or a restart. */
  | { do: 'continue' }
  /** Delete the rented computer at DigitalOcean (the window asked first). */
  | { do: 'delete-machine' }
  /** Back to the first question. Refused while a rented computer exists. */
  | { do: 'start-over' }
  | { do: 'subscription'; id: ServerSubscriptionId }
  | { do: 'subscription-code'; id: ServerSubscriptionId; code: string }
  | { do: 'subscription-stop'; id: ServerSubscriptionId }
  /** Store this one API key on that computer. */
  | { do: 'key'; id: string }
  /** Open the sign-in page again: DigitalOcean's, or this subscription's. Main knows the address. */
  | { do: 'open-page'; id?: ServerSubscriptionId }
  /** Put this Tinihero's newer program on the computer that already works. */
  | { do: 'update' }
  | { do: 'finish' }

export const HERO_COMPUTER_IPC = {
  /** invoke() -> HeroComputerState */
  state: 'helm:hero-computer:state',
  /** invoke(HeroComputerAction) -> HeroComputerState */
  act: 'helm:hero-computer:act',
  /** push HeroComputerState */
  changed: 'helm:hero-computer:changed'
} as const

export interface HeroComputerApi {
  state(): Promise<HeroComputerState>
  act(action: HeroComputerAction): Promise<HeroComputerState>
  onChange(listener: (s: HeroComputerState) => void): () => void
}

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** Main checks every action from the window with this before it does anything. */
export function isHeroComputerAction(v: unknown): v is HeroComputerAction {
  if (typeof v !== 'object' || v === null) return false
  const a = v as Record<string, unknown>
  const sub = (SERVER_SUBSCRIPTIONS as readonly unknown[]).includes(a.id)
  switch (a.do) {
    case 'own-find':
      return text(a.address, 300) && text(a.user, 64)
    case 'own-connect':
      return a.password === undefined || text(a.password, 1024)
    case 'rent-buy':
      return text(a.size, 64) && text(a.place, 32) && typeof a.monthly === 'number' && Number.isFinite(a.monthly)
    case 'subscription':
    case 'subscription-stop':
      return sub
    case 'subscription-code':
      return sub && text(a.code, 4096)
    case 'open-page':
      return a.id === undefined || sub
    case 'key':
      return text(a.id, 64)
    case 'rent-signin':
    case 'continue':
    case 'delete-machine':
    case 'start-over':
    case 'update':
    case 'finish':
      return true
    default:
      return false
  }
}

/** "$24" or "$14.40": a price as the button says it. */
export const money = (usd: number): string => `$${Number.isInteger(usd) ? usd : usd.toFixed(2)}`
