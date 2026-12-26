/**
 * The task monitor's content, derived purely from a chat (its timeline + the
 * saved `monitor` data). No engine knows about the panel: it
 * reads the same event stream the chat does, so it is right after a restart too.
 */
import { turnResults, type TurnResult } from '@shared/artifacts'
import type { FileChange } from '@shared/engine'
import type { ComputerShot } from '@shared/computer'
import { goalStatusLine } from '@shared/goal'
import type { Chat, TimelineItem, ToolStep, ToolStatus } from '../../types'
import { visibleItems } from '../../lib/chat-window'
import { isTurnStart, titleFromText } from '../../lib/timeline'
import { stepDetail, stepTitle } from './titles'
import { extractSources, hostOf } from '../../lib/sources'
import type { AddedSource, PlanItem, Recap } from './types'

export interface MonitorStep {
  id: string
  title: string
  detail?: string
  status: ToolStatus
  summary?: string
  kind: ToolStep['kind']
  startedAt?: number
  endedAt?: number
}

export interface MonitorTool {
  key: string
  label: string
  count: number
}

export interface MonitorFile extends FileChange {
  /** The turn that last changed it (the Changes panel opens that diff). */
  turnId: string
  /** The task made this file (it was new in one of its turns). */
  created: boolean
}

export interface MonitorPage {
  url: string
  /** Host with its port ("localhost:3000", "github.com"). */
  host: string
  /** Where it came from: a step that opened or fetched it, or a link in an answer (source chips). */
  from: 'step' | 'answer'
  /** "localhost:3000/about" (no scheme). */
  label: string
  /** How many times it was opened. */
  count: number
}

export interface MonitorReadFile {
  path: string
  name: string
}

export interface MonitorModel {
  /** The chat's goal (goal mode), else the user's first message. */
  goal?: string
  /** A real goal's progress ("Goal running", "Paused: it stopped making progress"). */
  goalProgress?: string
  /** The latest screenshot computer use took in this task. */
  screen?: ComputerShot
  plan: PlanItem[]
  recap?: Recap
  /** Commands of the latest turn still running after a while (long commands). */
  longCommands: MonitorStep[]
  /** Tools of the latest turn, most used first. */
  tools: MonitorTool[]
  /** Skill chips sent with the latest turn's message. */
  skills: string[]
  /** Every step of the latest turn, in order. */
  steps: MonitorStep[]
  /** Files the task changed (all turns, latest state per file). */
  files: MonitorFile[]
  /** Changed files no turn lists any more (a big install): counted, not named. */
  filesOmitted: number
  /** Pages, documents and pictures it made, by the chat's own rule: what each turn shows, then the rest. */
  artifacts: TurnResult<MonitorFile>[]
  /** How many of them show before Show more. */
  artifactsShown: number
  pages: MonitorPage[]
  readFiles: MonitorReadFile[]
  added: AddedSource[]
  /** Finished turns (for the recap cache). */
  turns: number
}

/** A command running this long shows as a background process. */
export const LONG_COMMAND_MS = 8_000

const ARTIFACT_EXT = /\.(html?|md|markdown|pdf|png|jpe?g|gif|webp|svg)$/i

