/**
 * The user's rule for dots: sending an email or a message, posting anything public and
 * spending money ALWAYS stop for the user's Allow / Deny. Code, pushes, merges, drafts and reading run
 * free. The shell guard (main/shell-guard/server.ts) asks these two functions for every tool call
 * and shell command of a dot's chat; a card means "wait for the user's answer", null means "go".
 *
 * Pure (shared by main and tests). Matching is on what a tool or command DOES (its verb), so a
 * new connector with a `send_message` tool is caught without a list of servers.
 */

export type GateKind = 'email' | 'message' | 'post' | 'spend'

export interface GateCard {
  kind: GateKind
  /** The card's title: "Send an email to someone@example.com?". */
  title: string
  /** What exactly goes out (to, subject, the text), shortened. */
  detail: string
}

type Obj = Record<string, unknown>

/** The tool's own name without its server: `mcp__gmail__send_message` -> `send_message`. */
export function actionOf(tool: string): { server: string; action: string } {
  const t = tool.trim()
  const mcp = /^mcp__(.+?)__(.+)$/.exec(t)
  if (mcp) return { server: mcp[1]!.toLowerCase(), action: mcp[2]!.toLowerCase() }
  // Pi's MCP tools: "<server>_<tool>" or "<server>__<tool>"; plain built-in names have no server.
  const two = /^(.+?)__(.+)$/.exec(t)
  if (two) return { server: two[1]!.toLowerCase(), action: two[2]!.toLowerCase() }
  return { server: '', action: t.toLowerCase() }
}

const READS = /^(get|list|search|read|fetch|find|query|describe|lookup|view|show|check|download|count|retrieve|preview)(_|$)/
const DRAFTS = /(^|_)(draft|drafts)(_|$)/

const EMAIL_SERVERS = /gmail|mail|outlook|resend|sendgrid|postmark|mailgun|smtp/
const SPEND = /(^|_)(charge|refund|payout|transfer|purchase|buy|checkout|pay|payment|payments|create_payment_link|create_invoice|send_invoice|finalize_invoice|subscribe|create_subscription|top_up|withdraw)(_|$)/
const SEND = /(^|_)(send|reply|forward|respond|email|sms|dm|message|post_message|chat_post|notify|invite|share)(_|$)/
const POST = /(^|_)(post|publish|tweet|retweet|toot|comment|add_comment|add_issue_comment|create_issue|create_post|create_comment|review|create_pull_request_review|submit_review|create_discussion|create_release|reply_to)(_|$)/

const str = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join(', ') : '')
const pick = (o: Obj, ...keys: string[]): string => {
  for (const k of keys) {
    const v = str(o[k]).trim()
    if (v) return v
  }
  return ''
}
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** The words of what goes out, from the common argument names. */
function detailOf(input: Obj): string {
  const to = pick(input, 'to', 'recipient', 'recipients', 'email', 'channel', 'chat_id', 'user', 'repo', 'repository')
  const subject = pick(input, 'subject', 'title')
  const body = pick(input, 'body', 'text', 'message', 'content', 'comment', 'html', 'status')
  const amount = pick(input, 'amount', 'price', 'unit_amount')
  const lines = [to && `To: ${to}`, subject && `Subject: ${subject}`, amount && `Amount: ${amount}`, body && `\n${short(body, 1200)}`].filter(Boolean)
  if (lines.length) return lines.join('\n')
  try {
    return short(JSON.stringify(input, null, 2), 1200)
  } catch {
    return ''
  }
}

