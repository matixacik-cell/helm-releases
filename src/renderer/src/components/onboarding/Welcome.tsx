/**
 * First run: a normal setup first, the Hero
 * completely last. 1 name and light or dark, 2 connect an AI (what is already on the computer connects by itself),
 * 3 the first Hero (optional). No folder step, and no explaining lines: only a state or an error is small text.
 * Everything is saved once, at the end or when the set-up chat opens.
 */
import { useCallback, useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ChevronDown, Laptop, MonitorCloud, Pencil, type LucideProps } from 'lucide-react'
import { DOT_NAME, EDITION } from '@shared/edition'
import { planChatsOnly } from '@shared/api-key-providers'
import { planOf } from '@shared/providers'
import { dotsRemoteApi, setRemoteStatus, useRemoteStatus } from '../../features/dots/remote'
import { HeroComputerSetup } from '../../features/dots/ComputerSetup'
import { thisComputer } from '../../lib/platform'
import { useController } from '../../state/controller'
import darkApp from '../../assets/welcome/dark.webp'
import lightApp from '../../assets/welcome/light.webp'
import { BotColorDots, BotShapeGrid } from '../dots/BotLookPicker'
import { Blob } from '../dots/Blob'
import { Button } from '../settings/ui'
import { useRowGlide } from '../sidebar/sections'
import { motionAllowed } from '../together/avatar-motion'
import { BrandIcon } from '../ui/BrandIcon'
import { AppMark } from '../ui/EditionBrand'
import { resolveTheme, useSystemDark } from '../../lib/appearance'
import { cx } from '../ui/cx'
import { FRESH, changeWelcome, heroName, setWelcome, useWelcome, welcomeDraft, type WelcomeDraft, type WelcomeStep } from './draft'
import { COULD_NOT, makeHero, openApp } from './finish'
import { startChoices, startPicks } from './model'
import { openSetupChat } from './setup-chat'
import { AnyKeyRow, LIST, SourceRow } from './SourceRow'
import { LOCALS, MAIN, MORE, connectedSources, foundKeys, keyFound, sourceLook, useScan, useScanState } from './sources'

type Page = Exclude<WelcomeStep, 'chat'>
const PAGES: Page[] = ['start', 'connect', 'hero']
const FADE_MS = 260
const paint = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms))

