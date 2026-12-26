import { describe, expect, it } from 'vitest'
import type { FileChange } from '@shared/engine'
import { MAX_TURN_FILES } from '@shared/file-changes'
import { newChat } from '../state/store'
import type { Chat, TimelineItem } from '../types'
import { capChanges, savedChat } from './saved-chat'

const file = (path: string): FileChange => ({ path, name: path, status: 'added', adds: 2, dels: 1 })
const chatWith = (timeline: TimelineItem[]): Chat => ({ ...newChat(null, { brain: 'claude', access: 'full' }, 'hi', 1), timeline })

describe('capChanges', () => {
  it('a chat whose lists fit is the same object', () => {
    const c = chatWith([{ kind: 'changes', id: 't1', saved: true, files: [file('a.ts')] }])
    expect(capChanges(c)).toBe(c)
    expect(savedChat(c)).toBe(c)
  })

  it('a card saved with thousands of files keeps the cap and counts the rest, also on top of an earlier count', () => {
    const many = Array.from({ length: MAX_TURN_FILES + 300 }, (_, i) => file(`vendor/${i}.js`))
    const c = chatWith([
      { kind: 'user', id: 'u', text: 'install', at: 1 },
      { kind: 'changes', id: 't1', saved: true, files: [file('src/a.ts'), ...many], omitted: { files: 10, adds: 20, dels: 10 } }
    ])
    const out = capChanges(c)
    expect(out).not.toBe(c)
    const item = out.timeline[1] as Extract<TimelineItem, { kind: 'changes' }>
    expect(item.files.length).toBe(MAX_TURN_FILES)
    expect(item.files[0]!.path).toBe('src/a.ts')
    expect(item.omitted).toEqual({ files: 311, adds: 20 + 301 * 2, dels: 10 + 301 })
    // The user message is untouched; the saved form of the chat is the capped one.
    expect(out.timeline[0]).toBe(c.timeline[0])
    expect(JSON.stringify(savedChat(c))).toBe(JSON.stringify(out))
  })
})
