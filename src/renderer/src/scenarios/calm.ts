/**
 * Screenshot scenarios for the calm steps pass (fm/helm-calm-steps), on the user's yapfast question:
 *   calm-running   12 steps mid-turn: the current step + last 2, "+9 earlier steps", Details
 *   calm-all       the same, after a click on "+9 earlier steps" (the full list)
 *   calm-done      the finished turn: folded group, the answer with source chips + Sources
 *   calm-row       the finished group opened, one row opened to its exact command
 * `npm run shots -- calm-running calm-running--light calm-done calm-done--light ...`
 */
import type { FakeStep } from '@shared/fake-engine'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { Scenario } from './index'

export const CALM_SCENARIOS = ['calm-running', 'calm-all', 'calm-done', 'calm-row'] as const

export const YAPFAST_ASK =
  'https://github.com/yapfast/yapfast. will this work for mac and will u be able to, when its open source, customize it how u want??'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)

/** What the "before" run did (34 steps on DeepSeek), shown with the new plain-English titles. */
const LONG_STEPS: FakeStep[] = [
  { do: 'tool', kind: 'bash', title: 'Checked GitHub (yapfast/yapfast)', detail: 'curl -s -m 20 https://api.github.com/repos/yapfast/yapfast | head -60', summary: '{' },
  { do: 'tool', kind: 'bash', title: 'Read the README', detail: 'curl -sL https://raw.githubusercontent.com/yapfast/yapfast/main/README.md | head -200', summary: '# Yapfast' },
  { do: 'tool', kind: 'bash', title: 'Downloaded the code (yapfast/yapfast)', detail: 'cd /tmp && git clone --depth 1 https://github.com/yapfast/yapfast yapfast-probe', summary: "Cloning into 'yapfast-probe'..." },
  { do: 'tool', kind: 'bash', title: 'Read README.md and 2 more', detail: 'cd /tmp/yapfast-probe && head -80 README.md; head -5 LICENSE; cat Cargo.toml', summary: '# Yapfast' },
  { do: 'tool', kind: 'bash', title: 'Looked through docs', detail: 'cd /tmp/yapfast-probe && ls docs packaging crates ui', summary: 'architecture.md building.md' },
  { do: 'tool', kind: 'bash', title: 'Searched for "macos or mac os or apple or d…"', detail: 'grep -rn -i "macos\\|mac os\\|apple\\|darwin" --include="*.md" . | head -60', summary: './README.md:182:### macOS' },
  { do: 'tool', kind: 'bash', title: 'Read building.md', detail: 'sed -n 1,120p docs/building.md', summary: '# Building Yapfast' },
  { do: 'tool', kind: 'bash', title: 'Searched for "cfg(target_os"', detail: "grep -rn 'cfg(target_os' src crates | head -40", summary: 'src/tray.rs:12' },
  { do: 'tool', kind: 'bash', title: 'Searched GitHub', detail: 'curl -s "https://api.github.com/search/issues?q=repo:yapfast/yapfast+macos"', summary: 'total 3' },
  { do: 'tool', kind: 'bash', title: 'Checked GitHub (yapfast/yapfast)', detail: 'curl -s https://api.github.com/repos/yapfast/yapfast/pulls/1 | python3 -c ...', summary: 'macOS build' },
  { do: 'tool', kind: 'bash', title: 'Checked GitHub (dwelle/yapfast)', detail: 'curl -s https://api.github.com/repos/dwelle/yapfast/branches/macos-build', summary: 'macos-build' }
]

const RUNNING_STEP: FakeStep = {
  do: 'tool',
  kind: 'bash',
  title: 'Looked at the changes',
  detail: 'cd /tmp/yapfast-probe && git diff --stat main...pr1 | tail -25',
  summary: '41 files changed',
  ms: 120_000
}

/** The answer (DeepSeek, after this pass), with its links. */
export const YAPFAST_ANSWER = `## Mac: not officially, but a community build exists

The [README](https://github.com/yapfast/yapfast#macos) says plainly: **"Not yet, sorry :( I don't own an Apple machine to test it on."** Releases are Windows and Linux only ([releases](https://github.com/yapfast/yapfast/releases)).

A contributor built a Mac version in [PR #1](https://github.com/yapfast/yapfast/pull/1). It was closed, but the branch still exists. Chat works; sound, camera, tray and notifications don't yet.

## Customizing: yes, it's already open source

It's **GPL-3.0**, public right now. We can fork it and change anything. If we give a changed copy to someone else, we must share our source too. Themes are already easy: there's a built-in theme editor at https://yapfast.com.

**My recommendation:** let me try building the Mac branch here and see what breaks. Want me to?`

const FAST_STEPS: FakeStep[] = [
  { do: 'tool', kind: 'bash', title: 'Checked GitHub (yapfast/yapfast)', detail: 'helm-web fetch https://github.com/yapfast/yapfast', summary: '# yapfast/yapfast (GitHub)' },
  { do: 'tool', kind: 'bash', title: 'Searched the web for "yapfast macos build"', detail: 'helm-web search "yapfast macos build"', summary: '# Web search: yapfast macos build' }
]

export async function buildCalm(name: string, o: { fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState> }): Promise<Scenario | null> {
  if (!(CALM_SCENARIOS as readonly string[]).includes(name)) return null
  const base = await o.fullSidebar(null, ['c_dark'])
  const initialState: AppState = { ...base, activeProjectId: null }
  if (name === 'calm-running' || name === 'calm-all') {
    return {
      backend: localFakeBackend({ stepMs: 12, script: [{ do: 'text', text: "I'll look at the repo first." }, { do: 'message-done' }, ...LONG_STEPS, RUNNING_STEP] }),
      initialState,
      run: async (ctl) => {
        void ctl.send(YAPFAST_ASK)
        for (let i = 0; i < 100 && document.querySelectorAll('[data-step="running"]').length === 0; i++) await wait(50)
        await wait(400)
        if (name === 'calm-all') {
          $<HTMLButtonElement>('[data-rollup] button')?.click()
          await wait(400)
        }
      }
    }
  }
  return {
    backend: localFakeBackend({ stepMs: 8, script: [...FAST_STEPS, { do: 'text', text: YAPFAST_ANSWER }, { do: 'message-done' }] }),
    initialState,
    run: async (ctl) => {
      await ctl.send(YAPFAST_ASK)
      await wait(500)
      if (name === 'calm-row') {
        $<HTMLButtonElement>('[data-tool-group] > div > button')?.click()
        await wait(350)
        $<HTMLButtonElement>('[data-step] button')?.click()
        await wait(350)
      }
    }
  }
}