export function Welcome({ onDone }: { /** The app is open under it: time to show them around. */ onDone: () => void }) {
  const ctl = useController()
  const live = useRef(ctl)
  live.current = ctl
  const draft = useWelcome() ?? FRESH
  const page: Page = draft.step === 'chat' ? 'connect' : draft.step
  const [more, setMore] = useState(false)
  const [computer, setComputer] = useState(false)
  const computerBack = useRef<() => boolean>(null)
  const [computerButton, setComputerButton] = useState<HTMLElement | null>(null)
  const [busy, setBusy] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const primary = useRef<HTMLButtonElement | null>(null)
  // From the first page on: by the time they reach the second, most rows have their answer.
  const scan = useScan()

  useEffect(() => {
    if (welcomeDraft()?.you) return
    void ctl.host.onboardingDefaults?.().then((d) => {
      if (!welcomeDraft()?.you) changeWelcome({ you: d.name.trim().split(/\s+/)[0] ?? '' })
    }).catch(() => undefined)
  }, [ctl.host])
  // Enter goes on without a click first.
  useEffect(() => { primary.current?.focus({ preventScroll: true }) }, [page, more, computer])

  const index = PAGES.indexOf(page)
  const go = (to: Page) => {
    setMore(false)
    changeWelcome({ step: to })
  }
  const back = () => (computer ? !computerBack.current?.() && setComputer(false) : more ? setMore(false) : go(PAGES[index - 1]!))

  /** The app draws itself under the welcome first, then the welcome fades away over it. */
  const leave = useCallback(async (then: () => void) => {
    await paint()
    setLeaving(true)
    await wait(motionAllowed() ? FADE_MS : 0)
    then()
  }, [])
  const guarded = async (work: () => Promise<void>, problem: string) => {
    if (busy) return
    setBusy(true)
    try { await work() } catch {
      setLeaving(false)
      ctl.showToast(problem)
    }
    setBusy(false)
  }
  const openChat = () => guarded(async () => {
    const start = startPicks(startChoices(ctl.brains)).chat
    await openApp(live.current, draft.you, start)
    const chat = openSetupChat(live.current, draft, foundKeys(scan))
    changeWelcome({ chat })
    await leave(() => changeWelcome({ step: 'chat' }))
  }, 'Tinihero could not open the chat. Try again.')
  const finish = (withHero: boolean) => guarded(async () => {
    const { chat, hero } = startPicks(startChoices(ctl.brains))
    if (withHero) await makeHero(live.current, draft, hero)
    await openApp(live.current, draft.you, chat)
    // The app always starts on a new chat. The Hero waits under Heroes.
    live.current.dispatch({ type: 'task/new', projectId: null })
    live.current.setUi({ page: null, pageProject: null, inbox: false })
    await leave(() => {
      setWelcome(null)
      onDone()
    })
  }, withHero ? COULD_NOT : 'Tinihero could not save your setup. Try again.')

  const connected = connectedSources(ctl.brains)
  return (
    <div className={cx('welcome drag absolute inset-0 grid place-items-center bg-app transition-opacity ease-out', leaving && 'pointer-events-none opacity-0')} style={{ transitionDuration: `${FADE_MS}ms` }} data-onboarding={page} data-welcome-leaving={leaving || undefined}>
      <div className="no-drag flex h-full max-h-[640px] w-full max-w-[640px] flex-col overflow-hidden rounded-[24px] border border-line2 bg-raised" data-welcome-card>
        <div key={`${page}-${more}-${computer}`} className="welcome-scroll fade-up scroll-quiet flex min-h-0 flex-1 flex-col overflow-y-auto" data-welcome-body>
          {page === 'start' && <Start draft={draft} onEnter={() => go('connect')} />}
          {page === 'connect' && (more ? <More /> : <Connect connected={connected} onMore={() => setMore(true)} onChat={() => void openChat()} busy={busy} />)}
          {page === 'hero' && (computer
            ? <HeroComputerSetup onDone={() => setComputer(false)} onSkip={() => { stayHere(); setComputer(false) }} back={computerBack} welcome={{ button: computerButton, hero: draft }} />
            : <Hero draft={draft} onComputer={() => setComputer(true)} />)}
        </div>
        <footer className="welcome-foot flex shrink-0 items-center px-[40px]">
          <div className="flex flex-1">
            {(index > 0 || more) && (
              <Button tone="ghost" onClick={back} disabled={busy} className="-ml-[12px] h-[36px]" data-welcome-back>
                <ArrowLeft size={14} strokeWidth={1.7} />
                Back
              </Button>
            )}
          </div>
          <div className="flex gap-[6px]" role="progressbar" aria-label="Setup" aria-valuemin={1} aria-valuemax={PAGES.length} aria-valuenow={index + 1}>
            {PAGES.map((p, i) => <span key={p} className={cx('h-[3px] w-[16px] rounded-full transition-colors duration-200', i <= index ? 'bg-fg2' : 'bg-ink/[0.14]')} />)}
          </div>
          <div className="flex flex-1 justify-end gap-[8px]">
            {page === 'start' && <Next ref={primary} onClick={() => go('connect')} />}
            {page === 'connect' && !more && (connected.length > 0
              ? <Next ref={primary} onClick={() => go('hero')} />
              : <Button ref={primary} className="h-[36px] px-[16px]" onClick={() => go('hero')} data-welcome-next>Set up later</Button>)}
            {computer && <span ref={setComputerButton} className="contents" />}
            {page === 'hero' && !computer && (
              <>
                <Button className="h-[36px] px-[16px]" onClick={() => void finish(false)} disabled={busy} data-welcome-skip>Not now</Button>
                <Button ref={primary} tone="primary" className="h-[36px] px-[16px]" onClick={() => void finish(true)} disabled={busy} data-welcome-next>Make my {DOT_NAME.Dot}</Button>
              </>
            )}
          </div>
        </footer>
      </div>
    </div>
  )
}

function Next({ onClick, ref }: { onClick: () => void; ref: React.Ref<HTMLButtonElement> }) {
  return (
    <Button ref={ref} tone="primary" className="h-[36px] px-[16px]" onClick={onClick} data-welcome-next>
      Continue
      <ArrowRight size={14} strokeWidth={1.8} />
    </Button>
  )
}

function Head({ children }: { children: ReactNode }) {
  return <h1 className="welcome-title text-center font-display font-medium tracking-[-0.02em] text-fg">{children}</h1>
}

/* ------------------------------------------------------------------ 1. Welcome */

