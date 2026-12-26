/**
 * Fixtures for screenshot scenarios: realistic projects and chats whose
 * timelines come from real FakeEngine event streams folded by applyEvent.
 */
import { collectTurn, DEFAULT_FAKE_SCRIPT, FakeEngine, type FakeStep } from '@shared/fake-engine'
import type { FileChange } from '@shared/engine'
import { applyEvent } from '../lib/timeline'
import { parseDiff } from '../lib/diff'
import type { Chat, Project } from '../types'

export const PROJECTS: Project[] = [
  { id: 'p_site', name: 'acme-site', path: '/Users/you/Projects/acme-site', color: '#5ba4f7' },
  { id: 'p_leads', name: 'lead-engine', path: '/Users/you/Projects/lead-engine', color: '#e7a74e' },
  { id: 'p_habit', name: 'habit-tracker-ios', path: '/Users/you/Projects/habit-tracker-ios', color: '#a98bf2' }
]

export const DARK_MODE_ASK = 'Add a dark mode toggle to the site'

/** Same job as the default script, with a richer final answer (list, code, link). */
export const RICH_SCRIPT: readonly FakeStep[] = [
  ...DEFAULT_FAKE_SCRIPT.slice(0, -4),
  { do: 'usage', usedTokens: 12_300 },
  { do: 'text', text: 'Done. **What changed:** a sun/moon button now sits in the top-right of the header.\n\n' },
  { do: 'text', text: '- Click it and the whole site switches between light and dark.\n' },
  { do: 'text', text: '- It remembers your choice in `localStorage`, so your next visit opens the same way.\n' },
  { do: 'text', text: '- All 12 tests still pass.\n\n' },
  { do: 'text', text: 'If you want dark to be the default, change one line in `ThemeToggle.tsx`:\n\n' },
  { do: 'text', text: "```tsx\nconst DEFAULT_THEME = 'dark'\n```\n\n" },
  { do: 'text', text: 'Have a look at [localhost:3000](http://localhost:3000).' },
  { do: 'message-done' }
]

const CONTACT_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 6_200 },
  { do: 'tool', kind: 'search', title: 'Searched for "mailto"', detail: 'rg -n "mailto" src', summary: '2 matches' },
  { do: 'tool', kind: 'edit', title: 'Edited Contact.tsx', detail: 'src/components/Contact.tsx', summary: '+1 -1' },
  { do: 'text', text: 'The form was still sending to the old Gmail address. It now goes to **hello@example.com**.\n\n' },
  { do: 'text', text: 'Want me to send a test message so you can check your inbox?' },
  { do: 'message-done' }
]

const LEADS_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 21_000 },
  { do: 'tool', kind: 'read', title: 'Read scorer.py', detail: 'engine/scorer.py', summary: '96 lines' },
  { do: 'tool', kind: 'bash', title: 'Ran pytest', detail: 'python -m pytest -q', summary: '1 failed', ok: false },
  { do: 'text', text: 'One test fails because two leads have no website at all. ' },
  { do: 'text', text: 'Should those count as the oldest sites, or be skipped?' },
  { do: 'message-done' }
]

/** A believable unified diff for the Review panel (Header.tsx + ThemeToggle.tsx + globals.css). */
export const DARK_MODE_DIFF = `diff --git a/src/components/Header.tsx b/src/components/Header.tsx
index 3f1c2aa..8be41d0 100644
--- a/src/components/Header.tsx
+++ b/src/components/Header.tsx
@@ -1,9 +1,11 @@
 import Link from 'next/link'
+import { ThemeToggle } from './ThemeToggle'
 
 export function Header() {
   return (
-    <header className="flex items-center justify-between px-8 py-6 bg-white">
+    <header className="flex items-center justify-between px-8 py-6 bg-white dark:bg-neutral-950">
       <Link href="/" className="text-xl font-semibold">Acme</Link>
-      <nav className="flex gap-6 text-sm">
+      <nav className="flex items-center gap-6 text-sm">
         <Link href="/work">Work</Link>
         <Link href="/contact">Contact</Link>
+        <ThemeToggle />
       </nav>
diff --git a/src/components/ThemeToggle.tsx b/src/components/ThemeToggle.tsx
new file mode 100644
index 0000000..a41c9e2
--- /dev/null
+++ b/src/components/ThemeToggle.tsx
@@ -0,0 +1,14 @@
+'use client'
+import { Moon, Sun } from 'lucide-react'
+import { useTheme } from '../hooks/useTheme'
+
+const DEFAULT_THEME = 'light'
+
+export function ThemeToggle() {
+  const { theme, toggle } = useTheme(DEFAULT_THEME)
+  return (
+    <button type="button" onClick={toggle} aria-label="Switch theme">
+      {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
+    </button>
+  )
+}
diff --git a/src/styles/globals.css b/src/styles/globals.css
index 77d02b1..c90e3f4 100644
--- a/src/styles/globals.css
+++ b/src/styles/globals.css
@@ -4,6 +4,10 @@
 :root {
   --bg: #ffffff;
   --fg: #111111;
+}
+.dark {
+  --bg: #0a0a0a;
+  --fg: #ededed;
 }
 body {
   background: var(--bg);
diff --git a/src/hooks/useTheme.ts b/src/hooks/useTheme.ts
new file mode 100644
index 0000000..b7e2f10
--- /dev/null
+++ b/src/hooks/useTheme.ts
@@ -0,0 +1,12 @@
+import { useEffect, useState } from 'react'
+
+export function useTheme(initial: 'light' | 'dark') {
+  const [theme, setTheme] = useState(() => localStorage.getItem('theme') ?? initial)
+  useEffect(() => {
+    document.documentElement.classList.toggle('dark', theme === 'dark')
+    localStorage.setItem('theme', theme)
+  }, [theme])
+  return { theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) }
+}
+
+export type Theme = 'light' | 'dark'
diff --git a/tests/theme.test.ts b/tests/theme.test.ts
new file mode 100644
index 0000000..c3d9a41
--- /dev/null
+++ b/tests/theme.test.ts
@@ -0,0 +1,6 @@
+import { expect, test } from 'vitest'
+import { nextTheme } from '../src/hooks/useTheme'
+
+test('switches between light and dark', () => {
+  expect(nextTheme('light')).toBe('dark')
+})
`

