/**
 * Screenshot scenarios for the dots design preview (features/dots, fake data only):
 *   dots-home         the roster, an ask on top, what starts next
 *   dots-sidebar-mode the same roster reached from Dots-mode Home
 *   dots-create       Create new Dot: "Penny", the purple splat picked
 *   dots-create-empty the same sheet as it opens: no name yet, so Create is grey
 *   dots-create-morph the big bot morphing through 5 picks (one re-targeted mid-morph) and a colour
 *                     fade, for video (--frames)
 *   dots-create-tour  the sheet in use, for video (--frames): he types a name, tries every shape, then
 *                     a few colours, and ends on the purple splat of his Soft screenshot
 *   dots-interview-1  Penny just made: her first question, suggested answers (A-E)
 *   dots-interview-2  the user answered in the user's own words; Connect Stripe? (done) / Connect Gmail? (waiting)
 *   dots-interview-3  apps in; Run Mondays at 9:00? (confirmed) / Watch for replies? (waiting)
 *   dots-interview-4  the last step: Run on Claude Sonnet 5.5? Keep / Change; the side panel full
 *   dots-chat         Iris's chat: steps, the computer screenshot, the email ask docked, Activity
 *   dots-chat-working Bolt mid-job: the live line, its terminal as its computer
 *   dots-memory       Iris's Memory: her notes, one open to edit
 *   dots-memory-receipt  Remember, fix and a shared fact in a real Dot's chat: the quiet "Saved to memory" lines
 *   dots-memory-panel    The same Dot's Activity and memory panel: About you (shared), a fixed line with Previously
 *   dots-look         Customize Iris: big character, name pill, the Characters grid
 *   dots-schedule     Bolt's schedules and events + recent runs
 *   dots-needs-you    the Needs you inbox with Iris's ask
 *   dots-pins-0|1|3   the Dots home with no, one and three pinned dots
 *   dots-typing       a real dot's chat (desktop): the user just sent "hi", its reply's first word is still
 *                     being written ("Hey", nothing whole to show yet): one "Typing..." right under "hi"
 *   dots-typing-long  the same moment at the end of a long chat (scrolled to the latest)
 *   dots-typing-answer the reply's first words in: the answer bubble in the indicator's place
 *   dots-stream       for video (--frames=100x33): the user sends a line and the dot's answer streams in token-sized
 *                     pieces (~4 characters every 40 ms, ~2.5 s), how Helm reveals it today
 *   dots-soft-read    a filled Dots window: Morgan, Harbor Research and
 *                     CEO pinned, Content Bot in Agency, Mats unassigned, CEO's chat (a mention, a night
 *                     check-in under "Yesterday 12:00 AM", an answered question card). Shoot at 958x827:
 *                     the window minus the dock is a usual window size.
 *   dots-soft-hover   the same, the pointer resting on the CEO tile: its name card beside it
 *   dots-soft-panel / dots-soft-library  the same with the right panel open on Activity / Library
 *   dots-soft-hover-motion  for video (--frames=120x33): the pointer rests on Morgan, moves to CEO, leaves,
 *                     then crosses the Content Bot row
 * `npm run shots -- dots-home dots-home--light ...`
 */
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { Controller, HostBridge } from '../state/controller'
import { DOTS, type Dot } from '../features/dots/data'
import type { Chat, TimelineItem } from '../types'
import { answerCard, answerJob, blankDot, clearPreviewDots, registerDotRunner, setRealDots, openDotsView, openEditLook, openNewDot, seedDot, setPinned, setPreviewGroups, dotsState, type DotsView } from '../features/dots/store'
import type { Scenario } from './index'
import type { DotsRemoteApi } from '@shared/dots-link'
import type { ScreenOut } from '@shared/dot-screen'
import type { EngineEvent } from '@shared/engine'
import { MARKET_BOTS, marketBot, marketKickoff, type MarketBot } from '@shared/bot-market'
import { dotChatId, type DotInitiative } from '@shared/dots'
import { setPreviewDotsRemote } from '../features/dots/remote'
import { HERO_COMPUTER_SCENARIOS, driveHeroComputer, previewHeroComputer } from './hero-computer'
import { openDotScreen } from '../features/dots/TakeControl'
// What Jeff's browser really shows with nothing open: captured from the runner's start page
// (src/runner/computer/start-page.ts) in a headless Chromium.
import START_PAGE from '../features/sites/thumbs/brightline-full.webp'

export const DOTS_SCENARIOS = ['dots-title-menu', 'dots-primary-menu', 'dots-primary-routine', 'dots-primary-app', 'dots-home', 'dots-sidebar-mode', 'dots-computer', 'dots-empty', 'dots-screen', 'dots-screen-wait', 'dots-create', 'dots-interview-1', 'dots-interview-2', 'dots-interview-3', 'dots-interview-4', 'dots-chat', 'dots-chat-working', 'dots-memory', 'dots-look', 'dots-schedule', 'dots-needs-you', 'dots-jeff', 'dots-create-empty', 'dots-create-morph', 'dots-create-tour', 'dots-polish-question', 'dots-pins-0', 'dots-pins-1', 'dots-pins-3', 'dots-motion-pin', 'dots-motion-send', 'dots-motion-card', 'dots-side-question', 'dots-typing', 'dots-typing-long', 'dots-typing-answer', 'dots-soft-read', 'dots-soft-hover', 'dots-soft-hover-motion', 'dots-stream', 'dots-soft-panel', 'dots-soft-library', 'dots-soft-group', 'dots-soft-group-members', 'dots-soft-group-live', 'dots-soft-row-track', 'dots-message-reply', 'dots-approval-fold', 'dots-takeover', 'dots-team-setup', 'dots-compacted-top', 'dots-ask-first', 'dots-soft-think', 'dots-market', 'dots-market-sales', 'dots-market-chips-end', 'dots-market-add', 'dots-market-add-motion', 'dots-card-open', 'dots-card-answer', 'dots-memory-receipt', 'dots-memory-panel', ...HERO_COMPUTER_SCENARIOS] as const

const PENNY = 'dot-penny'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function typeInto(selector: string, text: string): Promise<void> {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  if (!el) throw new Error(`not found: ${selector}`)
  el.focus()
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, text)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  await wait(60)
}
const click = async (selector: string) => {
  const el = document.querySelector<HTMLElement>(selector)
  if (!el) throw new Error(`not found: ${selector}`)
  el.click()
  await wait(220)
}