export function buildMonitor(chat: Chat, now = Date.now()): MonitorModel {
  const t = visibleItems(chat)
  const firstUser = t.find((i): i is Extract<TimelineItem, { kind: 'user' }> => i.kind === 'user' && !i.steer)
  const lastStart = findLastIndex(t, isTurnStart)
  const turn = lastStart >= 0 ? t.slice(lastStart) : t
  const turnUser = lastStart >= 0 ? (t[lastStart] as Extract<TimelineItem, { kind: 'user' }>) : undefined
  const turnSteps = turn.flatMap((i) => (i.kind === 'tools' ? i.steps : []))
  // The panel is rebuilt on every streamed frame: what comes from the whole timeline is kept while
  // the items it came from are the same ones (a delta replaces one text item, not the tool rows).
  const toolItems = t.filter((i) => i.kind === 'tools')
  const changeItems = t.filter((i) => i.kind === 'changes')
  const doneTexts = t.filter((i) => i.kind === 'text' && i.done)
  const allSteps = bySeq(`${chat.id}:steps`, toolItems, () => toolItems.flatMap((i) => (i.kind === 'tools' ? i.steps : [])))

  const steps = turnSteps.map(toStep)
  const longCommands = chat.running ? steps.filter((s) => s.kind === 'bash' && s.status === 'running' && s.startedAt !== undefined && now - s.startedAt >= LONG_COMMAND_MS) : []

  const files = bySeq(`${chat.id}:files`, changeItems, () => changedFiles(changeItems))
  const made = bySeq(`${chat.id}:artifacts`, [files], () => madeFiles(files))
  const pages = bySeq(`${chat.id}:pages`, [allSteps, ...doneTexts], () => withAnswerSources(webPages(allSteps), doneTexts))
  const read = bySeq(`${chat.id}:read`, [allSteps], () => readFiles(allSteps))
  let filesOmitted = 0
  for (const i of changeItems) if (i.kind === 'changes' && i.omitted && !i.undone) filesOmitted += i.omitted.files
  const shot = findLastIndex(t, (i) => i.kind === 'screen')
  return {
    ...(chat.goal ? { goal: goalOf(chat.goal.text), goalProgress: goalStatusLine(chat.goal) } : firstUser ? { goal: goalOf(firstUser.text) } : {}),
    ...(shot >= 0 ? { screen: (t[shot] as Extract<TimelineItem, { kind: 'screen' }>).shot } : {}),
    plan: chat.monitor?.plan ?? [],
    ...(chat.monitor?.recap ? { recap: chat.monitor.recap } : {}),
    longCommands,
    tools: toolCounts(turnSteps),
    skills: turnUser?.skills ?? [],
    steps,
    files,
    filesOmitted,
    artifacts: made.artifacts,
    artifactsShown: made.shown,
    pages,
    readFiles: read,
    added: chat.monitor?.sources ?? [],
    turns: finishedTurns(chat)
  }
}

interface SeqSlot {
  keys: readonly object[]
  value: unknown
}
const seqCache = new Map<string, SeqSlot>()
const SEQ_SLOTS_MAX = 400

/** The last answer for this slot, as long as it was made from the same objects, in the same order. */
function bySeq<V>(slot: string, keys: readonly object[], make: () => V): V {
  const hit = seqCache.get(slot)
  if (hit && hit.keys.length === keys.length && hit.keys.every((k, i) => k === keys[i])) return hit.value as V
  const value = make()
  if (seqCache.size >= SEQ_SLOTS_MAX) seqCache.clear()
  seqCache.set(slot, { keys, value })
  return value
}

/** The task's goal in short: goal mode's goal, else the user's first message. */
export function goalOf(text: string): string {
  return titleFromText(text, 140)
}

/**
 * Timeline items and steps are replaced, never edited, when they change. So what is read from one of them (regexes,
 * URL parsing) is kept with it, and a streaming delta only pays for the item that changed.
 */
function once<K extends object, V>(memo: WeakMap<K, V>, key: K, make: (key: K) => V): V {
  const hit = memo.get(key)
  if (hit !== undefined) return hit
  const value = make(key)
  memo.set(key, value)
  return value
}

const stepMemo = new WeakMap<ToolStep, MonitorStep>()
const toStep = (s: ToolStep): MonitorStep => once(stepMemo, s, readStep)

function readStep(s: ToolStep): MonitorStep {
  const detail = stepDetail(s)
  return {
    id: s.id,
    title: stepTitle(s),
    ...(detail !== undefined ? { detail } : {}),
    status: s.status,
    ...(s.summary !== undefined ? { summary: s.summary } : {}),
    kind: s.kind,
    ...(s.startedAt !== undefined ? { startedAt: s.startedAt } : {}),
    ...(s.endedAt !== undefined ? { endedAt: s.endedAt } : {})
  }
}

