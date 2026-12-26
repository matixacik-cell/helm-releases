/**
 * "Move my dots to my dots computer", this side: the dots, their job and notes files, their chats
 * and their schedules arrive in one bundle (src/main/dots/move.ts makes it on the Mac). Each dot
 * gets a folder here, its chat follows it (its old conversation code stays on the Mac, so its AI
 * starts a fresh session and hears a short note), and its schedules are saved again here.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { slugOf, type Dot, type DotWatchState } from '@shared/dots'
import { restoreChat, type HeadlessHelm } from './headless'
import type { Chat } from '../renderer/src/types'

import { MEMORY_FILE } from '@shared/dot-memory'
import { DOT_NAME } from '@shared/edition'
import { DotMemory, OwnerMemory } from '../main/dots/memory'

export interface DotsBundle {
  v: 1
  dots: Dot[]
  watchState?: Record<string, Record<string, DotWatchState>>
  /** dot id -> its text files (instructions.md, notes/*.md), relative to its folder. */
  files?: Record<string, { file: string; text: string }[]>
  /** The dots' chats (`dot_<id>`), as the Mac's window saved them. */
  chats?: Chat[]
  /** Its schedules (Automations entries with `dot` set). */
  automations?: Record<string, unknown>[]
  /** The owner profile the user's dots share (merged: the user's own lines and newer lines win). */
  owner?: string
}

export interface ImportDeps {
  dataDir: string
  dotsRoot: string
  helm: HeadlessHelm
  saveAutomation(raw: unknown): unknown
  /** DotService.adopt (set by main.ts before any import). */
  adopt?(dots: Dot[], watchState: Record<string, Record<string, DotWatchState>>): string[]
  relinkTimers?(dot: string, ids: ReadonlyMap<string, string>): void
}

const FILE = /^(instructions\.md|notes\/[\w .-]{1,80}\.md)$/
const MOVED_NOTE = `(Note from Tinihero: you were moved to the user’s always-on ${DOT_NAME.dots} computer. Your files moved with you; the conversation above happened on the Mac, so read your job and notes before you carry on.)`

let adopter: ImportDeps['adopt']
let relinkTimers: ImportDeps['relinkTimers']
/** main.ts hands the dots' service here once it runs. */
export function setAdopter(fn: ImportDeps['adopt'], relink?: ImportDeps['relinkTimers']): void {
  adopter = fn
  relinkTimers = relink
}

export function isBundle(raw: unknown): raw is DotsBundle {
  const b = raw as Partial<DotsBundle> | null
  return !!b && b.v === 1 && Array.isArray(b.dots) && b.dots.every((d) => typeof d?.id === 'string' && typeof d.name === 'string')
}

export function importBundle(raw: unknown, deps: ImportDeps): { moved: number; skipped: number } {
  if (!isBundle(raw)) throw new Error(`That is not a ${DOT_NAME.dots} bundle from Tinihero.`)
  const adopt = deps.adopt ?? adopter
  if (!adopt) throw new Error(`${DOT_NAME.Dots} are not running yet.`)
  if (typeof raw.owner === 'string' && raw.owner.length <= 200_000) {
    try {
      mkdirSync(deps.dataDir, { recursive: true })
      new OwnerMemory(deps.dataDir).merge(raw.owner)
    } catch { /* An invalid profile is left out; the dots still move. */ }
  }
  const fresh: Dot[] = []
  let skipped = 0
  const known = new Set(deps.helm.dotChats().map((c) => c.id))
  for (const d of raw.dots) {
    if (known.has(`dot_${d.id}`)) {
      skipped++
      continue
    }
    const base = slugOf(d.name)
    let slug = base
    for (let n = 2; existsSync(join(deps.dotsRoot, slug)); n++) slug = `${base}-${n}`
    const dir = join(deps.dotsRoot, slug)
    mkdirSync(join(dir, 'notes'), { recursive: true })
    for (const f of raw.files?.[d.id] ?? []) {
      if (f?.file === MEMORY_FILE && typeof f.text === 'string' && f.text.length <= 200_000) {
        try { new DotMemory(dir).restore(f.text) } catch { /* Leave an invalid memory file out. */ }
        continue
      }
      if (typeof f?.file !== 'string' || typeof f.text !== 'string' || !FILE.test(f.file) || f.file.includes('..')) continue
      writeFileSync(normalize(join(dir, f.file)), f.text.slice(0, 200_000))
    }
    if (!existsSync(join(dir, 'instructions.md'))) writeFileSync(join(dir, 'instructions.md'), '')
    fresh.push({ ...d, dir })
  }
  const added = new Set(adopt(fresh, raw.watchState ?? {}))
  for (const d of fresh) {
    if (!added.has(d.id)) continue
    const chat = raw.chats?.find((c) => c?.id === `dot_${d.id}`)
    if (chat && Array.isArray(chat.timeline)) {
      const { sessionId: _s, sessionOwner: _o, parked: _p, engine: _e, restart: _r, ...rest } = restoreChat(chat)
      const moved: Chat = { ...rest, dir: d.dir, projectId: null, pendingNote: MOVED_NOTE, epoch: (chat.epoch ?? 0) + 1 }
      deps.helm.dispatch({ type: 'chat/create', chat: moved, quiet: true })
    }
    const timers = new Map<string, string>()
    for (const a of raw.automations ?? []) {
      if (a?.dot !== d.id) continue
      const { id: _id, ...rest } = a
      try {
        const saved = deps.saveAutomation({ ...rest, workspace: d.dir }) as { id?: string } | null
        if (typeof _id === 'string' && typeof saved?.id === 'string') timers.set(_id, saved.id)
      } catch {
        // A schedule that does not validate here is left behind (its dot still moved).
      }
    }
    if (timers.size) (deps.relinkTimers ?? relinkTimers)?.(d.id, timers)
  }
  deps.helm.saveNow()
  return { moved: added.size, skipped: skipped + fresh.length - added.size }
}