export async function buildDots(name: string, o: { fullSidebar: () => Promise<AppState>; pickerHost: () => HostBridge }): Promise<Scenario | null> {
  if (!(DOTS_SCENARIOS as readonly string[]).includes(name)) return null
  const base = await o.fullSidebar()
  if (name === 'dots-title-menu' || name.startsWith('dots-primary-')) return primaryScenario(name, base)
  if (name.startsWith('dots-typing')) return typingScenario(name, base)
  if (name === 'dots-stream') return streamScenario(base)
  if (name === 'dots-message-reply' || name === 'dots-approval-fold') return talkScenario(name, base)
  if (name === 'dots-team-setup') return teamScenario(base)
  if (name === 'dots-ask-first') return askFirstScenario(base)
  if (name === 'dots-market-add' || name === 'dots-market-add-motion') return marketAddScenario(base, name === 'dots-market-add-motion')
  if (name === 'dots-card-open' || name === 'dots-card-answer') return cardAnswerScenario(base, name === 'dots-card-answer')
  if (name === 'dots-compacted-top') return compactedTopScenario(base)
  if (name === 'dots-memory-receipt' || name === 'dots-memory-panel') return memoryScenario(base, name === 'dots-memory-panel')
  if (name === 'dots-takeover') return takeoverScenario(base)
  if (name.startsWith('dots-soft-')) return softReadScenario(name, base)
  if (name === 'dots-jeff') {
    const now = Date.now()
    const chat: Chat = {
      id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'deepseek', access: 'full', running: true,
      needsYou: false, createdAt: now - 7_200_000, updatedAt: now,
      timeline: [
        { kind: 'user', id: 'call', at: now - 7_200_000, text: '[Helm voice call 725F9D48-8DA9-4756-8CFE-13F9237F2841] Reply in the language I spoke. Keep it short and conversational. Use plain text with no markdown.\n\nHi' },
        { kind: 'worked', id: 'first-worked', ms: 3100 },
        { kind: 'text', id: 'hello', done: true, text: 'Hi. I’m here.' },
        { kind: 'user', id: 'question', at: now - 7_150_000, text: 'How is the launch checklist coming along?' },
        { kind: 'error', id: 'limit', fatal: false, message: 'You’ve hit your 5-hour limit. Try again after it resets.' },
        { kind: 'text', id: 'overview', done: true, text: 'The site preview is ready, and the signup form works on a phone. I still need the final headline and the link for the welcome email. Once those land, I can put together a short checklist for the release so the team knows what to check on launch day.' },
        { kind: 'dot-setup', id: 'checklist-card', proposal: { cards: [{ kind: 'question', question: 'Where should I put the checklist?', options: ['In this chat', 'In a note'] }] } },
        { kind: 'user', id: 'latest', at: now - 4500, text: 'Check the preview again.' },
        { kind: 'tools', id: 'checking', startedAt: now - 4000, steps: [{ id: 'preview', kind: 'search', status: 'running', title: 'Checking the preview' }] }
      ]
    }
    seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'pink', shape: 'circle', character: 'owl' },
      status: 'working', doing: 'Checking the preview', real: { chatId: chat.id, dir: '/tmp/jeff', setupDone: true, connectors: [], effort: 'medium' } })
    openDotsView({ kind: 'chat', id: 'jeff', panel: null })
    return {
      backend: localFakeBackend(),
      initialState: {
        ...base,
        chats: { ...base.chats, [chat.id]: chat },
        settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } }
      }
    }
  }
  // One workspace open (the dots take the sidebar's top), so Recent tasks still fits above the nav.
  const projects = base.projects.map((p, i) => ({ ...p, collapsed: i > 0 }))
  // Dots mode (Codex layout): straight into a dot's chat; its computer; no dots yet.
  const setup = name.startsWith('hero-computer-')
  if (setup) previewHeroComputer(name)
  const homeMode = setup || name.startsWith('dots-market') || name === 'dots-sidebar-mode' || name === 'dots-computer' || name === 'dots-empty' || name.startsWith('dots-screen')
  const initialState: AppState = {
    ...base,
    projects,
    activeProjectId: null,
    // No Hero yet: whoever he takes on has a chat to open.
    ...(name === 'dots-empty' ? { chats: { ...base.chats, ...Object.fromEntries(MARKET_BOTS.map((b) => [dotChatId(b.id), introChat(b)])) } } : {}),
    settings: {
      ...base.settings,
      appearance: homeMode ? { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } : base.settings.appearance,
      profile: { ...base.settings.profile, name: 'Alex' }
    }
  }
  const views: Record<string, DotsView> = {
    'dots-home': { kind: 'home' },
    'dots-sidebar-mode': { kind: 'home' },
    'dots-computer': { kind: 'computer' },
    // The Bot Marketplace (BotMarket.tsx): browsing, and the Sales chip picked.
    'dots-market': { kind: 'market' },
    'dots-market-sales': { kind: 'market' },
    'dots-market-chips-end': { kind: 'market' },
    'dots-screen': { kind: 'home' },
    'dots-screen-wait': { kind: 'home' },
    'dots-empty': { kind: 'home' },
    'dots-create': { kind: 'home' },
    'dots-create-empty': { kind: 'home' },
    'dots-create-tour': { kind: 'home' },
    'dots-create-morph': { kind: 'home' },
    'dots-interview-1': { kind: 'chat', id: PENNY, panel: 'activity' },
    'dots-interview-2': { kind: 'chat', id: PENNY, panel: 'activity' },
    'dots-interview-3': { kind: 'chat', id: PENNY, panel: 'activity' },
    'dots-interview-4': { kind: 'chat', id: PENNY, panel: 'activity' },
    'dots-chat': { kind: 'chat', id: 'iris', panel: 'activity' },
    'dots-chat-working': { kind: 'chat', id: 'bolt', panel: 'activity' },
    'dots-memory': { kind: 'chat', id: 'iris', panel: 'memory', note: 'n1' },
    'dots-polish-question': { kind: 'chat', id: PENNY, panel: null },
    'dots-look': { kind: 'chat', id: 'iris', panel: null },
    'dots-schedule': { kind: 'schedule', id: 'bolt' },
    'dots-needs-you': { kind: 'home' },
    'dots-pins-0': { kind: 'home' },
    'dots-pins-1': { kind: 'home' },
    'dots-pins-3': { kind: 'home' },
    // The motions at 60 fps (`--frames=60x16`): frame 1 = the trigger.
    'dots-motion-pin': { kind: 'chat', id: 'iris', panel: null },
    'dots-motion-send': { kind: 'chat', id: 'iris', panel: null },
    'dots-motion-card': { kind: 'chat', id: PENNY, panel: null },
    // The still a-40 again: a new dot's first question, two dots pinned above the sections.
    'dots-side-question': { kind: 'chat', id: PENNY, panel: null }
  }
  // Pinned dots (preview data: the store keeps them in the window).
  if (name.startsWith('dots-pins-')) for (const id of ['iris', 'bolt', 'scout'].slice(0, Number(name.slice(-1)))) void setPinned(id, true)
  if (name === 'dots-side-question') for (const id of ['iris', 'bolt']) void setPinned(id, true)
  const questionProof = name === 'dots-polish-question' || name === 'dots-motion-card'
  const interview = name.startsWith('dots-interview-') ? Number(name.slice(-1)) : name === 'dots-side-question' ? 1 : name === 'dots-motion-card' || questionProof ? 3 : 0
  // A new dot, Penny, an invoice chaser: made in the sheet, now asking the user the rest.
  if (interview) seedDot(blankDot('Penny', { color: 'purple', shape: 'circle', body: 'splat' }))
  if (name === 'dots-empty') clearPreviewDots()
  openDotsView(setup ? { kind: 'computer' } : views[name]!)
  const inbox = name === 'dots-needs-you'
  return {
    backend: localFakeBackend(),
    initialState,
    initialUi: inbox ? { inbox: true } : { page: homeMode ? null : 'dots' },
    run: async (ctl) => {
      if (name === 'dots-empty') void (async () => {
        while (!dotsState().dots.length) await wait(60)
        const bot = marketBot(dotsState().dots[0]!.id)
        if (bot) await playIntro(ctl, bot, `Hi, I’m ${bot.name}. ${bot.tagline} A few quick questions first, then I start.`, true)
      })()
      await wait(500)
      if (setup) await driveHeroComputer(name)
      if (name === 'dots-market-sales') (document.querySelector('[data-market-chip="Sales"]') as HTMLElement | null)?.click()
      // A narrow window: the chips row scrolled to its end with the arrow.
      if (name === 'dots-market-chips-end') {
        ;(document.querySelector('[data-market-arrow="right"]') as HTMLElement | null)?.click()
        await wait(700)
      }
      if (name.startsWith('dots-screen')) {
        // A dot's computer on screen, from its card (in control): the start page and two tabs; or
        // still waiting for the first picture (the shimmer).
        const jpeg = name === 'dots-screen' ? new Uint8Array(await (await fetch(START_PAGE)).arrayBuffer()) : null
        seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'pink', shape: 'circle', character: 'owl' } })
        setPreviewDotsRemote(previewScreen(jpeg))
        openDotScreen({ dot: 'jeff', control: true, chatId: 'dot_jeff', requestId: 'r1' })
        await wait(700)
      }
      if (name === 'dots-motion-pin') window.__helmOnFrames = () => void setPinned('bolt', true)
      if (name === 'dots-motion-send') {
        await typeInto('[data-dots-desktop-composer] textarea', 'Can you check the Visit page on a phone too?')
        window.__helmOnFrames = () => document.querySelector<HTMLElement>('[data-dots-desktop-composer] [data-dot-send]')?.click()
      }
      if (name === 'dots-motion-card') window.__helmOnFrames = () => document.querySelector<HTMLElement>('.choice-card:not(.is-answered) .choice-row')?.click()
      if (name === 'dots-create-empty') openNewDot()
      if (name === 'dots-create-morph') {
        // A hidden window never has focus, so the bots would stand still: video only, act focused.
        document.hasFocus = () => true
        openNewDot()
        await wait(300)
        await typeInto('[data-dots-name]', 'Penny')
        ;(document.activeElement as HTMLElement | null)?.blur()
        const pick = (label: string, grid = 'shape') => document.querySelector<HTMLElement>(`[data-dots-sheet] [data-${grid}-option="${label}"]`)?.click()
        ;(window as unknown as { __helmOnFrames?: () => void }).__helmOnFrames = () =>
          void (async () => {
            await wait(600)
            for (const s of ['cloud', 'star4', 'egg']) {
              pick(s)
              await wait(900)
            }
            // A quick second pick re-targets from the outline on screen.
            pick('triangle')
            await wait(160)
            pick('splat')
            await wait(1000)
            pick('pink', 'color')
            await wait(900)
            pick('purple', 'color')
          })()
      }
      if (name === 'dots-create-tour') {
        // A hidden window never has focus, so the bots would stand still: video only, act focused.
        document.hasFocus = () => true
        openNewDot()
        // Starts when the frame capture does (window.__helmOnFrames), so frame 1 is the empty sheet.
        ;(window as unknown as { __helmOnFrames?: () => void }).__helmOnFrames = () =>
          void (async () => {
            await wait(700)
            for (let i = 1; i <= 5; i++) {
              await typeInto('[data-dots-name]', 'Penny'.slice(0, i))
              await wait(90)
            }
            ;(document.activeElement as HTMLElement | null)?.blur()
            await wait(500)
            for (const s of ['cloud', 'tilted', 'star4', 'flower', 'heart', 'scallop', 'egg', 'pill', 'triangle', 'pentagon', 'splat', 'hexagon', 'circle', 'splat']) {
              await click(`[data-dots-sheet] [data-shape-option="${s}"]`)
              await wait(500)
            }
            for (const c of ['Pink', 'Orange', 'Teal', 'Blue', 'White', 'Purple']) {
              await click(`[data-dots-sheet] [data-color-grid] [aria-label="${c}"]`)
              await wait(450)
            }
          })()
      }
      if (name === 'dots-create') {
        // Create new Dot: a name, then the shape and colour (the purple splat).
        openNewDot()
        await wait(300)
        await typeInto('[data-dots-name]', 'Penny')
        await click('[data-dots-sheet] [data-shape-option="splat"]')
        await click('[data-dots-sheet] [aria-label="Purple"]')
      }
      if (interview >= 2) {
        // The user's answers, through the same calls the cards make (each finished step moves on after a beat).
        answerJob(PENNY, 'Chase unpaid invoices for my studio. Anything more than 14 days late gets a friendly reminder in my voice.')
        await wait(900)
        answerCard(PENNY, 'app-stripe', 'yes')
        if (interview >= 3) {
          answerCard(PENNY, 'app-gmail', 'yes')
          await wait(900)
          if (!questionProof) answerCard(PENNY, 'when-schedule', 'yes')
        }
        if (interview >= 4) {
          answerCard(PENNY, 'when-replies', 'yes')
          await wait(900)
        }
      }
      if (name === 'dots-look') openEditLook('iris')
      if (name === 'dots-memory') {
        // The user's edit in progress: one line added to Iris's client notes.
        const el = document.querySelector<HTMLTextAreaElement>('[data-dot-note-editor]')
        if (el) await typeInto('[data-dot-note-editor]', `${el.value}\n- **Bytown Bakery** (new, from Scout's leads). Wants a quote first.`)
        ;(document.activeElement as HTMLElement | null)?.blur()
      }
      await wait(500)
    }
  }
}

