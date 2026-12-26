/**
 * Half-typed messages: every chat (and New Task) keeps its own draft, the text, files,
 * skill and quote chips, the intent chip and the cursor. Held in memory so coming back
 * is instant, saved per chat in userData (localStorage lives there, like the chats) a
 * moment after each change, and cleared only when the message is sent.
 *
 * Two New Task panes at once: the first owns the saved "draft", a second gets its own
 * "draft:<pane>" that lasts while the pane does (empty panes are not saved).
 */
import type { AutomationSentence, ComposerIntent } from '../lib/intent'
import { couldBeSecret, namesSecret } from '@shared/private-line'
import type { SkillRef } from '../types'
import type { Attachment } from '../components/composer/attachments'
import { DRAFT_KEY } from './composer-extras'
import { hydrateQuotes, type PendingQuote } from './quotes'

export interface ComposerDraft {
  text: string
  caret?: number
  files?: Attachment[]
  skills?: SkillRef[]
  quotes?: PendingQuote[]
  intent?: ComposerIntent
  sentence?: AutomationSentence
  gallery?: boolean
  /** Goal mode armed: the next message starts a goal with this turn limit. */
  goalLimit?: number
}

const STORAGE_KEY = 'helm.drafts.v1'
const SAVE_MS = 300
const PANE_PREFIX = `${DRAFT_KEY}:`

const drafts = new Map<string, ComposerDraft>()
let saving = false
let calling = false
let timer: ReturnType<typeof setTimeout> | undefined

const isEmpty = (d: ComposerDraft) => !d.text && !d.files?.length && !d.skills?.length && !d.quotes?.length && !d.intent && d.goalLimit === undefined

function writeNow(): void {
  clearTimeout(timer)
  timer = undefined
  if (!saving) return
  try {
    const out: Record<string, ComposerDraft> = {}
    for (const [key, d] of drafts) {
      if (key.startsWith(PANE_PREFIX)) continue
      // Half a password must not reach the disk. The draft itself stays in memory.
      if (calling && (couldBeSecret(d.text) || namesSecret(d.text))) continue
      // Previews are big and can be made again from the file.
      out[key] = d.files ? { ...d, files: d.files.map(({ thumb: _t, ...f }) => f) } : d
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(out))
  } catch {
    // Storage full or blocked: the draft still lives until Helm closes.
  }
}

function scheduleSave(): void {
  if (!saving || timer !== undefined) return
  timer = setTimeout(writeNow, SAVE_MS)
}

/** A Live call is open, so a short draft may be a password. */
export const draftsOnCall = (on: boolean) => { calling = on }

export const draftOf = (key: string): ComposerDraft | null => drafts.get(key) ?? null

export function saveDraft(key: string, draft: ComposerDraft): void {
  if (isEmpty(draft)) {
    if (drafts.delete(key)) scheduleSave()
    return
  }
  drafts.set(key, draft)
  scheduleSave()
}

/** The cursor moved (no re-render, no other field changes). */
export function saveCaret(key: string, caret: number): void {
  const d = drafts.get(key)
  if (!d || d.caret === caret) return
  drafts.set(key, { ...d, caret })
  scheduleSave()
}

/** The message went out, or the chat was deleted. */
export function clearDraft(key: string): void {
  if (drafts.delete(key)) scheduleSave()
}

/** Bring the saved drafts back and start saving. `exists` drops drafts of chats that are gone. */
export function startSavingDrafts(exists: (chatId: string) => boolean): void {
  if (saving) return
  saving = true
  let raw: Record<string, ComposerDraft> = {}
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, ComposerDraft>
  } catch {
    return
  }
  for (const [key, d] of Object.entries(raw)) {
    if (!d || typeof d.text !== 'string') continue
    if (key !== DRAFT_KEY && !exists(key)) continue
    drafts.set(key, d)
    if (d.quotes?.length) hydrateQuotes(key, d.quotes)
  }
  // Quitting right after typing still keeps it.
  window.addEventListener('pagehide', writeNow)
}

/* ---- which New Task composer owns the saved draft ---- */

let holder: string | null = null

/** The draft key for a New Task composer in this pane (`solo` outside split view). */
export function newTaskDraftKey(paneId: string): string {
  return holder === null || holder === paneId ? DRAFT_KEY : `${PANE_PREFIX}${paneId}`
}

export function claimNewTaskDraft(paneId: string): () => void {
  holder ??= paneId
  return () => {
    if (holder === paneId) holder = null
  }
}

/** For tests. */
export function resetDrafts(): void {
  drafts.clear()
  holder = null
  saving = false
  clearTimeout(timer)
  timer = undefined
}

/** For tests: write now instead of waiting for the delay. */
export const flushDrafts = writeNow
