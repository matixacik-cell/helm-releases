/**
 * Dots, design preview: the FAKE dots, their chats, asks, notes and triggers that the
 * screens are drawn from. Nothing here runs or is saved. When the dot runner lands these shapes come from main
 * instead.
 *
 * A dot = a helper with its own character, name, instructions, AI, apps and triggers.
 * It works on its own and asks the user only before it sends, posts or spends.
 */
import type { DotInitiative } from '@shared/dots'
import type { AvatarLook } from '@shared/avatar'
import type { AccessMode, BrainId } from '@shared/engine'
import type { Chat, TimelineItem, ToolStep } from '../../types'
import { setupTimeline, type DotSetup } from './setup'
import { thisComputer } from '../../lib/platform'

/** `setup` = just made, still asking the user about its job (setup.ts). */
export type DotStatus = 'working' | 'idle' | 'waiting' | 'setup'

/** An app a dot may use. `brand` = a mark in features/connectors/marks.ts or one of ours below. */
export interface DotApp {
  id: string
  name: string
  /** What it lets the dot do, in one line. */
  does: string
  brand: string
  account?: string
}

export type TriggerKind = 'schedule' | 'email' | 'github' | 'site'

export interface DotTrigger {
  id: string
  kind: TriggerKind
  /** What it does when it fires ("Check the inbox"). */
  title: string
  /** When ("Every weekday at 8:00", "New email from a client"). */
  when: string
  /** The fine print: filters, the repo, the address. */
  detail?: string
  on: boolean
  /** Next run (schedules) or "Watching" (events). */
  next?: string
  last?: string
  /** A real watcher: minutes between checks (the user can change it). */
  restoreTimer?: string
  every?: number
}

export interface DotNote {
  id: string
  file: string
  title: string
  text: string
  /** Who wrote the last change: the dot learned it, or the user edited it. */
  by: 'dot' | 'you'
  updated: string
  /** Memory entries: the line this one replaced. */
  previously?: string
  /** Memory entries: a value that changes, shown with its date. */
  changes?: boolean
  /** Owner profile entries: which Dot saved it. */
  savedBy?: string
}

/** Something the dot waits on the user for: only sending, posting or spending. */
export interface DotAsk {
  id: string
  dotId: string
  kind: 'email' | 'post' | 'spend'
  /** "Send an email to Jess Marlow". */
  title: string
  to: string
  subject: string
  body: string
  at: string
  state: 'waiting' | 'sent' | 'denied'
}

export interface DotRun {
  id: string
  at: string
  trigger: string
  result: string
  took: string
  ok: boolean
}

export interface Dot {
  id: string
  name: string
  look: AvatarLook
  /** One line: its job. */
  role: string
  instructions: string
  brain: BrainId
  model: string
  /** The model's name as shown (fake data: no brain setup needed to draw it). */
  modelLabel: string
  status: DotStatus
  /** What it is doing now / what it waits on / when it starts next. */
  doing: string
  apps: string[]
  triggers: DotTrigger[]
  notes: DotNote[]
  runs: DotRun[]
  /** Where it runs today. */
  computer: { where: string; state: 'awake' | 'asleep'; showing: string }
  /** Set while a new dot is still interviewing the user (setup.ts); gone once it is set up. */
  setup?: DotSetup
  /** Pinned: big at the top of the Dots home; the phone shows the same. */
  primary?: true
  initiative?: DotInitiative[]
  pinned?: boolean
  /** Its sidebar section; none = Unassigned. */
  group?: string
  /** Hidden from the sidebar ("Hide from sidebar"); search still finds it. */
  hidden?: boolean
  /** The preview's "Mark as unread" (a real dot's lives on its chat: needsYou). */
  unread?: boolean
  /** A real dot (main's, real.ts): its chat and folder. Missing = the preview's fake dots. */
  real?: { chatId: string; dir: string; setupDone: boolean; connectors: string[]; effort: string }
  /** Added from the Bot Marketplace (its id): the page shows Open instead of Add. */
  market?: string
}