/** A stand-in dots computer for the screen: one picture (or none yet), its address and two tabs. */
function previewScreen(jpeg: Uint8Array | null): DotsRemoteApi {
  const info: ScreenOut = {
    k: 'screen', dot: 'jeff', w: 1280, h: 800, url: 'about:blank', title: 'Jeff', control: true, asks: 'Log in to Gmail',
    tabs: [
      { id: 't1', title: 'Visit us · Oak & Ember', url: 'https://oakandember.ca/visit', active: false },
      { id: 't2', title: 'New tab', url: 'about:blank', active: true }
    ]
  }
  const none = (): (() => void) => () => undefined
  return {
    status: async () => ({ state: 'online' }) as never,
    pair: async () => ({}) as never,
    requestPair: async () => ({ home: 'remote', state: 'online' }),
    pairTarget: async () => ({ host: '127.0.0.1', port: 47861 }),
    pendingPairs: async () => [],
    approvePair: async () => undefined,
    setHome: async () => ({}) as never,
    move: async () => ({ moved: 0, skipped: 0 }),
    call: async () => null,
    localCount: async () => 0,
    forget: async () => undefined,
    onStatus: none,
    onChat: none,
    screenOpen: async () => undefined,
    screenInput: () => undefined,
    screenClose: () => undefined,
    onScreenInfo: (l) => {
      setTimeout(() => l(info), 50)
      return () => undefined
    },
    onScreenFrame: (l) => {
      if (jpeg) setTimeout(() => l(jpeg), 120)
      return () => undefined
    },
    computers: async () => ({ host: null, dots: [] }) as never,
    thumbsOpen: async () => undefined,
    thumbsClose: () => undefined,
    onThumb: none
  }
}

/** What a long chat with Jeff had in it before "hi": enough to scroll. */
const EARLIER: [string, string][] = [
  ['Can you check the launch checklist?', 'The preview builds, the signup form works on a phone, and the pricing page is up. Two things are open: the final headline and the welcome email link.'],
  ['What headline did we have last week?', 'Last week it was “Plan your week in one place”. You said it sounded too much like a calendar.'],
  ['Give me three options.', 'Here are three: “Your week, sorted before Monday”, “One list for everything this week”, “Less planning, more doing”.'],
  ['I like the first one.', 'Done. The preview now reads “Your week, sorted before Monday”.'],
  ['Is the welcome email ready?', 'The text is ready. It still links to the old signup page, so I left it unsent.'],
  ['Fix the link.', 'Fixed. It now points to the new signup page, and I sent a test copy to your inbox.'],
  ['Did the test copy arrive?', 'Yes, it arrived at 10:42 and the link opens the right page.'],
  ['Anything else left?', 'Only the launch post. I can draft it whenever you want.']
]

/** Dots chat, desktop: the user sends "hi" and the reply's first word is still being written. */
function typingScenario(name: string, base: AppState): Scenario {
  const now = Date.now()
  const long = name === 'dots-typing-long'
  const before = long ? EARLIER : EARLIER.slice(0, 1)
  const chat: Chat = {
    id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'deepseek', access: 'full', running: false,
    needsYou: false, createdAt: now - 7_200_000, updatedAt: now,
    timeline: before.flatMap(([q, a], i) => [
      { kind: 'user' as const, id: `q${i}`, at: now - 7_200_000 + i * 60_000, text: q },
      { kind: 'text' as const, id: `a${i}`, done: true, text: a }
    ])
  }
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'red', shape: 'circle', character: 'owl' },
    status: 'idle', doing: 'Waiting for your next message', real: { chatId: chat.id, dir: '/tmp/jeff', setupDone: true, connectors: [], effort: 'medium' } })
  openDotsView({ kind: 'chat', id: 'jeff', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: {
      ...base,
      chats: { ...base.chats, [chat.id]: chat },
      settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } }
    },
    run: async (ctl) => {
      await wait(500)
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      ctl.dispatch({ type: 'chat/user-message', id: chat.id, text: 'hi' })
      await wait(400)
      // A word on its own is held back until it is whole (Markdown): nothing to read yet.
      emit({ type: 'text-delta', chatId: chat.id, messageId: 'reply', text: 'Hey' })
      if (name === 'dots-typing-answer') {
        await wait(300)
        emit({ type: 'text-delta', chatId: chat.id, messageId: 'reply', text: '! What should we work on today' })
      }
      await wait(600)
    }
  }
}

