import type { LiveState } from './session'

type BrowserTab = { id: string; title: string; active: boolean; site?: string }

function domain(line: string) {
  const url = /\burl "(https?:\/\/[^"]+)"/i.exec(line)?.[1]
  if (url) {
    try { return new URL(url).hostname } catch { /* clipped URL */ }
  }
}

// Parse the permission-checked tree *before* the model view is shortened.
// A page can have its own tabs. Never treat those as browser controls.
export function readTabs(tree: string) {
  const tabs: BrowserTab[] = []
  let page = -1
  let site: string | undefined
  let documentTitle: string | undefined
  let partial = false
  for (const row of tree.split('\n')) {
    const line = row.trimStart()
    const depth = row.length - line.length
    if (!line) continue
    if (line.startsWith('…')) partial = true
    if (depth <= page) page = -1
    if (page >= 0) continue
    if (/^e\d+ web(?:area)?\b/i.test(line)) {
      page = depth
      if (!site) {
        site = domain(line)
        documentTitle = /^e\d+ web(?:area)? "([^"]+)"/i.exec(line)?.[1]
      }
      continue
    }
    const match = /^(e\d+) tab ("(?:[^"\\]|\\.)*")(.*)$/i.exec(line)
    if (!match) {
      if (/^e\d+ tab\b/i.test(line)) partial = true
      continue
    }
    try {
      const title: string = JSON.parse(match[2]!)
      const flags = match[3]!.replace(/"(?:[^"\\]|\\.)*"/g, '')
      tabs.push({ id: match[1]!, title, active: /\b(?:selected|on)\b/.test(flags), site: domain(match[3]!) })
    } catch { partial = true }
  }
  const selected = tabs.filter(t => t.active)
  const active = selected.length === 1 ? selected[0] : undefined
  // The old document can linger behind a newly selected tab.
  if (active && documentTitle === active.title) active.site ??= site
  return { tabs, active, site, partial: partial || !active }
}

// Only reuse a pre-existing tab during speech when the browser itself
// shows an empty start page. A site can give itself a convincing title.
export function emptyTab(state: LiveState) {
  const { active, site } = readTabs(state.tree)
  if (!active || active.site || site || state.closed || state.front !== state.app) return false
  return /^(New Tab|Start Page|about:blank)$/.test(active.title) &&
    /^\s*e\d+ (?:textfield|combobox) "(?:Address and search bar|Smart Search Field)" = ""/m.test(state.tree) &&
    /^\s*e\d+ web(?:area)? "(?:New Tab|Start Page|about:blank)"(?: focused)?$/mi.test(state.tree)
}

// Keep positions stable even for long strips. Do not retain actionable IDs,
// paths, queries or editable fields across utterances.
export interface TabSnapshot {
  pid?: number
  titles: string[]
  sites: Map<string, string>
  summary: { app: string; active?: string; ordered: string[]; partial?: boolean }
}

export function tabSnapshot(state: LiveState, mask: (text: string) => string, previous?: TabSnapshot): TabSnapshot {
  const { tabs, active, site, partial } = readTabs(state.tree)
  const titles = tabs.map(t => mask(t.title))
  const width = Math.max(12, Math.min(96, Math.floor(4200 / Math.max(1, tabs.length))))
  // A background tab may expose just a title. Keep its previously
  // observed domain only while it has a unique, unchanged title.
  const sites = new Map<string, string>()
  const known = state.pid && previous?.pid === state.pid ? previous.sites : undefined
  const counts = new Map<string, number>()
  for (const title of titles) counts.set(title, 1 + (counts.get(title) ?? 0))
  const ordered = titles.map((title, i) => {
    const tab = tabs[i]!
    const unique = counts.get(title) === 1
    const host = tab.site ? mask(tab.site) : unique && !tab.active ? known?.get(title) : undefined
    if (unique && host) sites.set(title, host)
    const label = host && !title.includes(host) ? host + ' ' + title : title
    return label.length <= width ? label : label.slice(0, width - 1) + '…'
  })
  return {
    pid: state.pid, titles, sites,
    summary: {
      app: state.app!,
      active: active ? mask(active.title) : site && mask(site),
      ordered,
      partial: partial || undefined
    }
  }
}

// The position selects a tab. An accessibility ID anchors a mark or drag.
// Expose IDs only from this turn's checked window, never from call memory.
export function tabContext(snapshot: TabSnapshot, current?: string) {
  const live = current ? readTabs(current).tabs : undefined
  const ordered = snapshot.summary.ordered.map((label, index) => {
    const tab = live?.[index]
    const id = tab && tab.title === snapshot.titles[index] ? tab.id + ' ' : ''
    return (index + 1) + '. ' + id + label
  })
  return { ...snapshot.summary, ordered, cached: !live || undefined }
}

export function tabResult(state: LiveState) {
  const { active, site } = readTabs(state.tree)
  if (!active) return site ? 'Page: ' + site : 'Active tab unconfirmed.'
  const host = active.site && !active.title.includes(active.site) ? ' (' + active.site + ')' : ''
  return 'Active tab: ' + active.title + host
}