type StepFacts = Pick<ToolStep, 'kind' | 'title' | 'detail' | 'tool'>
const familyMemo = new WeakMap<StepFacts, { key: string; label: string }>()

/** Which family a step belongs to ("Read", "Terminal", "Browser", an MCP server...). */
export const toolFamily = (s: StepFacts): { key: string; label: string } => once(familyMemo, s, readFamily)

function readFamily(s: StepFacts): { key: string; label: string } {
  const tool = s.tool ?? ''
  const cmd = s.kind === 'bash' ? (s.detail ?? '').trim() : ''
  if (tool.startsWith('mcp__helm-browser__') || /^helm-browser\b/.test(cmd) || / in the browser$/.test(s.title)) return { key: 'browser', label: 'Browser' }
  if (tool === 'WebFetch' || tool === 'WebSearch' || /^(curl|wget|helm-web)\b/.test(cmd)) return { key: 'web', label: 'Web' }
  const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(tool)
  if (mcp) return { key: `mcp:${mcp[1]}`, label: mcp[1]! }
  switch (s.kind) {
    case 'read':
      return { key: 'read', label: 'Read' }
    case 'write':
    case 'edit':
      return { key: 'edit', label: 'Edit' }
    case 'bash':
      return { key: 'terminal', label: 'Terminal' }
    case 'search':
      return { key: 'search', label: 'Search' }
    default:
      return { key: tool ? `tool:${tool}` : 'other', label: tool || 'Other' }
  }
}

