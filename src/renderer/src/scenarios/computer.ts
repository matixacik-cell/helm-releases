/**
 * Screenshot scenarios for computer use's chat rows:
 *   computer-rows        mid-turn: "Used computer", quiet rows, the live one "Clicking in Notes"
 *   computer-rows-done   the finished turn: the rows fold to "Used computer · 4 steps"; opened again
 * `npm run shots -- computer-rows computer-rows--light computer-rows-done computer-rows-done--light`
 */
import type { FakeStep } from '@shared/fake-engine'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { Scenario } from './index'

export const COMPUTER_SCENARIOS = ['computer-rows', 'computer-rows-done'] as const

const ASK = 'Open Notes and add milk, eggs and bread to my shopping list.'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

const step = (title: string, detail: string, ms?: number): FakeStep => ({ do: 'tool', kind: 'computer', title, detail, summary: 'Done: 1 of 1 step.', tool: 'mcp__helm-computer__computer', ...(ms ? { ms } : {}) })

const DONE: FakeStep[] = [
  step('Checked the open apps', '{"action":"apps"}'),
  step('Opened Notes', '{"action":"act","actions":[{"do":"open_app","app":"Notes"}]}'),
  step('Looked at Notes', '{"action":"tree","app":"Notes"}'),
  step('Typed in Notes', '{"action":"act","app":"Notes","actions":[{"do":"type","text":"Milk, eggs, bread"}]}')
]

export async function buildComputer(name: string, o: { fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState> }): Promise<Scenario | null> {
  if (!(COMPUTER_SCENARIOS as readonly string[]).includes(name)) return null
  const base = await o.fullSidebar(null, ['c_dark'])
  const initialState: AppState = { ...base, activeProjectId: null }
  const intro: FakeStep[] = [{ do: 'text', text: "I'll open Notes and add them to your shopping list." }, { do: 'message-done' }]
  if (name === 'computer-rows') {
    return {
      backend: localFakeBackend({ stepMs: 10, script: [...intro, ...DONE.slice(0, 3), step('Clicked in Notes', '{"action":"act","app":"Notes","actions":[{"do":"click","id":"e4"}]}', 120_000)] }),
      initialState,
      run: async (ctl) => {
        void ctl.send(ASK)
        for (let i = 0; i < 100 && document.querySelectorAll('[data-computer-step][data-step="running"]').length === 0; i++) await wait(50)
        // Past the shimmer's 600 ms start: a sweep is on the live row.
        await wait(900)
      }
    }
  }
  return {
    backend: localFakeBackend({ stepMs: 8, script: [...intro, ...DONE, { do: 'text', text: 'Done: your shopping list in Notes now has **milk, eggs and bread**.' }, { do: 'message-done' }] }),
    initialState,
    run: async (ctl) => {
      await ctl.send(ASK)
      await wait(500)
      // The folded group, opened again with a click.
      document.querySelector<HTMLButtonElement>('[data-computer-group] > button')?.click()
      await wait(400)
    }
  }
}
