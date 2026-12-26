import { afterEach, describe, expect, it } from 'vitest'
import type { HelmKnowledgeApi, KnowledgeBaseInfo } from '@shared/knowledge'
import { applyEvent } from '../../lib/timeline'
import type { Chat } from '../../types'
import { attachBeforeSend, basesForChat, inWorkspace, refreshBases, resetKnowledgeStore, setDraftBases, setKnowledgeApi } from './api'

const base = (id: string, name: string, extra: Partial<KnowledgeBaseInfo> = {}): KnowledgeBaseInfo => ({
  id,
  name,
  icon: 'book',
  dir: `/k/${name}`,
  workspaces: [],
  chats: [],
  sources: [],
  bytes: 0,
  createdAt: 0,
  updatedAt: 0,
  ...extra
})

afterEach(() => {
  setKnowledgeApi(null)
  resetKnowledgeStore()
  setDraftBases([])
})

describe('knowledge in the renderer', () => {
  it('workspace matching works for Mac and Windows paths', () => {
    expect(inWorkspace('/Users/you/site', '/Users/you/site/src')).toBe(true)
    expect(inWorkspace('/Users/you/site', '/Users/you/site-2')).toBe(false)
    expect(inWorkspace('C:\\Users\\m\\Site', 'c:\\users\\m\\site\\src')).toBe(true)
    const all = [base('a', 'A', { workspaces: ['/w'] }), base('b', 'B', { chats: ['c1'] }), base('c', 'C')]
    expect(basesForChat(all, 'c1', '/w/x').map((b) => b.id)).toEqual(['a', 'b'])
    expect(basesForChat(all, null, undefined)).toEqual([])
  })

  it('attachBeforeSend attaches draft picks to a new chat and @mentions to any chat', async () => {
    const calls: string[] = []
    const bases = [base('a', 'Bakery handbook'), base('b', 'Docs'), base('c', 'Other', { chats: ['c9'] })]
    setKnowledgeApi({
      list: async () => bases,
      onChanged: () => () => undefined,
      attachChat: async (id: string, chatId: string, on: boolean) => {
        calls.push(`${id}:${chatId}:${on}`)
        return bases[0]!
      }
    } as unknown as HelmKnowledgeApi)
    await refreshBases()
    setDraftBases(['b'])
    await attachBeforeSend('c1', 'Check @Bakery handbook for the refund rule', true)
    expect(calls.sort()).toEqual(['a:c1:true', 'b:c1:true'])
    calls.length = 0
    await attachBeforeSend('c9', 'no mention, and @Other is already attached', false)
    expect(calls).toEqual([])
  })

  it('a knowledge-sources event becomes a sources item (the chips under the answer)', () => {
    const chat = { id: 'c', timeline: [], running: true } as unknown as Chat
    const sources = [{ baseId: 'a', baseName: 'Bakery', sourceId: 's', title: 'handbook.md', kind: 'markdown' as const, path: 'files/handbook.md' }]
    const next = applyEvent(chat, { type: 'knowledge-sources', chatId: 'c', sources })
    expect(next.timeline).toEqual([{ kind: 'sources', id: expect.any(String), sources }])
    expect(applyEvent(chat, { type: 'knowledge-sources', chatId: 'c', sources: [] })).toBe(chat)
  })
})
