/**
 * Turns chunks of text into lines in linear time, however long a line gets. Only the new chunk is
 * scanned for "\n", and an unfinished line waits as a list of pieces that are joined once.
 * (A growing string plus indexOf would flatten the whole string on every chunk, even from an offset.)
 */
export class LineAccumulator {
  private parts: string[] = []

  /** The lines this chunk finished, exactly as written (no trimming, empty lines included). */
  push(text: string): string[] {
    let nl = text.indexOf('\n')
    if (nl === -1) {
      if (text) this.parts.push(text)
      return []
    }
    this.parts.push(text.slice(0, nl))
    const lines = [this.parts.length === 1 ? this.parts[0]! : this.parts.join('')]
    this.parts = []
    let start = nl + 1
    while ((nl = text.indexOf('\n', start)) !== -1) {
      lines.push(text.slice(start, nl))
      start = nl + 1
    }
    if (start < text.length) this.parts.push(text.slice(start))
    return lines
  }

  /** The unfinished line, which is removed. */
  take(): string {
    const rest = this.parts.join('')
    this.parts = []
    return rest
  }
}