/** A filled Dots window (see the list on top). */
function primaryScenario(name: string, base: AppState): Scenario {
  const now = Date.now()
  const chatId = dotChatId('scout')
  const initiative: DotInitiative[] = []
  if (name === 'dots-primary-routine') initiative.push({
    kind: 'routine', id: 'preview-routine', at: now,
    card: { kind: 'schedule', task: 'Report new pull requests in studio/site', schedule: { kind: 'weekdays', time: '9:00' }, why: '' }
  })
  if (name === 'dots-primary-app') initiative.push({ kind: 'app', id: 'preview-app', at: now, app: 'Gmail' })
  clearPreviewDots()
  const botName = name === 'dots-title-menu' ? 'Personal Assistant' : 'Scout'
  if (name === 'dots-title-menu') setRealDots([], true)
  seedDot({ ...DOTS[0]!, id: 'scout', name: botName, pinned: true, primary: true, initiative, setup: undefined,
    look: { color: 'blue', shape: 'circle', character: 'owl' }, status: 'idle',
    real: { chatId, dir: '/tmp/helm-primary-preview/scout', setupDone: true, connectors: [], effort: 'medium' } })
  seedDot({ ...DOTS[0]!, id: 'penny', name: 'Penny', pinned: true, setup: undefined,
    look: { color: 'pink', shape: 'circle', character: 'owl' }, status: 'idle' })
  openDotsView({ kind: 'chat', id: 'scout', panel: null })
  const chat: Chat = {
    id: chatId, projectId: null, title: botName, brain: 'claude', access: 'ask', running: false, needsYou: false,
    createdAt: now - 60_000, updatedAt: now,
    timeline: [{ kind: 'user', id: 'q', at: now - 60_000, text: 'Keep me posted on the studio site and the shared inbox.' },
      { kind: 'text', id: 'a', text: 'I’ll bring anything that needs your attention here.', done: true }]
  }
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chatId]: chat },
      settings: { ...base.settings, profile: { ...base.settings.profile, name: 'Alex' },
        appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async () => {
      if (name !== 'dots-primary-menu') return
      await wait(250)
      const tile = document.querySelector<HTMLElement>('[data-dots-pinned-dot="scout"]')
      if (!tile) throw new Error('Primary Hero tile did not mount')
      const rect = tile.getBoundingClientRect()
      tile.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: rect.x + rect.width / 2, clientY: rect.bottom - 4 }))
    }
  }
}

function softReadScenario(name: string, base: AppState): Scenario {
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  const yesterday = day.getTime() - 86_400_000
  const chat: Chat = {
    id: 'dot_ceo', projectId: null, title: 'CEO', brain: 'claude', access: 'full', running: false,
    needsYou: false, createdAt: yesterday - 3_600_000, updatedAt: yesterday + 60_000,
    timeline: [
      { kind: 'user', id: 'q0', at: yesterday - 2_400_000, text: 'can u see what the agency bots did this week' },
      { kind: 'text', id: 'a0', done: true, text: 'Content Bot posted 4 times and has 3 posts waiting for Tuesday. Outbound Prospecting sent 10 connection requests. Anything you want me to dig into?' },
      { kind: 'user', id: 'q1', at: yesterday - 1_800_000, text: 'i need to write col email but i need to have a bot do that and u manage it i guess' },
      { kind: 'text', id: 'a1', done: true, text: 'Makes sense, and you already have Outbound Prospecting set up for exactly that. Let me check what it’s been doing so far.' },
      { kind: 'user', id: 't1', at: yesterday, trigger: 'Checking on Outbound Prospecting', text: '(Hero trigger: check on Outbound Prospecting)' },
      { kind: 'text', id: 'a2', done: true, text: 'Here’s where things stand. Outbound Prospecting is mostly doing LinkedIn right now: it finds US home service owners and industry peers, writes connection notes, and sends up to 20 requests a day. It isn’t doing cold email at all, and its prospect list ran out on Nov 25. The sends have also been shaky lately: only about 10 went out this week, and one invite went to the wrong person.\n\nSo yes, I can run cold email as its own track. I’ll brief Outbound Prospecting on who to target and what to say, check its drafts, and keep you posted on replies and booked calls. The one thing I need to know first is how the emails will actually go out.' },
      { kind: 'dot-setup', id: 'card', sent: true, answers: { 0: 'Yes, a tool like Instantly or Smartlead' },
        proposal: { cards: [{ kind: 'question', question: 'Do you have a cold email sending setup yet?', options: ['Yes, a tool like Instantly or Smartlead', 'Just my Gmail', 'Not yet'] }] } },
      { kind: 'text', id: 'a3', done: true, text: 'Nice, that makes this a lot easier. Which tool is it? Once I know, I’ll see if I can connect to it directly, so the drafts can go straight into your campaigns.' }
    ]
  }
  // Each dot is a real one with its own chat, so the sidebar's last words and unread dots are the real paths.
  const chats: Record<string, Chat> = { [chat.id]: chat }
  const dot = (id: string, name: string, look: Dot['look'], extra: Partial<Dot>, last?: { words: string; unread?: boolean }): Dot => {
    const chatId = id === 'ceo' ? chat.id : `dot_${id}`
    if (last) chats[chatId] = { ...chat, id: chatId, title: name, needsYou: !!last.unread, timeline: [{ kind: 'text', id: `${id}-last`, done: true, text: last.words }] }
    return { ...DOTS[0]!, id, name, look, status: 'idle', group: undefined, pinned: false, unread: false, hidden: false, setup: undefined,
      real: { chatId, dir: `/tmp/${id}`, setupDone: true, connectors: [], effort: 'medium' }, ...extra }
  }
  clearPreviewDots()
  seedDot(dot('morgan', 'Morgan', { color: 'white', shape: 'circle', character: 'owl' }, { pinned: true }, { words: 'Thursday’s dentist visit isn’t on your calendar yet: 10 Dec at 9:30. Want me to add it?' }))
  // dots-soft-think: Harbor and CEO at work, Morgan idle.
  const busy: Partial<Dot> = name === 'dots-soft-think' ? { status: 'working', doing: 'Working on it' } : {}
  seedDot(dot('harbor', 'Harbor Research', { color: 'pink', shape: 'circle', character: 'owl' }, { pinned: true, ...busy }, { words: 'Found 10 new suppliers this week. The reading list ran out on Nov 25.', unread: true }))
  seedDot(dot('ceo', 'CEO', { color: 'red', shape: 'circle', character: 'owl', body: 'star4' }, {
    pinned: true,
    ...(name === 'dots-soft-group' || name === 'dots-soft-think' ? { primary: true } : {}),
    ...busy
  }))
  if (name === 'dots-soft-think') chats['dot_ceo'] = { ...chat, running: true, timeline: [...chat.timeline, { kind: 'user', id: 'q-think', at: Date.now() - 2000, text: 'can you both look at the newsletter plan' }] }
  // The Content Bot is green; Helm has no green, so it is sky here.
  seedDot(dot('content', 'Content Bot', { color: 'sky', shape: 'circle', character: 'owl' }, { group: 'Agency' }, { words: 'Which Tuesday 3PM posts should go out first?', unread: true }))
  seedDot(dot('mats', 'Mats', { color: 'white', shape: 'circle', character: 'owl', body: 'tilted' }, {}, { words: 'Nice, that’s a fun one. Do you want it every week?' }))
  const grouped = name.startsWith('dots-soft-group')
  if (grouped) {
    // CEO made a group with Harbor Research (dot_group) after the user asked it to; both bots talk in it.
    const g = 'agency'
    setPreviewGroups([{ id: g, name: 'CEO + Outbound Prospecting', members: ['ceo', 'outbound'], createdAt: yesterday }])
    const got = (id: string, at: number, from: string, said: string): TimelineItem =>
      ({ kind: 'user', id, at, trigger: from === 'you' ? 'You in CEO + Outbound Prospecting' : 'CEO in CEO + Outbound Prospecting', text: `(Group message)\n\n${said}`, dotSource: { from, group: g, said } })
    const brief = 'Hey! The owner wants cold email as its own track, next to your LinkedIn work. Can you draft three short openers for US home service owners? I’ll check them before anything goes out.'
    chats['dot_ceo'] = { ...chat, timeline: [...chat.timeline,
      { kind: 'user', id: 'q9', at: yesterday + 30_000, text: 'message harbor research and create a group with him' },
      { kind: 'text', id: 'a9', done: true, text: 'Done. I made a group with Harbor Research and briefed it on the newsletter track. Its drafts will show up there.' },
      ...(name === 'dots-soft-group-live' ? [] : [
        got('cg1', yesterday + 90_000, 'you', 'nice. keep the openers under 50 words'),
        { kind: 'text' as const, id: 'cg1a', done: true, text: 'Got it. I’ll hold every draft to 50 words and send back anything longer.' }
      ])] }
    chats['dot_outbound'] = { ...chats['dot_outbound']!, timeline: [
      got('og0', yesterday + 40_000, 'ceo', brief),
      { kind: 'text', id: 'og0a', done: true, text: 'On it. Here are three to start:\n\n1. **Quick question about your busy season.** Most garden shops I read about run out of seeds in April. Want a 2-minute fix?\n2. **Saw your reviews.** 4.9 stars is rare. Do as many people visit as those reviews should bring in?\n3. **For owners, not office staff.** One idea to fill next month’s workshops. Worth a reply?' },
      ...(name === 'dots-soft-group-live' ? [] : [
        got('og1', yesterday + 90_000, 'you', 'nice. keep the openers under 50 words'),
        { kind: 'text' as const, id: 'og1a', done: true, text: 'All three are under 40 words already. I’ll keep it that way.' }
      ])] }
    openDotsView({ kind: 'group', id: g, members: name === 'dots-soft-group-members' })
  } else openDotsView({ kind: 'chat', id: 'ceo', panel: name === 'dots-soft-panel' ? 'activity' : name === 'dots-soft-library' ? 'memory' : null })
  return {
    backend: localFakeBackend(),
    initialState: {
      ...base,
      chats: { ...base.chats, ...chats },
      settings: { ...base.settings, profile: { ...base.settings.profile, name: 'Morgan Lee' }, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } }
    },
    run: async (ctl) => {
      if (name === 'dots-soft-think') {
        // A hidden window never has focus, so the bots would stand still: video only, act focused.
        document.hasFocus = () => true
        window.dispatchEvent(new Event('focus'))
      }
      await wait(900)
      if (name === 'dots-soft-group-live') {
        // The user writes in the group: both bots answer at the same time, each streaming its own reply.
        const said = 'who should we write to first?'
        const answers: Record<string, string> = {
          dot_ceo: 'Start with HVAC owners in Texas and Florida: busy season is close, and Outbound’s list already has 140 of them. I’ll check the first batch of drafts tonight.',
          dot_outbound: 'HVAC first. I have 140 owners with verified emails, so I can send the first 20 tomorrow morning and tell you who replies.'
        }
        const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
        window.__helmOnFrames = () => void (async () => {
          for (const id of Object.keys(answers)) ctl.dispatch({ type: 'chat/user-message', id, text: `(Group message)\n\n${said}`, trigger: 'You in CEO + Outbound Prospecting', dotSource: { from: 'you', group: 'agency', said } })
          // Both think first (the one status line, its bot morphing between them), then CEO answers, Outbound later.
          await wait(2600)
          const cut = (t: string) => { const out: string[] = []; for (let i = 0, n = 0; i < t.length; n++) { const k = 2 + ((n * 7) % 5); out.push(t.slice(i, i + k)); i += k } return out }
          const left = Object.fromEntries(Object.entries(answers).map(([id, t]) => [id, cut(t)]))
          for (let step = 0; Object.values(left).some((l) => l.length); step++) {
            for (const [id, l] of Object.entries(left)) {
              // Outbound starts a beat later: two bots, two clocks.
              if (id === 'dot_outbound' && step < 40) continue
              const p = l.shift()
              if (p) emit({ type: 'text-delta', chatId: id, messageId: `r-${id}`, text: p })
              else if (l.length === 0 && answers[id]) {
                emit({ type: 'message-done', chatId: id, messageId: `r-${id}`, text: answers[id]! })
                emit({ type: 'turn-done', chatId: id, reason: 'complete' })
                delete answers[id]
              }
            }
            await wait(40)
          }
          for (const id of Object.keys(answers)) {
            emit({ type: 'message-done', chatId: id, messageId: `r-${id}`, text: answers[id]! })
            emit({ type: 'turn-done', chatId: id, reason: 'complete' })
          }
        })()
        return
      }
      // The pointer, by events (a hidden window has no real one): React reads enter/leave from over/out.
      const el = (sel: string) => document.querySelector<HTMLElement>(sel)
      const away = () => el('[data-dots-view]')
      const move = (from: HTMLElement | null, to: HTMLElement | null) => {
        from?.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: to }))
        to?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: from }))
      }
      const morgan = el('[data-dots-pinned-dot="morgan"]')
      const ceo = el('[data-dots-pinned-dot="ceo"]')
      const row = el('[data-dots-row="content"]')
      if (name === 'dots-soft-hover') {
        move(away(), ceo)
        await wait(700)
      }
      if (name === 'dots-soft-row-track') {
        // A sidebar row (rows look and follow too): in at the bot, across the row to its end, back, out.
        const row = el('[data-dots-row="content"]')
        const r = row?.getBoundingClientRect()
        window.__helmOnFrames = () => void (async () => {
          await wait(300)
          if (!row || !r) return
          const at = (fx: number, fy: number) => ({ clientX: r.left + fx * r.width, clientY: r.top + fy * r.height, bubbles: true })
          away()?.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: row }))
          row.dispatchEvent(new PointerEvent('pointerover', { ...at(0.1, 0.5), relatedTarget: away() }))
          const steps: [number, number][] = [[0.1, 0.5], [0.25, 0.5], [0.4, 0.45], [0.55, 0.4], [0.7, 0.5], [0.85, 0.6], [0.97, 0.5], [0.8, 0.2], [0.6, 0.15], [0.4, 0.85], [0.2, 0.9], [0.05, 0.5]]
          for (const [x, y] of steps) {
            row.dispatchEvent(new PointerEvent('pointermove', at(x, y)))
            await wait(110)
          }
          move(row, away())
        })()
      }
      if (name === 'dots-soft-hover-motion') {
        window.__helmOnFrames = () => void (async () => {
          await wait(200)
          move(away(), morgan)
          await wait(1000)
          move(morgan, ceo)
          await wait(800)
          move(ceo, el('[data-dots-pinned-dot="outbound"]'))
          await wait(800)
          move(el('[data-dots-pinned-dot="outbound"]'), away())
          await wait(500)
          move(away(), row)
          await wait(500)
          move(row, away())
        })()
      }
    }
  }
}

