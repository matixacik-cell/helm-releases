/**
 * What the shell guard needs to read Windows: PowerShell and cmd.exe command lines as simple
 * commands, and Windows paths in one comparable form. Pure, so it is tested on any computer.
 *
 * The canonical form is Git Bash's: C:\Users\me -> /c/Users/me. rules.ts then uses the same
 * POSIX path logic on both systems. Case is kept for the card and ignored when comparing.
 * A path this file cannot place (drive-relative, a stream, a registry path) comes back null:
 * rules.ts treats that as unknown, and an unknown delete target asks.
 */

export interface Seg {
  argv: string[]
  /** The segment before it fed this one through a pipe. */
  from?: Seg
  /** PowerShell: run with the call operator, `& name`. */
  call?: boolean
  /** PowerShell: what runs is the result of an expression, `& (...)` or `. (...)`. */
  computed?: boolean
  /** PowerShell: the words stop at a `(`: an expression comes next, as one more argument. */
  openedParen?: boolean
}

export type Dialect = 'posix' | 'ps' | 'cmd'

class SegBuilder {
  readonly out: Seg[] = []
  private cur: string[] = []
  private piped: Seg | undefined
  word = ''
  has = false
  redirect = false
  call = false
  computed = false
  openedParen = false

  endWord(): void {
    if (!this.has) return
    if (this.redirect) this.redirect = false
    else this.cur.push(this.word)
    this.word = ''
    this.has = false
  }

  endSeg(pipe = false): void {
    this.endWord()
    let seg: Seg | undefined
    if (this.cur.length || this.computed) {
      seg = { argv: this.cur, ...(this.piped ? { from: this.piped } : {}), ...(this.call ? { call: true } : {}), ...(this.computed ? { computed: true } : {}), ...(this.openedParen ? { openedParen: true } : {}) }
      this.out.push(seg)
    }
    this.cur = []
    this.piped = pipe ? seg : undefined
    this.call = false
    this.computed = false
    this.openedParen = false
  }

  /** A `.` standing where a command would, alone or after `$x =`: the dot-source operator. */
  get afterDot(): boolean {
    const words = this.has ? [...this.cur, this.word] : this.cur
    return words.at(-1) === '.' && (words.length === 1 || /=$/.test(words.at(-2)!))
  }

  get atCommandStart(): boolean {
    return !this.has && this.cur.length === 0
  }
}

/** PowerShell: ' and " quotes, backtick escapes, here-strings. Script blocks and (...) are commands of their own. */
export function psSegments(text: string): Seg[] {
  const b = new SegBuilder()
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '@' && (next === "'" || next === '"') && /^[ \t]*\r?\n/.test(text.slice(i + 2, i + 80))) {
      const end = text.indexOf(`\n${next}@`, i + 2)
      const stop = end === -1 ? text.length : end
      b.word += text.slice(text.indexOf('\n', i + 2) + 1, stop)
      b.has = true
      i = end === -1 ? text.length : end + 2
      continue
    }
    if (c === "'") {
      let j = i + 1
      for (; j < text.length; j++) {
        if (text[j] !== "'") b.word += text[j]
        else if (text[j + 1] === "'") {
          b.word += "'"
          j++
        } else break
      }
      b.has = true
      i = j
      continue
    }
    if (c === '"') {
      let j = i + 1
      for (; j < text.length; j++) {
        if (text[j] === '`' && j + 1 < text.length) b.word += text[++j]
        else if (text[j] === '"' && text[j + 1] === '"') {
          b.word += '"'
          j++
        } else if (text[j] === '"') break
        else b.word += text[j]
      }
      b.has = true
      i = j
      continue
    }
    if (c === '`') {
      if (next === '\n' || (next === '\r' && text[i + 2] === '\n')) b.endWord()
      else if (next !== undefined) {
        b.word += next
        b.has = true
      }
      i += next === '\r' ? 2 : 1
      continue
    }
    if (c === '#' && !b.has) {
      const nl = text.indexOf('\n', i)
      i = nl === -1 ? text.length : nl - 1
      continue
    }
    // ${name} is one variable, not a block.
    if (c === '$' && next === '{') {
      const end = text.indexOf('}', i)
      const stop = end === -1 ? text.length : end + 1
      b.word += text.slice(i, stop)
      b.has = true
      i = stop - 1
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === ',') {
      b.endWord()
      continue
    }
    if (c === '\n' || c === ';') {
      b.endSeg()
      continue
    }
    if (c === '|') {
      if (next === '|') {
        b.endSeg()
        i++
      } else b.endSeg(true)
      continue
    }
    if (c === '&') {
      if (next === '&') {
        b.endSeg()
        i++
      } else {
        // The call operator (`& "C:\tool.exe"`, `$r = & $x`), or running in the background, which reads the same here.
        b.endSeg()
        b.call = true
      }
      continue
    }
    if (c === '(' || c === ')' || c === '{' || c === '}') {
      if (c === '(' && ((b.call && b.atCommandStart) || b.afterDot)) b.computed = true
      if (c === '(') b.openedParen = true
      // $(...), @(...), @{...}: only the bracket's contents matter.
      if ((c === '(' || c === '{') && (b.word === '$' || b.word === '@')) {
        b.word = ''
        b.has = false
      }
      b.endSeg()
      continue
    }
    if (c === '>' || c === '<') {
      if (/^[\d*]$/.test(b.word)) {
        b.word = ''
        b.has = false
      } else b.endWord()
      if (next === '>') i++
      if (text[i + 1] === '&') i += 2
      else b.redirect = true
      continue
    }
    b.word += c
    b.has = true
  }
  b.endSeg()
  return b.out
}

