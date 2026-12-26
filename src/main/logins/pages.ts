import { setTimeout as sleep } from 'node:timers/promises'
import type { ComputerHelper } from '../computer/helper'
import type { AppInfo, TargetInfo } from '../computer/safety'
import { normal, type Field } from './form'
import { browser, site } from './place'

export class Refused extends Error {}
const missingAddress = 'I can’t read the web address in this browser.'
export const wrong = 'This isn’t the site or app saved for that login.'
export const unreadable = 'I can’t read the fields here. Check Accessibility or try another browser.'
export const changed = 'The page changed while I was filling it. Check the fields and try again.'
export const frames = 'I found more than one matching frame. Open the form on its own.'
export interface Reader { helper: Pick<ComputerHelper, 'call'>; app: AppInfo; signal: AbortSignal }
export interface Page {
  web?: string
  address?: string
  /** The pages this one is framed in, outermost first. */
  around: Page[]
  fields: Field[]
  buttons: { id: string; label: string }[]
  links: { id: string; label: string }[]
  text: string
  title: string
  /** The browser's tabs, as far as its window tells them. */
  tabs: string[]
  truncated: boolean
}

type Target = TargetInfo & { url?: string; name?: string }
async function resolve({ helper, app, signal }: Reader, ids: string[]) {
  const results: Target[] = []
  for (let start = 0; start < ids.length; start += 50) {
    signal.throwIfAborted()
    const targets = ids.slice(start, start + 50).map(id => ({ id }))
    const reply = await helper.call<{ targets: Target[] }>('resolve', { targets })
    for (const [index, { id }] of targets.entries()) {
      const t = reply.targets[index]
      if (!t || t.id !== id || !t.app || t.app.pid !== app.pid || t.app.bundleId !== app.bundleId || !t.role)
        throw new Refused(changed)
      results.push(t)
    }
  }
  return results
}

// Chrome may initially expose just its toolbar. Ask the helper to enable
// page accessibility on the first read and give the browser time to respond.
// Never resolve the address bar or use its value as evidence of the site.
export async function visiblePages(ctx: Reader): Promise<Page[]> {
  const expectWeb = browser(ctx.app.bundleId)
  const end = performance.now() + 2500
  do {
    const areas = await readPages(ctx, expectWeb)
    if (areas.length) return areas
    const left = end - performance.now()
    if (left <= 0) break
    await sleep(Math.min(100, left), undefined, { signal: ctx.signal })
  } while (performance.now() < end)
  throw new Refused(missingAddress)
}

// The tree provides nesting, never proof of origin. Resolve field metadata and
// web addresses in bounded batches. Buttons only need resolution before a click.
async function readPages(ctx: Reader, expectWeb: boolean): Promise<Page[]> {
  const { app, helper, signal } = ctx
  signal.throwIfAborted()
  const tree = await helper.call<{ app?: AppInfo; text: string; refused?: boolean; truncated?: boolean }>(
    'tree', { app: String(app.pid), forms: true, expectWeb, max_nodes: 12000, max_depth: 60 })
  if (tree.refused || (tree.app && tree.app.pid !== app.pid)) throw new Refused(unreadable)
  if (!tree.text && !expectWeb) throw new Refused(unreadable)
  const create = (web?: string): Page => ({ web, around: [], fields: [], buttons: [], links: [], text: '', title: '', tabs: [], truncated: !!tree.truncated })
  const native = create()
  const areas: Page[] = []
  const stack: { indent: number; page: Page }[] = []
  const controls: { page: Page; id: string; role: string }[] = []
  for (const node of (tree.text ?? '').matchAll(/^( *)(e\d+) (\w+) *(.*)$/gm)) {
    const indent = node[1]!.length, id = node[2]!, role = node[3]!, line = node[4]!
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop()
    if (role === 'web') {
      const page = create(id)
      page.around = stack.map(s => s.page)
      page.title = /^"([^"]*)"/.exec(line)?.[1] ?? ''
      areas.push(page)
      stack.push({ indent, page })
      controls.push({ page, id, role })
      continue
    }
    const page = stack.at(-1)?.page ?? native
    if (/^(?:textfield|textarea|password|datefield|combobox)$/.test(role)) controls.push({ page, id, role })
    else if (role === 'button') page.buttons.push({ id, label: /^"([^"]*)"/.exec(line)?.[1] ?? '' })
    else {
      if (role === 'link') page.links.push({ id, label: /^"([^"]*)"/.exec(line)?.[1] ?? '' })
      if (role === 'tab' && page === native) page.tabs.push(/^"([^"]*)"/.exec(line)?.[1] ?? '')
      page.text += ' ' + line
    }
  }
  if (!areas.length && expectWeb) return []
  const selected = areas.length ? controls.filter(c => c.page.web) : controls
  const targets = await resolve(ctx, selected.map(c => c.id))
  for (const [i, { page, id, role }] of selected.entries()) {
    const t = targets[i]!
    if (role === 'web') {
      if (t.role !== 'AXWebArea') throw new Refused(changed)
      page.address = t.url
    } else {
      if (!/^AX(?:SecureTextField|TextField|TextArea|DateField|ComboBox)$/.test(t.role!) || t.secure !== (role === 'password'))
        throw new Refused(changed)
      // Google and others keep an unseen password field on the address step.
      if (/^hidden/i.test(t.name ?? '')) continue
      page.fields.push({ id, role, disabled: t.enabled === false, secure: t.secure, value: t.value,
        words: [t.label, t.placeholder, t.name].filter((s): s is string => !!s) })
    }
  }
  for (const page of areas) page.tabs = native.tabs
  return areas.length ? areas : [native]
}

export async function pages(ctx: Reader) {
  const areas = await visiblePages(ctx)
  if (!areas[0]?.web) return areas
  const safe = areas.filter(p => p.address && site(p.address, true))
  if (safe.length) return safe
  if (areas.some(p => p.address)) throw new Refused('I can only fill a secure HTTPS page on the standard port.')
  throw new Refused(missingAddress)
}

export async function button(ctx: Reader, page: Page, re: RegExp) {
  return press(ctx, page.buttons.filter(b => re.test(normal(b.label))), 'AXButton')
}

/** One control, checked against the page as it is now. */
export async function press(ctx: Reader, found: Page['buttons'], role: 'AXButton' | 'AXLink') {
  if (found.length !== 1) return
  const [target] = await resolve(ctx, [found[0]!.id])
  if (target?.role === role && target.enabled !== false && target.label === found[0]!.label) return found[0]
}

export function samePage(a: Page, b: Pick<Page, 'web' | 'address'>) {
  return a.web === b.web && a.address === b.address
}
