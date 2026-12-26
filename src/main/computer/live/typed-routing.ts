import type { VoiceTarget } from './spoken-target'

// A completed open alone cannot stand in for the rest of a request.
export function incomplete(goal: string, summary: string, actions: readonly string[], target?: VoiceTarget) {
  if (target?.appOnly && actions.some(a => a === 'open_app' || a === 'focus_app')) return false
  if (!actions.length || /\?|\b(?:tell me|let me know|please (?:provide|specify)|need (?:a|the|more)|couldn.t|can.t|unable to)\b/i.test(summary)) return true
  if (/\b(?:type|dictate|write)\b/i.test(goal) && !actions.includes('type')) return true
  if (/\b(?:watch|play|show|open|go to)\b/i.test(goal) && /\b(?:searched|typed|search results)\b/i.test(summary)
    && !/\b(?:opened|playing)\b/i.test(summary) && /\b(?:video|article|official|result|profile|show)\b/i.test(goal)) return true
  return actions.every(a => ['open_app', 'focus_app', 'wait', 'wait_for'].includes(a))
}

// A search stops at submission only when there is no request for a result or another step.
export function searchOnly(goal: string, target: VoiceTarget) {
  if (!target.web) return false
  const task = goal.replace(/\bopen (?:a )?new tab(?: and)?\b/i, '')
  return /\b(?:search(?:ing)?|look up|google)\b/i.test(task)
    && !/\b(?:and then|then|also|open|play|show|click|watch|go to|read|summari[sz]e|tell|give|send|copy|find|compare|choose|explain|write|type|download|save)\b/i.test(task)
}

/** Return after this opens a site. Nothing has been searched yet. */
export const isAddress = (typed: string) => /^(?:https?:\/\/\S+|[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?)$/i.test(typed.trim())

// A prompt without any content is the caller's decision. Never invent it.
export function missingPrompt(goal: string) {
  return /\b(?:give|send)\b.+\b(?:a |the )+prompt[.?! ]*$/i.test(goal)
}

// These commands need no inference. Send them through the same checked
// dispatch as model actions, and only after the caller finishes speaking.
export function directGesture(goal: string, app?: string) {
  if (!app) return
  const command = goal.toLowerCase().replace(/^please\s+/, '').replace(/[.!?\s]+$/, '')
  switch (command) {
    case 'scroll down': return ['s 10', 'Scrolled down.'] as const
    case 'scroll up': return ['s -10', 'Scrolled up.'] as const
    case 'select all': return ['k cmd+a', 'Sent the select all shortcut.'] as const
    case 'undo': return ['k cmd+z', 'Sent the undo shortcut.'] as const
    case 'redo': return ['k cmd+shift+z', 'Sent the redo shortcut.'] as const
  }
  if (!/^(?:Google Chrome|Safari|Arc|Firefox|Microsoft Edge|Brave Browser|Chromium)$/i.test(app)) return
  switch (command) {
    case 'go back': return ['k cmd+[', 'Sent the back shortcut.'] as const
    case 'go forward': return ['k cmd+]', 'Sent the forward shortcut.'] as const
    case 'open a new tab':
    case 'open new tab':
    case 'new tab': return ['k cmd+t', 'Sent the new tab shortcut.'] as const
  }
}

// In a follow-up, returning to a subject picks its app. A standalone Back
// or an explicit page direction is a separate browser action.
export const returnToLookup = /^(?:please\s+)?(?:go back|return)(?:\s+there)?\s+and\s+(?:then\s+)?((?:show|find|get|look up|search for|open)\s+.*\b(?:their|its|his|her)\b.+)$/i
