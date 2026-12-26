/**
 * CHANGELOG.md (repo root, bundled as text) -> releases for the What's new
 * page: "## <date> · <title>" headings, "- " bullets with **bold** lead-ins.
 */
export interface Release {
  date: string
  title: string
  items: { lead: string; text: string }[]
}

export function parseChangelog(md: string): Release[] {
  const out: Release[] = []
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim()
    const h = /^##\s+(.+?)(?:\s+·\s+(.+))?$/.exec(line)
    if (h) {
      out.push({ date: h[1]!.trim(), title: (h[2] ?? '').trim(), items: [] })
      continue
    }
    const b = /^[-*]\s+(.+)$/.exec(line)
    const cur = out[out.length - 1]
    if (!b || !cur) continue
    const m = /^\*\*(.+?)\*\*\s*(.*)$/.exec(b[1]!)
    cur.items.push(m ? { lead: m[1]!, text: m[2]! } : { lead: '', text: b[1]!.replace(/\*\*/g, '') })
  }
  return out
}
