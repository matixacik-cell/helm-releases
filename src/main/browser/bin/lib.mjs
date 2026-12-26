// @ts-check
/**
 * Shared code for the two front doors to Helm's browser control API:
 *   helm-browser      (CLI, for DeepSeek/Pi's bash tool)
 *   helm-browser-mcp  (stdio MCP server, for Claude Code)
 * Zero dependencies; runs on plain Node or Electron-as-Node.
 * Reads HELM_BROWSER_URL, HELM_BROWSER_TOKEN, HELM_BROWSER_CHAT from the env.
 */
import { socketFetch } from '../../browser/bin/local-http.mjs'
import { DOT_NAME } from './names.mjs'

export const REF = /^e\d{1,6}$/

/** @param {string} s */
const targetArgs = (s) => (REF.test(s) ? { ref: s } : { element: s })

const targetProps = {
  ref: { type: 'string', description: 'Element ref from the last browser_snapshot, like "e5". Preferred.' },
  element: { type: 'string', description: 'Or the visible text/label of the element, like "Sign in".' }
}

/**
 * MCP tool definitions. `command` is the control API command; `args` maps tool input to its args.
 * @type {{name: string, command: string, description: string, inputSchema: object, args?: (a: any) => object}[]}
 */
export const TOOLS = [
  {
    name: 'browser_navigate',
    command: 'navigate',
    description:
      'Open a page in Tinihero\'s built-in browser (the panel the user sees). Accepts full URLs, "localhost:3000", or a bare domain. Waits for the page to load.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'Address to open' } }, required: ['url'] }
  },
  {
    name: 'browser_snapshot',
    command: 'snapshot',
    description:
      'The page to act on: title, URL, the start of its text and a numbered list of interactive elements with refs like [e3] for click/type. Cheaper and more precise than a screenshot. To read a whole page use browser_page_text.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'browser_page_text',
    command: 'page_text',
    description:
      'Read the WHOLE page at once: all of its text in reading order, also the parts below the screen. Use this to read content (a program, listing, article, prices, a table) instead of scrolling and screenshots: one step reads it all. A very long page comes in parts: call again with from= the number it gives.',
    inputSchema: { type: 'object', properties: { from: { type: 'number', description: 'Character to start at (from the "More text follows" line); default the top' } } }
  },
  {
    name: 'browser_click',
    command: 'click',
    description: 'Click an element (a real mouse click). Give its ref from the last snapshot, or its visible text.',
    inputSchema: { type: 'object', properties: targetProps }
  },
  {
    name: 'browser_type',
    command: 'type',
    description: 'Replace the contents of a text field with `text` (use "" to clear it). Set submit=true to press Enter afterwards.',
    inputSchema: {
      type: 'object',
      properties: { ...targetProps, text: { type: 'string' }, submit: { type: 'boolean', description: 'Press Enter after typing' } },
      required: ['text']
    }
  },
  {
    name: 'browser_press',
    command: 'press',
    description: 'Press a key in the page, e.g. Enter, Tab, Escape, ArrowDown, Backspace, Meta+A.',
    inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }
  },
  {
    name: 'browser_scroll',
    command: 'scroll',
    description:
      'Scroll the page a whole screen (direction up/down/left/right/top/bottom, optional amount in pixels) or an element (ref) into view. Never scroll to read: browser_page_text already has all the text. screenshot: true also returns a picture of the new view (one step, not two).',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right', 'top', 'bottom'] },
        amount: { type: 'number', description: 'Pixels (default: a whole screen)' },
        ref: targetProps.ref,
        screenshot: { type: 'boolean', description: 'Also a picture of the new view' }
      }
    }
  },
  {
    name: 'browser_screenshot',
    command: 'screenshot',
    description:
      'Take a screenshot of the visible part of the page. Only when the look matters (pictures are slow for you): to read content use browser_page_text. phone: true = the page loaded fresh at a real phone size (390x844, mobile CSS applies), the panel unchanged.',
    inputSchema: { type: 'object', properties: { phone: { type: 'boolean', description: 'Phone size (390x844) instead of the panel' } } }
  },
  { name: 'browser_back', command: 'back', description: 'Go back one page.', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_forward', command: 'forward', description: 'Go forward one page.', inputSchema: { type: 'object', properties: {} } },
  { name: 'browser_reload', command: 'reload', description: 'Reload the page.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'browser_console',
    command: 'console',
    description: 'Recent console messages from the page (errors, warnings, logs), oldest first.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Newest N (default 50)' } } }
  },
  {
    name: 'browser_network_errors',
    command: 'network_errors',
    description: 'Recent failed network requests of the page (HTTP 4xx/5xx and connection errors).',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Newest N (default 50)' } } }
  },
  {
    name: 'browser_wait_for',
    command: 'wait_for',
    description: 'Wait until some text (or a CSS selector) is visible on the page. Fails after timeout_ms (default 5000, max 30000).',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' }, selector: { type: 'string' }, timeout_ms: { type: 'number' } }
    }
  }
]

