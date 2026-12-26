/**
 * Everything of a connector that reaches the screen goes through here first. MCP
 * configs hold tokens in env values, headers, arguments and URLs. Env values and
 * headers never leave main at all; this covers what is left, and errs towards
 * hiding: a package name that looks like a key is masked too.
 */
export const MASK = '••••'

const SECRET_WORD = '(?:token|secret|password|passwd|pwd|api[-_]?key|apikey|auth|authorization|credential|credentials|bearer|private[-_]?key|access[-_]?key|key|pat)'
/** `--api-key`, `-token`, `--figma-api-key`: the value is the next argument. */
const SECRET_FLAG = new RegExp(`^--?(?:[a-z0-9]+[-_])*${SECRET_WORD}$`, 'i')
/** `--api-key=abc`, `API_KEY=abc`, `x-token:abc`. */
const SECRET_PAIR = new RegExp(`^(-{0,2}(?:[a-z0-9.]+[-_.])*${SECRET_WORD}(?:[-_.][a-z0-9.]+)*)([=:])\\s*(.+)$`, 'i')
/** Known key shapes. */
const KNOWN_KEY = /\b(?:sk-[A-Za-z0-9_-]{8,}|sk_[A-Za-z0-9_]{8,}|rk_[A-Za-z0-9_]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|ghs_[A-Za-z0-9]{8,}|ghu_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[abprs]-[A-Za-z0-9-]{8,}|figd_[A-Za-z0-9_-]{8,}|AKIA[A-Z0-9]{12,}|AIza[A-Za-z0-9_-]{16,}|glpat-[A-Za-z0-9_-]{8,}|npm_[A-Za-z0-9]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?)\b/g
const BEARER = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi
/** A long unbroken run with letters and digits: probably a key. */
const OPAQUE = /(?<![A-Za-z0-9_+=-])[A-Za-z0-9_+=-]{24,}(?![A-Za-z0-9_+=-])/g

const looksOpaque = (s: string) => /[a-z]/i.test(s) && /\d/.test(s)

/** A real key or private key in this text (saving to a knowledge base refuses these). */
export function hasKeyShape(text: string): boolean {
  KNOWN_KEY.lastIndex = 0
  const found = KNOWN_KEY.test(text)
  KNOWN_KEY.lastIndex = 0
  return found || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)
}

/** Hide anything key-shaped inside a piece of free text. */
export function maskText(text: string): string {
  return text
    .replace(KNOWN_KEY, MASK)
    .replace(BEARER, `$1 ${MASK}`)
    .replace(OPAQUE, (m) => (looksOpaque(m) ? MASK : m))
}

/** Only the host and path: no user:password, no query, no fragment, opaque segments masked. */
export function maskUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return maskText(raw.replace(/\?.*$/, ''))
  }
  const path = url.pathname
    .split('/')
    .map((seg) => maskText(seg))
    .join('/')
    .replace(/\/$/, '')
  return `${url.host}${path}`
}

const isUrl = (s: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s)

function shortenHome(s: string, home: string): string {
  return home && s.startsWith(home) ? `~${s.slice(home.length)}` : s
}

/** One argument of a command line. */
export function maskArg(arg: string, home = ''): string {
  if (isUrl(arg)) return maskUrl(arg)
  const pair = SECRET_PAIR.exec(arg)
  if (pair) return `${pair[1]}${pair[2]}${MASK}`
  // `Authorization: Bearer x`, `--header=x-key:abc` and friends.
  const inner = /^(-{1,2}[a-z0-9-]+=)(.+)$/i.exec(arg)
  if (inner) return `${inner[1]}${maskArg(inner[2] ?? '', home)}`
  return maskText(shortenHome(arg, home))
}

const MAX_DETAIL = 140

/** What a local connector runs, safe to show. */
export function maskCommand(command: string, args: readonly string[], home = ''): string {
  const shown = [maskText(shortenHome(command, home))]
  let hideNext = false
  for (const arg of args) {
    if (hideNext) {
      shown.push(MASK)
      hideNext = false
      continue
    }
    if (SECRET_FLAG.test(arg)) {
      shown.push(arg)
      hideNext = true
      continue
    }
    shown.push(maskArg(arg, home))
  }
  const line = shown.join(' ')
  return line.length > MAX_DETAIL ? `${line.slice(0, MAX_DETAIL - 1)}…` : line
}
