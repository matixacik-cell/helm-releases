import { contentWords } from '@shared/dictation-smart'
import { joinedParts } from './utterance'

export const controlWords = (text: string) => contentWords(text.replaceAll('’', "'")).map(word => word.replace(/'s$/, ''))
  .map(word => word.length > 4 && !word.endsWith('ss') ? word.replace(/s$/, '') : word)

/** Use spoken clauses as progress evidence. Desktop decisions and permissions still go through their normal paths. */
export class RequestSteps {
  private index = 0
  private grounded = true

  static from(words: string, context: (name: string) => string | undefined, previous?: RequestSteps) {
    if (previous?.words === words) return previous
    const parts = joinedParts(words, true).filter(part => controlWords(part).length)
    const place = /^(?:in|on|at) (.+?)(?: here)?$/i.exec(parts[0] ?? '')?.[1]
    if (place && context(place)) parts.shift()
    if (parts.length < 2 || parts.length > 12) return undefined
    const request = new RequestSteps(words, parts)
    if (previous?.grounded) {
      while (request.index < previous.index && parts[request.index] === previous.parts[request.index]) request.index++
    }
    return request
  }

  private constructor(private readonly words: string, private readonly parts: string[]) {}

  get next() { return this.grounded ? this.parts[this.index] : undefined }
  get done() { return this.grounded && this.index === this.parts.length }

  get progress() {
    return this.grounded && this.index > 0 ? { completed: this.parts.slice(0, this.index), next: this.next, later: this.parts.slice(this.index + 1) } : undefined
  }

  named(label: string) {
    if (!this.next) return false
    const needle = controlWords(label)
    const words = controlWords(this.next)
    return needle.length > 0 && words.some((_, i) => needle.every((word, j) => word === words[i + j]))
  }

  repeats(text: string | undefined) {
    return !!text && !!this.next && controlWords(text).join(' ') === controlWords(this.next).join(' ')
  }

  record(matched: boolean) {
    if (!this.next) return false
    if (matched) this.index++
    else this.grounded = false
    return matched
  }
}
