import { distance } from '@shared/computer'
import { canvasPattern, penPattern } from '../gestures'

export const drawingSites = ['https://jspaint.app/', 'https://sketch.io/sketchpad/']
export const drawingApps = ['Sketchpad', 'Krita', 'Paintbrush', 'Freeform']
export const browser = /^(Safari|Google Chrome|Arc|Firefox|Microsoft Edge|Brave Browser|Chromium)$/i

export function artRequest(goal: string) {
  const request = goal.split(/\b(?:type|dictate|search(?: [\w.-]+){0,4} for|look up|saying)\b/i, 1)[0]!
  const subject = /\b(?:draw|sketch|paint)\s+(.+)/i.exec(request)?.[1]
  const software = /\b([a-z]+)\s+(?:software|app|tool|program|site|website)\b/i.exec(request)?.[1]
  const choose = (!!software && distance(software.toLowerCase(), 'drawing') <= 2) ||
    (!!subject && /\b(?:random|any|some)\s+(?:one|app|software|tool|site|website)\b/i.test(request))
  if (!subject && !choose) return
  const named = !!subject && !/^(?:me )?(?:a |an |the )?(?:straight |simple )?(?:line|circle|rectangle|square|ellipse|oval|polygon|triangle|arrow|dot|box|mark|around|from|on|in)\b/i.test(subject)
  return { choose, named, subject }
}

// The caller decides what to draw. Model-written paths are data only,
// never split into pilot lines. Pick the largest visible canvas.
export function canvas(tree: string) {
  const rows = tree.split('\n').map(line => canvasPattern.exec(line)).filter(m => !!m)
  return rows.sort((a,b) => Number(b[2])*Number(b[3]) - Number(a[2])*Number(a[3]))[0]?.[1]
}

export function drawingPage(tree: string) {
  return /\b(?:js paint|jspaint|sketchpad|untitled - paint)\b/i.test(tree.split('\n')[0]!) ||
    penPattern.test(tree) || /\b(?:jspaint\.app|sketch\.io)\b/i.test(tree)
}

export function drawingDestination(words: string, matchApp: (name: string) => string | undefined) {
  if (!/\b(?:draw(?:ing)?|paint(?:ing)?|sketch(?:ing)?|canvas|js\s?paint|sketchpad)\b/i.test(words)) return false
  if (artRequest(words)?.choose || /\b(?:site|website|app)\s+(?:to|for)[, ]+(?:like[, ]+)?(?:draw|sketch|paint)(?:ing)?\b/i.test(words)) return true
  if (/\b(?:in|on|using)\s+(?:an?\s+|the\s+)?(?:drawing|paint(?:ing)?|sketch(?:ing)?)\s+(?:site|website|app|tool)\b/i.test(words)) return true
  if (/\b(?:js\s?paint|sketchpad)\b/i.test(words)) return true
  if (/\bhttps?:\/\/[^\s]+/i.test(words)) return true
  for (const [, place] of words.matchAll(/\b(?:open|launch|in|on|at|using|with)[, ]+(?:the\s+)?(?=([\p{L}\p{N}.+&'-]+(?:\s+[\p{L}\p{N}.+&'-]+){0,4}))/giu)) {
    const parts = place!.split(/\s+/)
    if (/^[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\.?$/i.test(parts[0]!)) return true
    while (parts.length) {
      const name = parts.join(' ').replace(/\.$/, '')
      if (matchApp(name) || drawingApps.some(app => app.toLowerCase() === name.toLowerCase())) return true
      parts.pop()
    }
  }
  return false
}
