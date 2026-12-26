/**
 * Screenshot scenarios for the Repo Wiki (`npm run shots -- wiki-overview wiki-page--light ...`).
 * A fake `window.helm.wiki` with canned pages: no disk, no brains.
 */
import { DEFAULT_WIKI_OPTIONS, type WikiApi, type WikiEstimate, type WikiMeta, type WikiPage, type WikiState } from '@shared/wiki'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import { setWikiApi } from '../features/wiki/api'
import { setFirstWikiPage } from '../features/wiki/route'
import type { Scenario } from './index'

export const WIKI_SCENARIOS = ['wiki-empty', 'wiki-generating', 'wiki-overview', 'wiki-page', 'wiki-search'] as const

const DIR = '/Users/you/Projects/acme-site'
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const T = Date.UTC(2026, 10, 7, 9, 41)

const page = (id: string, title: string, cites: string[], extra: Partial<WikiPage> = {}): WikiPage => ({ id, title, goal: '', sources: cites, cites, status: 'done', updatedAt: T, ...extra })

const PAGES: WikiPage[] = [
  page('overview', 'Overview', ['README.md', 'package.json', 'app/page.tsx']),
  page('how-to-run', 'How to run it', ['package.json', 'next.config.ts', 'vercel.json']),
  page('architecture', 'Architecture', ['app/layout.tsx', 'app/page.tsx', 'lib/booking.ts']),
  page('module-app', 'The pages visitors see', ['app/page.tsx', 'app/contact/page.tsx'], { parent: 'architecture' }),
  page('module-components', 'Building blocks of the design', ['components/Hero.tsx', 'components/PriceCard.tsx'], { parent: 'architecture' }),
  page('module-lib', 'Bookings, email and prices', ['lib/booking.ts', 'lib/email.ts'], { parent: 'architecture' }),
  page('data-and-apis', 'Data and APIs', ['app/api/contact/route.ts', 'lib/email.ts']),
  page('glossary', 'Glossary', ['README.md']),
  page('recent-changes', 'Recent changes', [])
]

const OVERVIEW_MD = `# Overview

**acme-site** is the website of Acme, a small web agency. Visitors land on the home page, read what the agency does, look at prices and send a message through the contact form. The message arrives in the agency's inbox a few seconds later.

Think of it as a shop window with a letterbox: the pages are the window, the contact form is the letterbox, and a small helper in the back ([lib/email.ts](lib/email.ts)) carries each letter to the inbox.

## What it does for people

- Shows the agency's work and three price plans
- Lets a visitor book a free call or send a message
- Works on phones and laptops alike

## For builders

The site is a [Next.js](https://nextjs.org) app (React pages rendered on the server) deployed on Vercel. The home page lives in [app/page.tsx](app/page.tsx); shared layout and fonts in [app/layout.tsx](app/layout.tsx).

| Part | Where | Job |
| --- | --- | --- |
| Pages | \`app/\` | What visitors see, one folder per address |
| Components | \`components/\` | Reusable pieces: hero, price cards, footer |
| Helpers | \`lib/\` | Booking slots, sending email, prices |

\`\`\`bash
npm install
npm run dev   # http://localhost:3000
\`\`\`

The contact form posts to [app/api/contact/route.ts](app/api/contact/route.ts), which checks the fields and calls \`sendContactEmail\` in [lib/email.ts](lib/email.ts). The email key is read from \`RESEND_API_KEY\` in \`.env.local\` (never committed).

## Sources

- [README.md](README.md)
- [package.json](package.json)
- [app/page.tsx](app/page.tsx)
`

function meta(pages: WikiPage[]): WikiMeta {
  return { version: 1, id: 'acme-site-1a2b3c4d', dir: DIR, name: 'acme-site', language: 'en', options: { ...DEFAULT_WIKI_OPTIONS }, brain: { brain: 'deepseek' }, commit: 'abc', branch: 'main', generatedAt: T, updatedAt: T, pages }
}

const ESTIMATE: WikiEstimate = {
  files: 64,
  bytes: 410_000,
  pages: PAGES.map((p) => ({ title: p.title, depth: p.parent ? 1 : 0 })),
  tokens: 96_000,
  minutes: 4,
  isRepo: true,
  skipped: 1840
}

function fakeApi(state: WikiState): WikiApi {
  return {
    get: async () => state,
    list: async () => [],
    estimate: async () => ESTIMATE,
    generate: async () => state,
    regeneratePage: async () => state,
    update: async () => ({ updated: [] }),
    cancel: async () => undefined,
    page: async (_d, id) => (id === 'overview' ? OVERVIEW_MD : `# ${PAGES.find((p) => p.id === id)?.title}\n\nPlain words first.\n\n## For builders\n\nDetails.\n`),
    setOptions: async () => state,
    search: async (_d, q) =>
      q.toLowerCase().includes('email')
        ? [
            { pageId: 'module-lib', title: 'Bookings, email and prices', snippet: '…sendContactEmail builds the message and hands it to Resend, the email service…' },
            { pageId: 'data-and-apis', title: 'Data and APIs', snippet: '…POST /api/contact checks the fields, then sends the email. RESEND_API_KEY is the only…' },
            { pageId: 'overview', title: 'Overview', snippet: '…a small helper in the back (lib/email.ts) carries each letter to the inbox…' }
          ]
        : [],
    exportNow: async () => `${DIR}/.helm/wiki`,
    revealFile: async () => undefined,
    revealWiki: async () => undefined,
    onEvent: () => () => undefined
  }
}

const base: (s: AppState) => AppState = (s) => ({ ...s, activeProjectId: 'p_site' })

export async function buildWiki(name: string, h: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(WIKI_SCENARIOS as readonly string[]).includes(name)) return null
  const folder = '/Users/you/Helm/Wiki/acme-site-1a2b3c4d'
  let state: WikiState
  let first: string | undefined
  switch (name) {
    case 'wiki-empty':
      state = { folder, wiki: null, run: null, isRepo: true, indexed: false }
      break
    case 'wiki-generating': {
      const status = (id: string): WikiPage['status'] => (['overview', 'how-to-run', 'module-app'].includes(id) ? 'done' : ['architecture', 'module-components', 'glossary'].includes(id) ? 'writing' : 'planned')
      const { generatedAt: _g, updatedAt: _u, ...fresh } = meta(PAGES.map((p) => ({ ...p, status: status(p.id) })))
      state = {
        folder,
        wiki: fresh,
        run: { kind: 'generate', startedAt: T, total: PAGES.length, done: 3, failed: 0, writing: ['Architecture', 'Building blocks of the design', 'Glossary'], phase: 'writing' },
        isRepo: true,
        indexed: false
      }
      break
    }
    default:
      state = { folder, wiki: meta(PAGES), run: null, isRepo: true, indexed: false, lastNote: 'Updated 2 pages.' }
      if (name === 'wiki-page') first = 'overview'
  }
  // Installed before the first paint: the page asks for its state on mount.
  setWikiApi(fakeApi(state))
  setFirstWikiPage(first ?? null)
  return {
    backend: localFakeBackend(),
    initialState: base(await h.fullSidebar()),
    initialUi: { page: 'wiki', pageProject: 'p_site' },
    run: async () => {
      await wait(400)
      if (name === 'wiki-search') {
        const input = document.querySelector<HTMLInputElement>('input[aria-label="Search Wiki pages"]')
        if (input) {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'email')
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        await wait(500)
      }
    }
  }
}
