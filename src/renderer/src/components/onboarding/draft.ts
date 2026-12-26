/**
 * Where a new install is in its welcome, and what was picked so far. Kept in this window's storage, so a reload, a
 * crash or closing the app goes on where they were; gone once the welcome is over. Someone who already uses the app
 * has none, and never sees any of it.
 */
import { useSyncExternalStore } from 'react'
import { BLOB_COLOR_IDS, BOT_SHAPES, type BlobColorId, type BotShapeId } from '@shared/blob'
import { isSource, type SourceId } from './sources'

/** `chat` = the app is open on the set-up chat; the other three are the pages. */
export type WelcomeStep = 'start' | 'connect' | 'chat' | 'hero'
const STEPS: WelcomeStep[] = ['start', 'connect', 'chat', 'hero']

/** An answer button of the set-up chat: a maker, or one of these. */
export type Answer = SourceId | 'else' | 'free' | 'done'

export interface SetupChatState {
  id: string
  /** What was connected when the chat last said so. */
  known: SourceId[]
  /** Under its last ready-made line: makers to connect right there, and answers to click. */
  rows: SourceId[]
  answers: Answer[]
  /** A pasted key was kept out of the chat: its field is open instead. */
  keyFor?: SourceId | 'any'
}

export interface WelcomeDraft {
  step: WelcomeStep
  /** What the app calls the person. */
  you: string
  hero: string
  color: BlobColorId
  body: BotShapeId
  chat?: SetupChatState
}

/** The Hero's name when none is typed. */
export const HERO_NAME = 'Nova'
export const FRESH: WelcomeDraft = { step: 'start', you: '', hero: HERO_NAME, color: 'orange', body: 'circle' }
export const heroName = (d: Pick<WelcomeDraft, 'hero'>): string => d.hero.trim().slice(0, 32) || HERO_NAME

const KEY = 'tinihero.setup'
const one = <T extends string>(v: unknown, of: readonly T[], or: T): T => (of.includes(v as T) ? (v as T) : or)
const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? v.slice(0, max) : undefined)
const sources = (v: unknown): SourceId[] => (Array.isArray(v) ? v.filter(isSource) : [])

function readChat(v: unknown): SetupChatState | undefined {
  const raw = v as Partial<SetupChatState> | undefined
  if (!raw || typeof raw.id !== 'string') return undefined
  const answers = Array.isArray(raw.answers) ? raw.answers.filter((a): a is Answer => isSource(a) || ['else', 'free', 'done'].includes(a)) : []
  return { id: raw.id, known: sources(raw.known), rows: sources(raw.rows), answers, ...(raw.keyFor === 'any' || isSource(raw.keyFor) ? { keyFor: raw.keyFor } : {}) }
}

function load(): WelcomeDraft | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Record<string, unknown> | null
    if (!raw || typeof raw !== 'object') return null
    const chat = readChat(raw.chat)
    const step = one(raw.step, STEPS, 'start')
    return {
      step: step === 'chat' && !chat ? 'connect' : step,
      you: text(raw.you, 60) ?? '',
      hero: text(raw.hero, 32) ?? HERO_NAME,
      color: one(raw.color, BLOB_COLOR_IDS, FRESH.color),
      body: one(raw.body, BOT_SHAPES, FRESH.body),
      ...(chat ? { chat } : {})
    }
  } catch {
    return null
  }
}

let draft: WelcomeDraft | null | undefined
const listeners = new Set<() => void>()
export const welcomeDraft = (): WelcomeDraft | null => (draft === undefined ? (draft = load()) : draft)

export function setWelcome(next: WelcomeDraft | null): void {
  draft = next
  try {
    if (next) localStorage.setItem(KEY, JSON.stringify(next))
    else localStorage.removeItem(KEY)
  } catch { /* It only means a reload starts over. */ }
  for (const l of listeners) l()
}
export const changeWelcome = (patch: Partial<WelcomeDraft>): void => setWelcome({ ...(welcomeDraft() ?? FRESH), ...patch })
export function changeSetupChat(patch: Partial<SetupChatState>): void {
  const d = welcomeDraft()
  if (d?.chat) setWelcome({ ...d, chat: { ...d.chat, ...patch } })
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}
export const useWelcome = (): WelcomeDraft | null => useSyncExternalStore(subscribe, welcomeDraft)

/** This chat is setting the app up right now. */
export const isSetupChat = (chatId: string | null | undefined): boolean => !!chatId && welcomeDraft()?.chat?.id === chatId
export const useIsSetupChat = (chatId: string | null | undefined): boolean => useWelcome()?.chat?.id === chatId && !!chatId

/** Tests: read the storage again. */
export function forgetWelcome(): void {
  draft = undefined
}
