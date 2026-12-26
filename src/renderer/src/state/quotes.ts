/**
 * Quotes waiting in a chat's composer (select text in the chat -> "Ask").
 * Keyed by chat id, like the browser annotations in composer-extras.ts. Saved
 * with the chat's draft (composer-drafts.ts). Several Asks stack; each chip removes its own.
 */
import { useSyncExternalStore } from 'react'
import { cleanQuote } from '../lib/quote'

export interface PendingQuote {
  id: string
  text: string
}

const quotes = new Map<string, PendingQuote[]>()
const listeners = new Set<() => void>()
let seq = 0

function changed(): void {
  for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

const EMPTY: PendingQuote[] = []

export function quotesOf(key: string): PendingQuote[] {
  return quotes.get(key) ?? EMPTY
}

/** Add a quote to a chat's composer. Returns its id, or null for empty text or the same text twice in a row. */
export function addQuote(key: string, raw: string): string | null {
  const text = cleanQuote(raw)
  if (!text) return null
  const list = quotesOf(key)
  if (list.at(-1)?.text === text) return null
  const id = `quote_${(++seq).toString(36)}`
  quotes.set(key, [...list, { id, text }])
  changed()
  return id
}

export function removeQuote(key: string, id: string): void {
  const list = quotesOf(key)
  const next = list.filter((q) => q.id !== id)
  if (next.length === list.length) return
  if (next.length) quotes.set(key, next)
  else quotes.delete(key)
  changed()
}

/** A saved draft's quotes after a restart (fresh ids: this launch's counter started over). */
export function hydrateQuotes(key: string, saved: PendingQuote[]): void {
  quotes.set(key, saved.map((q, i) => ({ id: `saved_${i}`, text: q.text })))
  changed()
}

export function clearQuotes(key: string): void {
  if (quotes.delete(key)) changed()
}

export function useQuotes(key: string): PendingQuote[] {
  return useSyncExternalStore(subscribe, () => quotesOf(key))
}

/** For tests. */
export function resetQuotes(): void {
  quotes.clear()
  seq = 0
  changed()
}