/**
 * PowerShell as code only, for scans that look for a method call: what strings say is not run, so it is removed, and
 * backticks are undone. A string that is just a method's name stays, because `$x.'Invoke'()` calls it. ${name} becomes
 * a plain variable, so its brace is not mistaken for the end of a script block.
 */
export function psCodeOnly(text: string): string {
  return text.replace(/`([\s\S])|\$\{[^}]*\}|@'[\s\S]*?'@|@"[\s\S]*?"@|'(?:[^']|'')*'|"(?:[^"`]|`[\s\S]|"")*"/g, (match, escaped: string | undefined) => {
    if (escaped !== undefined) return escaped
    if (match.startsWith('${')) return '$v'
    const inner = match.replace(/^@?['"]|['"]@?$/g, '').replaceAll('`', '')
    return /^(?:invoke|invokereturnasis|create)$/i.test(inner) ? inner : "''"
  })
}

/** cmd.exe: " quotes, ^ escapes, & && || | and newlines between commands. A backslash is only a path separator. */
export function cmdSegments(text: string): Seg[] {
  const b = new SegBuilder()
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '"') {
      const end = text.indexOf('"', i + 1)
      const stop = end === -1 ? text.length : end
      b.word += text.slice(i + 1, stop)
      b.has = true
      i = stop
      continue
    }
    if (c === '^') {
      if (next !== undefined && next !== '\n' && next !== '\r') {
        b.word += next
        b.has = true
      }
      i += next === '\r' ? 2 : 1
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      b.endWord()
      continue
    }
    if (c === '\n') {
      b.endSeg()
      continue
    }
    if (c === '|') {
      if (next === '|') {
        b.endSeg()
        i++
      } else b.endSeg(true)
      continue
    }
    if (c === '&') {
      b.endSeg()
      if (next === '&') i++
      continue
    }
    if (c === ')' || (c === '(' && !b.has)) {
      b.endSeg()
      continue
    }
    if (c === '>' || c === '<') {
      if (/^\d$/.test(b.word)) {
        b.word = ''
        b.has = false
      } else b.endWord()
      if (next === '>') i++
      if (text[i + 1] === '&') i += 2
      else b.redirect = true
      continue
    }
    b.word += c
    b.has = true
  }
  b.endSeg()
  return b.out
}

/**
 * Commands inside a command. Each $(...), `...` or <(...) is lifted out and leaves a placeholder word,
 * so its contents cannot be split up by the outer reader and rules.ts can judge it at the point it runs.
 * A placeholder holds a $, so as a path it counts as unknown, the same as any variable.
 */
export interface Substituted {
  text: string
  subs: string[]
}

export const subWord = (n: number): string => `$HELM_SUB_${n}_`
export const SUB_WORD = /\$HELM_SUB_(\d+)_/g

/** The index of the ) that closes a paren opened just before `from`, or the end of the text if none does. */
function closeParen(text: string, from: number, escape: '\\' | '`'): number {
  let depth = 1
  for (let i = from; i < text.length; i++) {
    const c = text[i]!
    if (c === escape) i++
    else if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end === -1) return text.length
      i = end
    } else if (c === '"') i = closeDouble(text, i + 1, escape)
    else if (c === '`') {
      // Only reached in POSIX text: PowerShell's backtick is its escape, handled above.
      i++
      while (i < text.length && text[i] !== '`') i += text[i] === '\\' ? 2 : 1
    } else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i
  }
  return text.length
}