export function toolCounts(steps: readonly ToolStep[]): MonitorTool[] {
  const out = new Map<string, MonitorTool>()
  for (const s of steps) {
    const f = toolFamily(s)
    const cur = out.get(f.key)
    if (cur) cur.count++
    else out.set(f.key, { ...f, count: 1 })
  }
  return [...out.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

/**
 * Every file the task changed, newest first: its latest status and turn, its
 * +/- summed over all turns. Undone changes are left out.
 */
export function changedFiles(t: readonly TimelineItem[]): MonitorFile[] {
  const byPath = new Map<string, MonitorFile>()
  for (const i of t) {
    if (i.kind !== 'changes') continue
    for (const f of i.files) {
      if (i.undone?.restored.includes(f.path)) continue
      const prev = byPath.get(f.path)
      byPath.delete(f.path)
      byPath.set(f.path, {
        ...f,
        turnId: i.id,
        adds: (prev?.adds ?? 0) + f.adds,
        dels: (prev?.dels ?? 0) + f.dels,
        created: (prev?.created ?? false) || f.status === 'added'
      })
    }
  }
  return [...byPath.values()].reverse()
}

/** What it made for the user, turn by turn: at most a few of each turn first, then the rest. */
function madeFiles(files: readonly MonitorFile[]): { artifacts: TurnResult<MonitorFile>[]; shown: number } {
  const turns = new Map<string, MonitorFile[]>()
  for (const f of files) {
    const turn = turns.get(f.turnId)
    if (turn) turn.push(f)
    else turns.set(f.turnId, [f])
  }
  const all = [...turns.values()].map((turn) => turnResults(turn.filter((f) => f.created && f.status !== 'deleted' && ARTIFACT_EXT.test(f.name)), {}, turn))
  const shown = all.flatMap((r) => r.shown)
  // Two turns can fill the same folder.
  const key = (r: TurnResult<MonitorFile>) => ({ ...r, key: r.kind === 'set' ? `${(r.set.files[0] as MonitorFile).turnId}:${r.key}` : r.key })
  return { artifacts: [...shown, ...all.flatMap((r) => r.more)].map(key), shown: shown.length }
}

const URL_RE = /\bhttps?:\/\/[^\s"'<>`)\]}]+|\b(?:localhost|127\.0\.0\.1):\d+[^\s"'<>`)\]}]*/i

const urlMemo = new WeakMap<StepFacts, string | null>()

/** The URL a step opened or fetched (browser, WebFetch, curl/wget), if any. */
export const stepUrl = (s: StepFacts): string | undefined => once(urlMemo, s, (x) => readUrl(x) ?? null) ?? undefined

function readUrl(s: StepFacts): string | undefined {
  const f = toolFamily(s)
  const opens = f.key === 'web' || (f.key === 'browser' && (/^Opened /.test(s.title) || /navigate/.test(s.tool ?? '') || /helm-browser\s+navigate/.test(s.detail ?? '')))
  if (!opens) return undefined
  const m = URL_RE.exec(`${s.detail ?? ''} ${s.title}`)
  if (!m) return undefined
  const raw = m[0].replace(/[.,;:]+$/, '')
  return /^https?:\/\//i.test(raw) ? raw : `http://${raw}`
}

const placeMemo = new Map<string, { host: string; label: string }>()
const PLACES_MAX = 2000

/** Where a URL points; the same few URLs come back on every event. */
function placeOf(url: string): { host: string; label: string } {
  const hit = placeMemo.get(url)
  if (hit) return hit
  let place = { host: url, label: url }
  try {
    const u = new URL(url)
    place = { host: u.host, label: `${u.host}${u.pathname === '/' ? '' : u.pathname}` }
  } catch {
    // keep the raw text
  }
  if (placeMemo.size >= PLACES_MAX) placeMemo.clear()
  placeMemo.set(url, place)
  return place
}

export function webPages(steps: readonly ToolStep[]): MonitorPage[] {
  const out = new Map<string, MonitorPage>()
  for (const s of steps) {
    const url = stepUrl(s)
    if (!url) continue
    const cur = out.get(url)
    if (cur) cur.count++
    else out.set(url, { url, ...placeOf(url), count: 1, from: 'step' })
  }
  return [...out.values()]
}

/** One page however it is written (http/https, www, #section, trailing slash). */
const pageKey = (url: string) => url.replace(/#.*$/, '').replace(/\/+$/, '').replace(/^http:/, 'https:').replace('://www.', '://')

interface AnswerLink {
  key: string
  page: MonitorPage
}
const answerMemo = new WeakMap<TimelineItem, AnswerLink[]>()
const readAnswer = (i: TimelineItem): AnswerLink[] =>
  i.kind !== 'text'
    ? []
    : extractSources(i.text, 20).map((s) => ({ key: pageKey(s.url), page: { url: s.url, host: hostOf(s.url) || s.host, label: s.label, count: 1, from: 'answer' as const } }))

/** The pages it opened, then the links its answers cite (calm steps' source chips), once each. */
export function withAnswerSources(pages: MonitorPage[], t: readonly TimelineItem[]): MonitorPage[] {
  const seen = new Set(pages.map((p) => pageKey(p.url)))
  const out = [...pages]
  for (const i of t) {
    if (i.kind !== 'text' || !i.done) continue
    for (const { key, page } of once(answerMemo, i, readAnswer)) {
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ...page })
    }
  }
  return out
}

/** Files the brain read (by path, first time order). */
export function readFiles(steps: readonly ToolStep[]): MonitorReadFile[] {
  const seen = new Map<string, MonitorReadFile>()
  for (const s of steps) {
    if (s.kind !== 'read' || !s.detail || s.status === 'failed') continue
    const path = s.detail.trim()
    if (!path || path.includes('\n')) continue
    if (!seen.has(path)) seen.set(path, { path, name: path.split(/[\\/]/).pop() || path })
  }
  return [...seen.values()]
}

/** Turns that finished (complete, stopped or failed): the recap cache key. */
export function finishedTurns(chat: Chat): number {
  const starts = visibleItems(chat).filter(isTurnStart).length
  return chat.running ? Math.max(0, starts - 1) : starts
}

function findLastIndex<T>(arr: readonly T[], pred: (v: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i] as T)) return i
  return -1
}
