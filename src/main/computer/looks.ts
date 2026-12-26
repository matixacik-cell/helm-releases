/**
 * When `shot` really takes a picture. The notes have always said "text first", and the chat's model still took one
 * beside almost every action (4 in a turn on a plain web page, 6 on a map page, three of them beside a call that had
 * failed). So the tool decides:
 *
 *   - beside a step that failed: no picture, the failure.
 *   - beside a step that already said what changed, or already carries a picture: no second look.
 *   - a window whose text can be read: its text, and how to ask for a picture.
 *   - everything else is a picture: painted windows, a click by x,y that changed no text, a request that says what it
 *     must see (`see`), and the second request in a row. The model is never more than one call away from seeing.
 */
import type { ComputerInput, ComputerResult } from '@shared/computer'

/**
 * Two calls of one reply. Claude starts the first while it is still writing the second, so they reach Helm as far
 * apart as that takes (measured on Claude Code 2.1.353: 0.8 s of writing = 0.8 s apart). Reading an answer and
 * replying takes it 1.9 s or more.
 */
export const BESIDE_MS = 1200

const row = /^(\s*)[ea]\d+ (\w+)(.*)$/
const words = /^(text|statictext|heading|cell|row|link|textfield|textarea|combobox|checkbox|radio|radiobutton)$/i
const said = /"[^"]*\p{L}[^"]*"|= "[^"]/u
// The helper keeps 79 characters of a label and 119 of a value, then "…". "Save As…" is whole.
// "[cut]" ends a text that was too long to send whole (live/whole-text.ts).
const stub = /"(?:\\.|[^"\\]){79,}(?:…|\[cut\])"/
const addressBar = /^ "(?:Address and search bar|Smart Search Field)"/i