/**
 * "Control your Chrome" (Settings > Browser, HELM_BROWSER_CHROME=1): the same tools drive the user's own
 * Chrome (src/main/chrome), plus these four that only make sense there.
 */
export const CHROME_TOOLS = [
  {
    name: 'browser_tabs',
    command: 'tabs',
    description: "List the user's Chrome tabs (id, title, url; helm = in Tinihero's group, thisChat = the tab this chat works in).",
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'browser_open_tab',
    command: 'open_tab',
    description: 'Open a new Chrome tab (in the "Tinihero" group) and work in it from now on.',
    inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'Address to open' } }, required: ['url'] }
  },
  {
    name: 'browser_switch_tab',
    command: 'switch_tab',
    description: "Work in one of the user's existing Chrome tabs (an id from browser_tabs), e.g. a site they are already signed in to.",
    inputSchema: { type: 'object', properties: { id: { type: 'number', description: 'Tab id from browser_tabs' } }, required: ['id'] }
  },
  {
    name: 'browser_run_js',
    command: 'run_js',
    description: "Run JavaScript in the page (its own world) and get the result as text. Some sites forbid it (their Content Security Policy): then use snapshot, click and type.",
    inputSchema: { type: 'object', properties: { code: { type: 'string', description: 'An expression or statements; a Promise is awaited' } }, required: ['code'] }
  }
]

/** The tools' wording for the user's Chrome instead of Helm's panel. */
function inChrome(tool) {
  if (tool.name === 'browser_navigate') {
    return { ...tool, description: 'Open a page in the user\'s own Chrome (their logins; Tinihero works in its own tab in the "Tinihero" group). Accepts full URLs, "localhost:3000", or a bare domain. Waits for the page to load.' }
  }
  if (tool.name === 'browser_screenshot') {
    return { ...tool, description: 'Take a small JPEG screenshot of the Chrome tab. Only when the look matters: to read content use browser_page_text (faster).', inputSchema: { type: 'object', properties: {} } }
  }
  return tool
}

/** The tools' wording for a dot's own browser on the Dots computer. */
function onDotComputer(tool) {
  if (tool.name === 'browser_navigate') {
    return { ...tool, description: `Open a page in your own browser on the ${DOT_NAME.Dots} computer. Accepts full URLs or a bare domain. Waits until the page is up (not for slow trackers). Then read it with browser_page_text.` }
  }
  if (tool.name === 'browser_screenshot') {
    return { ...tool, description: 'Take a small JPEG screenshot of your browser. Only when the look matters (pictures are slow for you): to read content use browser_page_text.', inputSchema: { type: 'object', properties: {} } }
  }
  return tool
}

/** At most this many steps in one browser_batch. */
export const MAX_BATCH = 12

/** Several steps in one call: one model round trip instead of one per click (bin/lib.mjs runBatch). */
export const BATCH_TOOL = {
  name: 'browser_batch',
  description:
    `Do several browser steps in one go, in order, e.g. type into two fields, click Search, then browser_page_text. One step for you instead of one per action. Stops at the first step that fails and says which. Up to ${MAX_BATCH} steps, each {tool: "browser_click", args: {...}} with any browser_ tool's arguments.`,
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        maxItems: MAX_BATCH,
        items: { type: 'object', properties: { tool: { type: 'string', description: 'A browser_ tool, like browser_click' }, args: { type: 'object' } }, required: ['tool'] }
      }
    },
    required: ['steps']
  }
}

