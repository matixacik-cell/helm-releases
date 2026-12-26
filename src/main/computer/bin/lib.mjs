// @ts-check
/**
 * Shared by helm-computer (Pi's CLI) and helm-computer-mcp (Claude's MCP server):
 * the ONE `computer` tool's definition and the call into Helm's computer API
 * (HELM_COMPUTER_URL / _TOKEN / _CHAT, set on the brain's process by Helm).
 * Kept tiny on purpose: every chat carries this description.
 */
import { socketFetch } from '../../browser/bin/local-http.mjs'

// One call instead of a walk of reads, clicks and pictures.
const FIND = 'find {app,words} shows any setting or thing, in any section: before web, subagents or shot. '
const MAC_DESCRIPTION =
  'Use the user\'s Mac apps. Batch in ONE act, several apps too: {"action":"act","app":"TextEdit","actions":[{"do":"open_app","app":"TextEdit"},{"do":"type","text":"A line"},{"do":"key","keys":"cmd+s"}]}. Get IDs from tree. On success, answer and stop, without reading again. ' + FIND + 'shot is only for what text cannot show: say what in see. sign_in fills the saved login; never ask for or type a password. Never inspect or control apps via shell, AppleScript or cliclick.'

/** The same for a Windows PC: Windows apps (open_app takes the Start menu name) and Ctrl instead of Cmd. */
const WINDOWS_DESCRIPTION = MAC_DESCRIPTION.replace("the user's Mac apps", "the apps on the user's Windows PC (open_app takes the name as in the Start menu)")
  .replace(/TextEdit/g, 'Notepad')
  .replace('cmd+s', 'ctrl+s')

/** @param {NodeJS.Platform} platform */
export const toolDescription = (platform) => (platform === 'win32' ? WINDOWS_DESCRIPTION : MAC_DESCRIPTION)

const overlay = ['darwin', 'win32'].includes(process.platform) ? ['overlay'] : []
export const TOOL = {
  name: 'computer',
  description: toolDescription(process.platform),
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['apps', 'find', 'tree', 'act', 'shot', 'sign_in', ...overlay] },
      ...(overlay.length ? { overlay: { type: 'object', description: 'Explain on screen. {op:look} gets IDs. {op:show|update|clear,id,items}.' } } : {}),
      app: { type: 'string' },
      account: { type: 'string' },
      words: { type: 'string' },
      window: { type: 'string' },
      see: { type: 'string' },
      max_pixels: { type: 'integer' },
      actions: {
        type: 'array',
        items: { type: 'object', properties: { do: { type: 'string', enum: ['drag', 'draw', 'click', 'double_click', 'right_click', 'type', 'key', 'scroll', 'menu', 'open_app', 'focus_app', 'wait_for', 'wait'] } }, required: ['do'] },
        description:
          'Click {id or last shot x,y}; type {text,id?,replaces?}; key {keys:' + (process.platform === 'win32' ? 'ctrl' : 'cmd') + '+s}; scroll {dy,id?}; menu {path:["File","Save"]}; open/focus {app}; wait_for {id|label,timeout_ms?,gone?}; wait {ms}; drag {from,to:ID|[x,y],via?:points,hold_ms?,ms?,button?,modifiers?}; draw {strokes:[SVG paths,{type:ellipse,cx,cy,rx,ry}],area?:ID} in app: the canvas is found; 0 to 1000 in a centered square'
      }
    },
    required: ['action']
  }
}

// Report only clock values, after the MCP response has been handed off.
/** @param {ReturnType<typeof connection>} c @param {number[]} timing */
export function imageTiming(c, timing) {
  void socketFetch(c.socket)(`${c.url}/v1/computer`, {
    method: 'POST', headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ chat: c.chat, timing })
  }).then(r => r.json()).catch(() => {})
}

export class ComputerToolError extends Error {}

/** @param {NodeJS.ProcessEnv} env */
export function connection(env) {
  const url = env.HELM_COMPUTER_URL
  const socket = env.HELM_COMPUTER_SOCKET
  const token = env.HELM_COMPUTER_TOKEN
  const chat = env.HELM_COMPUTER_CHAT
  if (!url || !token || !chat) throw new ComputerToolError('Computer use is not available in this chat.')
  // HELM_COMPUTER_IMAGES: a Pi model that sees pictures gets screenshots as picture files, not text.
  return { url, token, chat, ...(socket ? { socket } : {}), ...(env.HELM_COMPUTER_IMAGES === '1' ? { images: true } : {}) }
}

/**
 * @param {{url: string, token: string, chat: string, socket?: string, images?: boolean}} c
 * @param {'claude' | 'pi'} brain
 * @param {unknown} input
 * @returns {Promise<{text: string, title: string, isError: boolean, measure?: boolean, image?: {path: string, mime: string}}>}
 */
export async function callComputer(c, brain, input) {
  let res
  try {
    res = await socketFetch(c.socket)(`${c.url}/v1/computer`, {
      method: 'POST',
      headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ chat: c.chat, brain, input, ...(c.images ? { images: true } : {}) })
    })
  } catch {
    throw new ComputerToolError('Tinihero is not reachable (is it still open?).')
  }
  /** @type {any} */
  let body
  try {
    body = await res.json()
  } catch {
    throw new ComputerToolError(`Tinihero answered ${res.status} without a body.`)
  }
  if (!res.ok || !body?.ok) throw new ComputerToolError(String(body?.error ?? `Tinihero answered ${res.status}.`))
  return body.result
}

/**
 * CLI words -> the tool's input: `tree Notes`, `act '{"app":"Notes","actions":[...]}'`,
 * `act Notes '[...]'`, `shot`, `apps`.
 * @param {string[]} argv
 */
export function inputFromArgs(argv) {
  const [action, ...rest] = argv
  if (!action || !['apps', 'find', 'tree', 'act', 'shot', 'sign_in', ...overlay].includes(action)) {
    throw new ComputerToolError('Usage: helm-computer apps | find <app> "<words>" | tree <app> | act \'{"app":"Notes","actions":[...]}\' | shot [<app>] | sign_in [<app>]')
  }
  const text = rest.join(' ').trim()
  if (!text) return { action }
  if (text.startsWith('{')) {
    let json
    try {
      json = JSON.parse(text)
    } catch {
      throw new ComputerToolError('The JSON after the action is not valid. Quote it with single quotes.')
    }
    return { ...json, action }
  }
  if (action === 'find') return rest.length > 1 ? { action, app: rest[0], words: rest.slice(1).join(' ') } : { action, words: text }
  // `act Notes '[{"do":"click","id":"e3"}]'`
  const at = text.indexOf('[')
  if (action === 'act' && at > 0) {
    let actions
    try {
      actions = JSON.parse(text.slice(at))
    } catch {
      throw new ComputerToolError('The actions list is not valid JSON.')
    }
    return { action, app: text.slice(0, at).trim(), actions }
  }
  return { action, app: text }
}
