import type { ComputerAction } from '@shared/computer'
import type { LiveState } from './session'
import { wholeRow } from './whole-text'

// The 142nd result survived a 12k view in both calibration runs. At 6k it
// was absent, and 18k gave the same answer with more input to process.
const budget = 12_000
export const liveNodes = 480
const role = /^\s*e\d+\s+(\w+)/i
const control = /^(canvas|button|link|textfield|textarea|combobox|checkbox|switch|toggle|radio|radiobutton|menuitem|menubutton|popup|popupbutton|row|slider|disclosure|disclosuretriangle)$/i

export function usable(tree: string) {
  return tree.split('\n').some(line => {
    const kind = role.exec(line)?.[1]
    return !!kind && (control.test(kind) || (/^(text|statictext|heading|cell)$/i.test(kind) && /".+?"/.test(line)))
  })
}

// A transient progress label is not a view the pilot can act on.
export function loadingOnly(tree: string) {
  const label = /^[ \t]*e\d+ \w+ "loading(?:…|\.{3})?"[ \t]*$/im
  return label.test(tree) && !usable(tree.replace(label, ''))
}

const secret = /^\s*(e\d+) password\b|^\s*(e\d+) .*\(password field\)/
const pressed = /^\s*(e\d+ (?:button|link) "(?:[^"\\]|\\.)*")/

export function hasPasswordField(tree: string) {
  return tree.split('\n').some(row => secret.test(row))
}

/** What may leave Helm of a window. With a password field on it that is nothing it
 *  says: no title, no text, no other field and no value. `press` keeps the names of
 *  its buttons and links, so "press forgot password" still works. The password field's
 *  bare ID stays too, because a step that reaches it makes Helm sign in by itself. */
export function shared(s: LiveState, press = false): LiveState {
  const lines = s.tree.split('\n')
  const ids = lines.flatMap(row => { const m = secret.exec(row); return m ? [m[1] ?? m[2]!] : [] })
  return !ids.length ? s : { ...s, windows: undefined, focused: undefined, tree: [
    (s.app ?? 'This window') + ': a password field is on it, so nothing it says is read or passed on. Asked about it, say you do not look at those.' +
      (press ? ' The names below are only for pressing one he asks for, never to tell him.' : ''),
    ...ids.map(id => id + ' password'), ...press ? lines.flatMap(row => secret.test(row) ? [] : pressed.exec(row)?.[1] ?? []) : []].join('\n') }
}

/** Only the addressed app. Keep source order within a priority, especially
 * for lists whose first row really means latest. Keep element IDs intact. */
export function view(s: LiveState, eyes = false, order: 'controls' | 'layout' = 'controls') {
  const [header, ...lines] = s.tree.split('\n')
  const groups: string[][] = [[], [], [], [], []]
  // Captions identify nearby pictures and unlabeled sections by their position.
  const layout = order === 'layout'
  // One is the thing the user draws on. Several are pictures, and each belongs to the texts around it.
  const pictures = eyes && lines.filter(row => /^\s*e\d+ canvas /.test(row)).length > 1
  let page = -1
  for (const row of lines) {
    const line = row.trim()
    if (!line) continue
    const depth = row.length - row.trimStart().length
    const kind = role.exec(row)?.[1] ?? ''
    if (depth <= page) page = -1
    if (/^web(?:area)?$/i.test(kind)) page = depth
    const picture = pictures && /^e\d+ canvas /.test(line)
    const top = !picture && /^(?:e|a)\d+ canvas /.test(line) || (s.focused && line.startsWith(s.focused + ' ')) || /^(sheet|dialog|popover|web|webarea|tabs?|radio|heading)$/i.test(kind)
    const priority = layout || top || /^p\d+ text /.test(line) ? 0 : control.test(kind) && !picture ? page >= 0 ? 1 : 2 : page >= 0 ? 3 : 4
    const whole = picture ? line.replace(/^(e\d+) canvas\b/, '$1 picture') : wholeRow(line, s.whole)
    groups[priority]!.push((layout ? row.slice(0, depth) : '') + (whole === line ? line.slice(0, 500) : whole))
  }
  const rows = [header, s.focused && 'Focus: ' + s.focused, s.windows?.length && 'Windows: ' + JSON.stringify(s.windows)].filter(Boolean)
  let left = budget - rows.join('\n').length
  for (const group of groups) {
    for (const row of group) {
      if (row.length + 1 > left) {
        // A long paragraph is worth its beginning.
        if (s.whole?.size && row.length > 500 && left > 200) rows.push(row.slice(0, left - 2) + '…')
        return rows.join('\n') + '\n…'
      }
      rows.push(row)
      left -= row.length + 1
    }
  }
  return rows.join('\n')
}

