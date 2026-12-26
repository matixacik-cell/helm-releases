/** RFC-style CSV cells, including escaped quotes and newlines inside a quoted cell. */
export function readCsv(source: string, delimiter = ',', maxRows = Infinity): string[][] | null {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let closed = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        cell += '"'
        i++
      } else if (char === '"') {
        quoted = false
        closed = true
      } else cell += char
    } else if (char === delimiter || char === '\n' || char === '\r') {
      row.push(cell)
      cell = ''
      closed = false
      if (char !== delimiter) {
        rows.push(row)
        if (rows.length >= maxRows) return rows
        row = []
        if (char === '\r' && source[i + 1] === '\n') i++
      }
    } else if (char === '"' && !cell && !closed) {
      quoted = true
    } else if (closed) {
      if (char !== ' ' && char !== '\t') return null
    } else {
      cell += char
    }
  }
  if (quoted) return null
  if (row.length || cell || closed) rows.push([...row, cell])
  return rows
}