/** A dot answering, streamed in token-sized pieces the way a model sends them (frame 1 = the user's message going
* out). */
function streamScenario(base: AppState): Scenario {
  const now = Date.now()
  const chat: Chat = {
    id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'deepseek', access: 'full', running: false,
    needsYou: false, createdAt: now - 7_200_000, updatedAt: now,
    timeline: EARLIER.slice(0, 1).flatMap(([q, a], i) => [
      { kind: 'user' as const, id: `q${i}`, at: now - 7_200_000 + i * 60_000, text: q },
      { kind: 'text' as const, id: `a${i}`, done: true, text: a }
    ])
  }
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'red', shape: 'circle', character: 'owl' },
    status: 'idle', doing: 'Waiting for your next message', real: { chatId: chat.id, dir: '/tmp/jeff', setupDone: true, connectors: [], effort: 'medium' } })
  openDotsView({ kind: 'chat', id: 'jeff', panel: null })
  const ANSWER = 'Sure. I checked the Visit page on a phone-sized screen: the winter hours fit on one line now, and the map loads below them. The booking button is still a little close to the footer, so I gave it more room. Want me to send Jess the preview link?'
  // Token-sized pieces: 2 to 6 characters, like a model's stream.
  const pieces: string[] = []
  for (let i = 0, n = 0; i < ANSWER.length; n++) {
    const size = 2 + ((n * 7) % 5)
    pieces.push(ANSWER.slice(i, i + size))
    i += size
  }
  return {
    backend: localFakeBackend(),
    initialState: {
      ...base,
      chats: { ...base.chats, [chat.id]: chat },
      settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } }
    },
    run: async (ctl) => {
      await wait(500)
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      window.__helmOnFrames = () => void (async () => {
        ctl.dispatch({ type: 'chat/user-message', id: chat.id, text: 'Can you check the Visit page on a phone too?' })
        await wait(400)
        for (const p of pieces) {
          emit({ type: 'text-delta', chatId: chat.id, messageId: 'reply', text: p })
          await wait(40)
        }
        emit({ type: 'message-done', chatId: chat.id, messageId: 'reply', text: ANSWER })
        emit({ type: 'turn-done', chatId: chat.id, reason: 'complete' })
      })()
    }
  }
}

/**
 * Jeff asks Ceo (dot_message: one quiet "Messaged Ceo" line, no card), Ceo's answer comes back into Jeff's chat as a
 * message from Ceo, and every "Ceo" Jeff writes is a chip that opens Ceo's chat.
 * `dots-approval-fold`: an email Jeff wants to send; the user clicks Send it and the card folds into "Sent" (061b).
 */
