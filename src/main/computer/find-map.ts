// What each app was seen to hold: the names of its sections and settings, per app and version, so the second search goes
// straight there. Names only. Values, texts, lists and web pages never get here (find-walk.ts `mapRows`).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MapPart } from './find-walk'

interface AppMap { version: string; parts: MapPart[] }
export interface Panel { id: string; name: string; rows: [title: string, anchor: string][] }

const str = (v: unknown, max = 80): v is string => typeof v === 'string' && !!v && v.length <= max
const readable = (v: unknown): v is AppMap => {
  const m = v as AppMap
  return !!m && str(m.version) && Array.isArray(m.parts) && m.parts.length <= 80 &&
    m.parts.every(p => p && str(p.name) && Array.isArray(p.rows) && p.rows.length <= 200 && p.rows.every(r => Array.isArray(r) && r.length === 2 && str(r[0]) && str(r[1])))
}

export class AppMaps {
  private readonly maps = new Map<string, AppMap | undefined>()
  constructor(private readonly dir?: string) {}

  private file(app: string) { return this.dir && /^[\w.-]{1,150}$/.test(app) && !app.startsWith('.') ? join(this.dir, app + '.json') : undefined }

  /** A new version of the app starts from nothing: its sections may have moved. */
  get(app: string, version?: string): MapPart[] {
    if (!this.maps.has(app)) {
      const file = this.file(app)
      let saved: unknown
      try { saved = file && JSON.parse(readFileSync(file, 'utf8')) } catch { /* None yet. */ }
      this.maps.set(app, readable(saved) ? saved : undefined)
    }
    const map = this.maps.get(app)
    return map && version && map.version === version ? map.parts : []
  }

  learn(app: string, version: string | undefined, learned: MapPart[] = []) {
    if (!version || !learned.length) return
    const before = this.get(app, version)
    const parts = [...before.filter(p => !learned.some(l => l.name === p.name)), ...learned.map(({ name, rows }) => ({ name, rows }))].slice(-80)
    if (JSON.stringify(parts) === JSON.stringify(before)) return
    const map = { version, parts }
    this.maps.set(app, map)
    const file = this.file(app)
    if (!file) return
    try {
      mkdirSync(this.dir!, { recursive: true, mode: 0o700 })
      writeFileSync(file + '.new', JSON.stringify(map), { mode: 0o600 })
      renameSync(file + '.new', file)
    } catch { /* The next search walks again. */ }
  }
}

const scheme = 'x-apple.systempreferences:'

/** System Settings as macOS itself lists it, each name with its direct link, and what was read in its panels. */
export function systemMap(panels: Panel[], learned: MapPart[]): MapPart[] {
  return panels.map(({ id, name, rows }) => {
    // A few carry the name of the program instead of the one in the sidebar.
    const part = / |^[A-Z]?[^A-Z]+$/.test(name) ? name : /^com\.apple\.(\w+)-Settings/.exec(id)?.[1] ?? name
    // Windows gives its own links, one for each page, and none into a page.
    const open = id.includes(':') ? id : scheme + id
    const seen = learned.find(l => l.name === part)?.rows ?? []
    return { name: part, open, rows: [
      ...rows.map(([title, anchor]): MapPart['rows'][number] => ['setting', title, anchor ? open + '?' + encodeURI(anchor) : open]),
      ...seen.filter(([, label]) => !rows.some(([title]) => title === label))
    ] }
  })
}
