import { loadingOnly } from './view'

/** Order applies to the items that match the request. */
export const listPlace = 'For a choice from a list, first narrow the items to the named subject and kind. Ignore general shortcuts when specific items are visible. Labels can identify a list without a heading. For a request about a prior state of the item in front, a group of timestamped choices in its view can be the history, even if the rows only show dates and times. Compare those rows before asking. Read if it is unclear what those rows belong to. A time boundary excludes items on the wrong side. Apply the requested order to the remaining items using their actual timestamps. Just before or after a time means the closest eligible item to that time. Use list order when it is the only order shown. When the request is a choice followed by applying it, select the item now and retain the apply step in left. Never use a control that sends, buys or deletes to browse choices.'

const LOOK_MS = 100
/** Nothing shows yet. Most buttons answer at once or not at all, so the fast model is asked soon and hears about it. */
const SAME_MS = 250
/** The same for a link or a tab at first, and for a button once the model found nothing fitting. */
const LINK_MS = 1500
/** New content is on its way: the old one went, something says it is loading, or it was a way to somewhere else. */
const COMING_MS = 4000

export interface Press { tree: string; id: string; at: number }
type Look = 'new' | 'coming' | 'same'

const line = /^\s*(?:([ep]\d+) )?(\w+)(?: "((?:\\.|[^"\\])*)")?(.*)$/
const read = (row: string) => {
  const [, id, role = '', label = '', rest = ''] = line.exec(row) ?? []
  return { id, role: role.toLowerCase(), label, rest }
}
export function itemSwitch(row: string, control: 'pin' | 'star') {
  const { role, label, rest } = read(row)
  const state = /^ (on|off)(?:\s|$)/.exec(rest)?.[1]
  if (!state || !/^(?:switch|toggle|checkbox|button)$/.test(role) || !new RegExp('^' + control + '(?: |$)', 'i').test(label)) return
  return { label, on: state === 'on' }
}
const leads = /^(?:tab|link)$/
/** Being the chosen one says that the press went through, not that its content is there. */
const bare = (rest: string) => rest.replace(/ (?:selected|focused)\b/g, '')
const passive = /^(?:text|image|heading)$/
const busy = /^(?:progress|progressindicator|busyindicator|spinner)$/

/** What the window holds, without IDs and states. A clock or a counter is no news. */
function contents(tree: string) {
  const found = new Map<string, number>()
  for (const row of tree.split('\n').slice(1)) {
    const { role, label } = read(row)
    if (!label || role === 'heading' || role === 'web' || busy.test(role) || /^loading\b/i.test(label)) continue
    const key = role + ' ' + (passive.test(role) ? label.replace(/\d+/g, '#') : label)
    found.set(key, (found.get(key) ?? 0) + 1)
  }
  return found
}
const more = (a: Map<string, number>, b: Map<string, number>) => [...b].some(([key, n]) => n > (a.get(key) ?? 0))

/** Does the window hold anything it did not hold before? */
export const brought = (before: string, after: string) => more(contents(before), contents(after))

/** Did the press bring something? Never judged by what it is about, only by what stands there now. */
export function look(press: Press, tree: string): Look {
  const row = (t: string) => t.split('\n').map(read).find(r => r.id === press.id)
  const was = row(press.tree), is = row(tree)
  const before = contents(press.tree), after = contents(tree)
  if (more(before, after)) return 'new'
  if (more(after, before) || loadingOnly(tree) || tree.split('\n').some(r => busy.test(read(r).role))) return 'coming'
  // A switch or a button that shows its new state has answered.
  if (was && is && (was.label !== is.label || bare(was.rest) !== bare(is.rest))) return 'new'
  return 'same'
}

/**
 * Looks until the press was answered. Content that is there at the first look costs nothing extra.
 * `patient`: nothing fitting was found yet, so the window gets the full time.
 */
export async function settle<T extends { tree: string }>(press: Press, observe: () => Promise<T>, gone: (state: T) => boolean,
  sleep: (ms: number) => Promise<unknown>, patient = false, now = () => performance.now()): Promise<{ state: T; arrived: boolean }> {
  const pressed = press.tree.split('\n').map(read).find(r => r.id === press.id)
  const chosen = (row?: { rest: string }) => !!row && / selected\b/.test(row.rest)
  const still = chosen(pressed), lead = !!pressed && leads.test(pressed.role)
  for (let first = true; ; first = false) {
    const state = await observe()
    if (gone(state)) return { state, arrived: true }
    const is = look(press, state.tree)
    if (is === 'new') {
      if (first) return { state, arrived: true }
      // It came in while we waited. The rest of a list often follows at once.
      for (let last = state; ;) {
        await sleep(LOOK_MS)
        const next = await observe()
        if (gone(next) || !brought(last.tree, next.tree) || now() - press.at >= COMING_MS) return { state: next, arrived: true }
        last = next
      }
    }
    // It became the chosen one just now: what belongs to it follows.
    const taken = !still && chosen(state.tree.split('\n').map(read).find(r => r.id === press.id))
    const most = is === 'coming' || lead && (taken || patient) || taken && patient ? COMING_MS : still && !patient ? 0 : lead || patient ? LINK_MS : SAME_MS
    if (now() - press.at >= most) return { state, arrived: false }
    await sleep(LOOK_MS)
  }
}