function talkScenario(name: string, base: AppState): Scenario {
  const now = Date.now()
  const jeff: Chat = {
    id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 3_600_000, updatedAt: now,
    timeline: [
      { kind: 'user', id: 'q0', at: now - 3_000_000, text: 'Morning! Anything I should know about today?' },
      { kind: 'text', id: 'a0', done: true, text: 'Morning. Two client emails came in overnight and the launch checklist is half done. Want me to start on the emails?' }
    ]
  }
  const real = (id: string, chatId: string) => ({ chatId, dir: `/tmp/${id}`, setupDone: true, connectors: [], effort: 'medium' })
  clearPreviewDots()
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'red', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true, real: real('jeff', jeff.id) })
  seedDot({ ...DOTS[0]!, id: 'ceo', name: 'Ceo', look: { color: 'pink', shape: 'circle', character: 'owl', body: 'star4' }, status: 'idle', pinned: true, real: real('ceo', 'dot_ceo') })
  openDotsView({ kind: 'chat', id: 'jeff', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [jeff.id]: jeff }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      await wait(600)
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      const say = async (messageId: string, text: string) => {
        for (let i = 0; i < text.length; i += 4) {
          emit({ type: 'text-delta', chatId: jeff.id, messageId, text: text.slice(i, i + 4) })
          await wait(30)
        }
        emit({ type: 'message-done', chatId: jeff.id, messageId, text })
      }
      if (name === 'dots-approval-fold') {
        ctl.dispatch({ type: 'chat/user-message', id: jeff.id, text: 'Yes, reply to Jess about the invoice.' })
        await wait(200)
        emit({ type: 'approval-request', chatId: jeff.id, requestId: 'ap1', kind: 'other', title: 'Send an email to Jess', detail: 'To: jess@brightside.example\nSubject: Your invoice\n\nHi Jess, the invoice for November is attached. Thanks!' })
        window.__helmOnFrames = () => void (async () => {
          await wait(700)
          document.querySelector<HTMLElement>('[data-choice-option="0"]')?.click()
        })()
        return
      }
      window.__helmOnFrames = () => void (async () => {
        ctl.dispatch({ type: 'chat/user-message', id: jeff.id, text: 'ask the ceo bot if the launch plan is ready' })
        await wait(300)
        emit({ type: 'tool-start', chatId: jeff.id, id: 't1', kind: 'other', title: 'Messaged Ceo', tool: 'mcp__helm-browser__dot_message' })
        await wait(250)
        emit({ type: 'tool-end', chatId: jeff.id, id: 't1', ok: true })
        await say('m1', 'I asked Ceo. Its answer comes back here in a moment.')
        emit({ type: 'turn-done', chatId: jeff.id, reason: 'complete' })
        await wait(900)
        const said = 'Yes. The launch plan is ready in notes/plan.md: copy is done, the pricing page goes live Thursday.'
        ctl.dispatch({ type: 'chat/user-message', id: jeff.id, text: `(Message from Ceo, another of the user’s Heroes: its reply to your message.)\n\n${said}`, trigger: 'Reply from Ceo', dotSource: { from: 'ceo', said } })
        await wait(300)
        await say('m2', 'Ceo says the launch plan is ready: copy is done and the pricing page goes live Thursday. Want me to ask Ceo bot for the full plan?')
        emit({ type: 'turn-done', chatId: jeff.id, reason: 'complete' })
      })()
    }
  }
}

/**
 * A dot needs the user mid-task: its message shows its computer live (LiveScreen),
 * Take control grows the screen to the whole window, Give back hands it back and the dot carries on.
 */
function takeoverScenario(base: AppState): Scenario {
  const now = Date.now()
  // A real-length chat before (after Give back the chat stood on the user's message with empty space under it): the user sends the request live, so the turn keeps its room the way it does for the user.
  const history: Chat['timeline'] = []
  const qs = ['What is on today?', 'Any replies from the leads?', 'Draft a follow-up for the Austin one', 'Make it shorter', 'Send it']
  const as = ['Two calls and the launch checklist. The checklist is nearly done.', 'Three replies. Two want a call next week, one said not now.', 'Here is a short follow-up that thanks them and offers two times on Tuesday.', 'Done: three lines, one question, both times kept.', 'Sent. I will watch for a reply and tell you when it lands.']
  qs.forEach((q, i) => {
    history.push({ kind: 'user', id: `h${i}`, at: now - 3_600_000 + i * 60_000, text: q })
    history.push({ kind: 'text', id: `ha${i}`, done: true, text: as[i]! })
  })
  const chat: Chat = { id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 3_600_000, updatedAt: now, timeline: history }
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'red', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true,
    real: { chatId: chat.id, dir: '/tmp/jeff', setupDone: true, connectors: [], effort: 'medium' } })
  openDotsView({ kind: 'chat', id: 'jeff', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      const jpeg = new Uint8Array(await (await fetch(START_PAGE)).arrayBuffer())
      const fake = previewScreen(jpeg)
      setPreviewDotsRemote({ ...fake, onThumb: (l) => { const t = setInterval(() => l({ dot: 'jeff', jpeg } as never), 250); return () => clearInterval(t) } })
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      await wait(500)
      // The user asks; Jeff starts, then needs the user on its computer.
      ctl.dispatch({ type: 'chat/user-message', id: chat.id, text: 'Check my Gmail for the invoice from Oak & Ember.' })
      await wait(300)
      emit({ type: 'message-done', chatId: chat.id, messageId: 'a0', text: 'Opening Gmail on my computer now.' })
      emit({ type: 'approval-request', chatId: chat.id, requestId: 'r1', kind: 'other', title: 'Log in to Gmail', heading: 'Jeff needs you', takeover: true })
      await wait(900)
      window.__helmOnFrames = () => void (async () => {
        await wait(700)
        document.querySelector<HTMLElement>('[data-dot-live-screen]')?.click()
        await wait(1600)
        document.querySelector<HTMLElement>('[data-screen-done]')?.click()
        // What main answers once the dot hears "carry on" (the fake backend has no dot to hear it).
        emit({ type: 'approval-done', chatId: chat.id, requestId: 'r1', allowed: true })
        await wait(400)
        emit({ type: 'text-delta', chatId: chat.id, messageId: 'a1', text: 'Thanks, carrying on. ' })
        await wait(600)
        emit({ type: 'message-done', chatId: chat.id, messageId: 'a1', text: 'Thanks, carrying on. I found the Oak & Ember invoice: $1,240, due Friday.' })
        emit({ type: 'turn-done', chatId: chat.id, reason: 'complete' })
      })()
    }
  }
}

/**
 * A dot sets up a team: "set me up a cold email team" -> Ceo makes two dots and a group with its
 * tools (no approval), a card for each in its chat (face, Open, Undo), the sidebar fills in as they are made.
 */
/** The user's Jeff chat after an auto-compact: the divider lands right above the user's new message, which scrolls to the top under the floating
* name pill. */
function compactedTopScenario(base: AppState): Scenario {
  const now = Date.now()
  const history: Chat['timeline'] = []
  for (let i = 0; i < 6; i++) {
    history.push({ kind: 'user', id: `q${i}`, at: now - 3_600_000 + i * 60_000, text: ['What is on today?', 'Any replies from the leads?', 'Draft a follow-up for the Austin one', 'Make it shorter', 'Send it', 'What next?'][i]! })
    history.push({ kind: 'text', id: `a${i}`, done: true, text: ['Two calls and the launch checklist. The checklist is nearly done.', 'Three replies. Two want a call next week, one said not now.', 'Here is a short follow-up that thanks them and offers two times on Tuesday.', 'Done: three lines, one question, both times kept.', 'Sent. I will watch for a reply and tell you when it lands.', 'The launch checklist. I can finish it in about ten minutes.'][i]! })
  }
  const chat: Chat = { id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 7_200_000, updatedAt: now, timeline: history, autoCompact: true }
  clearPreviewDots()
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'pink', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true,
    real: { chatId: chat.id, dir: '/tmp/jeff', setupDone: true, connectors: [], effort: 'medium' } })
  openDotsView({ kind: 'chat', id: 'jeff', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      await wait(500)
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      // Auto-compact runs before the user's queued message goes out: the divider first, then the user's words.
      emit({ type: 'compacted', chatId: chat.id, tokensBefore: 126_000, tokensAfter: 4_100 })
      ctl.dispatch({ type: 'chat/user-message', id: chat.id, text: 'Can you make me a new bot that finds leads?' })
      await wait(300)
      emit({ type: 'message-done', chatId: chat.id, messageId: 'r1', text: 'Sure. What should it look for, and how many a day?' })
      emit({ type: 'turn-done', chatId: chat.id, reason: 'complete' })
      await wait(700)
    }
  }
}

