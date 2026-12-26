/**
 * Screenshot scenarios for the "New site" gallery and the
 * automation fill-in sentence (fm/helm-sites-gallery):
 *   npm run shots -- gallery-sites gallery-sites--light gallery-preview gallery-picked automation-sentence automation-work automation-ready
 */
import { localFakeBackend } from '../lib/backend'
import { startSiteDraft } from '../features/sites/draft'
import { startAutomationDraft } from '../features/automations/draft'
import type { AppState } from '../state/store'
import type { Scenario } from './index'

export const GALLERY_SCENARIOS = ['gallery-sites', 'gallery-local', 'gallery-preview', 'gallery-picked', 'automation-sentence', 'automation-work', 'automation-ready'] as const

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
async function clickSel(sel: string) {
  const el = document.querySelector<HTMLElement>(sel)
  if (!el) throw new Error(`not found: ${sel}`)
  el.click()
  await wait(300)
}
/** Wait until every gallery cover on screen has loaded (no half-drawn cards in a shot). */
async function coversLoaded() {
  for (let i = 0; i < 40; i++) {
    const imgs = [...document.querySelectorAll<HTMLImageElement>('[data-site-gallery] img, [data-template-sheet] img')]
    if (imgs.length && imgs.every((im) => im.complete && im.naturalWidth > 0)) return
    await wait(100)
  }
}

export async function buildGallery(name: string, h: { fullSidebar: () => Promise<AppState> }): Promise<Scenario | null> {
  if (!(GALLERY_SCENARIOS as readonly string[]).includes(name)) return null
  const state = await h.fullSidebar()
  const base = { backend: localFakeBackend(), initialState: { ...state, selectedChatId: null } }
  switch (name) {
    case 'gallery-sites':
      return { ...base, run: async (ctl) => (await wait(150), startSiteDraft(ctl), await wait(500), await coversLoaded()) }
    case 'gallery-local':
      return { ...base, run: async (ctl) => (await wait(150), startSiteDraft(ctl), await wait(400), await clickSel('[data-gallery-tab="local"]'), await coversLoaded()) }
    case 'gallery-preview':
      return { ...base, run: async (ctl) => (await wait(150), startSiteDraft(ctl), await wait(400), await clickSel('[data-gallery-tab="local"]'), await clickSel('[data-template-preview="oak-and-ember"]'), await coversLoaded(), await wait(200)) }
    case 'gallery-picked':
      return { ...base, run: async (ctl) => (await wait(150), startSiteDraft(ctl), await wait(400), await clickSel('[data-site-template="northline"]'), await wait(300)) }
    case 'automation-sentence':
      return { ...base, run: async (ctl) => (await wait(150), startAutomationDraft(ctl), await wait(400), await clickSel('[data-blank="interval"]')) }
    case 'automation-work':
      return { ...base, run: async (ctl) => (await wait(150), startAutomationDraft(ctl, { interval: 'day' }), await wait(400), await clickSel('[data-blank="work"]')) }
    case 'automation-ready':
      return {
        ...base,
        run: async (ctl) => {
          await wait(150)
          startAutomationDraft(ctl, { interval: 'weekday', time: '8:00', work: { kind: 'text', text: 'check my client sites for broken links and email me a short list' } })
          await wait(500)
          ;(document.activeElement as HTMLElement | null)?.blur()
        }
      }
  }
  return null
}
