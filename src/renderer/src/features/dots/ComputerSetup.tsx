/**
 * The Heroes' own computer in a few clicks (shared/hero-computer.ts, docs/HANDOFF-hero-computer.md).
 * One component, two places: the Heroes computer page, and the welcome (its card, with its buttons in the
 * welcome's own bottom row and no explaining lines). It draws main's state; the password is the only secret typed
 * here, it goes to main once and is cleared from the box.
 */
import { createContext, useContext, useEffect, useId, useImperativeHandle, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { Check, Cloud, Copy, KeyRound, Server } from 'lucide-react'
import type { BlobColorId, BotShapeId } from '@shared/blob'
import { DOT_NAME } from '@shared/edition'
import { SETUP_STEPS, money, type HeroComputerState, type RentSize, type ServerSubscription, type SetupStepId } from '@shared/hero-computer'
import { Blob } from '../../components/dots/Blob'
import { Button, Segmented, Select, TextField } from '../../components/settings/ui'
import { ActivityShimmer } from '../../components/ui/ActivityShimmer'
import { BrandIcon, providerMark, subscriptionMark } from '../../components/ui/BrandIcon'
import { cx } from '../../components/ui/cx'
import { copyText } from '../../lib/clipboard'
import { thisComputer } from '../../lib/platform'
import { useController } from '../../state/controller'
import { heroComputerAct as act, useHeroComputer } from './computer-setup'
import { moveHeroesThere } from './move'
import { dotsRemoteApi, setRemoteStatus, useRemoteStatus } from './remote'
import { useDots } from './store'

/** The welcome around it. */
export interface WelcomeFrame {
  /** Where the page's one green button goes. */
  button: HTMLElement | null
  /** The Hero that is being made. */
  hero: { color: BlobColorId; body: BotShapeId }
}
export interface HeroComputerSetupProps {
  /** The computer is ready (or already was) and the person is finished here. */
  onDone(): void
  /** Not now, or this computer after all. A setup that is running carries on by itself. */
  onSkip(): void
  welcome?: WelcomeFrame
  /** One step back inside the setup; false = there is none, the page around it goes back. */
  back?: Ref<() => boolean>
}

const Around = createContext<{ welcome?: WelcomeFrame | undefined; onSkip(): void }>({ onSkip: () => undefined })
const here = (): string => thisComputer().replace('This', 'this')

const STEP_WORDS: Record<SetupStepId, string> = {
  create: 'Make the computer',
  check: 'Check the computer',
  copy: 'Bring Tinihero over',
  install: 'Install what it needs',
  connect: 'Connect'
}

type Way = 'password' | 'key'
interface SignIn { way: Way; password: string }

export function HeroComputerSetup({ onDone, onSkip, welcome, back }: HeroComputerSetupProps) {
  const s = useHeroComputer()
  const remote = useRemoteStatus()
  /** Of two ways, this one was picked. */
  const [own, setOwn] = useState(false)
  // DigitalOcean tells its prices only to someone who signed in: from then on the card shows it.
  const [from, setFrom] = useState<number>()
  const cheapest = s?.offer && Math.min(...s.offer.sizes.map((x) => x.monthly))
  useEffect(() => { if (cheapest) setFrom(cheapest) }, [cheapest])
  // Typed with the address, used once the computer is recognised.
  const [signIn, setSignIn] = useState<SignIn>({ way: 'password', password: '' })
  // Already there (set up earlier, or paired by hand): the last screen, never a second setup.
  useEffect(() => {
    void dotsRemoteApi()?.status().then(setRemoteStatus).catch(() => undefined)
  }, [])
  const ready = s?.phase === 'start' && !!remote && !['off', 'not-paired'].includes(remote.state)
  const phase = ready ? 'done' : s?.phase
  useImperativeHandle(back, () => () => {
    if (phase === 'own' || phase === 'signin' || phase === 'offer') {
      void act({ do: 'start-over' })
      return true
    }
    if (phase === 'start' && own && s?.canRent) {
      setOwn(false)
      return true
    }
    return false
  }, [phase, own, s?.canRent])
  if (!s || !phase) return <div className="py-[24px] text-[14px] text-fg3" role="status">Loading…</div>
  const page = () => {
    switch (phase) {
      case 'start':
        return own || !s.canRent ? <Address s={s} signIn={signIn} onSignIn={setSignIn} onBack={s.canRent ? () => setOwn(false) : undefined} /> : <Choice s={s} from={from} onOwn={() => setOwn(true)} />
      case 'own':
        return <Recognise s={s} signIn={signIn} onSignIn={setSignIn} />
      case 'signin':
        return (
          <Screen title="Sign in to DigitalOcean" main={{ text: 'Open the page again', act: () => void act({ do: 'open-page' }) }} more={[{ text: 'Cancel', act: () => void act({ do: 'start-over' }), pageOnly: true }]} problem={s.problem}>
            <Walk percent={0} moving />
            <p className="text-center text-[14.5px] text-fg2" role="status"><ActivityShimmer text="Finish in your browser" /></p>
          </Screen>
        )
      case 'offer':
        return <Offer s={s} />
      case 'working':
        return (
          <Screen title="Moving in" line="This takes a while. Use Tinihero as usual, it carries on by itself." main={{ text: 'Continue', act: onSkip, id: 'later' }}>
            <MovingIn s={s} />
          </Screen>
        )
      case 'problem':
        return <Problem s={s} />
      case 'subscriptions':
        return <Subscriptions s={s} />
      case 'done':
        return <Done s={s} onDone={() => { void act({ do: 'start-over' }); onDone() }} />
    }
  }
  return (
    <Around value={{ welcome, onSkip }}>
      <section className={welcome ? 'flex min-h-0 flex-1 flex-col' : 'w-full max-w-[560px]'} aria-label={`${DOT_NAME.Dots} computer setup`} data-hero-computer={s.phase}>
        {page()}
      </section>
    </Around>
  )
}

/* ------------------------------------------------------------------ the page */

interface Act {
  text: string
  /** Missing = it sends the form of the page. */
  act?: (() => void) | undefined
  off?: boolean | undefined
  id?: string
  tone?: 'default' | 'danger' | 'primary'
  /** In the welcome the bottom row has its own Back. */
  pageOnly?: boolean
}

/**
 * One screen of the setup. In the welcome: title in the middle, what matters centred in the room that is left, the
 * one button in the welcome's bottom row, and always a way back to this computer.
 */
function Screen({ title, line, problem, main, more = [], onSubmit, children }: { title: string; /** Only outside the welcome. */ line?: ReactNode; problem?: string | undefined; main?: Act; more?: Act[]; onSubmit?: () => void; children?: ReactNode }) {
  const { welcome, onSkip } = useContext(Around)
  const form = useId()
  const button = (a: Act, className?: string) => (
    <Button key={a.text} {...(a.act ? { onClick: a.act } : { type: 'submit' as const, form })} tone={a.tone ?? 'ghost'} disabled={!!a.off} className={className} {...(a.id ? { [`data-hero-computer-${a.id}`]: '' } : {})}>{a.text}</Button>
  )
  const go: Act | undefined = main && { tone: 'primary', ...main }
  const send = (e: FormEvent): void => {
    e.preventDefault()
    if (!go?.off) onSubmit?.()
  }
  const inside = onSubmit ? <form id={form} onSubmit={send} className="flex flex-col gap-[inherit]">{children}</form> : children
  const wrong = problem && <p role="alert" className={cx('selectable text-[13.5px] leading-[20px] text-red', welcome && 'text-center')} data-hero-computer-problem>{problem}</p>
  if (!welcome) {
    return (
      <>
        <header>
          <h2 className="font-display text-[22px] leading-[28px] font-medium tracking-[-0.01em] text-fg">{title}</h2>
          {line && <p className="mt-[6px] text-[14px] leading-[20px] text-fg3">{line}</p>}
        </header>
        <div className="mt-[20px] flex flex-col gap-[18px]">{inside}{wrong}</div>
        <div className="mt-[20px] flex flex-wrap items-center gap-[8px]">{go && button(go)}{more.map((a) => button(a))}</div>
      </>
    )
  }
  return (
    <div className="welcome-body flex flex-1 flex-col" data-hero-computer-page>
      <h1 className="welcome-title text-center font-display font-medium tracking-[-0.02em] text-fg">{title}</h1>
      <div className="welcome-stack my-auto flex flex-col">{inside}{wrong}</div>
      <div className="mt-auto flex justify-center gap-[4px] pt-[8px]">
        {more.filter((a) => !a.pageOnly).map((a) => button(a))}
        <Button tone="ghost" onClick={onSkip} data-hero-computer-here>Use {here()} instead</Button>
      </div>
      {welcome.button && go && createPortal(button(go, 'h-[36px] px-[16px]'), welcome.button)}
    </div>
  )
}

const LIST = 'overflow-hidden divide-y divide-line2 rounded-[16px] border border-line2 bg-app'
const FIELD = 'h-full min-w-0 flex-1 border-0 bg-transparent px-0! text-right text-[15px] outline-none'
const Line = ({ label, children, as: As = 'label' }: { label: ReactNode; children: ReactNode; as?: 'label' | 'div' }) => (
  <As className="welcome-field flex items-center gap-[16px] pr-[18px] pl-[20px] text-[15px] focus-within:bg-ink/[0.03]"><span className="shrink-0 text-fg2">{label}</span>{children}</As>
)

/** Who moves in: the Hero that is being made, else the person's first one. */
function useMover() {
  const { welcome } = useContext(Around)
  const { dots } = useDots()
  const first = dots.find((d) => d.primary) ?? dots[0]
  return welcome ? { seed: 'welcome', color: welcome.hero.color, shape: welcome.hero.body } : { seed: first?.id ?? 'moving', color: first?.look.color, ...(first?.look.body ? { shape: first.look.body } : {}) }
}

/** The Hero on its way to its computer: the same picture on every page, further along each time. */
function Walk({ percent, moving = false, label }: { percent: number; moving?: boolean; label?: string | undefined }) {
  const mover = useMover()
  const at = Math.max(0, Math.min(100, percent))
  return (
    <div className="welcome-walk flex items-end gap-[16px]" {...(label === undefined ? { 'aria-hidden': true } : { role: 'progressbar', 'aria-label': 'Setting up', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(at), 'aria-valuetext': label })}>
      <div className="relative h-full min-w-0 flex-1">
        <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-[1px] bg-ink/[0.12]" />
        <span className="absolute bottom-0 left-0 h-[2px] rounded-[1px] bg-action [transition:width_600ms_ease-out]" style={{ width: `${at}%` }} />
        <span className="absolute bottom-[4px] [transition:left_600ms_ease-out]" style={{ left: `calc(${at / 100} * (100% - var(--walker)))` }}>
          <Blob {...mover} size={64} state={moving ? 'thinking' : 'idle'} live={moving} />
        </span>
      </div>
      <span className="grid aspect-square h-full shrink-0 place-items-center rounded-[20px] border border-line2 bg-app text-fg2"><Server size={30} strokeWidth={1.4} /></span>
    </div>
  )
}

/** It is there: large, next to its computer. */
function Home() {
  const mover = useMover()
  return (
    <div className="welcome-home flex items-center justify-center gap-[28px] rounded-[18px] border border-line2 bg-app text-fg2" aria-hidden>
      <Blob {...mover} size={132} state="done" />
      <Server size={92} strokeWidth={0.9} />
    </div>
  )
}

/* ------------------------------------------------------------------ which computer */

function Choice({ s, from, onOwn }: { s: HeroComputerState; from: number | undefined; onOwn(): void }) {
  const { onSkip } = useContext(Around)
  return (
    <Screen title={`A computer for your ${DOT_NAME.dots}`} line={`They keep working there while ${here()} is asleep or closed.`} problem={s.problem} more={[{ text: 'Not now', act: onSkip, id: 'skip', pageOnly: true }]}>
      <div className="grid grid-cols-2 gap-[14px]">
        <Card icon={Cloud} title="Get one for me" price={from ? `From ${money(from)} a month` : undefined} onClick={() => void act({ do: 'rent-signin' })} disabled={s.busy} name="rent" />
        <Card icon={Server} title="Use my own" onClick={onOwn} disabled={s.busy} name="own" />
      </div>
    </Screen>
  )
}

function Card({ icon: Icon, title, price, onClick, disabled, name }: { icon: typeof Cloud; title: string; price?: string | undefined; onClick(): void; disabled?: boolean | undefined; name: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="welcome-choice flex flex-col items-center justify-center gap-[6px] rounded-[18px] border border-line2 bg-app px-[16px] text-center disabled:opacity-60" data-hero-computer-way={name}>
      <Icon size={40} strokeWidth={1.3} className="mb-[14px] text-fg2" aria-hidden />
      <span className="text-[16px] font-medium text-fg">{title}</span>
      {price && <span className="text-[13px] text-fg2">{price}</span>}
    </button>
  )
}

function Address({ s, signIn, onSignIn, onBack }: { s: HeroComputerState; signIn: SignIn; onSignIn(v: SignIn): void; onBack?: (() => void) | undefined }) {
  const { onSkip } = useContext(Around)
  const [address, setAddress] = useState('')
  const [user, setUser] = useState('root')
  const password = signIn.way === 'password'
  return (
    <Screen
      title="Connect your computer" line={`Any Ubuntu or Debian computer that stays on. Your ${DOT_NAME.dots} keep working there while ${here()} is asleep or closed.`} problem={s.problem}
      onSubmit={() => void act({ do: 'own-find', address: address.trim(), user: user.trim() })}
      main={{ text: s.busy ? 'Looking for it…' : 'Continue', off: !!s.busy || !address.trim() || !user.trim() || (password && !signIn.password), id: 'find' }}
      more={[onBack ? { text: 'Back', act: onBack, pageOnly: true } : { text: 'Not now', act: onSkip, id: 'skip', pageOnly: true }]}
    >
      <Walk percent={0} />
      <div className={LIST}>
        <Line label="Address"><TextField autoFocus value={address} onChange={(e) => setAddress(e.target.value)} placeholder="203.0.113.7" spellCheck={false} autoCapitalize="off" className={FIELD} data-hero-computer-address /></Line>
        <Line label="User name"><TextField value={user} onChange={(e) => setUser(e.target.value)} placeholder="root" spellCheck={false} autoCapitalize="off" className={FIELD} data-hero-computer-user /></Line>
        <Line as="div" label="Sign in with"><span className="flex-1" /><Segmented label="Sign in with" value={signIn.way} options={[{ id: 'password', label: 'Password' }, { id: 'key', label: 'Key' }]} onChange={(way) => onSignIn({ way, password: '' })} /></Line>
        {password && <Password signIn={signIn} onSignIn={onSignIn} />}
      </div>
    </Screen>
  )
}

const Password = ({ signIn, onSignIn, autoFocus }: { signIn: SignIn; onSignIn(v: SignIn): void; autoFocus?: boolean }) => (
  <Line label="Password"><TextField type="password" autoFocus={!!autoFocus} autoComplete="off" value={signIn.password} onChange={(e) => onSignIn({ ...signIn, password: e.target.value })} placeholder="Never saved" className={FIELD} data-hero-computer-password /></Line>
)

/** The computer answered. Is it the right one? */
function Recognise({ s, signIn, onSignIn }: { s: HeroComputerState; signIn: SignIn; onSignIn(v: SignIn): void }) {
  const own = s.own!
  const password = signIn.way === 'password'
  // It was typed a page ago; a wrong one, or one a restart forgot, is asked for here.
  const [ask, setAsk] = useState(password && !signIn.password)
  const go = (): void => {
    const typed = signIn.password
    onSignIn({ ...signIn, password: '' })
    setAsk(password)
    void act({ do: 'own-connect', ...(password ? { password: typed } : {}) })
  }
  return (
    <Screen
      title="Is this your computer?" line="Tinihero remembers this fingerprint and stops if it ever changes. Your hosting page may show it too." problem={s.problem} onSubmit={go}
      main={{ text: s.busy ? 'Signing in…' : 'Yes, set it up', off: !!s.busy || (password && !signIn.password), id: 'connect' }}
      more={[{ text: 'Back', act: () => void act({ do: 'start-over' }), off: !!s.busy, pageOnly: true }]}
    >
      <Walk percent={0} moving={!!s.busy} />
      <div className={LIST}>
        <Line as="div" label="Computer"><span className="selectable min-w-0 flex-1 truncate text-right text-fg">{own.user}@{own.address}</span></Line>
        <div className="px-[20px] py-[14px] text-[15px] text-fg2">Fingerprint
          <div className="selectable mt-[6px] font-mono text-[12.5px] leading-[19px] break-all text-fg" data-hero-computer-fingerprint>{own.fingerprint}</div>
        </div>
        {!password && (
          <div className="px-[20px] py-[14px]">
            <div className="flex items-center justify-between gap-[12px] text-[15px] text-fg2">Add this line to ~/.ssh/authorized_keys there<CopyButton text={own.publicKey} /></div>
            <div className="selectable mt-[6px] truncate font-mono text-[12.5px] leading-[19px] text-fg" title={own.publicKey} data-hero-computer-key>{own.publicKey}</div>
          </div>
        )}
        {ask && !s.busy && <Password signIn={signIn} onSignIn={onSignIn} autoFocus />}
      </div>
    </Screen>
  )
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button onClick={() => void copyText(text).then(() => setCopied(true))}>
      {copied ? <Check size={14} strokeWidth={1.6} /> : <Copy size={14} strokeWidth={1.6} />}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  )
}

