/**
 * Cutting a source's readable text into search-sized chunks (~1000 characters)
 * on paragraph boundaries, each remembering its first line (for citations) and
 * the heading it sits under (indexed with it, so "refund policy" finds the
 * paragraphs under "## Refund policy").
 */

export interface Chunk {
  /** 1-based line of the readable text where it starts. */
  line: number
  /** The nearest heading above it ("" when none). */
  heading: string
  text: string
}

export const CHUNK_TARGET = 1000
const CHUNK_MAX = 1600

interface Block {
  line: number
  text: string
}

/** Paragraph blocks (code fences stay whole). */
function blocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let cur: string[] = []
  let start = 1
  let fence = false
  const flush = () => {
    if (cur.some((l) => l.trim())) out.push({ line: start, text: cur.join('\n').trim() })
    cur = []
  }
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence
    const heading = !fence && /^#{1,6}\s/.test(l)
    if (heading || (!fence && !l.trim())) {
      flush()
      if (heading) out.push({ line: i + 1, text: l.trim() })
      start = i + 2
      return
    }
    if (cur.length === 0) start = i + 1
    cur.push(l)
  })
  flush()
  return out
}

/** Split one too-long block by lines (and very long lines by length). */
function splitBlock(b: Block, repeatFirstLine: boolean): Block[] {
  const lines = b.text.split('\n')
  const head = repeatFirstLine ? lines[0] ?? '' : ''
  const out: Block[] = []
  let cur: string[] = []
  let size = 0
  let start = b.line
  lines.forEach((l, i) => {
    const pieces = l.length > CHUNK_MAX ? (l.match(new RegExp(`[\\s\\S]{1,${CHUNK_TARGET}}`, 'g')) ?? [l]) : [l]
    for (const p of pieces) {
      if (size + p.length > CHUNK_TARGET && cur.length) {
        out.push({ line: start, text: cur.join('\n') })
        cur = head && i > 0 ? [head] : []
        size = head.length
        start = b.line + i
      }
      cur.push(p)
      size += p.length + 1
    }
  })
  if (cur.length) out.push({ line: start, text: cur.join('\n') })
  return out
}

/** Chunks of a readable text. `table` = the first line is a header row (CSV): repeated in every chunk. */
export function chunkText(text: string, opts: { table?: boolean } = {}): Chunk[] {
  const out: Chunk[] = []
  let heading = ''
  let cur: Block[] = []
  let size = 0
  const flush = () => {
    if (cur.length === 0) return
    out.push({ line: cur[0]!.line, heading, text: cur.map((b) => b.text).join('\n\n') })
    cur = []
    size = 0
  }
  const all = opts.table ? splitBlock({ line: 1, text: text.replace(/\r\n?/g, '\n').trim() }, true) : blocks(text)
  for (const b of all) {
    if (!opts.table && /^#{1,6}\s/.test(b.text)) {
      flush()
      heading = b.text.replace(/^#+\s*/, '')
      // The heading itself starts the next chunk, so a search on it lands there.
      cur.push(b)
      size = b.text.length
      continue
    }
    const parts = b.text.length > CHUNK_MAX ? splitBlock(b, false) : [b]
    for (const p of parts) {
      if (size + p.text.length > CHUNK_TARGET && cur.length && !(cur.length === 1 && /^#{1,6}\s/.test(cur[0]!.text))) flush()
      cur.push(p)
      size += p.text.length + 2
      if (size > CHUNK_MAX) flush()
    }
  }
  flush()
  return out
}
