/**
 * Turns a byte stream (the CLI's stdout) into whole lines.
 *
 * - Splits on "\n" only (not U+2028/2029 like Node's readline would).
 * - A multi-byte UTF-8 character split across two chunks is kept intact
 *   (StringDecoder holds the partial bytes until the rest arrives).
 * - A partial last line waits for the next chunk (or `end()`).
 */
import { StringDecoder } from 'node:string_decoder'
import { LineAccumulator } from '../../line-accumulator'

export class LineSplitter {
  private readonly decoder = new StringDecoder('utf8')
  private readonly lines = new LineAccumulator()

  /** Feed a chunk; returns every line that is now complete (without the "\n"). */
  push(chunk: Buffer | string): string[] {
    return this.lines
      .push(typeof chunk === 'string' ? chunk : this.decoder.write(chunk))
      .map(stripCr)
      .filter((line) => line.length > 0)
  }

  /** The stream ended: returns the last unterminated line, if any. */
  end(): string[] {
    const rest = stripCr(this.lines.take() + this.decoder.end())
    return rest.length > 0 ? [rest] : []
  }
}

const stripCr = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line)
