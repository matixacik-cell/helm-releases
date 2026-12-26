/**
 * What of a chat goes into localStorage. Code cards can add up (32 KB a step), and a full
 * localStorage stops EVERY chat from being remembered, so each chat keeps only its newest
 * code; an older step goes back to its plain row, with its counts in the summary line.
 */
import { codeSize } from '@shared/step-code'
import { capFileChanges, MAX_TURN_FILES } from '@shared/file-changes'
import type { Chat, TimelineItem } from '../types'

/** Characters of code one chat may keep when saved. */
export const SAVED_CODE_PER_CHAT = 256 * 1024

/**
 * A chat saved before file lists were capped (or one a friend sent) can hold thousands of files in one
 * changes card. The same cap as a fresh turn's; unchanged (the same object) when every list fits.
 */
export function capChanges(chat: Chat): Chat {
  let timeline: TimelineItem[] | null = null
  for (let i = 0; i < chat.timeline.length; i++) {
    const item = chat.timeline[i] as TimelineItem
    if (item.kind !== 'changes' || item.files.length <= MAX_TURN_FILES) continue
    const capped = capFileChanges(item.files)
    const omitted = capped.omitted!
    const was = item.omitted
    timeline ??= [...chat.timeline]
    timeline[i] = { ...item, files: capped.files, omitted: was ? { files: was.files + omitted.files, adds: was.adds + omitted.adds, dels: was.dels + omitted.dels } : omitted }
  }
  return timeline ? { ...chat, timeline } : chat
}

/** The chat to save: unchanged (the same object) when all its code fits. */
export function savedChat(given: Chat, noCode = false): Chat {
  const chat = capChanges(given)
  let left = noCode ? 0 : SAVED_CODE_PER_CHAT
  let timeline: TimelineItem[] | null = null
  for (let i = chat.timeline.length - 1; i >= 0; i--) {
    const item = chat.timeline[i] as TimelineItem
    if (item.kind !== 'tools' || !item.steps.some((s) => s.code)) continue
    let changed = false
    const steps = [...item.steps].reverse().map((s) => {
      if (!s.code) return s
      const size = codeSize(s.code)
      if (size <= left) {
        left -= size
        return s
      }
      left = 0
      changed = true
      const { code: _dropped, ...plain } = s
      return plain
    })
    if (!changed) continue
    timeline ??= [...chat.timeline]
    timeline[i] = { ...item, steps: steps.reverse() }
  }
  return timeline ? { ...chat, timeline } : chat
}