/** The apps dots can be given (Gmail, GitHub...). Gmail and Calendar marks live in DotAppTile. */
export const DOT_APPS: DotApp[] = [
  { id: 'gmail', name: 'Gmail', does: 'Read your inbox and write drafts. Sending asks you first.', brand: 'gmail', account: 'me@northline.example' },
  { id: 'github', name: 'GitHub', does: 'Read issues, open pull requests, push to your repos.', brand: 'github', account: 'northline-studio' },
  { id: 'calendar', name: 'Google Calendar', does: 'See your day and suggest times. Invites ask you first.', brand: 'calendar', account: 'me@northline.example' },
  { id: 'vercel', name: 'Vercel', does: 'See deploys and logs, roll back a broken one.', brand: 'vercel' },
  { id: 'stripe', name: 'Stripe', does: 'Read payments and invoices. Charging anyone asks you first.', brand: 'stripe' },
  { id: 'supabase', name: 'Supabase', does: 'Read and change your project’s database.', brand: 'supabase' }
]

const H = 60 * 60 * 1000
/** The preview's clock: live timers (the running step, the screenshot's time) count from now. */
export const NOW = Date.now()

const step = (id: string, kind: ToolStep['kind'], title: string, detail?: string, status: ToolStep['status'] = 'ok', at = NOW - H): ToolStep => ({
  id,
  kind,
  title,
  status,
  ...(detail ? { detail } : {}),
  startedAt: at,
  ...(status === 'running' ? {} : { endedAt: at + 4000 })
})