function Start({ draft, onEnter }: { draft: WelcomeDraft; onEnter: () => void }) {
  const ctl = useController()
  const { settings } = ctl.state
  const name = useRef<HTMLInputElement | null>(null)
  const theme = resolveTheme(settings.appearance.theme, useSystemDark())
  const pick = (to: 'dark' | 'light') => ctl.dispatch({ type: 'settings/set', settings: { ...settings, appearance: { ...settings.appearance, theme: to } } })
  return (
    <div className="my-auto flex flex-col items-center py-[12px]">
      <span className="welcome-light welcome-mark grid size-[84px] place-items-center"><AppMark size={76} className="relative text-fg" /></span>
      <h1 className="welcome-hello font-display text-[20px] leading-[26px] font-medium tracking-[-0.01em] text-fg2">Welcome to {EDITION.name}</h1>
      <div className="relative mt-[4px] flex max-w-full justify-center px-[34px]">
        <input
          ref={name} value={draft.you} onChange={(e) => changeWelcome({ you: e.target.value })} maxLength={60} placeholder="Your name" aria-label="Your name" spellCheck={false} autoComplete="off"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }}
          className="welcome-name own-hover peer max-w-full min-w-[120px] [field-sizing:content] border-b border-transparent bg-transparent text-center font-display font-medium tracking-[-0.035em] text-fg caret-action outline-none transition-[border-color] duration-200 placeholder:text-fg5 focus:border-line3"
          data-welcome-name
        />
        <button type="button" tabIndex={-1} aria-label="Change your name" onClick={() => { name.current?.focus(); name.current?.select() }}
          className="own-hover absolute top-1/2 right-0 grid size-[28px] -translate-y-1/2 place-items-center rounded-[8px] text-fg4 transition-opacity duration-150 peer-focus:pointer-events-none peer-focus:opacity-0 hover:text-fg2" data-welcome-pencil>
          <Pencil size={14} strokeWidth={1.6} aria-hidden />
        </button>
      </div>
      <div role="radiogroup" aria-label="Light or dark" className="welcome-themes grid w-full grid-cols-2 gap-[20px]">
        {(['dark', 'light'] as const).map((t) => (
          // The real app in that theme (pictures of the `welcome-preview` scenario).
          <button key={t} type="button" role="radio" aria-checked={t === theme} aria-label={t === 'dark' ? 'Dark' : 'Light'} onClick={() => pick(t)} data-welcome-theme={t}
            className={cx('rounded-[16px] border p-[4px] transition-[border-color] duration-200', t === theme ? 'border-fg2' : 'border-transparent')}>
            <img src={t === 'dark' ? darkApp : lightApp} alt="" draggable={false} className="block aspect-[16/10] w-full rounded-[11px] border border-line2 object-cover" />
          </button>
        ))}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ 2. Connect your AI */

function Connect({ connected, onMore, onChat, busy }: { connected: ReturnType<typeof connectedSources>; onMore: () => void; onChat: () => void; busy: boolean }) {
  const scan = useScanState()
  const open = [...new Set([...MAIN, ...foundKeys(scan)])].filter((id) => !connected.includes(id))
  const rest = [...open.filter((id) => keyFound(scan, id)), ...open.filter((id) => !keyFound(scan, id))]
  const hidden = MORE.filter((id) => !connected.includes(id) && !open.includes(id))
  const root = useRef<HTMLDivElement | null>(null)
  // What connects glides up to the others.
  useRowGlide(root, [...connected, '|', ...rest].join())
  return (
    <div ref={root} className="welcome-body welcome-list" style={{ '--rows': connected.length + rest.length + 1, '--rest': connected.length ? '146px' : '124px' } as CSSProperties}>
      <Head>Connect your AI</Head>
      {connected.length > 0 && (
        <div className={cx(LIST, 'welcome-gap')} data-connected>
          {connected.map((id) => <SourceRow key={id} id={id} />)}
        </div>
      )}
      <div className={LIST}>
        {rest.map((id) => <SourceRow key={id} id={id} />)}
        <button type="button" onClick={onMore} className="welcome-row flex w-full items-center gap-[12px] px-[18px] text-left text-[14px] text-fg2" data-welcome-more>
          <span className="flex-1">More</span>
          <span className="flex items-center gap-[10px]">{hidden.map((id) => <BrandIcon key={id} mark={sourceLook(id).mark} size={15} />)}</span>
          <ChevronDown size={15} strokeWidth={1.6} className="text-fg3" aria-hidden />
        </button>
      </div>
      <div className="welcome-chat flex items-center gap-[14px] rounded-[16px] border border-line3 bg-ink/[0.05] pr-[12px] pl-[18px]" data-setup-chat>
        <AppMark size={20} className="text-fg" />
        <span className="min-w-0 flex-1 text-[14.5px] font-medium text-fg">Set up with {EDITION.name}</span>
        <Button onClick={onChat} disabled={busy} data-setup-chat-open>Open chat</Button>
      </div>
    </div>
  )
}