/**
 * A batch's steps as control API calls. Throws ToolError on a bad one (nothing has run yet).
 * @param {any} input @param {{name: string}[]} listed the tools this chat has
 * @returns {{tool: string, command: string, args: object}[]}
 */
export function batchSteps(input, listed) {
  const raw = Array.isArray(input) ? input : input && typeof input === 'object' ? input.steps : undefined
  if (!Array.isArray(raw) || raw.length === 0) throw new ToolError('browser_batch needs steps: [{"tool": "browser_click", "args": {...}}, ...]')
  if (raw.length > MAX_BATCH) throw new ToolError(`browser_batch takes at most ${MAX_BATCH} steps.`)
  return raw.map((step, i) => {
    const tool = step && typeof step === 'object' ? String(step.tool ?? '') : ''
    const name = tool.startsWith('browser_') ? tool : `browser_${tool.replace(/-/g, '_')}`
    if (name === BATCH_TOOL.name || name === HANDOFF_TOOL.name || !listed.some((t) => t.name === name)) {
      throw new ToolError(`Step ${i + 1}: "${tool}" is not a browser step that can run in a batch.`)
    }
    return { tool: name, ...toolCall(name, step.args) }
  })
}

/**
 * Runs a batch in order; stops at the first failure (later steps never run).
 * @param {{url: string, token: string, chat?: string}} conn
 * @param {{tool: string, command: string, args: object}[]} steps
 * @param {(conn: any, command: string, args: object) => Promise<any>} [call]
 * @returns {Promise<{tool: string, command: string, ok: boolean, result?: any, error?: string}[]>}
 */
export async function runBatch(conn, steps, call = callBrowser) {
  const out = []
  for (const s of steps) {
    try {
      out.push({ tool: s.tool, command: s.command, ok: true, result: await call(conn, s.command, s.args) })
    } catch (err) {
      out.push({ tool: s.tool, command: s.command, ok: false, error: err instanceof Error ? err.message : String(err) })
      break
    }
  }
  return out
}

/**
 * What the AI reads from page_text: a long page in parts, each saying where the next starts.
 * @param {{title: string, url: string, text: string, from: number, to: number, total: number, next: number | null}} p
 * @param {boolean} [cli] the helm-browser command's wording for the next part
 */
export function formatPageText(p, cli = false) {
  const part = p.from > 0 || p.next != null ? ` (characters ${p.from}-${p.to} of ${p.total})` : ''
  const more = p.next != null ? `\n\nMore text follows: ${cli ? `helm-browser page-text ${p.next}` : `browser_page_text with from=${p.next}`}` : ''
  return `Page: ${p.title || '(no title)'}\nURL: ${p.url}\n\nPage text${part}:\n${p.text || '(no text)'}${more}`
}

/**
 * The dots computer's hand-off (src/runner/computer/computers.ts): listed only there, where each dot has its own
 * computer and must never sign in itself.
 */
export const HANDOFF_TOOL = {
  name: 'browser_needs_you',
  description:
    'Hand your computer to the user for something you must never do yourself: signing in, a password, a card number or 2FA code, a captcha, confirming a payment. Tinihero shows them a "needs you" card with Take control and this waits until they press Done (carry on from where you paused, snapshot first) or Cancel (stop that step and ask them). Say what they should do in a few words.',
  inputSchema: { type: 'object', properties: { what: { type: 'string', description: 'What they should do, like "Log in to Gmail"' } }, required: ['what'] }
}

/** @param {NodeJS.ProcessEnv} env */
export const handoffOn = (env) => env.HELM_BROWSER_HANDOFF === '1'

const dotTool = (name, description, properties = {}, required = []) =>
  ({ name, description, inputSchema: { type: 'object', properties, required } })
