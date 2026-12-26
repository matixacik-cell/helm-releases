/**
 * Screenshot scenarios for edit and resend, Branch from here, plan mode and
 * browser annotations (`npm run shots -- edit-confirm plan-card ...`).
 */
import type { Annotation } from '@shared/annotate'
import { localFakeBackend } from '../lib/backend'
import type { AppState } from '../state/store'
import { addAnnotation, setPlanMode } from '../state/composer-extras'
import type { Controller, HostBridge } from '../state/controller'
import { DARK_MODE_ASK, DARK_MODE_CHANGES, RICH_SCRIPT } from './fixtures'
import type { Scenario } from './index'

export const FEAT_B_SCENARIOS = ['edit-hover', 'edit-confirm', 'reply-actions', 'branched', 'plan-card', 'plan-pill', 'plan-approved', 'annotate-chips'] as const

interface Helpers {
  fullSidebar: (selected?: string | null, without?: string[]) => Promise<AppState>
  click: (selector: string, text?: string) => Promise<void>
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const FOLLOW_UP = 'Make the toggle follow the Mac setting too'

const setValue = (el: HTMLTextAreaElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Plan-mode screenshots: Save pretends to write the file. */
const planHost: HostBridge = { savePlan: async () => 'docs/plans/add-a-dark-mode-toggle.md' }

export async function buildFeatB(name: string, h: Helpers): Promise<Scenario | null> {
  const base = async () => ({ ...(await h.fullSidebar(null, ['c_dark'])), activeProjectId: 'p_site' })
  const twoTurns = async (ctl: Controller) => {
    await ctl.send(DARK_MODE_ASK)
    await wait(80)
    await ctl.send(FOLLOW_UP)
    await wait(120)
  }
  switch (name) {
    case 'edit-hover':
      // The pencil next to the user's first message (normally shown on hover).
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT.slice(-4), changes: DARK_MODE_CHANGES }),
        initialState: await base(),
        run: async (ctl) => {
          await twoTurns(ctl)
          const first = document.querySelector<HTMLElement>('[data-user-message]')
          first?.querySelector<HTMLElement>('button[aria-label="Edit and resend"]')?.style.setProperty('opacity', '1')
          first?.scrollIntoView({ block: 'center' })
          await wait(150)
        }
      }
    case 'edit-confirm':
      // Edit the first message after two turns that changed files: the inline confirm lists what goes back.
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT.slice(-4), changes: DARK_MODE_CHANGES }),
        initialState: await base(),
        run: async (ctl) => {
          await twoTurns(ctl)
          await h.click('button[aria-label="Edit and resend"]')
          const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit text"]')
          if (!ta) throw new Error('editor not found')
          setValue(ta, 'Add a dark mode toggle to the site, and make dark the default')
          await wait(80)
          await h.click('[data-editing] button', 'Send')
          await wait(250)
          document.querySelector('[data-rollback-confirm]')?.scrollIntoView({ block: 'center' })
          await wait(100)
        }
      }
    case 'reply-actions':
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
        initialState: await base(),
        run: async (ctl) => {
          await ctl.send(DARK_MODE_ASK)
          await wait(150)
        }
      }
    case 'branched':
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT.slice(-4), changes: DARK_MODE_CHANGES }),
        initialState: await base(),
        run: async (ctl) => {
          await twoTurns(ctl)
          const rows = document.querySelectorAll<HTMLElement>('[data-reply-actions] button[aria-label="Branch from here"]')
          rows[0]?.click()
          await wait(300)
        }
      }
    case 'plan-card':
      return {
        backend: localFakeBackend(),
        initialState: await base(),
        host: planHost,
        run: async (ctl) => {
          await ctl.send(DARK_MODE_ASK, undefined, { plan: true })
          await wait(200)
          document.querySelector('[data-plan-card]')?.scrollIntoView({ block: 'start' })
        }
      }
    case 'plan-approved':
      // Plan card -> Approve: plan mode off, it builds (files changed).
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT.slice(-4), changes: DARK_MODE_CHANGES }),
        initialState: await base(),
        host: planHost,
        run: async (ctl) => {
          await ctl.send(DARK_MODE_ASK, undefined, { plan: true })
          await wait(150)
          await h.click('[data-plan-card] button', 'Save')
          await h.click('[data-plan-card] button', 'Approve')
          await wait(400)
        }
      }
    case 'plan-pill':
      // Home screen, plan mode on (⇧Tab), a task typed in.
      return {
        backend: localFakeBackend(),
        initialState: await base(),
        run: async () => {
          setPlanMode('draft', true)
          await wait(150)
          const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
          if (ta) setValue(ta, 'Add a booking form to the contact page that emails me each request')
          await wait(100)
        }
      }
    case 'annotate-chips': {
      return {
        backend: localFakeBackend({ script: RICH_SCRIPT, changes: DARK_MODE_CHANGES }),
        initialState: await base(),
        run: async (ctl) => {
          await ctl.send(DARK_MODE_ASK)
          await wait(100)
          const chatId = document.querySelector<HTMLElement>('[data-chat-id]')?.dataset.chatId ?? ''
          const mk = (id: string, label: string, comment: string): Annotation => ({
            id,
            chatId,
            url: 'http://localhost:3000/',
            label,
            comment,
            selector: '#book',
            html: '<button id="book">Book now</button>',
            text: 'Book now'
          })
          addAnnotation(mk('s1', "Header button · 'Book now'", 'Make this bigger and green'))
          addAnnotation(mk('s2', "Footer link · 'Opening hours'", 'Move this to the top'))
          await wait(150)
          const ta = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')
          if (ta) setValue(ta, 'Fix these two things')
          await wait(80)
        }
      }
    }
    default:
      return null
  }
}