/** The other makers, any key, and a model on this computer. */
function More() {
  return (
    <div className="welcome-body welcome-list" style={{ '--rows': MORE.length + 4, '--rest': 'var(--rest-more)' } as CSSProperties} data-welcome-more-list>
      <Head>More</Head>
      <div className={LIST}>
        {MORE.map((id) => <SourceRow key={id} id={id} />)}
        <AnyKeyRow />
      </div>
      <h2 className="welcome-sub pl-[18px] text-[14.5px] font-medium text-fg">A model on this {thisComputer().replace(/^This /i, '')}</h2>
      <div className={LIST} data-welcome-local>
        {[...LOCALS, 'server' as const].map((id) => <SourceRow key={id} id={id} />)}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ 3. The first Hero, optional */

/** Heroes live on this computer, also when their own one is ready. */
function stayHere(): void {
  void dotsRemoteApi()?.status().then((s) => s.home === 'remote' ? dotsRemoteApi()?.setHome('mac') : s).then((s) => s && setRemoteStatus(s)).catch(() => undefined)
}

function Tile({ icon: Icon, title, on, onPick, id }: { icon: ComponentType<LucideProps>; title: string; on: boolean; onPick?: () => void; id: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick} data-welcome-place={id} className={cx('welcome-tile flex items-center justify-center gap-[11px] rounded-[16px] border bg-app px-[16px] text-[14.5px] font-medium', on ? 'border-fg2 text-fg' : 'border-line2 text-fg2')}>
      <Icon size={19} strokeWidth={1.6} className="shrink-0" aria-hidden />
      {title}
    </button>
  )
}

function Hero({ draft, onComputer }: { draft: WelcomeDraft; onComputer: () => void }) {
  const { brains } = useController()
  const picks = startPicks(startChoices(brains))
  const there = useRemoteStatus()?.home === 'remote'
  // A maker's plan may never run a Hero (the maker's own rule): said before it is made, not after.
  const plan = picks.chat && !picks.hero ? planOf(picks.chat.id) : undefined
  return (
    <div className="welcome-body">
      <Head>Make your first {DOT_NAME.Dot}</Head>
      <div className="flex gap-[32px]">
        <div className="flex w-[200px] shrink-0 flex-col rounded-[16px] border border-line2 bg-app">
          <div className="grid flex-1 place-items-center pt-[14px]">
            <Blob color={draft.color} shape={draft.body} size={132} seed="welcome" label={`${heroName(draft)}, your ${DOT_NAME.Dot}`} />
          </div>
          <input
            value={draft.hero} onChange={(e) => changeWelcome({ hero: e.target.value })} maxLength={32} placeholder="Name" aria-label="Its name" spellCheck={false} autoComplete="off"
            className="own-hover mb-[14px] h-[40px] w-full bg-transparent px-[12px] text-center font-display text-[24px] font-medium tracking-[-0.02em] text-fg caret-action outline-none placeholder:text-fg5"
            data-hero-name
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-[18px]">
          <BotColorDots value={draft.color} onChange={(color) => changeWelcome({ color })} size={19} wide />
          <BotShapeGrid color={draft.color} value={draft.body} onChange={(body) => changeWelcome({ body })} size={62} cell={82} gap={8} wide />
        </div>
      </div>
      <div role="radiogroup" aria-label="Where it lives" className="welcome-tiles grid grid-cols-2 gap-[14px]">
        <Tile id="here" icon={Laptop} title={thisComputer()} on={!there} onPick={stayHere} />
        <Tile id="own" icon={MonitorCloud} title="Its own computer" on={there} onPick={onComputer} />
      </div>
      {plan && <p className="mt-[12px] text-center text-[13px] text-fg3" role="status" data-hero-needs>{planChatsOnly(plan)} {heroName(draft)} needs another AI to work.</p>}
    </div>
  )
}
