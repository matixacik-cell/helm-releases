/**
 * Signing in to a subscription ON the Heroes' computer: the maker's own program there runs its own login
 * (`helm-dots sign-in <id>`, src/runner/sign-in.ts) and this reads the link and the code it prints. No login file and
 * no token goes from here to there.
 */
import type { ServerSubscriptionId } from '@shared/hero-computer'

/** The only sites a link from that computer may open here: each maker's own. */
const SITES: Record<ServerSubscriptionId, readonly string[]> = {
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
  chatgpt: ['openai.com', 'chatgpt.com'],
  copilot: ['github.com'],
  kimi: ['kimi.com', 'kimi.ai', 'moonshot.cn', 'moonshot.ai']
}

export function allowedPage(id: ServerSubscriptionId, url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && SITES[id].some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`))
  } catch {
    return false
  }
}

/** The link and the code in what the program printed so far. */
export function readSignIn(id: ServerSubscriptionId, raw: string): { url?: string; code?: string } {
  const text = raw.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, ' ').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ' ')
  const url = [...text.matchAll(/https:\/\/[^\s"'<>`\\]+/g)].map((m) => m[0].replace(/[).,;:]+$/, '')).find((u) => allowedPage(id, u))
  // Claude's page gives a code back instead of taking one.
  const code = id === 'claude' ? undefined : (/enter code: ([A-Z0-9-]{4,16})\s/i.exec(text) ?? /(?:^|[\s:"'(])([A-Z0-9]{4}-[A-Z0-9]{4,5})(?=$|[\s.,"')])/m.exec(text.replace(/https:\/\/\S+/g, ' ')))?.[1]
  return { ...(url ? { url } : {}), ...(code ? { code } : {}) }
}

/** What the person pastes back goes to that program's input as one line, nothing else. */
export const cleanCode = (v: string): string | null => {
  const c = v.trim()
  return /^[\w#.~=+/%&?:-]{4,4096}$/.test(c) ? c : null
}
