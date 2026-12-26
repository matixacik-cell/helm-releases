/**
 * Parse `git diff` output (unified, -U3) into files -> hunks -> lines with
 * old/new line numbers, for the Changes panel. Pure, tested.
 */
export type DiffLineKind = 'add' | 'del' | 'ctx'

export interface DiffLine {
  kind: DiffLineKind
  text: string
  oldNo?: number
  newNo?: number
}

export interface DiffHunk {
  header: string
  lines: DiffLine[]
}

export interface DiffFile {
  /** Path after the change (or before, for a deleted file), repo-relative. */
  path: string
  status: 'added' | 'deleted' | 'modified'
  binary: boolean
  adds: number
  dels: number
  hunks: DiffHunk[]
}

const unquote = (p: string) => (p.startsWith('"') && p.endsWith('"') ? p.slice(1, -1).replace(/\\(.)/g, '$1') : p)

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = []
  let file: DiffFile | null = null
  let hunk: DiffHunk | null = null
  let oldNo = 0
  let newNo = 0
  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/)(.+?)"? (?:"?b\/)(.+?)"?$/.exec(raw)
      file = { path: unquote(m?.[2] ?? raw.slice(11)), status: 'modified', binary: false, adds: 0, dels: 0, hunks: [] }
      files.push(file)
      hunk = null
      continue
    }
    if (!file) continue
    if (!hunk) {
      if (raw.startsWith('new file mode')) file.status = 'added'
      else if (raw.startsWith('deleted file mode')) file.status = 'deleted'
      else if (raw.startsWith('Binary files')) file.binary = true
      else if (raw.startsWith('+++ ') && raw !== '+++ /dev/null') file.path = unquote(raw.slice(4).replace(/^"?b\//, '').replace(/"$/, ''))
    }
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw)
    if (h) {
      oldNo = Number(h[1])
      newNo = Number(h[2])
      hunk = { header: raw, lines: [] }
      file.hunks.push(hunk)
      continue
    }
    if (!hunk) continue
    if (raw.startsWith('+')) {
      hunk.lines.push({ kind: 'add', text: raw.slice(1), newNo: newNo++ })
      file.adds++
    } else if (raw.startsWith('-')) {
      hunk.lines.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++ })
      file.dels++
    } else if (raw.startsWith(' ')) {
      hunk.lines.push({ kind: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ })
    }
    // "\ No newline at end of file" and blank trailing lines are skipped.
  }
  return files
}
