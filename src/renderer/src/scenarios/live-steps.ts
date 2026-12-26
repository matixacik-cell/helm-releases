/**
 * The live-steps motion proof: a long real-looking turn on a timer, started by the frame
 * recorder (window.__helmOnFrames): Thinking, a note, 7 web and browser steps, a note,
 * 8 file steps, a note, 4 build steps, the answer streaming in, the turn ending, then clicks
 * that open "Worked for" and its first "Ran 7 steps", and close them again.
 */
import type { EngineEvent, ToolKind } from '@shared/engine'

interface StepPlan {
  id: string
  kind: ToolKind
  tool: string
  title: string
  detail?: string
  ms: number
  summary?: string
}

const WEB: StepPlan[] = [
  { id: 's1', kind: 'other', tool: 'ToolSearch', title: 'Used ToolSearch', ms: 420 },
  { id: 's2', kind: 'other', tool: 'WebFetch', title: 'Read britishmuseum.org/collection', detail: 'https://www.britishmuseum.org/collection', ms: 760 },
  { id: 's3', kind: 'other', tool: 'mcp__helm-browser__navigate', title: 'Opened britishmuseum.org in the browser', detail: 'https://www.britishmuseum.org/collection/search', ms: 640 },
  { id: 's4', kind: 'other', tool: 'mcp__helm-browser__click', title: 'Clicked “Search the collection” in the browser', ms: 520 },
  { id: 's5', kind: 'other', tool: 'mcp__helm-browser__type', title: 'Typed in the browser', ms: 480 },
  { id: 's6', kind: 'other', tool: 'WebSearch', title: 'Searched the web for “British Museum cup open licence”', ms: 700 },
  { id: 's7', kind: 'other', tool: 'mcp__helm-browser__screenshot', title: 'Took a screenshot of the browser', ms: 460 }
]
const FILES: StepPlan[] = [
  { id: 's8', kind: 'search', tool: 'Grep', title: 'Searched files for “Gallery”', ms: 380, summary: '3 files' },
  { id: 's9', kind: 'read', tool: 'Read', title: 'Read Gallery.tsx', detail: 'src/pages/Gallery.tsx', ms: 420, summary: '84 lines' },
  { id: 's10', kind: 'read', tool: 'Read', title: 'Read prev_cup.jpg', detail: 'public/cups/prev_cup.jpg', ms: 560 },
  { id: 's11', kind: 'bash', tool: 'Bash', title: 'Downloaded 4 pictures', detail: 'curl -sO https://media.britishmuseum.org/cups/{1..4}.jpg', ms: 820 },
  { id: 's12', kind: 'read', tool: 'Read', title: 'Read the taste skill', detail: '/fixture/skills/taste/SKILL.md', ms: 440 },
  { id: 's13', kind: 'edit', tool: 'Edit', title: 'Edited Gallery.tsx', detail: 'src/pages/Gallery.tsx', ms: 620, summary: '+18 -4' },
  { id: 's14', kind: 'write', tool: 'Write', title: 'Wrote cups.json', detail: 'src/data/cups.json', ms: 480, summary: '+32' },
  { id: 's15', kind: 'other', tool: 'image_generation', title: 'Making an image', ms: 900 }
]
const BUILD: StepPlan[] = [
  { id: 's16', kind: 'bash', tool: 'Bash', title: 'Ran npm run build', detail: 'npm run build', ms: 980 },
  { id: 's17', kind: 'other', tool: 'mcp__helm-browser__navigate', title: 'Opened localhost:5173/gallery in the browser', ms: 620 },
  { id: 's18', kind: 'other', tool: 'mcp__helm-browser__click', title: 'Clicked “Cups” in the browser', ms: 460 },
  { id: 's19', kind: 'bash', tool: 'Bash', title: 'Ran npm test', detail: 'npm test', ms: 900 }
]

const ANSWER = [
  'The gallery page now has a **Cups** section with the four British Museum cups, ',
  'each with its title, date and licence line under it. ',
  'The build passes and all 31 tests pass.\n\nI checked it in the browser: the pictures load and the Cups tab opens them.'
]

/** live-steps-full: the turn before, long enough to fill the view. */
export const EARLIER_ANSWER = [
  'The gallery page has three sections today: **Bowls**, **Plates** and **Jugs**.',
  'Each section is a grid of cards. A card has the picture, its title, the date and a one line note. The pictures come from `public/gallery`, and the words from `src/data/gallery.json`.',
  '- Bowls: 6 cards, all from the 1800s\n- Plates: 4 cards, two of them without a date\n- Jugs: 5 cards, one picture is missing',
  'The missing picture is `jug_04.jpg`. The card still shows, with an empty grey box where the picture should be.',
  'The page loads in about 1.2 seconds on a phone. Most of that is the pictures: they are full size, between 2 and 4 MB each. Making smaller copies would cut it to under half a second.',
  'Nothing links to the page from the menu yet, so people only find it from the home page button.'
].join('\n\n')

export function runLiveSteps(chatId: string, emit: (event: EngineEvent) => void): void {
  let t = 0
  const at = (ms: number, fn: () => void) => {
    t += ms
    window.setTimeout(fn, t)
  }
  const note = (id: string, text: string, gap: number) => at(gap, () => emit({ type: 'message-done', chatId, messageId: id, text }))
  const steps = (plan: StepPlan[], gap: number) => {
    plan.forEach((s, i) => {
      const prev = i > 0 ? plan[i - 1] : undefined
      at(prev ? prev.ms : gap, () => {
        if (prev) emit({ type: 'tool-end', chatId, id: prev.id, ok: true, ...(prev.summary ? { summary: prev.summary } : {}) })
        emit({ type: 'tool-start', chatId, id: s.id, kind: s.kind, tool: s.tool, title: s.title, ...(s.detail ? { detail: s.detail } : {}) })
      })
    })
    const last = plan.at(-1)!
    at(last.ms, () => emit({ type: 'tool-end', chatId, id: last.id, ok: true, ...(last.summary ? { summary: last.summary } : {}) }))
  }
  note('n1', 'I’ll find the cup pictures on the British Museum’s site first.', 900)
  steps(WEB, 450)
  note('n2', 'Found four cups with open licences. Now the gallery page.', 900)
  steps(FILES, 400)
  note('n3', 'The page has the cups. Building it and checking it in the browser.', 850)
  steps(BUILD, 400)
  ANSWER.forEach((text, i) => at(i ? 260 : 900, () => emit({ type: 'text-delta', chatId, messageId: 'answer', text })))
  at(300, () => {
    emit({ type: 'message-done', chatId, messageId: 'answer', text: '' })
    emit({ type: 'turn-done', chatId, reason: 'complete' })
  })
  const click = (selector: string) => document.querySelector<HTMLElement>(selector)?.click()
  at(1500, () => click('[data-worked-toggle]'))
  at(700, () => click('[data-worked] [data-steps-toggle]'))
  at(1300, () => click('[data-worked] [data-steps-toggle]'))
  at(700, () => click('[data-worked-toggle]'))
}
