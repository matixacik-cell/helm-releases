/**
 * A group's thread, drawn from the members' own chats: every
 * message a member got from the group (its user item carries `dotSource.group`) and the member's reply to it. One
 * message reaches every member, so it shows once; replies stream in as each member writes (all at the same time).
 * Pure, so it is tested without a window.
 */
import { dotChatId, type DotGroup } from '@shared/dots'
import { cleanDotTimeline } from '../../lib/dot-messages'
import { shownBySentence } from '../../lib/markdown-blocks'
import type { Chat } from '../../types'

export interface GroupPost {
  key: string
  /** A dot id, or 'you'. */
  from: string
  text: string
  at: number
  /** Still being written (a member's reply streaming in). */
  writing: boolean
}

export function groupThread(group: DotGroup, chats: Record<string, Chat | undefined>): GroupPost[] {
  const posts = new Map<string, GroupPost>()
  group.members.forEach((member, order) => {
    const chat = chats[dotChatId(member)]
    if (!chat) return
    const items = cleanDotTimeline(chat.timeline)
    // Older turns have no delivery id. Align each sender/text's nth copy in each member's chat.
    const legacy = new Map<string, number>()
    for (let i = 0; i < items.length; i++) {
      const it = items[i]!
      if (it.kind !== 'user' || it.dotSource?.group !== group.id) continue
      const at = it.at ?? 0
      const said = it.dotSource.said ?? it.text
      const { delivery, from } = it.dotSource
      let key = delivery ? `post:${delivery.id}` : ''
      if (!delivery) {
        const words = JSON.stringify([from, said])
        const ordinal = (legacy.get(words) ?? 0) + 1
        legacy.set(words, ordinal)
        key = `legacy:${words}:${ordinal}`
      }
      const seen = posts.get(key)
      if (!seen || seen.at > at) posts.set(key, { key, from, text: said, at: delivery?.at ?? at, writing: false })
      // Its answer: the reply text of this turn (up to the next message it got).
      const words: string[] = []
      let writing = false
      let latest = true
      for (let j = i + 1; j < items.length; j++) {
        const next = items[j]!
        if (next.kind === 'user') { latest = false; break }
        if (next.kind === 'text') {
          const t = next.text.trim()
          if (t) words.push(t)
          if (!next.done) writing = true
        }
      }
      // The turn this message started is the one running: the member is on it.
      if (latest && chat.running && !words.length) writing = true
      if (words.length || (writing && chat.running)) {
        posts.set(`${member}@${it.id}`, { key: `${member}@${it.id}`, from: member, text: words.join('\n\n'), at: at + 1 + order, writing: writing && !!chat.running })
      }
    }
  })
  return [...posts.values()].sort((a, b) => a.at - b.at)
}

/** The sidebar's preview line of a group: its latest words. */
export function groupPreview(posts: readonly GroupPost[]): string {
  const last = [...posts].reverse().find((p) => p.text.trim())
  return last ? last.text.replace(/\s+/g, ' ').trim() : 'No messages yet'
}

const previews = new WeakMap<DotGroup, { chats: (Chat | undefined)[]; text: string }>()

/** Unrelated dots streaming replies cannot change this group's preview. */
export function groupSidebarPreview(group: DotGroup, chats: Record<string, Chat | undefined>): string {
  const previous = previews.get(group)
  const members = group.members.map((id) => chats[dotChatId(id)])
  if (previous?.chats.length === members.length && members.every((chat, i) => chat === previous.chats[i])) return previous.text
  const text = groupPreview(groupThread(group, chats))
  previews.set(group, { chats: members, text })
  return text
}

/**
 * The group answering: no row per bot while it works. The thread
 * shows only words that can be read (a reply lands once its first sentence is whole); who is still working goes to
 * ONE status line under the thread. Pure, so it is tested without a window.
 */
export function groupWorking(posts: readonly GroupPost[]): { shown: GroupPost[]; working: string[] } {
  const shown: GroupPost[] = []
  const working: string[] = []
  for (const p of posts) {
    const readable = (p.writing ? shownBySentence(p.text) : p.text).trim()
    if (readable) shown.push(p)
    else if (p.writing && p.from !== 'you' && !working.includes(p.from)) working.push(p.from)
  }
  return { shown, working }
}

/** "CEO and Harbor Research are working…", "A, B and C are working…"; one bot says its own status. */
export function groupWorkingLabel(names: readonly string[], single?: string): string {
  if (names.length === 0) return ''
  if (names.length === 1) return single?.trim() || 'Working on it…'
  const list = names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  return `${list} are working…`
}