/** A first message in loose words: "hi can u make me a bot". Jeff asks what it should do, then its name (ideas to tap), and makes it only
* then. */
function askFirstScenario(base: AppState): Scenario {
  const now = Date.now()
  const chat: Chat = {
    id: 'dot_jeff', projectId: null, title: 'Jeff', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 3_600_000, updatedAt: now,
    timeline: [
      { kind: 'user', id: 'q0', at: now - 3_000_000, text: 'yolo, what is on today?' },
      { kind: 'text', id: 'a0', done: true, text: 'Two calls and the launch checklist.' }
    ]
  }
  const real = (id: string) => ({ chatId: `dot_${id}`, dir: `/tmp/${id}`, setupDone: true, connectors: [], effort: 'medium' })
  clearPreviewDots()
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'pink', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true, real: real('jeff') })
  openDotsView({ kind: 'chat', id: 'jeff', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      await wait(600)
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      const say = async (messageId: string, text: string) => {
        for (let i = 0; i < text.length; i += 4) {
          emit({ type: 'text-delta', chatId: chat.id, messageId, text: text.slice(i, i + 4) })
          await wait(25)
        }
        emit({ type: 'message-done', chatId: chat.id, messageId, text })
      }
      const ask = async (id: string, question: string, options: string[]) => {
        emit({ type: 'dot-setup', chatId: chat.id, id, proposal: { cards: [{ kind: 'question', question, options }] } })
        emit({ type: 'turn-done', chatId: chat.id, reason: 'complete' })
      }
      const answer = async (id: string, text: string) => {
        ctl.dispatch({ type: 'chat/dot-setup-answer', id: chat.id, itemId: id, index: 0, answer: text, sent: true })
        ctl.dispatch({ type: 'chat/user-message', id: chat.id, text })
        await wait(500)
      }
      const play = async () => {
        ctl.dispatch({ type: 'chat/user-message', id: chat.id, text: 'hi can u make me a bot' })
        await wait(500)
        await say('a1', 'Happy to. First, what should it do for you?')
        await ask('job', 'What should the new bot do?', ['Find leads for you', 'Answer customer emails', 'Post on your socials'])
        await wait(1800)
        await answer('job', 'Find leads for you')
        await say('a2', 'Nice. What should we call it?')
        await ask('name', 'What should we call it?', ['Scout', 'Lead Finder', 'Hunter'])
        await wait(1800)
        await answer('name', 'Scout')
        emit({ type: 'tool-start', chatId: chat.id, id: 't1', kind: 'other', title: 'Created Scout', tool: 'mcp__helm-browser__dot_create' })
        await wait(350)
        seedDot({ ...DOTS[0]!, id: 'scout', name: 'Scout', look: { color: 'sky', shape: 'circle', character: 'owl', body: 'star4' } as Dot['look'], status: 'idle', doing: 'Set up by Jeff', real: real('scout') })
        emit({ type: 'tool-end', chatId: chat.id, id: 't1', ok: true })
        emit({ type: 'dot-made', chatId: chat.id, id: 'm1', made: { kind: 'dot', id: 'scout', name: 'Scout', look: { color: 'sky', shape: 'circle', body: 'star4' }, undo: { remove: 'scout' } } })
        await wait(400)
        await say('a3', 'Done. Scout finds leads for you and is in your sidebar now.')
        emit({ type: 'turn-done', chatId: chat.id, reason: 'complete' })
      }
      // Recorded with --frames: frame 1 = the user's message.
      window.__helmOnFrames = () => void play()
    }
  }
}

/** memory: saves, a fix and a shared fact, and the panel where the user sees them. */
function memoryScenario(base: AppState, panel: boolean): Scenario {
  const now = Date.now()
  const day = 86_400_000
  const chat: Chat = {
    id: 'dot_iris-memory', projectId: null, title: 'Iris', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 3 * day, updatedAt: now,
    timeline: [
      { kind: 'user', id: 'q1', at: now - 600_000, text: 'Remember that I’m out on Fridays.' },
      { kind: 'dot-memory', id: 'r1', saved: { action: 'saved', label: 'Out on Fridays' } },
      { kind: 'text', id: 'a1', done: true, text: 'Got it. I’ll keep Fridays clear when I book anything for you.' },
      { kind: 'user', id: 'q2', at: now - 300_000, text: 'That’s wrong, it’s Thursdays. And I moved to Vancouver.' },
      { kind: 'dot-memory', id: 'r2', saved: { action: 'updated', label: 'Day off' } },
      { kind: 'dot-memory', id: 'r3', saved: { action: 'updated', label: 'Location', shared: true } },
      { kind: 'text', id: 'a2', done: true, text: 'Fixed: Thursdays are your day off now. Your other Heroes know you’re in Vancouver too, so times will be in Pacific.' },
      { kind: 'user', id: 'q3', at: now - 60_000, text: 'Forget that I’m on the launch team.' },
      { kind: 'dot-memory', id: 'r4', saved: { action: 'forgot', label: 'Launch team' } },
      { kind: 'text', id: 'a3', done: true, text: 'Done, that’s gone from my memory.' }
    ]
  }
  const ago = (ms: number) => (ms < day ? 'Today' : `${Math.round(ms / day)} days ago`)
  const note = (file: string, title: string, text: string, ms: number, more: Partial<Dot['notes'][number]> = {}) =>
    ({ id: file, file, title, text, by: 'dot' as const, updated: ago(ms), ...more })
  clearPreviewDots()
  seedDot({
    ...DOTS[0]!, id: 'iris-memory', name: 'Iris', look: { color: 'lavender', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true,
    real: { chatId: 'dot_iris-memory', dir: '/tmp/iris-memory', setupDone: true, connectors: [], effort: 'medium' },
    notes: [
      note('instructions.md', 'Job', 'Run my week: calendar, bookings and reminders.', 3 * day),
      note('memory/about/name', 'Name', 'Morgan', 3 * day, { savedBy: 'Iris' }),
      note('memory/about/tz', 'Time zone', 'America/Vancouver (Pacific)', 0, { savedBy: 'Iris', previously: 'America/Toronto (until today)' }),
      note('memory/about/loc', 'Location', 'Vancouver', 0, { savedBy: 'Iris', previously: 'Toronto (until today)' }),
      note('memory/purpose/job', 'Job', 'Run my week: calendar, bookings and reminders.', 3 * day),
      note('memory/preferences/day', 'Day off', 'I’m out on Thursdays.', 0, { previously: 'I’m out on Fridays. (until today)' }),
      note('memory/preferences/ask', 'Ask before emailing', 'Always ask before sending an email.', 2 * day),
      note('memory/open/jess', 'Jess', 'Waiting for Jess to send the deck.', day),
      note('memory/work/w1', 'Booked the dentist', 'Dr. Lee, Tuesday 10:00 · confirmation in Gmail', day),
      note('memory/facts/gym', 'Gym price', 'The gym costs $45 a month.', 2 * day, { changes: true })
    ]
  })
  openDotsView(panel ? { kind: 'chat', id: 'iris-memory', panel: 'memory', note: 'memory/preferences/day' } : { kind: 'chat', id: 'iris-memory', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } }
  }
}