/** The lines about the content, never the app's own bars. In a browser that is the page. */
function content(tree: string, page: boolean) {
  const lines = tree.split('\n').map(l => row.exec(l)).filter(m => m !== null)
  const web = page && lines.some(m => m[2] === 'web')
  let inside = -1
  let bar = -1
  return lines.flatMap(([, space, kind, rest]) => {
    const depth = space!.length
    if (depth <= inside) inside = -1
    if (depth <= bar) bar = -1
    if (kind === 'web') { if (inside < 0) inside = depth; return [] }
    if (/^(toolbar|tabs|menubar)$/.test(kind!) && inside < 0 && bar < 0) bar = depth
    if (bar >= 0 || (web && inside < 0) || addressBar.test(rest!)) return []
    return [{ kind: kind!, rest: rest!.replace(/ (?:url|name) "(?:\\.|[^"\\])*"/g, '') }]
  })
}

/**
 * What a tree or a list of changes leaves out of the window, in words for the model. The helper cuts long text, joins
 * only the first three texts of a table row (with no mark), and stops a long list. '' = it is complete.
 */
export function missing(text: string, page = true): string {
  const lines = content(text, page)
  return [
    lines.some(l => stub.test(l.rest)) && 'Text ending in "…"' + (text.includes('[cut]"') ? ' or "[cut]"' : '') + ' is cut.',
    lines.some(l => l.kind === 'row' && l.rest.split(' · ').length > 2) && 'A row lists its first three texts only.',
    /^\s*… more not shown/m.test(text) && 'The list is cut.'
  ].filter(Boolean).join(' ')
}

/** Does a line of this end in the helper's own cut? */
export const isCut = (text: string) => stub.test(text)

/** Said under a text that is not complete, with how to get the rest. `blind`: this model cannot see pictures. */
export function cutNote(text: string, blind: boolean, page = true): string {
  const gone = missing(text, page)
  return gone && `\n${gone} ${blind ? 'You cannot read the rest here: say so if it matters.' : 'Send shot to see the rest of what is in view.'}`
}

/** Is there enough text to understand this window? A page with something painted on it needs more than a label or two. */
export function legible(tree: string): boolean {
  const lines = content(tree, true)
  // An empty text area may be an app that does not report its text (some terminals).
  const text = lines.filter(l => words.test(l.kind) && said.test(l.rest) && !(l.kind === 'textarea' && / = ""/.test(l.rest))).length
  if (lines.some(l => l.kind === 'canvas')) return text >= 5
  return text >= 1 || lines.filter(l => l.kind === 'button' && said.test(l.rest)).length >= 4
}

/** Can the text stand in for a picture? Only when nothing in view is missing from it. */
export const readable = (tree: string) => legible(tree) && !missing(tree)

export interface Step {
  apps: string[]
  /** x,y: it was aimed at something seen in a picture. */
  aimed: boolean
  read: boolean
  work: Promise<ComputerResult & { changed?: boolean }>
  end?: number
}

type Answer = { picture: true } | { picture: false; why: string } | undefined

const same = (a: string, b: string) => a.includes(b) || b.includes(a)

export class Looks {
  private readonly steps = new Map<string, Step>()
  /** The window whose text the model has, with nothing done since. */
  private readonly texts = new Map<string, { key: string; at: number }>()

  forget(chatId: string) {
    this.steps.delete(chatId)
    this.texts.delete(chatId)
  }

  /** Every act, do and tree of the chat's own model, also one that is refused at once. */
  step(chatId: string, input: ComputerInput, work: Step['work']) {
    const apps = [input.app, ...(input.actions ?? []).map(a => a.app)].flatMap(a => a ? [a.toLowerCase()] : [])
    const step: Step = { apps, work, read: input.action === 'tree', aimed: !!input.actions?.some(a => a.x !== undefined) }
    this.steps.set(chatId, step)
    const ended = (ok: boolean) => {
      step.end = Date.now()
      if (this.steps.get(chatId) !== step) return
      if (step.read && ok) this.told(chatId, input)
      else if (!step.read) this.texts.delete(chatId)
    }
    work.then(r => ended(!r.isError), () => ended(false))
  }

  /** The app the chat worked in last, for a request that names none. */
  app(chatId: string) { return this.steps.get(chatId)?.apps.at(-1) }
  latest(chatId: string) { return this.steps.get(chatId) }

  /** The step sent in the same go as a request that arrived at `at`, when it is about the same app. */
  beside(chatId: string, input: ComputerInput, at: number): Step | undefined {
    const step = this.steps.get(chatId)
    if (!step || (step.end !== undefined && at - step.end > BESIDE_MS)) return
    const app = input.app?.toLowerCase()
    return !app || !step.apps.length || step.apps.some(a => same(a, app)) ? step : undefined
  }

  told(chatId: string, input: ComputerInput) {
    this.texts.set(chatId, { key: key(input), at: Date.now() })
  }

  /** What is known without reading the window. undefined = read it. */
  async decide(chatId: string, input: ComputerInput, at: number, beside: Step | undefined, latest: Step | undefined): Promise<Answer> {
    const step = beside ?? latest
    const done = await step?.work
    if (beside && done?.isError) return { picture: false, why: 'No picture: the step beside this one failed. ' + done.text.split('\n')[0] }
    if (beside && done?.image) return { picture: false, why: 'The answer of the step beside this one has the picture.' }
    if (input.see) return { picture: true }
    const told = this.texts.get(chatId)
    if (told?.key === key(input) && at - told.at > BESIDE_MS) return { picture: true }
    if (beside?.read) return done && readable(done.text) ? { picture: false, why: 'No picture: the answer of the step beside this one has the text of this window. ' + ASK } : { picture: true }
    if (step && !step.read && done && !done.isError) {
      if (step.aimed && !done.changed) return { picture: true }
      // Changes with something cut out of them do not answer for the window: read it.
      if (beside && done.changed && !/… \d+ more|Partial view/.test(done.text) && !missing(done.text, false)) {
        this.told(chatId, input)
        return { picture: false, why: 'No picture: the answer of the step beside this one says what changed. ' + ASK }
      }
    }
  }
}

const key = (input: ComputerInput) => (input.app ?? '').toLowerCase() + '\n' + (input.window ?? '').toLowerCase()

export const ASK = 'If text cannot show what you need (a map, a chart, a photo, colors), send shot again and say what in "see".'
