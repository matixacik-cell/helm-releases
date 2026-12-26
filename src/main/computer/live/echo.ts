const tokens = (text: string) => [...text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)]
const normalize = (word: string) => word.toLowerCase().replace(/['’]/g, '')
export const wordsOf = (text: string) => tokens(text).map(m => normalize(m[0])).join(' ')

// Scribe sends cumulative revisions. Remember a matching prefix until
// commit, including when a real interruption follows leaked speaker audio.
export class EchoGuard {
  private reference = ''
  private until = 0
  private started = 0
  private prefix = ''
  private stripping = ''

  start(text: string) {
    this.reference = ' ' + wordsOf(text) + ' '
    // Extending the same reply must not reopen the initial overlap window.
    if (this.until !== Infinity) this.started = Date.now()
    this.until = Infinity
  }

  get active() { return Date.now() < this.until }

  end() { this.until = Date.now() + 700 }

  accept(text: string, final: boolean, partial: string) {
    const parts = tokens(text)
    const words = parts.map(m => normalize(m[0])).join(' ')
    // A final that repeats the caller's existing partial isn't new audio.
    // A lone shared word may also predate playback or follow its end.
    const shared = final && parts.length === 1 && this.reference !== ' ' + words + ' '
    const overlap = this.until === Infinity && Date.now() - this.started >= 80
    const reference = this.active && (!shared || overlap) && words !== partial ? this.reference : ''
    // A short recognized word can also begin an unrelated longer word.
    const fragment = !final && (parts.length > 1 || words.length >= 4)
    let result = words ? text : ''
    if (this.stripping && words.startsWith(this.stripping + ' ')) {
      result = text.slice(parts[this.stripping.split(' ').length]!.index)
    } else if (words && (reference.includes(' ' + words + ' ') || fragment && reference.includes(' ' + words))) {
      this.prefix = words
      result = ''
    } else if (this.prefix.includes(' ') && words.startsWith(this.prefix + ' ')) {
      this.stripping = this.prefix
      result = text.slice(parts[this.prefix.split(' ').length]!.index)
    }
    if (final) this.prefix = this.stripping = ''
    return result
  }
}
