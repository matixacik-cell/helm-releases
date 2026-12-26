// Recognition rewrites the display text as it hears more. Keep the original
// text for the model and dictation. These tokens are only for comparison.
const small = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')

export function speechWords(text: string): string[] {
  const tokens = text.normalize('NFKC').toLowerCase().replace(/['’]/g, '')
    .match(/[\p{L}\p{N}]+|[+×÷=]|(?<![\p{L}\p{N}])[-−](?=\d)/gu) ?? []
  const result: string[] = []
  for (const token of tokens) {
    // Split short numbers the same way as hyphenated number words.
    if (/^(?:0|[1-9]\d?)$/.test(token)) {
      const n = Number(token)
      if (n < 20) result.push(small[n]!)
      else {
        result.push(tens[Math.floor(n / 10) - 2]!)
        if (n % 10) result.push(small[n % 10]!)
      }
    } else result.push(token)
  }
  return result
}

export function prefix(previous: string[], current: string[]) {
  return previous.length <= current.length && previous.every((word, i) => word === current[i])
}

// A correction after the model's target can leave its step intact. Require
// the entire instruction through that target to survive: an app name alone
// may also occur in a withdrawal. Unanchored steps need a fresh decision.
export function retainsTarget(previous: string[], current: string[], target?: string) {
  if (!target) return false
  const anchor = speechWords(target)
  if (!anchor.length) return false
  for (let i = 0; i < previous.length && previous[i] === current[i]; i++) {
    if (i + 1 >= anchor.length && anchor.every((word, j) => word === current[i + 1 - anchor.length + j])) return true
  }
  return false
}