/** The index of the " that closes a string starting at `from`; quotes inside a nested $(...) do not count. */
function closeDouble(text: string, from: number, escape: '\\' | '`'): number {
  for (let i = from; i < text.length; i++) {
    const c = text[i]!
    if (c === escape) i++
    else if (c === '$' && text[i + 1] === '(') i = closeParen(text, i + 2, escape)
    else if (c === '"') return i
  }
  return text.length
}

/** POSIX shells: $(...), `...` and <(...) >(...), outside single quotes. */
export function posixSubstitutions(text: string): Substituted {
  const subs: string[] = []
  const lift = (inner: string) => subWord(subs.push(inner) - 1)
  let out = ''
  let inDouble = false
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '\\' && next !== undefined) {
      out += c + next
      i += 2
    } else if (c === "'" && !inDouble) {
      const end = text.indexOf("'", i + 1)
      const stop = end === -1 ? text.length : end + 1
      out += text.slice(i, stop)
      i = stop
    } else if (c === '"') {
      inDouble = !inDouble
      out += c
      i++
    } else if (c === '`') {
      let j = i + 1
      while (j < text.length && text[j] !== '`') j += text[j] === '\\' ? 2 : 1
      out += lift(text.slice(i + 1, j).replace(/\\([`$\\])/g, '$1'))
      i = j + 1
    } else if ((c === '$' || ((c === '<' || c === '>') && !inDouble)) && next === '(') {
      const end = closeParen(text, i + 2, '\\')
      out += lift(text.slice(i + 2, end))
      i = end + 1
    } else {
      out += c
      i++
    }
  }
  return { text: out, subs }
}

/** PowerShell: $(...), also inside " strings and @" here-strings. Backtick is the escape; ' and @' are literal. */
export function psSubexpressions(text: string): Substituted {
  const subs: string[] = []
  let out = ''
  let inDouble = false
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '`' && next !== undefined) {
      out += c + next
      i += 2
    } else if (c === '@' && next === "'" && !inDouble) {
      const end = text.indexOf("'@", i + 2)
      const stop = end === -1 ? text.length : end + 2
      out += text.slice(i, stop)
      i = stop
    } else if (c === "'" && !inDouble) {
      const end = text.indexOf("'", i + 1)
      const stop = end === -1 ? text.length : end + 1
      out += text.slice(i, stop)
      i = stop
    } else if (c === '"') {
      inDouble = !inDouble
      out += c
      i++
    } else if (c === '$' && next === '(') {
      const end = closeParen(text, i + 2, '`')
      out += subWord(subs.push(text.slice(i + 2, end)) - 1)
      i = end + 1
    } else {
      out += c
      i++
    }
  }
  return { text: out, subs }
}

const MARK = String.fromCharCode(1)
/** Segments of their own that mark where a subshell starts and ends: a `cd` inside does not last. */
export const SUBSHELL_OPEN = `${MARK}subshell-open`
export const SUBSHELL_CLOSE = `${MARK}subshell-close`
/** Text holding the marker's character could fake a subshell's end. No real command has it. */
export const hasGroupMark = (text: string): boolean => text.includes(MARK)

/** POSIX shells: each unquoted ( and ) becomes its own segment, so what is inside is read as commands. */
export function posixGroups(text: string): string {
  let out = ''
  let inDouble = false
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    const next = text[i + 1]
    if (c === '\\' && next !== undefined) {
      out += c + next
      i += 2
    } else if (c === "'" && !inDouble) {
      const end = text.indexOf("'", i + 1)
      const stop = end === -1 ? text.length : end + 1
      out += text.slice(i, stop)
      i = stop
    } else if (c === '"') {
      inDouble = !inDouble
      out += c
      i++
    } else if (c === '(' && !inDouble && /(?:^|[\s;&|])[A-Za-z_]\w*\+?=$/.test(out.slice(-80))) {
      // x=(a b) is an array: its words run nothing.
      const end = closeParen(text, i + 1, '\\')
      out += text.slice(i, end + 1)
      i = end + 1
    } else if ((c === '(' || c === ')') && !inDouble) {
      out += ` ; ${c === '(' ? SUBSHELL_OPEN : SUBSHELL_CLOSE} ; `
      i++
    } else {
      out += c
      i++
    }
  }
  return out
}

/**
 * One Windows path word -> /c/Users/me/x, or null when it cannot be placed.
 * PowerShell and cmd read a leading \ as "the root of this drive", Git Bash as its own root.
 */
export function canonWindowsPath(word: string, dialect: Dialect = 'posix', cwdDrive = 'c'): string | null {
  let w = word.replace(/\\+/g, '/')
  const cyg = /^\/cygdrive\/([a-zA-Z])(\/.*)?$/.exec(w)
  if (cyg) w = `/${cyg[1]!.toLowerCase()}${cyg[2] ?? ''}`
  const drive = /^([a-zA-Z]):(\/.*)?$/.exec(w)
  if (drive) w = `/${drive[1]!.toLowerCase()}${drive[2] ?? ''}`
  else if (/^[a-zA-Z]:/.test(w)) return null // C:file means "relative to the cwd of drive C"
  else if (w.startsWith('//')) return w // UNC: never inside a task
  else if (dialect !== 'posix' && w.startsWith('/')) w = `/${cwdDrive}${w}`
  if (w.includes(':')) return null // file.txt:stream, HKCU:\Software
  for (const part of w.split('/')) {
    // Windows ignores trailing dots and spaces, so ".. " can mean the parent folder.
    if (part !== '.' && part !== '..' && /^[. ]+$/.test(part)) return null
  }
  return w
}

/** /c/Users/me -> C:\Users\me, for the file system. Null for what has no Windows path (/tmp in Git Bash). */
export function nativeWindowsPath(canon: string): string | null {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(canon)
  return m ? `${m[1]!.toUpperCase()}:${(m[2] ?? '/').replace(/\//g, '\\')}` : null
}

/** /c/Users/me -> C:/Users/me: survives canonWindowsPath again, whatever the dialect. */
export const driveForm = (canon: string): string => {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(canon)
  return m ? `${m[1]!.toUpperCase()}:${m[2] ?? '/'}` : canon
}

export type NestedShell = { dialect: Dialect; text: string } | { dialect: Dialect; file: string } | { opaque: true }

const PS_COMMAND = /^-c(o(m(m(a(n(d)?)?)?)?)?)?$/i
const PS_ENCODED = /^-(e|ec|en|enc\w*)$/i
const PS_FILE = /^-f(i(l(e)?)?)?$/i
const PS_TAKES_VALUE = /^-(ex|ep|exec\w*|w|win\w*|inputformat|if|outputformat|of|version|v|psconsolefile|configurationname|config|wd|workingdirectory|custompipename|settingsfile)$/i

/** What powershell / pwsh is told to run. Null = nothing to judge here (an interactive shell). */
export function powershellPayload(args: readonly string[], stdin: string | null): NestedShell | null {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (PS_COMMAND.test(a)) {
      const rest = args.slice(i + 1).join(' ')
      if (rest === '-' || rest === '') return stdin ? { dialect: 'ps', text: stdin } : { opaque: true }
      return { dialect: 'ps', text: rest }
    }
    if (PS_ENCODED.test(a)) {
      const b64 = args[i + 1] ?? ''
      if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return { opaque: true }
      return { dialect: 'ps', text: Buffer.from(b64, 'base64').toString('utf16le') }
    }
    if (PS_FILE.test(a)) return args[i + 1] ? { dialect: 'ps', file: args[i + 1]! } : { opaque: true }
    if (PS_TAKES_VALUE.test(a)) {
      i++
      continue
    }
    if (a === '-') return stdin ? { dialect: 'ps', text: stdin } : { opaque: true }
    if (a.startsWith('-')) continue
    return { dialect: 'ps', text: args.slice(i).join(' ') }
  }
  return stdin ? { dialect: 'ps', text: stdin } : null
}

/** What cmd /c or /k is told to run. Git Bash needs it written //c, so both count. */
export function cmdPayload(args: readonly string[]): NestedShell | null {
  for (let i = 0; i < args.length; i++) {
    const m = /^\/+[ck](.*)$/i.exec(args[i]!)
    if (m) return { dialect: 'cmd', text: [m[1]!, ...args.slice(i + 1)].filter(Boolean).join(' ') }
    if (!args[i]!.startsWith('/')) break
  }
  return null
}