const word = { type: 'string' }
// Shared by the native Pi extension and MCP. Keep in step with validateSetupProposal.
const fields = (kind, required, optional = {}) => ({
  type: 'object', properties: { kind: { enum: [kind] }, ...required, ...optional },
  required: ['kind', ...Object.keys(required)]
})
const time = { type: 'string', description: 'HH:MM' }
const schedule = { anyOf: [
  fields('minutes', { every: { enum: [1, 2, 5, 10, 15, 20, 30] } }),
  fields('hours', { every: { enum: [1, 2, 3, 4, 6, 8, 12] } }),
  fields('daily', { time }), fields('weekdays', { time }),
  fields('weekly', { days: { type: 'array', minItems: 1, items: { type: 'integer', minimum: 0, maximum: 6 } }, time }),
  fields('cron', { expr: word })
] }
function setupTool(env) {
  const card = { anyOf: [
    fields('question', { question: word, options: { type: 'array', minItems: 2, maxItems: 6, items: word } }, { multi: { type: 'boolean' } }),
    fields('job', { role: word, text: word }),
    fields('app', { app: word }, { why: word }),
    fields('schedule', { task: word, schedule }, { why: word }),
    fields('watch', { watch: { enum: ['site', 'github', 'email'] }, target: word, task: word },
      { why: word, every: { type: 'integer', minimum: 1, maximum: 1440 } }),
    fields('ai', { brain: { enum: ['claude', 'deepseek', 'cli'] }, model: word }, { why: word }),
    fields('done', {}, { summary: word })
  ] }
  const offer = env.HELM_DOT_SETUP !== '1'
  return dotTool('dot_setup', 'Ask one question alone with 2 to 6 concrete choices. Tinihero adds the custom answer. Or propose the job, needed apps and routines, then done in one call. Wait silently.' +
    (offer ? ` A primary ${DOT_NAME.Dot} can pass offer instead of cards.` : ''),
    { cards: { type: 'array', minItems: 1, maxItems: 10, items: card }, ...(offer ? { offer: word } : {}) }, offer ? [] : ['cards'])
}
const DOT_TOOLS = [
  {
    name: 'dot_memory',
    description: `Your memory. search (query) finds saved lines; read lists them; used = what you were given for this message; write saves by section, key (a short label) and text; to fix a line write again with its id (from search) or the same key, and the new text replaces it; forget removes one by id or key. Section about = facts about your owner (name, time zone, language, city) that all their ${DOT_NAME.Dots} share. changes:true for prices, balances, schedules or counts. To close a loop, its key and close:true. Never passwords, codes, cards, addresses or phone numbers.`,
    inputSchema: {
      type: 'object', required: ['action'],
      properties: { action: { enum: ['search', 'read', 'used', 'write', 'forget'] }, section: { enum: ['about', 'purpose', 'preferences', 'open', 'work', 'facts'] }, query: word, id: word, key: word, text: word, close: { type: 'boolean' }, changes: { type: 'boolean' } },
      if: { properties: { action: { const: 'write' } } },
      then: {
        anyOf: [{ required: ['section', 'key'] }, { required: ['id'] }], properties: { section: { enum: ['about', 'purpose', 'preferences', 'open', 'facts'] } },
        if: { required: ['close'], properties: { close: { const: true } } },
        then: { properties: { section: { const: 'open' } } }, else: { required: ['text'] }
      }
    }
  },
  dotTool('dot_note', 'List notes with no arguments, read by file, or save with file (notes/name.md) and text.', { file: word, text: word }),
  dotTool('dot_apps', 'List connected apps, or list one app’s actions and their argument schemas.', { app: word }),
  dotTool('dot_app', 'Call an app action using its listed schema. Tinihero will ask before sensitive actions.', { app: word, tool: word, arguments: { type: 'object' } }, ['app', 'tool']),
  dotTool('dot_approval', 'Ask the owner before sending outside Tinihero, posting, spending or deleting (never for dot_message or dot_group). Describe exactly what will happen. Proceed only if allowed.', { action: word, detail: word }, ['action', 'detail']),
  dotTool('dot_message', `Send a message to another of your owner\u2019s ${DOT_NAME.dots} by name. It stays inside Tinihero: send it at once, no approval. You never wait: its answer comes back to you as a message from it.`, { to: word, text: word }, ['to', 'text']),
  dotTool('dot_group', `Make a group chat with other ${DOT_NAME.dots} by name (once; the same members reuse it) and post text to it. Every member gets it at the same time and answers in the group. Inside Tinihero: no approval.`, { members: { type: 'array', items: word }, name: word, text: word }, ['members']),
  dotTool('dot_create', `Make a new ${DOT_NAME.dot} for your owner and set it up at once (inside Tinihero, no approval): name, its job as instructions, optional color, shape, model and sidebar folder. Only when your owner said what it is for: otherwise ask first with dot_setup (a question card with 2-3 ideas) and create nothing until they answer. Never a placeholder or general helper. At most 5 per request. When your owner names a Tinihero Bot Marketplace bot ("add the Lead Finder"), pass its id as market (lead-finder, outreach-writer, inbox-manager, researcher, website-checker, social-poster, meeting-prep, deal-tracker, bookkeeper, daily-briefing, price-watcher, personal-assistant) and no instructions: it brings its own job and asks your owner its setup questions in its own chat.`, { name: word, instructions: word, role: word, color: word, shape: { enum: ['circle', 'cloud', 'tilted', 'star4', 'flower', 'heart', 'scallop', 'egg', 'pill', 'triangle', 'pentagon', 'splat', 'hexagon'] }, model: word, folder: word, market: word }, ['name']),
  dotTool('dot_update', `Change a ${DOT_NAME.dot} you made (or one your owner just named): its instructions, model or name. Never your owner\u2019s main ${DOT_NAME.dot} unless they asked by name.`, { dot: word, instructions: word, model: word, name: word }, ['dot']),
  dotTool('dot_group_create', `Make a group chat of ${DOT_NAME.dots} (you are in it unless without_me is true), only when your owner asked for a group. Post to it with dot_group.`, { name: word, members: { type: 'array', items: word }, without_me: { type: 'boolean' } }, ['members']),
  dotTool('dot_group_add', `Add a ${DOT_NAME.dot} to a group.`, { group: word, dot: word }, ['group', 'dot']),
  dotTool('dot_group_remove', `Take a ${DOT_NAME.dot} out of a group (it keeps at least two).`, { group: word, dot: word }, ['group', 'dot']),
]
const DESKTOP_TOOL = dotTool('dot_desktop', 'Use your private Linux desktop. screenshot returns an image; windows lists window IDs; focus selects an ID. Open files, editor, images or office, optionally with a local text/image path in ~/files. Click, type and key in native file apps ask first. Use browser_needs_you for sign-in and CAPTCHAs.', {
  action: { enum: ['screenshot', 'windows', 'focus', 'open', 'click', 'type', 'key'] },
  app: { enum: ['files', 'editor', 'images', 'office'] }, file: word, window: word, x: { type: 'number' }, y: { type: 'number' }, text: word, key: word
}, ['action'])
const TERMINAL_TOOL = dotTool('dot_terminal', `Run one Linux shell command as your ${DOT_NAME.Dot} in its persistent ~/files folder. Network access is separate. Returns stdout, stderr and the exit code.`, { command: word }, ['command'])