export const DOTS: Dot[] = [
  {
    id: 'iris',
    name: 'Iris',
    group: 'Agency',
    look: { color: 'purple', shape: 'flower', extra: 'glasses', character: 'owl', body: 'splat' },
    role: 'Answers client emails and makes small site changes',
    instructions:
      'You look after my studio’s client inbox.\n\nWhen a client asks for a change to their site, make the change, check it on a phone-sized screen, then draft a short reply in my voice: friendly, no fluff, sign off with my first name.\n\nNever send anything without asking me. Small text and hours changes you can push straight to the site.',
    brain: 'cli',
    model: 'chatgpt/gpt-6.2-sol',
    modelLabel: 'GPT-6.2 Sol',
    status: 'waiting',
    doing: 'Send an email to Jess Marlow?',
    apps: ['gmail', 'github', 'vercel'],
    triggers: [
      { id: 't1', kind: 'email', title: 'Handle the change and draft a reply', when: 'New email from a client', detail: 'From oakandember.example, brightside.example, northline.example', on: true, next: 'Watching', last: 'Today 9:12' },
      { id: 't2', kind: 'schedule', title: 'Sum up what clients asked for this week', when: 'Fridays at 16:00', on: true, next: 'Tomorrow 16:00', last: 'Fri 16:00' }
    ],
    notes: [
      {
        id: 'n1',
        file: 'clients.md',
        title: 'Clients',
        by: 'dot',
        updated: 'Today 9:31',
        text: '# Clients\n\n- **Oak & Ember** (Jess Marlow, jess@oakandember.example). Repo northline-studio/oak-and-ember. Hours live in the footer and on /visit.\n- **Brightside** (Dana). The first client. Prefers a call for anything bigger than text.\n- **Northline Studio** (Priya). Wants every change on a preview link first.'
      },
      {
        id: 'n2',
        file: 'how-i-write.md',
        title: 'How I write',
        by: 'you',
        updated: 'Mon 18:02',
        text: '# How I write\n\nShort. First name, no "I hope this finds you well". Says what changed and where to look. Signs off with a first name.'
      },
      {
        id: 'n3',
        file: 'site-rules.md',
        title: 'Site rules',
        by: 'dot',
        updated: 'Tue 11:40',
        text: '# Site rules\n\nCheck every change at phone width before calling it done. Never touch pricing pages without asking.'
      }
    ],
    runs: [
      { id: 'r1', at: 'Today 9:12', trigger: 'New email from Jess Marlow', result: 'Hours updated, reply waiting for you', took: '3m 41s', ok: true },
      { id: 'r2', at: 'Tue 14:03', trigger: 'New email from Priya', result: 'Preview link sent after your OK', took: '6m 12s', ok: true },
      { id: 'r3', at: 'Fri 16:00', trigger: 'Fridays at 16:00', result: 'Weekly summary: 4 requests, all done', took: '1m 05s', ok: true }
    ],
    computer: { where: thisComputer(), state: 'awake', showing: 'oakandember.example in Chrome' }
  },
  {
    id: 'bolt',
    name: 'Bolt',
    group: 'Agency',
    look: { color: 'sky', shape: 'star4', extra: 'headphones', character: 'helmbot', body: 'star4' },
    role: 'Keeps brightside.example up and fixes it when it breaks',
    instructions:
      'Watch brightside.example. When it goes down or a check fails, find out why, fix it in the repo, push, and confirm it is back.\n\nYou may merge your own fix if the checks pass. Tell me what broke in two lines.',
    brain: 'claude',
    model: 'opus',
    modelLabel: 'Claude Opus 5.6',
    status: 'working',
    doing: 'Fixing the contact form on brightside.example',
    apps: ['github', 'vercel', 'supabase'],
    triggers: [
      { id: 't1', kind: 'site', title: 'Find the cause and fix it', when: 'brightside.example goes down', detail: 'Checked every 5 minutes', on: true, next: 'Watching', last: 'Today 10:41' },
      { id: 't2', kind: 'github', title: 'Look into it and open a fix', when: 'New issue in brightside-site', detail: 'northline-studio/brightside-site', on: true, next: 'Watching', last: 'Mon 13:20' },
      { id: 't3', kind: 'schedule', title: 'Update packages and run the tests', when: 'Mondays at 7:00', on: false, next: 'Paused', last: 'Nov 24' }
    ],
    notes: [
      {
        id: 'n1',
        file: 'brightside-site.md',
        title: 'brightside-site',
        by: 'dot',
        updated: 'Today 10:44',
        text: '# brightside-site\n\nNext.js on Vercel. The contact form posts to /api/contact, which needs RESEND_KEY in Vercel. Deploys from main.'
      },
      { id: 'n2', file: 'past-outages.md', title: 'Past outages', by: 'dot', updated: 'Nov 28', text: '# Past outages\n\n- Nov 28: an expired domain record. Fixed in Cloudflare by hand.' }
    ],
    runs: [
      { id: 'r1', at: 'Today 10:41', trigger: 'brightside.example went down', result: 'Working on it', took: '2m 50s', ok: true },
      { id: 'r2', at: 'Mon 13:20', trigger: 'Issue #41: footer link broken', result: 'Fixed in PR #42, merged', took: '4m 18s', ok: true }
    ],
    computer: { where: thisComputer(), state: 'awake', showing: 'A terminal in brightside-site' }
  },
  {
    id: 'scout',
    name: 'Scout',
    look: { color: 'lavender', shape: 'clover', extra: 'beret', character: 'dragon' },
    role: 'Finds local businesses with old websites',
    instructions: 'Every weekday morning, find 10 local businesses in Ottawa whose sites look older than 2018. Add them to the leads sheet with a one-line reason.',
    brain: 'deepseek',
    model: 'DeepSeek-V4.1-Flash',
    modelLabel: 'DeepSeek V4.1 Flash',
    status: 'idle',
    doing: 'Next run tomorrow at 8:00',
    apps: ['gmail'],
    triggers: [{ id: 't1', kind: 'schedule', title: 'Find 10 new leads', when: 'Weekdays at 8:00', on: true, next: 'Tomorrow 8:00', last: 'Today 8:00' }],
    notes: [{ id: 'n1', file: 'what-counts.md', title: 'What counts as a lead', by: 'you', updated: 'Nov 30', text: '# What counts as a lead\n\nNo phone-only sites, no chains. A site with no phone layout counts double.' }],
    runs: [{ id: 'r1', at: 'Today 8:00', trigger: 'Weekdays at 8:00', result: '12 new leads added', took: '9m 02s', ok: true }],
    computer: { where: thisComputer(), state: 'asleep', showing: 'Asleep' }
  },
  {
    id: 'pip',
    name: 'Pip',
    look: { color: 'blue', shape: 'cloud', extra: 'sprout', character: 'wizard', body: 'cloud' },
    role: 'Writes your morning brief',
    instructions: 'At 7:30 every day, read my calendar and inbox and send me a short brief: meetings, who is waiting on me, and one thing to do first.',
    brain: 'claude',
    model: 'haiku',
    modelLabel: 'Claude Haiku 5.5',
    status: 'idle',
    doing: 'Next brief tomorrow at 7:30',
    apps: ['gmail', 'calendar'],
    triggers: [{ id: 't1', kind: 'schedule', title: 'Write the morning brief', when: 'Every day at 7:30', on: true, next: 'Tomorrow 7:30', last: 'Today 7:30' }],
    notes: [],
    runs: [{ id: 'r1', at: 'Today 7:30', trigger: 'Every day at 7:30', result: 'Brief ready: 3 meetings, 2 replies owed', took: '48s', ok: true }],
    computer: { where: thisComputer(), state: 'asleep', showing: 'Asleep' }
  }
]

