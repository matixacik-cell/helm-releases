/**
 * Small per-chat state the composer needs outside the main reducer: plan mode
 * on/off and the browser annotations waiting to be sent. Keyed by chat id
 * ('draft' = the home screen's new task). Not saved between launches.
 */
import { useSyncExternalStore } from 'react'
import type { Annotation } from '@shared/annotate'

export const DRAFT_KEY = 'draft'

const planMode = new Map<string, boolean>()
const annotations = new Map<string, Annotation[]>()
const listeners = new Set<() => void>()
let version = 0

function changed(): void {
  version++
  for (const l of listeners) l()
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function isPlanMode(key: string): boolean {
  return planMode.get(key) === true
}

export function setPlanMode(key: string, on: boolean): void {
  if (isPlanMode(key) === on) return
  if (on) planMode.set(key, true)
  else planMode.delete(key)
  changed()
}

export function usePlanMode(key: string): boolean {
  return useSyncExternalStore(subscribe, () => isPlanMode(key))
}

const EMPTY: Annotation[] = []

export function annotationsOf(key: string): Annotation[] {
  return annotations.get(key) ?? EMPTY
}

export function addAnnotation(a: Annotation): void {
  const list = annotationsOf(a.chatId)
  if (list.some((x) => x.id === a.id)) return
  annotations.set(a.chatId, [...list, a])
  changed()
}

export function removeAnnotation(key: string, id: string): void {
  const list = annotationsOf(key).filter((a) => a.id !== id)
  if (list.length) annotations.set(key, list)
  else annotations.delete(key)
  changed()
}

export function clearAnnotations(key: string): void {
  if (annotations.delete(key)) changed()
}

export function useAnnotations(key: string): Annotation[] {
  return useSyncExternalStore(subscribe, () => annotationsOf(key))
}

/** Ask the composer to take focus (Plan card "Revise"). */
export function focusComposer(): void {
  window.dispatchEvent(new CustomEvent('helm:composer-focus'))
}

/** For tests. */
export function resetComposerExtras(): void {
  planMode.clear()
  annotations.clear()
  changed()
}

export const composerExtrasVersion = () => version