/** A tool call of a dot's chat (MCP connector tools, built-ins). Null = runs without asking. */
export function judgeDotTool(tool: string, input: unknown): GateCard | null {
  const { server, action } = actionOf(tool)
  const o = (typeof input === 'object' && input !== null && !Array.isArray(input) ? input : {}) as Obj
  // Helm's own tools and the built-in file and shell tools are judged elsewhere (shell commands below).
  if (!server || server.startsWith('helm')) return null
  if (READS.test(action) || DRAFTS.test(action)) return null
  const to = pick(o, 'to', 'recipient', 'recipients', 'email', 'channel', 'chat_id')
  if (SPEND.test(action)) return { kind: 'spend', title: `Spend money with ${server}? (${action.replace(/_/g, ' ')})`, detail: detailOf(o) }
  if (SEND.test(action)) {
    const email = EMAIL_SERVERS.test(server) || /email|mail/.test(action)
    return { kind: email ? 'email' : 'message', title: email ? `Send an email${to ? ` to ${short(to, 80)}` : ''}?` : `Send a message${to ? ` to ${short(to, 80)}` : ''} on ${server}?`, detail: detailOf(o) }
  }
  if (POST.test(action)) return { kind: 'post', title: `Post publicly on ${server}? (${action.replace(/_/g, ' ')})`, detail: detailOf(o) }
  return null
}

const MAIL_PROGRAMS = /(^|[\s;&|(])(mail|mailx|sendmail|mutt|msmtp|swaks)(\s|$)/
const GH_POST = /(^|[\s;&|(])gh\s+(issue\s+(create|comment)|pr\s+(comment|review)|discussion\s+(create|comment)|gist\s+create\s+.*--public|release\s+create)\b/
/** `gh api` that writes (a method or a field) to comments, issues, reviews or discussions, in any order. */
function ghApiWrite(c: string): boolean {
  return c.split(/[;&|]+/).some((part) => /(^|\s|\()gh\s+api\b/.test(part) && /(\s-X\s*(POST|PATCH|PUT)|\s--method\s+(POST|PATCH|PUT)|\s-[fF]\s|\s--field|\s--raw-field)/i.test(part) && /(comments|issues|reviews|discussions)/.test(part))
}
const SEND_HOSTS = /(hooks\.slack\.com|slack\.com\/api\/chat\.|api\.telegram\.org|discord(app)?\.com\/api\/webhooks|api\.twilio\.com|api\.sendgrid\.com|api\.resend\.com|api\.postmarkapp\.com|api\.mailgun\.net|gmail\.googleapis\.com\/[^\s'"]*\/send|api\.(x|twitter)\.com|api\.linkedin\.com|graph\.facebook\.com|api\.stripe\.com\/v1\/(charges|payment_intents|refunds|payouts|transfers))/i
const HTTP_WRITE = /(\s-X\s*(POST|PUT|PATCH)|\s--request\s+(POST|PUT|PATCH)|\s(-d|--data|--data-raw|--data-binary|--json|-F|--form)\s)/i
const PUBLISH = /(^|[\s;&|(])(npm|pnpm|yarn)\s+publish\b|(^|[\s;&|(])twine\s+upload\b|(^|[\s;&|(])cargo\s+publish\b/

/** A shell command of a dot's chat. Null = the normal shell rules decide. */
export function judgeDotCommand(command: string): GateCard | null {
  const c = command.replace(/\\\n/g, ' ')
  if (MAIL_PROGRAMS.test(c)) return { kind: 'email', title: 'Send an email from the shell?', detail: short(c, 1200) }
  if (GH_POST.test(c) || ghApiWrite(c)) return { kind: 'post', title: 'Post on GitHub (an issue, a comment or a review)?', detail: short(c, 1200) }
  if (SEND_HOSTS.test(c) && (HTTP_WRITE.test(c) || /\bwebhooks?\b/i.test(c))) {
    const spend = /api\.stripe\.com/i.test(c)
    return { kind: spend ? 'spend' : 'message', title: spend ? 'Spend money through Stripe?' : 'Send a message or post through a web service?', detail: short(c, 1200) }
  }
  if (PUBLISH.test(c)) return { kind: 'post', title: 'Publish a package publicly?', detail: short(c, 1200) }
  return null
}

export const GATE_WORD: Record<GateKind, string> = { email: 'Send email', message: 'Send message', post: 'Post publicly', spend: 'Spend money' }