/* ------------------------------------------------------------------ renting */

const gb = (mb: number): string => `${Math.round(mb / 1024)} GB memory`

function Offer({ s }: { s: HeroComputerState }) {
  const o = s.offer!
  const [size, setSize] = useState(o.size)
  const [place, setPlace] = useState(o.place)
  // A fresh price list (one went up, one sold out) can take the choice away.
  const picked: RentSize = o.sizes.find((x) => x.id === size) ?? o.sizes.find((x) => x.id === o.size) ?? o.sizes[0]!
  const places = o.places.filter((p) => picked.places.includes(p.id))
  const where = places.find((p) => p.id === place)?.id ?? places[0]?.id ?? ''
  return (
    <Screen
      title="Choose the computer" line="It is made in your own DigitalOcean account. Nothing exists yet." problem={s.problem}
      main={{ text: s.busy ? 'Ordering…' : `Rent it for ${money(picked.monthly)} a month`, off: !!s.busy || !where, id: 'buy', act: () => void act({ do: 'rent-buy', size: picked.id, place: where, monthly: picked.monthly }) }}
      more={[{ text: 'Cancel', act: () => void act({ do: 'start-over' }), off: !!s.busy, pageOnly: true }]}
    >
      <div role="radiogroup" aria-label="Size" className="flex flex-col gap-[8px]">
        {o.sizes.map((x) => (
          <button key={x.id} type="button" role="radio" aria-checked={x.id === picked.id} onClick={() => setSize(x.id)} className={cx('welcome-field flex items-center gap-[12px] rounded-[16px] border bg-app px-[20px] text-left text-[15px]', x.id === picked.id ? 'border-fg2' : 'border-line2')} data-hero-computer-size={x.id}>
            <span className="font-medium text-fg">{gb(x.memoryMb)}</span>
            <span className="min-w-0 flex-1 truncate text-[13px] text-fg3">{x.cpus} {x.cpus === 1 ? 'processor' : 'processors'}, {x.diskGb} GB disk{x.id === o.size && ' · our pick'}</span>
            <span className="shrink-0 text-fg tabular-nums">{money(x.monthly)} a month</span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-[16px] px-[2px] text-[15px] text-fg2">
        Where it stands
        <Select label="Where it stands" value={where} options={places.map((p) => ({ id: p.id, label: p.name }))} onChange={setPlace} />
      </div>
      {/* What it costs is never left out. */}
      <p className="text-[13px] leading-[19px] text-fg2" data-hero-computer-bill>DigitalOcean bills you directly until the computer is deleted. Turning it off does not stop the bill. Tax can come on top.</p>
    </Screen>
  )
}

/* ------------------------------------------------------------------ the work */

function MovingIn({ s, still = false }: { s: HeroComputerState; still?: boolean }) {
  const steps = SETUP_STEPS[s.how ?? 'own']
  const at = s.step ? steps.indexOf(s.step) : 0
  return (
    <>
      <Walk percent={s.percent ?? 0} moving={!still} label={s.line ?? ''} />
      <ol className={LIST}>
        {steps.map((id, i) => (
          <li key={id} className={cx('welcome-step flex items-center gap-[14px] px-[20px] text-[15px]', i < at ? 'text-fg2' : i === at ? 'font-medium text-fg' : 'text-fg4')} data-hero-computer-step={id} aria-current={i === at ? 'step' : undefined}>
            <span className="grid w-[18px] shrink-0 place-items-center">{i < at ? <Check size={16} strokeWidth={2} className="text-action" /> : <span className="text-[13px] tabular-nums">{i + 1}</span>}</span>
            {i === at && !still ? <ActivityShimmer text={s.line ?? STEP_WORDS[id]} /> : STEP_WORDS[id]}
          </li>
        ))}
      </ol>
    </>
  )
}

function Problem({ s }: { s: HeroComputerState }) {
  const [sure, setSure] = useState(false)
  const m = s.machine
  const bill = m?.monthly ? ` ${money(m.monthly)} a month` : ''
  return (
    <Screen
      title={sure ? 'Delete it for good?' : 'It stopped here'} line={sure ? 'Everything on it goes.' : 'What is finished stays finished. Continue picks up from this step.'} problem={sure ? undefined : s.problem}
      main={sure
        ? { text: 'Delete the computer', tone: 'danger', off: s.busy, id: 'delete-sure', act: () => { setSure(false); void act({ do: 'delete-machine' }) } }
        : { text: s.busy ? 'One moment…' : 'Continue', off: s.busy, id: 'continue', act: () => void act({ do: 'continue' }) }}
      more={[sure ? { text: 'Keep it', act: () => setSure(false) }
        : m ? { text: 'Delete it', tone: 'danger', off: s.busy, id: 'delete', act: () => setSure(true) }
        : { text: 'Start over', off: s.busy, act: () => void act({ do: 'start-over' }) }]}
    >
      <MovingIn s={s} still />
      {m && (
        <p className="text-[13.5px] leading-[20px] text-fg2" data-hero-computer-exists>
          The computer {m.name}{m.address ? ` (${m.address})` : ''} {m.unsure ? `may exist. If it does, DigitalOcean bills${bill} for it until it is deleted.` : `exists. DigitalOcean bills${bill} for it until it is deleted.`}
        </p>
      )}
    </Screen>
  )
}

/* ------------------------------------------------------------------ subscriptions there */

function Subscriptions({ s }: { s: HeroComputerState }) {
  const subs = s.subscriptions ?? []
  const keys = s.keys ?? []
  const nothing = !subs.length && !keys.length
  const any = subs.some((x) => x.state === 'on') || keys.some((k) => k.saved)
  return (
    <Screen
      title="Sign in there too" problem={s.problem}
      line={nothing ? `Nothing is connected on ${here()} yet. You can add a subscription any time in Settings.` : 'That computer signs in by itself, on each maker’s own page. Nothing is copied from here, except a key you add.'}
      main={{ text: any || nothing ? 'Continue' : 'Skip for now', tone: any || nothing ? 'primary' : 'default', off: s.busy, id: 'finish', act: () => void act({ do: 'finish' }) }}
    >
      {nothing && <Home />}
      {subs.length > 0 && <div className={LIST}>{subs.map((x) => <SubscriptionRow key={x.id} x={x} />)}</div>}
      {keys.length > 0 && (
        <div className={LIST}>{keys.map((k) => (
          <div key={k.id} className="welcome-field flex items-center gap-[14px] pr-[14px] pl-[20px] text-[15px] text-fg">
            <span className="grid w-[20px] place-items-center">{providerMark(k.id as never) ? <BrandIcon mark={providerMark(k.id as never)} size={19} /> : <KeyRound size={17} strokeWidth={1.5} />}</span>
            <span className="min-w-0 flex-1 truncate">{k.label} key{k.tail && <span className="text-fg3"> ending in {k.tail}</span>}</span>
            {k.saved ? <On text="Stored there" /> : <Button disabled={s.busy} onClick={() => void act({ do: 'key', id: k.id })} data-hero-computer-api-key={k.id}>Store it there</Button>}
          </div>
        ))}</div>
      )}
    </Screen>
  )
}

const On = ({ text }: { text: string }) => <span className="flex items-center gap-[6px] text-[13px] text-fg2"><Check size={15} strokeWidth={2} className="text-action" aria-hidden />{text}</span>

function SubscriptionRow({ x }: { x: ServerSubscription }) {
  const [code, setCode] = useState('')
  return (
    <div data-hero-computer-sub={x.id} data-state={x.state}>
      <div className="welcome-field flex items-center gap-[14px] pr-[14px] pl-[20px]">
        <span className="grid w-[20px] shrink-0 place-items-center"><BrandIcon mark={x.id === 'claude' ? 'claude' : subscriptionMark(x.id)} size={19} /></span>
        <span className="min-w-0 flex-1 truncate text-[15px] text-fg">{x.label}</span>
        {x.state === 'on' && <On text="Signed in there" />}
        {x.state === 'off' && <Button onClick={() => void act({ do: 'subscription', id: x.id })} data-hero-computer-sub-start={x.id}>Sign in there</Button>}
        {x.state === 'starting' && <ActivityShimmer text="Getting the page" />}
        {x.state === 'waiting' && <Button tone="ghost" onClick={() => void act({ do: 'subscription-stop', id: x.id })}>Cancel</Button>}
      </div>
      {x.state === 'waiting' && (
        <div className="pr-[14px] pb-[14px] pl-[54px] text-[13px] leading-[19px] text-fg2">
          {x.code && <>Type <span className="selectable rounded-[6px] bg-ink/[0.08] px-[6px] py-[1px] font-mono text-[13.5px] text-fg" data-hero-computer-code>{x.code}</span> on the page in your browser. </>}
          {x.wantsCode && 'Sign in on the page in your browser. It gives you a code, paste it here.'}
          {!x.code && !x.wantsCode && 'Finish on the page in your browser.'}
          {x.wantsCode && (
            <form className="mt-[8px] flex gap-[8px]" onSubmit={(e) => { e.preventDefault(); const c = code.trim(); setCode(''); if (c) void act({ do: 'subscription-code', id: x.id, code: c }) }}>
              <TextField value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code from the page" autoComplete="off" spellCheck={false} className="flex-1" data-hero-computer-paste />
              <Button type="submit" tone="primary" disabled={!code.trim()}>Done</Button>
            </form>
          )}
          {x.url && <button type="button" className="mt-[6px] text-link hover:underline" onClick={() => void act({ do: 'open-page', id: x.id })}>Open the page again</button>}
        </div>
      )}
      {x.problem && <p role="alert" className="pr-[14px] pb-[12px] pl-[54px] text-[13px] leading-[19px] text-red">{x.problem}</p>}
    </div>
  )
}

/* ------------------------------------------------------------------ ready */

function Done({ s, onDone }: { s: HeroComputerState; onDone(): void }) {
  const ctl = useController()
  const { welcome } = useContext(Around)
  const [count, setCount] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string>()
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    void (dotsRemoteApi()?.localCount() ?? Promise.resolve(0)).then((n) => live.current && setCount(n)).catch(() => live.current && setCount(0))
    return () => { live.current = false }
  }, [])
  // With nobody to move, new Heroes simply start there.
  const go = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    setProblem(undefined)
    try {
      await work()
      onDone()
    } catch (e) {
      setProblem((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      if (live.current) setBusy(false)
    }
  }
  // The welcome makes its Hero after this page: nobody to move yet.
  const some = (count ?? 0) > 0
  return (
    <Screen
      title="The computer is ready" problem={problem}
      line={some ? `Move your ${count === 1 ? DOT_NAME.Dot : `${count} ${DOT_NAME.Dots}`} in and they keep working while this one is closed. Their folders stay here too.` : `New ${DOT_NAME.dots} live there from now on.`}
      main={some
        ? { text: busy ? 'Moving…' : 'Move in', off: busy, id: 'move', act: () => void go(() => moveHeroesThere(ctl)) }
        : { text: welcome ? 'Continue' : 'Done', off: busy || count === null, id: 'done', act: () => void go(async () => { const s = await dotsRemoteApi()?.setHome('remote'); if (s) setRemoteStatus(s) }) }}
      more={some ? [{ text: 'Not now', act: onDone, off: busy, pageOnly: true }] : []}
    >
      <Home />
      {s.machine && (
        <p className={cx('text-[13px] leading-[19px] text-fg2', welcome && 'text-center')} data-hero-computer-bill>
          DigitalOcean bills you{s.machine.monthly ? ` ${money(s.machine.monthly)} a month` : ''} for {s.machine.name} until you delete it on DigitalOcean’s own page.
        </p>
      )}
    </Screen>
  )
}