export function toolsFor(env) {
  const dot = env.HELM_DOT_TOOLS === '1'
  const chrome = env.HELM_BROWSER_CHROME === '1' && !dot
  const browser = !dot || env.HELM_DOT_BROWSER === '1'
  return [
    ...(browser ? (chrome ? TOOLS.map(inChrome) : dot ? TOOLS.map(onDotComputer) : TOOLS) : []),
    ...(browser ? [BATCH_TOOL] : []),
    ...(chrome ? CHROME_TOOLS : []),
    ...(handoffOn(env) ? [HANDOFF_TOOL] : []),
    ...(dot ? [...DOT_TOOLS, setupTool(env)] : []),
    ...(dot && env.HELM_DOT_TERMINAL === '1' ? [TERMINAL_TOOL] : []),
    ...(dot && env.HELM_DOT_DESKTOP === '1' ? [DESKTOP_TOOL] : [])
  ]
}

export class ToolError extends Error {}

/** @param {NodeJS.ProcessEnv} env */
export function connection(env) {
  const url = env.HELM_BROWSER_URL
  const socket = env.HELM_BROWSER_SOCKET
  const token = env.HELM_BROWSER_TOKEN
  if (!url || !token) {
    throw new ToolError("Tinihero's browser is not available here (HELM_BROWSER_URL / HELM_BROWSER_TOKEN are not set). It only works inside a Tinihero chat.")
  }
  return { url: url.replace(/\/+$/, ''), token, chat: env.HELM_BROWSER_CHAT || undefined, ...(socket ? { socket } : {}) }
}

