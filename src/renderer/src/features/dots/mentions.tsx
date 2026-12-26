/**
 * The mentions: when a dot's words name another of the user's dots, the name shows in that dot's
 * colour with its little icon before it ("Harbor Research" in pink), and pressing it opens that
 * dot's chat. Whole names in any case, with or without "bot" after them ("CEO bot", "ceo" = Ceo),
 * longest first, never the chat's own dot, and only the first time one message names it.
 */
import { useMemo, type ReactNode } from 'react'
import { blobColor } from '@shared/blob'
import type { Dot } from './data'
import { DotAvatar } from './parts'
import { openDotsView } from './store'
import { hue } from '../../lib/hue'

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The pieces of `text`: plain strings and the dots it names, in order. Pure (tested). */
export function splitMentions(text: string, dots: readonly Pick<Dot, 'id' | 'name'>[]): (string | { id: string; name: string })[] {
  const named = dots.filter((d) => d.name.trim().length > 1).sort((a, b) => b.name.length - a.name.length)
  if (!named.length) return [text]
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${named.map((d) => escape(d.name)).join('|')})(?:\\s+bot)?(?![\\p{L}\\p{N}])`, 'giu')
  const out: (string | { id: string; name: string })[] = []
  let at = 0
  for (const m of text.matchAll(re)) {
    const dot = named.find((d) => d.name.toLowerCase() === m[1]!.toLowerCase())
    if (!dot || m.index === undefined) continue
    if (m.index > at) out.push(text.slice(at, m.index))
    // The chip says the dot's real name ("Ceo"), however the words wrote it.
    out.push({ id: dot.id, name: dot.name })
    at = m.index + m[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out.length ? out : [text]
}

export function useMentionWords(dots: readonly Dot[], selfId: string): ((text: string, seen: Set<string> | null) => ReactNode) | null {
  return useMemo(() => {
    const others = dots.filter((d) => d.id !== selfId)
    if (!others.length) return null
    return (text: string, seen: Set<string> | null) => {
      const parts = splitMentions(text, others)
      if (parts.length === 1 && typeof parts[0] === 'string') return text
      return parts.map((p, i) => {
        if (typeof p === 'string') return p
        // A dot is marked once per message, the first time it is named; later it is plain words.
        if (seen?.has(p.id)) return p.name
        seen?.add(p.id)
        const dot = others.find((d) => d.id === p.id)!
        return (
          <button key={i} type="button" className="dot-mention" style={hue(blobColor(dot.look.color))} data-dot-mention={dot.id}
            onClick={(e) => { e.stopPropagation(); openDotsView({ kind: 'chat', id: dot.id, panel: null }) }} title={`Open ${dot.name}’s chat`}>
            <span aria-hidden className="dot-mention-icon"><DotAvatar dot={dot} size={15} live={false} state="idle" /></span>
            {p.name}
          </button>
        )
      })
    }
  }, [dots, selfId])
}
