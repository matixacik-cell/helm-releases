/**
 * Splits Pi's stdout into lines. LF only (Pi's docs: Node's readline is not
 * compliant because it also splits on U+2028/U+2029, which can appear inside
 * JSON strings). A StringDecoder keeps multi-byte UTF-8 characters intact when
 * they are split across chunks.
 */
import { StringDecoder } from 'node:string_decoder'
import { LineAccumulator } from '../../line-accumulator'

export class LineFramer {
  private readonly decoder = new StringDecoder('utf8')
  private readonly lines = new LineAccumulator()

  /** Feed a chunk; returns the complete lines it finished (without the newline). */
  push(chunk: Buffer | string): string[] {
    return this.lines.push(typeof chunk === 'string' ? chunk : this.decoder.write(chunk)).map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
  }

  /** End of stream: returns the last unterminated line, if any. */
  end(): string[] {
    const rest = this.lines.take() + this.decoder.end()
    return rest.length > 0 ? [rest.endsWith('\r') ? rest.slice(0, -1) : rest] : []
  }
}

/** Parse one line as a JSON object; anything else (blank, junk, arrays) is undefined. */
export function parseJsonLine(line: string): Record<string, unknown> | undefined {
  const trimmed = line.trim()
  if (!trimmed.startsWith('{')) return undefined
  try {
    const value: unknown = JSON.parse(trimmed)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