function teamScenario(base: AppState): Scenario {
  const now = Date.now()
  const chat: Chat = {
    id: 'dot_ceo', projectId: null, title: 'Ceo', brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 3_600_000, updatedAt: now,
    timeline: [
      { kind: 'user', id: 'q0', at: now - 3_000_000, text: 'Morning. Anything new?' },
      { kind: 'text', id: 'a0', done: true, text: 'Morning. Nothing urgent: the launch checklist is on track.' }
    ]
  }
  const real = (id: string) => ({ chatId: `dot_${id}`, dir: `/tmp/${id}`, setupDone: true, connectors: [], effort: 'medium' })
  clearPreviewDots()
  seedDot({ ...DOTS[0]!, id: 'morgan', name: 'Morgan', look: { color: 'white', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true, real: real('morgan') })
  seedDot({ ...DOTS[0]!, id: 'ceo', name: 'Ceo', look: { color: 'red', shape: 'circle', character: 'owl', body: 'star4' }, status: 'idle', pinned: true, real: real('ceo') })
  openDotsView({ kind: 'chat', id: 'ceo', panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chat.id]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      await wait(600)
      const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
      const say = async (messageId: string, text: string) => {
        for (let i = 0; i < text.length; i += 4) {
          emit({ type: 'text-delta', chatId: chat.id, messageId, text: text.slice(i, i + 4) })
          await wait(25)
        }
        emit({ type: 'message-done', chatId: chat.id, messageId, text })
      }
      const make = async (n: number, id: string, name: string, color: string, body: string) => {
        emit({ type: 'tool-start', chatId: chat.id, id: `t${n}`, kind: 'other', title: `Created ${name}`, tool: 'mcp__helm-browser__dot_create' })
        await wait(350)
        seedDot({ ...DOTS[0]!, id, name, look: { color, shape: 'circle', character: 'owl', body } as Dot['look'], status: 'idle', doing: 'Set up by Ceo', group: 'Cold email', real: real(id) })
        emit({ type: 'tool-end', chatId: chat.id, id: `t${n}`, ok: true })
        emit({ type: 'dot-made', chatId: chat.id, id: `m${n}`, made: { kind: 'dot', id, name, look: { color, shape: 'circle', body }, undo: { remove: id } } })
        await wait(500)
      }
      window.__helmOnFrames = () => void (async () => {
        ctl.dispatch({ type: 'chat/user-message', id: chat.id, text: 'set me up a cold email team' })
        await wait(400)
        await say('a1', 'On it. I’ll make a lead finder and a writer, and put us in a group.')
        await make(1, 'leads', 'Lead Finder', 'sky', 'circle')
        await make(2, 'writer', 'Email Writer', 'lavender', 'cloud')
        emit({ type: 'tool-start', chatId: chat.id, id: 't3', kind: 'other', title: 'Made the group Cold email team', tool: 'mcp__helm-browser__dot_group_create' })
        await wait(300)
        setPreviewGroups([{ id: 'team', name: 'Cold email team', members: ['ceo', 'leads', 'writer'], createdAt: Date.now() }])
        emit({ type: 'tool-end', chatId: chat.id, id: 't3', ok: true })
        emit({ type: 'dot-made', chatId: chat.id, id: 'm3', made: { kind: 'group', id: 'team', name: 'Cold email team', members: ['Ceo', 'Lead Finder', 'Email Writer'], undo: { removeGroup: 'team' } } })
        await wait(400)
        await say('a2', 'Done. Lead Finder looks for 20 HVAC owners a day, Email Writer drafts the openers, and the three of us talk in Cold email team.')
        emit({ type: 'turn-done', chatId: chat.id, reason: 'complete' })
      })()
    }
  }
}

const introChat = (bot: MarketBot): Chat => {
  const now = Date.now()
  return { id: dotChatId(bot.id), projectId: null, title: bot.name, brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now, updatedAt: now, timeline: [] }
}

/** A ready-made bot's first turn in its new chat: who it is and its first getting-started question. */
async function playIntro(ctl: Controller, bot: MarketBot, text: string, motion: boolean): Promise<void> {
  const chatId = dotChatId(bot.id)
  const emit = (event: EngineEvent) => ctl.dispatch({ type: 'chat/engine-event', event })
  // What the window sends a new marketplace bot (addMarketBot -> runner.send), quiet in the chat.
  ctl.dispatch({ type: 'chat/user-message', id: chatId, text: marketKickoff(bot), trigger: `${bot.name} is setting up` })
  await wait(motion ? 900 : 100)
  for (let i = 0; i < text.length; i += 4) {
    emit({ type: 'text-delta', chatId, messageId: 'a1', text: text.slice(i, i + 4) })
    await wait(motion ? 28 : 0)
  }
  emit({ type: 'message-done', chatId, messageId: 'a1', text })
  const q = bot.questions[0]!
  emit({ type: 'dot-setup', chatId, id: 'q1', proposal: { cards: [{ kind: 'question', question: q.question, options: [...q.options] }] } })
  emit({ type: 'turn-done', chatId, reason: 'complete' })
}

/**
 * The Bot Marketplace's Add: tap Add on Lead Finder, its chat opens and it asks its first
 * getting-started question. The still plays it at once; `-motion` starts on the frame capture (frame 1 = the page).
 */
function marketAddScenario(base: AppState, motion: boolean): Scenario {
  const bot = marketBot('lead-finder')!
  const chatId = dotChatId(bot.id)
  const chat = introChat(bot)
  const real = (id: string) => ({ chatId: `dot_${id}`, dir: `/tmp/${id}`, setupDone: true, connectors: [], effort: 'medium' })
  clearPreviewDots()
  seedDot({ ...DOTS[0]!, id: 'jeff', name: 'Jeff', look: { color: 'pink', shape: 'circle', character: 'owl' }, status: 'idle', pinned: true, real: real('jeff') })
  openDotsView({ kind: 'market' })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chatId]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      const play = async () => {
        await wait(motion ? 900 : 300)
        const add = document.querySelector<HTMLElement>(`[data-market-add="${bot.id}"]`)
        add?.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }))
        await wait(motion ? 450 : 0)
        add?.click()
        await wait(motion ? 500 : 200)
        await playIntro(ctl, bot, `Hi, I’m ${bot.name}. I build your list of people to sell to, checked and ready to contact. A few quick questions first, then I start.`, motion)
      }
      if (motion) (window as unknown as { __helmOnFrames?: () => void }).__helmOnFrames = () => void play()
      else await play()
    }
  }
}

/**
 * Answering a marketplace bot's first card: the real click path. The user's picks go out as
 * the user's message through the dot runner (sendToDot) and the turn starts on the fake engine; the view must land on
 * the user's answer and the bot's working line, never on empty space. The finished first turn keeps its intro above
 * the card.
 */
function cardAnswerScenario(base: AppState, click: boolean): Scenario {
  const bot = marketBot('researcher')!
  const chatId = dotChatId(bot.id)
  const now = Date.now()
  const q = bot.questions[0]!
  const chat: Chat = {
    id: chatId, projectId: null, title: bot.name, brain: 'claude', access: 'full', running: false, needsYou: false, createdAt: now - 120_000, updatedAt: now,
    timeline: [
      { kind: 'user', id: 'k0', at: now - 60_000, text: marketKickoff(bot), trigger: `${bot.name} is setting up` },
      { kind: 'tools', id: 't0', steps: [{ id: 's0', kind: 'read', title: 'Read its playbook', status: 'done', tool: 'mcp__helm-browser__dot_note' }] },
      { kind: 'text', id: 'a0', done: true, text: `Hi, I’m ${bot.name}. I dig into a question on the web and bring back a short brief where every fact has its source. A few quick questions first, then I start.` },
      { kind: 'tools', id: 't1', steps: [{ id: 's1', kind: 'other', title: 'Asked you a question', status: 'done', tool: 'mcp__helm-browser__dot_setup' }] },
      { kind: 'dot-setup', id: 'q1', proposal: { cards: [{ kind: 'question', question: q.question, options: [...q.options], ...(q.multi ? { multi: true } : {}) }] } },
      { kind: 'text', id: 'a1', done: true, text: 'I sent you a question card: pick as many topics as fit, then I’ll ask the next one.' },
      // Saved by a build before the fix: Code's save-point note, never for a dot.
      { kind: 'changes', id: 'c0', files: [], saved: false, note: 'No save point: this folder is not a git repo, so Tinihero cannot undo its changes.' },
      { kind: 'worked', id: 'w0', ms: 7000 }
    ] as TimelineItem[]
  }
  const real = { chatId, dir: `/tmp/${bot.id}`, setupDone: false, connectors: [], effort: 'medium' }
  clearPreviewDots()
  seedDot({ ...DOTS[0]!, id: bot.id, name: bot.name, look: { color: bot.look.color, shape: 'circle', body: bot.look.body } as Dot['look'], role: bot.role, status: 'idle', doing: 'Setting up', market: bot.id, real })
  openDotsView({ kind: 'chat', id: bot.id, panel: null })
  return {
    backend: localFakeBackend(),
    initialState: { ...base, chats: { ...base.chats, [chatId]: chat }, settings: { ...base.settings, appearance: { ...base.settings.appearance, layout: 'codex', desktopMode: 'dots' } } },
    run: async (ctl) => {
      await wait(800)
      // The dot exists for sendToDot (no main involved), and its runner sends like the window's bridge.
      setRealDots([{ id: bot.id, name: bot.name, look: { color: bot.look.color, shape: 'circle', body: bot.look.body }, role: bot.role, brain: 'claude', model: 'sonnet', effort: 'medium', dir: real.dir, setupDone: false, connectors: [], market: bot.id, createdAt: now, updatedAt: now, schedules: [], watchState: {} } as unknown as Parameters<typeof setRealDots>[0][number]])
      registerDotRunner({ send: (_v, text) => void ctl.send(text, undefined, { chatId }) })
      if (!click) return
      const pick = (i: number) => document.querySelector<HTMLElement>(`[data-dot-choice] [data-choice-option="${i}"]`)?.click()
      pick(0)
      await wait(150)
      pick(1)
      await wait(150)
      document.querySelector<HTMLElement>('[data-dot-choice] [data-choice-done]')?.click()
      await wait(1500)
    }
  }
}
