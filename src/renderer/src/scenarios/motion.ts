/**
 * Motion proof scenarios (`npm run shots -- motion-run --frames=120x40`): each
 * one sets a still scene, then starts its animation the moment the frame
 * capture begins (main calls window.__helmOnFrames), so frame 1 = the trigger.
 */
import type { FakeStep } from '@shared/fake-engine'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import type { ScenarioFlags, UiState } from '../state/controller'
import type { ChatBackend } from '../lib/backend'
import { DARK_MODE_CHANGES } from './fixtures'
import type { Scenario } from './index'

declare global {
  interface Window {
    __helmOnFrames?: () => void
  }
}

export const MOTION_SCENARIOS = ['motion-run', 'motion-collapse', 'motion-menu', 'motion-settings', 'motion-theme'] as const

/** A short run: a 3-line poem, then a terminal command, then the answer. */
export const MOTION_SCRIPT: readonly FakeStep[] = [
  { do: 'usage', usedTokens: 8_400 },
  { do: 'pause', ms: 2100 },
  { do: 'text', text: 'Bread rises slow in the warm, quiet dark, Crusted in gold from a patient, fierce heat, Torn, shared, and gone before morning is through.' },
  { do: 'message-done' },
  { do: 'tool', kind: 'bash', title: 'Terminal command', detail: 'ls -1', summary: '0 files' },
  { do: 'pause', ms: 700 },
  { do: 'text', text: 'Folder is empty, so there are no files to list. (Wrote the 3-line bread poem above.)' },
  { do: 'message-done' }
]

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)

interface Helpers {
  fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState>
  finishedChat: (ui?: Partial<UiState>, flags?: ScenarioFlags, backend?: ChatBackend, after?: () => Promise<void>) => () => Promise<Scenario>
}

export async function buildMotion(name: string, h: Helpers): Promise<Scenario | null> {
  switch (name) {
    case 'motion-run': {
      const base = await h.fullSidebar(null, ['c_dark'])
      return {
        backend: localFakeBackend({ stepMs: 600, chunkChars: 24, script: MOTION_SCRIPT, changes: DARK_MODE_CHANGES.slice(0, 2) }),
        initialState: { ...base, activeProjectId: null },
        run: async (ctl, latest) => {
          window.__helmOnFrames = () => {
            void latest().send('Write a 3 line poem about bread, then list 3 files in the current folder if there is one.')
          }
          void ctl
          await wait(100)
        }
      }
    }
    case 'motion-collapse':
      // A finished chat: open the "Ran 4 tools" row, then fold it again.
      return h.finishedChat({}, {}, undefined, async () => {
        await wait(300)
        window.__helmOnFrames = () => {
          void (async () => {
            await wait(200)
            $<HTMLButtonElement>('[data-tool-group] > button')?.click()
            await wait(1400)
            $<HTMLButtonElement>('[data-tool-group] > button')?.click()
          })()
        }
      })()
    case 'motion-menu': {
      const base = await h.fullSidebar()
      return {
        backend: localFakeBackend(),
        initialState: base,
        run: async () => {
          window.__helmOnFrames = () => {
            void (async () => {
              await wait(200)
              $<HTMLButtonElement>('button[aria-label="Settings and more"]')?.click()
              await wait(700)
              const sub = [...document.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]')].find((e) => e.textContent?.includes('Appearance'))
              sub?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
              sub?.click()
              await wait(1000)
              document.querySelector<HTMLElement>('[role="menu"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
              await wait(100)
              $<HTMLButtonElement>('button[aria-label="Settings and more"]')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
              document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
            })()
          }
        }
      }
    }
    case 'motion-settings': {
      const base = await h.fullSidebar()
      return {
        backend: localFakeBackend(),
        initialState: base,
        run: async (_ctl, latest) => {
          window.__helmOnFrames = () => {
            void (async () => {
              await wait(200)
              latest().dispatch({ type: 'settings/open', page: 'general' })
              await wait(900)
              latest().dispatch({ type: 'settings/open', page: 'appearance' })
            })()
          }
        }
      }
    }
    case 'motion-theme': {
      const base = await h.fullSidebar()
      return {
        backend: localFakeBackend(),
        initialState: { ...base, settingsPage: 'appearance' },
        run: async (_ctl, latest) => {
          window.__helmOnFrames = () => {
            void (async () => {
              await wait(200)
              const s = latest().state.settings
              latest().dispatch({ type: 'settings/set', settings: { ...s, appearance: { ...s.appearance, theme: 'light' } } })
              await wait(900)
              const s2 = latest().state.settings
              latest().dispatch({ type: 'settings/set', settings: { ...s2, appearance: { ...s2.appearance, colorway: 'ember' } } })
            })()
          }
        }
      }
    }
    default:
      return null
  }
}
