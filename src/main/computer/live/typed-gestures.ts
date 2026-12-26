import type { ComputerAction } from '@shared/computer'

// A single scroll or shortcut often leaves the accessibility tree unchanged.
// Only acknowledge the dispatch itself, and only for a whole, standalone request.
export function singleGesture(goal: string, action: ComputerAction) {
  const request = goal.toLowerCase().replace(/^please\s+/, '').replace(/[.!?\s]+$/, '')
  if (action.do === 'scroll' && action.dy) {
    const direction = action.dy < 0 ? 'up' : 'down'
    if (request === 'scroll ' + direction) return { action, reply: 'Scrolled ' + direction + '.' }
  }
  if (action.do !== 'key' || !action.keys) return
  const keys = action.keys.toLowerCase()
  if (/^(?:redo|undo)$/.test(request) && /^cmd\+(?:shift\+)?z$/.test(keys)) {
    const redo = request === 'redo'
    return { action: { ...action, keys: redo ? 'cmd+shift+z' : 'cmd+z' },
      reply: redo ? 'Sent the redo shortcut.' : 'Sent the undo shortcut.' }
  }
  if (request === 'zoom in' && /^cmd\+(?:plus|=|shift\+=)$/.test(keys))
    return { action: { ...action, keys: 'cmd+=' }, reply: 'Sent the zoom in shortcut.' }
  if (request === 'zoom out' && /^cmd\+(?:minus|-)$/.test(keys))
    return { action: { ...action, keys: 'cmd+-' }, reply: 'Sent the zoom out shortcut.' }
}

// The Mac helper joins a row's title, date and other columns with " · ".
// A guessed click on a shared title needs a choice, not a second click.
export function ambiguousRow(tree: string, id: string, goal: string): boolean {
  const rows = [...tree.matchAll(/^\s*(e\d+) row "([^"\n]+)"/gm)].map(([, row, label]) => {
    const [title, ...details] = label!.toLowerCase().split(' · ')
    return { row, title, details }
  })
  const hit = rows.find(r => r.row === id)
  if (!hit?.title || !goal.toLowerCase().includes(hit.title)) return false
  const matches = rows.filter(r => r.title === hit.title)
  if (matches.length < 2 || /\b(?:first|second|third|last|top|bottom|newest|oldest|latest)\b/i.test(goal)) return false
  const words = new Set(goal.toLowerCase().split(/[^\p{L}\p{N}]+/u))
  return !hit.details.some(detail => detail.split(/[^\p{L}\p{N}]+/u).some(word =>
    word && words.has(word) && matches.filter(row => row.details.includes(detail)).length === 1))
}