// Send a patch against the last model-visible view. Never apply the helper's
// potentially truncated watch notifications as if they were a complete tree.
export function viewDelta(previous: string, current: string) {
  const old = new Set(previous.split('\n'))
  const next = new Set(current.split('\n'))
  const removed = [...old].filter(row => !next.has(row)).map(row => /^e\d+\b/.exec(row)?.[0] ?? row)
  const added = [...next].filter(row => !old.has(row))
  const diff = ['Removed or replaced: ' + (removed.join(', ') || 'none'), 'New or changed:', ...added].join('\n')
  return diff.length < current.length && (removed.length || added.length || previous === current) ? diff : 'Replacement view:\n' + current
}

// An act already includes a post-action accessibility diff. Apply complete
// in-place edits only. Insertions, moves, truncation or a new window require
// another ordered read. A watch event invalidates this snapshot separately.
export function applyEdits(before: LiveState, delta: string, focused?: string | null): LiveState | undefined {
  if (focused === undefined || !delta) return
  const lines = before.tree.split('\n')
  let whole = before.whole
  for (const row of delta.split('\n')) {
    if (row === 'Nothing changed on screen.' || row === 'Changed:' || row.startsWith('Focus: ')) continue
    const edit = /^\s*(e\d+) (.+)   \(was: (.*)\)$/.exec(row)
    if (!edit) return
    const index = lines.findIndex(line => line.trimStart() === edit[1] + ' ' + edit[3])
    if (index < 1) return
    lines[index] = lines[index]!.replace(/\S.*/, () => edit[1] + ' ' + edit[2])
    // The words read before are not what stands there now.
    if (whole?.has(edit[1]!)) whole = new Map([...whole].filter(([id]) => id !== edit[1]))
  }
  lines[0] = lines[0]!.replace(/ · focused e\d+$/, '') + (focused ? ' · focused ' + focused : '')
  return { ...before, tree: lines.join('\n'), whole, focused: focused ?? undefined }
}

function windowOf(state: LiveState) {
  return state.tree.split('\n', 1)[0]!.replace(/ · focused e\d+$/, '').replace(/ \(\d+ windows\)$/, '')
}

// A queued action may address an existing field just focused by the
// preceding click. Its ID, role and label must still identify the same row.
export function queuedTargetChanged(before: LiveState, after: LiveState, id: string) {
  const row = (state: LiveState) => state.tree.split('\n')
    .find(line => line.trimStart().startsWith(id + ' '))?.trim().replace(/ focused$/, '')
  const old = row(before)
  return before.app !== after.app || !old || old !== row(after)
}

// The helper exposes stable IDs and hierarchy in the text, not coordinates.
// An ID click follows the element even when other rows move. Resolve it again
// in the service before dispatch. Never infer a pixel target from a text view.
export function targetChanged(before: LiveState, after: LiveState, action: ComputerAction) {
  if (action.do === 'open_app' || action.do === 'focus_app') return false
  if (before.front !== after.front || before.app !== after.app || windowOf(before) !== windowOf(after)) return true
  if (action.do === 'wait_for' || action.do === 'wait') return false
  const keyboard = action.do === 'type' || action.do === 'key'
  if (keyboard && !action.id && before.focused !== after.focused) return true
  const id = action.id ?? (keyboard ? before.focused : undefined)
  if (!id) return false
  const row = (state: LiveState) => state.tree.split('\n').find(line => line.trimStart().startsWith(id + ' '))
  const old = row(before)
  return (!old && !!action.id) || old !== row(after)
}