/**
 * Calls the control API. Returns `result` or throws ToolError with the API's message.
 * @param {{url: string, token: string, chat?: string}} conn
 * @param {string} command
 * @param {object} [args]
 * @param {typeof fetch} [fetchImpl]
 */
export async function callBrowser(conn, command, args = {}, fetchImpl = fetch) {
  let res
  try {
    res = await (fetchImpl === fetch ? socketFetch(conn.socket) : fetchImpl)(`${conn.url}/v1/command`, {
      method: 'POST',
      headers: { authorization: `Bearer ${conn.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ chat: conn.chat, command, args }),
      signal: AbortSignal.timeout(90_000)
    })
  } catch (err) {
    throw new ToolError(`Could not reach Tinihero's browser (${err instanceof Error ? err.message : String(err)}). Is Tinihero still open?`)
  }
  /** @type {any} */
  let body = null
  try {
    body = await res.json()
  } catch {
    /* fall through */
  }
  if (!res.ok || !body || body.ok !== true) {
    throw new ToolError((body && body.error) || `Tinihero's browser answered HTTP ${res.status}`)
  }
  return body.result
}

/**
 * Hands the dot's computer to the user and waits until they are done: one call puts the card up,
 * then short polls (a single long request would be cut off by fetch after 5 minutes).
 * @param {{url: string, token: string, chat?: string}} conn
 * @param {string} what
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{state: string, say: string}>}
 */
export async function needsYou(conn, what, fetchImpl = fetch) {
  const card = await callBrowser(conn, 'needs_you', { what }, fetchImpl)
  for (;;) {
    const w = await callBrowser(conn, 'needs_you_wait', { id: card.id, wait_ms: 20_000 }, fetchImpl)
    if (w.state !== 'waiting') return w
  }
}

/** Turns MCP tool input into control API args. Throws ToolError on bad input. */
/** @param {string} toolName @param {any} input */
export function toolCall(toolName, input) {
  const tool = TOOLS.find((t) => t.name === toolName) ?? CHROME_TOOLS.find((t) => t.name === toolName)
  if (!tool) throw new ToolError(`Unknown tool ${toolName}`)
  const a = input && typeof input === 'object' ? { ...input } : {}
  // Accept a ref passed as `element` (or text passed as `ref`) gracefully.
  if (typeof a.element === 'string' && REF.test(a.element) && !a.ref) {
    a.ref = a.element
    delete a.element
  }
  if (typeof a.ref === 'string' && a.ref && !REF.test(a.ref) && !a.element) {
    a.element = a.ref
    delete a.ref
  }
  return { command: tool.command, args: a }
}

export const CLI_HELP = `helm-browser: drive Tinihero's built-in browser (the panel the user sees).

  helm-browser navigate <url>                 open a page ("localhost:3000" works)
  helm-browser page-text [from]               the WHOLE page's text at once (read pages with this, never by scrolling)
  helm-browser snapshot [--json]              the start of the page text + clickable elements as refs [e1], [e2]...
  helm-browser click <ref|text>               click e.g. e3, or "Sign in"
  helm-browser type <ref|text> <text> [--submit]   replace a field's text, pick a drop-down's option by its words, or set a date (2031-05-04); --submit presses Enter
  helm-browser press <key>                    Enter, Tab, Escape, ArrowDown, Meta+A...
  helm-browser scroll <up|down|top|bottom|left|right|eN> [pixels] [--shot]   a whole screen (--shot: and a picture)
  helm-browser screenshot [--phone] [file]    save a picture, prints its path; only when the look matters (--phone: 390x844)
  helm-browser batch '<JSON steps>'           several steps in one go, e.g. '[{"tool":"type","args":{"element":"From","text":"Oslo"}},{"tool":"click","args":{"element":"Search"}}]'
  helm-browser back | forward | reload | status
  helm-browser console [limit]                recent console messages
  helm-browser network-errors [limit]         failed requests
  helm-browser wait-for <text> [--selector <css>] [--timeout <ms>]
  helm-browser tabs | open-tab <url> | switch-tab <id> | run-js <code>
                                              (only with "Control your Chrome": the user's own Chrome)
  helm-browser needs-you <what>               (a ${DOT_NAME.dot}'s own computer) hand it to the user: a sign-in, password,
                                              2FA code, captcha or payment; waits until they press Done
  helm-browser dot-desktop <json>              see and use your ${DOT_NAME.Dot}’s Linux desktop
  helm-browser dot-terminal <command>        run a Linux command in your ${DOT_NAME.Dot}’s files
  helm-browser dot-note|dot-memory|dot-apps|dot-app|dot-approval|dot-setup '<JSON arguments>'
  helm-browser dot-message '{"to":"Harbor Research","text":"..."}'   another ${DOT_NAME.dot} answers in its own chat
  helm-browser dot-group '{"members":["Harbor Research"],"text":"..."}'   a group chat, everyone at once
  helm-browser dot-create '{"name":"Lead Finder","instructions":"...","folder":"Agency"}'   a new ${DOT_NAME.dot}, set up (only once your owner said its job; else ask first with dot-setup)
  helm-browser dot-update '{"dot":"Lead Finder","instructions":"..."}' | dot-group-create | dot-group-add | dot-group-remove

Output is JSON (snapshot prints readable text unless --json). Errors go to stderr, exit code 1.`

const SIMPLE = new Set(['back', 'forward', 'reload', 'status'])

/**
 * Parses CLI argv (without node + script).
 * @param {string[]} argv
 * @returns {{help: true} | {command: string, args: object, json: boolean, screenshotPath?: string}}
 */
export function parseCli(argv) {
  const flags = new Map()
  const pos = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? ''
    if (a === '--submit' || a === '--json' || a === '--phone' || a === '--shot' || a === '--help' || a === '-h') flags.set(a, true)
    else if (a === '--selector' || a === '--timeout') {
      const v = argv[++i]
      if (v === undefined) throw new ToolError(`${a} needs a value`)
      flags.set(a, v)
    } else pos.push(a)
  }
  const cmd = (pos.shift() ?? '').toLowerCase()
  if (!cmd || cmd === 'help' || flags.has('--help') || flags.has('-h')) return { help: true }
  const json = flags.has('--json')
  const need = (/** @type {string} */ what) => {
    if (pos.length === 0) throw new ToolError(`${cmd}: missing ${what}. Run "helm-browser help".`)
  }
  switch (cmd) {
    case 'navigate':
    case 'open':
    case 'goto':
      need('url')
      return { command: 'navigate', args: { url: pos.join(' ') }, json }
    case 'snapshot':
      return { command: 'snapshot', args: {}, json }
    case 'page-text':
    case 'page_text':
    case 'text':
    case 'read': {
      const from = pos[0] !== undefined ? Number(pos[0]) : undefined
      if (from !== undefined && !Number.isFinite(from)) throw new ToolError('page-text: from is a character number (from the "More text follows" line)')
      return { command: 'page_text', args: from ? { from } : {}, json }
    }
    case 'batch': {
      need('the steps as JSON')
      let steps
      try { steps = JSON.parse(pos.join(' ')) }
      catch { throw new ToolError('batch: the steps must be JSON, like \'[{"tool":"click","args":{"element":"Search"}}]\'') }
      return { command: 'batch', args: { steps: Array.isArray(steps) ? steps : steps?.steps }, json }
    }
    case 'click':
      need('element (ref like e3, or its text)')
      return { command: 'click', args: targetArgs(pos.join(' ')), json }
    case 'type':
    case 'fill': {
      need('element and text')
      const target = pos.shift() ?? ''
      if (pos.length === 0) throw new ToolError('type: missing text (use "" to clear the field)')
      return { command: 'type', args: { ...targetArgs(target), text: pos.join(' '), submit: flags.has('--submit') }, json }
    }
    case 'press':
      need('key')
      return { command: 'press', args: { key: pos.join('') }, json }
    case 'scroll': {
      need('direction or ref')
      const what = pos[0] ?? ''
      const amount = pos[1] !== undefined ? Number(pos[1]) : undefined
      if (amount !== undefined && !Number.isFinite(amount)) throw new ToolError('scroll: amount must be a number of pixels')
      const shot = flags.has('--shot') ? { screenshot: true } : {}
      if (REF.test(what)) return { command: 'scroll', args: { ref: what, ...shot }, json }
      return { command: 'scroll', args: amount !== undefined ? { direction: what, amount, ...shot } : { direction: what, ...shot }, json }
    }
    case 'screenshot':
      return { command: 'screenshot', args: flags.has('--phone') ? { phone: true } : {}, json, ...(pos[0] ? { screenshotPath: pos[0] } : {}) }
    case 'console':
    case 'network-errors':
    case 'network_errors': {
      const limit = pos[0] !== undefined ? Number(pos[0]) : undefined
      if (limit !== undefined && !Number.isFinite(limit)) throw new ToolError(`${cmd}: limit must be a number`)
      return { command: cmd === 'console' ? 'console' : 'network_errors', args: limit !== undefined ? { limit } : {}, json }
    }
    case 'dot-desktop':
      return { command: 'dot_desktop', args: JSON.parse(pos.join(' ')), json }
    case 'dot-terminal':
      need('a Linux command')
      return { command: 'dot_terminal', args: { command: pos.join(' ') }, json }
    case 'dot-note':
    case 'dot-memory':
    case 'dot-apps':
    case 'dot-app':
    case 'dot-approval':
    case 'dot-message':
    case 'dot-group':
    case 'dot-create':
    case 'dot-update':
    case 'dot-group-create':
    case 'dot-group-add':
    case 'dot-group-remove':
    case 'dot-setup': {
      let args
      try { args = JSON.parse(pos.join(' ') || '{}') }
      catch { throw new ToolError(`${cmd}: arguments must be JSON`) }
      return { command: cmd.replace(/-/g, '_'), args, json }
    }
    case 'tabs':
      return { command: 'tabs', args: {}, json }
    case 'open-tab':
    case 'open_tab':
      need('url')
      return { command: 'open_tab', args: { url: pos.join(' ') }, json }
    case 'switch-tab':
    case 'switch_tab': {
      need('tab id (from helm-browser tabs)')
      const id = Number(pos[0])
      if (!Number.isInteger(id)) throw new ToolError('switch-tab: the tab id is a number (from helm-browser tabs)')
      return { command: 'switch_tab', args: { id }, json }
    }
    case 'run-js':
    case 'run_js':
      need('JavaScript')
      return { command: 'run_js', args: { code: pos.join(' ') }, json }
    case 'needs-you':
    case 'needs_you':
      need('what the user should do ("Log in to Gmail")')
      return { command: 'needs_you', args: { what: pos.join(' ') }, json }
    case 'wait-for':
    case 'wait_for': {
      const selector = flags.get('--selector')
      const timeout = flags.get('--timeout')
      if (pos.length === 0 && !selector) throw new ToolError('wait-for: give text to wait for, or --selector <css>')
      const args = /** @type {Record<string, unknown>} */ ({})
      if (pos.length) args.text = pos.join(' ')
      if (selector) args.selector = selector
      if (timeout !== undefined) args.timeout_ms = Number(timeout)
      return { command: 'wait_for', args, json }
    }
    default:
      if (SIMPLE.has(cmd)) return { command: cmd, args: {}, json }
      throw new ToolError(`Unknown command "${cmd}". Run "helm-browser help".`)
  }
}