/** What the dark-mode turn changed (the changes card), read from the same diff Review shows. */
export const DARK_MODE_CHANGES: FileChange[] = parseDiff(DARK_MODE_DIFF).map((f) => ({
  path: f.path,
  name: f.path,
  status: f.status,
  adds: f.adds,
  dels: f.dels
}))

let at = Date.UTC(2026, 10, 6, 15, 0)

export async function fixtureChat(
  base: Pick<Chat, 'id' | 'projectId' | 'title'> & Partial<Chat>,
  ask: string,
  opts: { script?: readonly FakeStep[]; stopAfter?: number } = {}
): Promise<Chat> {
  const events = await collectTurn(
    new FakeEngine({ stepMs: 0, ...(opts.script ? { script: opts.script } : {}) }),
    { chatId: base.id, projectDir: '/fixture', access: 'full' },
    { text: ask }
  )
  at += 60_000
  let chat: Chat = {
    brain: 'claude',
    access: 'full',
    running: true,
    needsYou: false,
    createdAt: at,
    updatedAt: at,
    timeline: [{ kind: 'user', id: `${base.id}_u`, text: ask }],
    ...base
  }
  const use = opts.stopAfter === undefined ? events : events.slice(0, opts.stopAfter)
  for (const e of use) chat = applyEvent(chat, e, at)
  return { ...chat, needsYou: base.needsYou ?? false }
}

const HELLO_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 1_900 },
  { do: 'text', text: 'Hi Morgan! I can build websites, fix bugs, write scripts and explain code in plain English. What should we make?' },
  { do: 'message-done' }
]

/** Chats without a project folder ("Recent tasks"). */
export async function folderlessChats(): Promise<Chat[]> {
  const doneEvents = await collectTurn(new FakeEngine({ stepMs: 0 }), { chatId: 'x', projectDir: '/x', access: 'full' }, { text: 'x' })
  const midTurn = doneEvents.findIndex((e) => e.type === 'tool-start' && e.title.startsWith('Read Header')) + 1
  return Promise.all([
    fixtureChat({ id: 'c_hello', projectId: null, dir: '/Users/you/Helm/Chats/2026-11-06-hello', title: 'Hello.' }, 'Hello.', { script: HELLO_SCRIPT }),
    fixtureChat({ id: 'c_bakery', projectId: null, dir: '/Users/you/Helm/Chats/2026-11-06-bakery-landing-page', title: 'Make a landing page for a bakery' }, 'Make a landing page for a bakery', {
      stopAfter: midTurn
    }),
    fixtureChat({ id: 'c_photos', projectId: null, dir: '/Users/you/Helm/Chats/2026-11-05-rename-photos', title: 'Rename my holiday photos by date' }, 'Rename my holiday photos by date', { script: HELLO_SCRIPT })
  ])
}

/** A sidebar full of life: several projects and chats, one running, two waiting. */
export async function busyChats(): Promise<Chat[]> {
  const doneEvents = await collectTurn(new FakeEngine({ stepMs: 0 }), { chatId: 'x', projectDir: '/x', access: 'full' }, { text: 'x' })
  const midTurn = doneEvents.findIndex((e) => e.type === 'tool-start' && e.title.startsWith('Created')) + 1
  return Promise.all([
    fixtureChat({ id: 'c_hero', projectId: 'p_site', title: 'Make the hero load faster' }, 'Make the hero load faster'),
    fixtureChat({ id: 'c_contact', projectId: 'p_site', title: 'Fix the contact form email', needsYou: true }, 'Fix the contact form email', { script: CONTACT_SCRIPT }),
    fixtureChat({ id: 'c_dark', projectId: 'p_site', title: DARK_MODE_ASK }, DARK_MODE_ASK, { script: RICH_SCRIPT }),
    fixtureChat({ id: 'c_score', projectId: 'p_leads', title: 'Score leads by website age', needsYou: true }, 'Score leads by website age', { script: LEADS_SCRIPT }),
    fixtureChat({ id: 'c_csv', projectId: 'p_leads', title: 'Add a CSV export for the outreach sheet' }, 'Add a CSV export for the outreach sheet', {
      stopAfter: midTurn
    })
  ])
}