export const ASKS: DotAsk[] = [
  {
    id: 'ask-iris-1',
    dotId: 'iris',
    kind: 'email',
    title: 'Send an email to Jess Marlow',
    to: 'Jess Marlow <jess@oakandember.example>',
    subject: 'Re: Winter hours on the website',
    body: 'Hi Jess,\n\nThe winter hours are live on the site now: Monday to Thursday 4 to 10, Friday and Saturday 4 to 11, closed Sundays. They show in the footer and on the Visit page, and I checked both on a phone.\n\nIf the hours change again, just reply here.\n\nAlex',
    at: '9:16',
    state: 'waiting'
  }
]

/** The dot's computer screenshot: the site it just checked (the Sites gallery's Oak & Ember cover). */
export const IRIS_SHOT = { id: 'dot-iris-shot', app: 'Iris’s computer · Chrome', label: 'oakandember.example after the change', width: 1280, height: 800, at: NOW - 2 * 60 * 1000 }

const mk = (dot: Dot, timeline: TimelineItem[], running = false, access: AccessMode = 'full', updatedAt = NOW): Chat => ({
  id: `dot-chat-${dot.id}`,
  projectId: null,
  title: dot.name,
  brain: dot.brain,
  access,
  model: dot.model,
  timeline,
  running,
  needsYou: false,
  createdAt: NOW - 72 * H,
  updatedAt
})

