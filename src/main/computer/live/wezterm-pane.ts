import { execFile } from 'node:child_process'
import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const wezterm = '/Applications/WezTerm.app/Contents/MacOS/wezterm'
type Pane = { window_id: number; tab_id: number; pane_id: number; title: string; is_active?: boolean }

export function activePane(panes: Pane[], title: string) {
  if (!title || !Array.isArray(panes) || panes.some(pane => !pane || typeof pane.title !== 'string')) return
  const named = panes.filter(pane => pane.title === title)
  if (named.length !== 1) return
  const [picked] = named
  if (!picked || picked.is_active === false || ![picked.window_id, picked.tab_id, picked.pane_id].every(id => Number.isSafeInteger(id) && id >= 0)) return
  const window = panes.filter(pane => pane.window_id === picked.window_id)
  // The CLI marks the active pane of each tab. A matching title proves the
  // target only when there is one tab in that window and one candidate pane.
  if (panes.filter(pane => pane.pane_id === picked.pane_id).length !== 1) return
  if (window.some(pane => pane.tab_id !== picked.tab_id) || window.length > 1 && picked.is_active !== true) return
  return picked.pane_id
}

/** Read the screen of an already checked GUI window. No process or pane is created. */
export async function readWezTermPane(pid: number, title: string, signal: AbortSignal) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || !title) return
  const socket = join(homedir(), '.local/share/wezterm/gui-sock-' + pid)
  try {
    const info = await lstat(socket)
    if (!info.isSocket() || info.uid !== process.getuid?.()) return
    const options = { env: { WEZTERM_UNIX_SOCKET: socket }, signal, timeout: 125, maxBuffer: 128 * 1024 }
    const list = await exec(wezterm, ['cli', '--no-auto-start', 'list', '--format', 'json'], options)
    const pane = activePane(JSON.parse(list.stdout), title)
    if (pane === undefined) return
    const { stdout } = await exec(wezterm, ['cli', '--no-auto-start', 'get-text', '--pane-id', String(pane)], options)
    return stdout
  } catch { /* The same window can still be read through the local recognizer. */ }
}