/** Each dot's one long conversation (a dot keeps one thread; triggers show as dividers in it). */
export function dotChat(dot: Dot): Chat {
  if (dot.setup) return mk(dot, setupTimeline(dot, dot.setup), false, 'full', NOW - 60_000)
  switch (dot.id) {
    case 'iris':
      return mk(dot, [
        { kind: 'user', id: 'u1', at: NOW - 48 * H, text: 'When a client emails about a change to their site, make the change and write them back. Ask me before you send anything.' },
        {
          kind: 'text',
          id: 'a1',
          done: true,
          text: 'Got it. I’ll watch your inbox for emails from your clients, make the change in their repo, check it on a phone-sized screen, and draft the reply. Nothing leaves your account until you say send.'
        },
        { kind: 'marker', id: 'm1', label: 'New email from Jess Marlow · Today 9:12' },
        {
          kind: 'text',
          id: 'a2',
          done: true,
          text: 'Jess from **Oak & Ember** wants the winter hours on the site: Monday to Thursday 4 to 10, Friday and Saturday 4 to 11, closed Sundays. I’ll change the footer and the Visit page, check them, then draft a reply.'
        },
        {
          kind: 'tools',
          id: 'tl1',
          startedAt: NOW - H,
          endedAt: NOW - H + 221_000,
          steps: [
            step('s1', 'read', 'Read the email from Jess'),
            step('s2', 'edit', 'Edited Footer.tsx', 'src/components/Footer.tsx'),
            step('s3', 'edit', 'Edited the Visit page', 'src/app/visit/page.tsx'),
            step('s4', 'bash', 'Pushed to oak-and-ember', 'git push origin main'),
            step('s5', 'computer', 'Opened oakandember.example on its computer'),
            step('s6', 'computer', 'Checked the footer at phone width')
          ]
        },
        { kind: 'screen', id: 'sc1', shot: IRIS_SHOT },
        {
          kind: 'text',
          id: 'a3',
          done: true,
          text: 'The new hours are live on **oakandember.example** and look right on a phone. Bolt checked the contact form still works. I drafted a short reply to Jess; it’s waiting for your OK below.'
        }
      ])
    case 'bolt':
      return mk(
        dot,
        [
          // The live timers count from the last turn start: here the site check at 10:41 (a dot's event turns start like the user's messages).
          { kind: 'user', id: 'u1', at: NOW - 170_000, text: 'Keep brightside.example up. If it breaks, fix it and tell me what happened.' },
          { kind: 'text', id: 'a1', done: true, text: 'On it. I check brightside.example every 5 minutes and watch new issues in **brightside-site**.' },
          { kind: 'marker', id: 'm1', label: 'brightside.example stopped answering · Today 10:41' },
          {
            kind: 'text',
            id: 'a2',
            done: true,
            text: 'The contact page returns an error since the 10:38 deploy. The form can’t reach the email service, so I’m checking what that deploy changed.'
          },
          {
            kind: 'tools',
            id: 'tl1',
            startedAt: NOW - 3 * 60_000,
            steps: [
              step('s1', 'bash', 'Read the Vercel logs', 'vercel logs brightside-site --since 15m', 'ok', NOW - 160_000),
              step('s2', 'search', 'Searched for RESEND_KEY', undefined, 'ok', NOW - 120_000),
              step('s3', 'read', 'Read route.ts', 'src/app/api/contact/route.ts', 'ok', NOW - 80_000),
              step('s4', 'edit', 'Editing route.ts', 'src/app/api/contact/route.ts', 'running', NOW - 14_000)
            ]
          }
        ],
        true,
        'full',
        NOW - 170_000
      )
    case 'scout':
      return mk(dot, [
        { kind: 'user', id: 'u1', at: NOW - 96 * H, text: 'Find me 10 local businesses a day with old websites. Put them in the leads sheet.' },
        { kind: 'text', id: 'a1', done: true, text: 'Every weekday at 8:00 I’ll add 10 to the leads sheet, each with one line on why the site looks dated.' },
        { kind: 'marker', id: 'm1', label: 'Weekdays at 8:00 · Today' },
        {
          kind: 'tools',
          id: 'tl1',
          startedAt: NOW - 3.4 * H,
          endedAt: NOW - 3.25 * H,
          steps: [step('s1', 'search', 'Searched for restaurants in Ottawa'), step('s2', 'computer', 'Looked at 31 websites'), step('s3', 'write', 'Added 12 rows to leads.csv')]
        },
        { kind: 'text', id: 'a2', done: true, text: 'Added **12 new leads** today. The best three: Bytown Bakery (no phone layout), Hintonburg Hardware (2014 theme) and Rideau Florist (contact form broken).' }
      ])
    default:
      return mk(dot, [
        { kind: 'user', id: 'u1', at: NOW - 50 * H, text: 'Send me a short brief every morning: meetings, who is waiting on me, and one thing to do first.' },
        { kind: 'text', id: 'a1', done: true, text: 'Every day at 7:30. I’ll keep it under ten lines.' },
        { kind: 'marker', id: 'm1', label: 'Every day at 7:30 · Today' },
        {
          kind: 'text',
          id: 'a2',
          done: true,
          text: '**Thursday.** 3 meetings: Dana at 11:00, Priya at 14:30, Parker at 17:00.\n\nWaiting on you: Jess (hours, Iris has a reply ready) and Priya (preview link).\n\nDo first: answer Iris, then the Northline preview.'
        }
      ])
  }
}
