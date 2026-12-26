import type { Held } from '../held'
import type { LiveState } from './session'
import type { SpeechTargets } from './spoken-target'
import type { Tool } from './tools'
import { parsePicture, pictureRequest, type PictureStep } from './pictures'

type Destination =
  | { kind: 'paste'; app?: string; recipient?: string; newDraft: boolean; text?: string }
  | { kind: 'pin'; app?: string; here: boolean; region?: string; opacity?: number }
  | { kind: 'copy' }
  | { kind: 'save'; folder: string }

type PictureReference = { count: number } | { name: string }
export type PictureWork = { destination: Destination; reuse?: PictureReference; source?: string }
export type PictureAuthority = { work?: PictureWork; sourceApp?: string }

const request = /^(?:(?:please|can you|could you|would you)[, ]+)?(?:take|screenshot|grab|capture|cut|clip|copy|save|pin|get|put|paste|drop|stick|lay|place)\b/i
const correction = /\b(?:never mind|no,? wait|don['’]t|do not|cancel that|instead of)\b/i
const delivery = /\b(?:put|paste|drop|stick|send|attach|place)\b[^.!?]*?\b(?:into|in|to)\s+([^.!?]+)|,\s*into\s+([^.!?]+)/i
const shortcut = /\b(?:and\s+)?save\b[^.!?,]*?\b(?:to|in) (?:my |the )?(desktop|downloads|documents|pictures)\b/i
const exactCorner = /^(?:please )?(?:copy|grab) (?:the )?((?:top|bottom)[ -](?:left|right))(?: of (?:this|the window))?(?: and copy it)?[.!]?$/i
const exactWindow = /\b(?:take (?:a )?(?:picture|screenshot) of|screenshot|grab|capture) (?:this|the current) window\b/i
const exactScreen = /\b(?:screenshot|grab|capture) (?:my |the )?(?:whole|entire) screen\b/i
const labelWords = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
export const asksForPhoto = (words: string) => /^(?:(?:please|can you|could you|would you)[, ]+)?(?:put|pin|grab|capture|screenshot|copy) (?:that|this|the) (photo|image|picture)\b/i.test(words.trim())

function namedApp(text: string, apps: SpeechTargets) {
  const found = apps.installedNames.filter(app => apps.named(app, text))
  if (found.length === 1) return found[0]
  if (found.length) return undefined
  if (/\be-?mail\b/i.test(text)) return apps.match('Mail')
  if (/\b(?:message|chat)\s+(?:to|with)\b/i.test(text)) return apps.match('Messages')
  if (/^(?:my|the|a|an) (?:new )?note$/i.test(text)) return apps.match('Notes')
  if (/\b(?:the website|the browser)\b/i.test(text)) return apps.browserName
}

/** Recognize a destination only when the caller supplied its role in the request. */
export function pictureWork(words: string, apps: SpeechTargets): PictureWork | undefined {
  const said = words.trim()
  if ((!request.test(said) && !/,\s*into\s+/i.test(said)) || correction.test(said)) return
  const first = said.replace(/^(?:(?:please|can you|could you|would you)[, ]+)/i, '')
  const reference = /^(?:put|paste|pin|save|copy)\s+(?:the )?(same one|last two|that picture|that screenshot|it|that(?=\s+over this window))\b/i.exec(first)?.[1]?.toLowerCase()
  const named = /^(?:put|paste|pin|save|copy)\s+the\s+([\w-]+(?:\s+[\w-]+){0,3}) one\b/i.exec(first)?.[1]
  const reuse = reference ? { count: reference === 'last two' ? 2 : 1 } : named ? { name: labelWords(named) } : undefined
  if (!pictureRequest(said) && !reuse) return
  const part = exactCorner.exec(said)?.[1]
  const source = part ? part.toLowerCase().replace(' ', '-') : exactWindow.test(said) ? 'window' : exactScreen.test(said) ? 'screen' : undefined
  const folder = shortcut.exec(said)?.[1]?.toLowerCase()
  if (folder) return { destination: { kind: 'save', folder }, reuse, source }
  const over = /\b(?:over|on top of)\s+([^.!?,]+)/i.exec(said)?.[1]
  if (over || /^(?:please\s+)?pin\b/i.test(said)) {
    const region = /\b((?:top|bottom)[ -](?:left|right))\b/i.exec(said)?.[1]?.toLowerCase().replace(' ', '-')
    const opacity = /\bhalf[- ]see[- ]through\b/i.test(said) ? 50 : undefined
    return { destination: { kind: 'pin', app: over && namedApp(over, apps), here: !over || /^this window\b/i.test(over), region, opacity }, reuse, source }
  }
  if (part || /\band copy it[.!]?$/i.test(said) || /^copy\s+(?:it|(?:that|the)\s+(?:image|picture|photo|screenshot|chart|graph))[.!]?$/i.test(first) ||
      /^copy\b.+\bas an? (?:picture|image|photo|png)[.!]?$/i.test(first))
    return { destination: { kind: 'copy' }, reuse, source }
  const to = delivery.exec(said)
  if (!to) return
  const target = to[1] ?? to[2]!
  const [place, text] = target.split(/(?:,\s*(?:and\s+)?|\s+and\s+)(?:write|say|type)\s+/i, 2)
  const where = place!.trim()
  const recipient = /\b(?:message|chat|e-?mail|draft)(?:\s+in\s+[^,]+?)?\s+(?:to|with)\s+([\p{L}][\p{L}'’ .-]{0,69})$/iu.exec(where)?.[1]?.trim()
  return { destination: { kind: 'paste', app: namedApp(where, apps), recipient,
    newDraft: /\bnew\s+(?:message|e-?mail|draft)\b/i.test(where), text }, reuse, source }
}

function rows(tree: string) {
  return tree.split('\n').flatMap(line => {
    const m = /^\s*(e\d+) (\w+) "((?:[^"\\]|\\.)*)"(.*)$/i.exec(line)
    if (!m) return []
    try { return [{ id: m[1]!, role: m[2]!.toLowerCase(), label: JSON.parse('"' + m[3] + '"') as string, rest: m[4]! }] }
    catch { return [] }
  })
}

export function pictureRecipient(tree: string, recipient: string) {
  const name = labelWords(recipient)
  if (!name) return { confirmed: false, ambiguous: false }
  const contains = (label: string) => (' ' + labelWords(label) + ' ').includes(' ' + name + ' ')
  const controls = rows(tree)
  const choices = controls.filter(row => row.role === 'row' && contains(row.label))
  if (choices.length > 1) return { confirmed: false, ambiguous: true }
  if (choices.length === 1) {
    const choice = choices[0]!
    return /\bselected\b/i.test(choice.rest) ? { confirmed: true, ambiguous: false }
      : { confirmed: false, ambiguous: false, choose: choice.id }
  }
  const address = controls.filter(row => row.role === 'textfield' && /^(?:to|recipient)$/i.test(row.label))
  const draft = address[0]?.rest.match(/^\s*=\s*"([^"]*)"/)?.[1] ?? ''
  return { confirmed: address.length === 1 && !/[,;]/.test(draft) && contains(draft), ambiguous: false }
}

export function uniquePictureImage(tree: string, kind?: string) {
  const images = rows(tree).filter(row => row.role === 'image' && (!kind || labelWords(row.label).split(' ').includes(kind)))
  if (images.length === 1) return images[0]!.id
}

function pictureCrop(words: string, state: LiveState) {
  const thing = /^(?:(?:please|can you|could you|would you)[, ]+)?(?:put|pin|grab|capture|screenshot|copy) (?:that|this|the) (photo|image|picture|chart|graph)\b/i.exec(words.trim())
  if (!thing) return
  const kind = thing[1]!.toLowerCase()
  return uniquePictureImage(state.tree, kind === 'chart' || kind === 'graph' ? kind : undefined)
}

function referencedPictures(reuse: PictureReference, held: Held[]) {
  const found = 'name' in reuse ? held.filter(item => labelWords(item.name) === reuse.name) : held.slice(-reuse.count)
  return found.length === ('count' in reuse ? reuse.count : 1) ? found : []
}

export function picturePlacementPending(work: PictureWork, heldAtStart: Held[], steps: string[]) {
  const did = steps.flatMap(line => parsePicture(line) ?? [])
  if (did.some(step => step.do === work.destination.kind)) return false
  return work.reuse ? referencedPictures(work.reuse, heldAtStart).length > 0 : did.some(step => step.do === 'grab')
}

export function nextPicture(work: PictureWork, held: Held[], before: string[], captured: string[], steps: string[], state: LiveState | undefined, words: string) {
  const destination = work.destination
  const fresh = held.filter(item => captured.includes(item.name))
  const previous = held.filter(item => before.includes(item.name))
  const reuse = work.reuse
  const selected = reuse ? referencedPictures(reuse, previous) : fresh
  const did = steps.flatMap(line => parsePicture(line) ?? [])
  if (did.some(step => step.do === destination.kind)) return
  if (!selected.length && !work.reuse && state?.tree && !did.some(step => step.do === 'grab')) {
    const source = work.source ?? pictureCrop(words, state)
    if (source) return { line: 'grab ' + source, complete: false }
  }
  if (!selected.length || !reuse && selected.length !== 1) return
  const refs = selected.map(item => '@' + item.name).join(' ')
  if (destination.kind === 'copy') return { line: 'copy ' + refs, complete: true }
  if (destination.kind === 'save') return { line: 'save ' + refs + ' ' + destination.folder, complete: true }
  if (destination.kind === 'pin') {
    const app = destination.here ? state?.front : destination.app
    const placement = words.replace(/\bon top of\b/gi, '')
    if (app && !/\b(?:large|small)\b/i.test(placement) &&
      (destination.region || !/\b(?:corner|middle|center|top|bottom|opacity|transparent|see.through)\b/i.test(placement))) {
      return { line: ['pin', refs, 'over', app, destination.region, destination.opacity && destination.opacity + '%'].filter(Boolean).join(' '), complete: true }
    }
    return
  }
  if (!destination.app) return
  if (state?.front !== destination.app) return { line: 'open ' + destination.app, complete: false }
  if (state.app !== destination.app || !state.tree) return { line: 'read ' + destination.app, complete: false }
  if (destination.recipient) {
    const recipient = pictureRecipient(state.tree, destination.recipient)
    if (recipient.choose) return { line: 'c ' + recipient.choose, complete: false }
    if (!recipient.confirmed) return
  }
  if (destination.newDraft) {
    const compose = rows(state.tree).filter(row => row.role === 'button' && /^(?:new message|compose)$/i.test(row.label))
    if (compose.length !== 1) return
    const command = 'c ' + compose[0]!.id
    if (!steps.includes(command)) return { line: command, complete: false }
  }
  const editors = rows(state.tree).filter(row => row.role === 'textarea')
  if (editors.length !== 1) return
  return { line: 'paste ' + refs + ' into ' + editors[0]!.id + (destination.text ? ' | text ' + destination.text : ''), complete: true }
}

/** Final check before the helper exposes any held pixels outside its shelf. */
export function picturePlacementIssue(authority: PictureAuthority | undefined, step: PictureStep, state: LiveState) {
  const destination = authority?.work?.destination
  if (step.do === 'grab' || step.do === 'text') return
  if (step.do === 'open') return destination?.kind === 'paste' && destination.app === step.app
    ? undefined : 'Open only the app they named for the picture.'
  if (!destination || destination.kind !== step.do) return 'Tell me where to put the picture before I place it.'
  switch (destination.kind) {
    case 'copy': return
    case 'save':
      if (step.do === 'save' && step.folder !== destination.folder) return 'Save only in the folder they named.'
      return
    case 'pin': {
      if (step.do !== 'pin') return
      const app = destination.here ? authority?.sourceApp : destination.app
      if (!app || (step.app ?? state.app) !== app) return 'Pin it only over the window they named.'
      return
    }
    case 'paste':
      if (!destination.app || state.app !== destination.app || state.front !== destination.app || state.closed)
        return 'Open the named destination before pasting. If it is unclear, ask.'
      if (destination.recipient && !pictureRecipient(state.tree, destination.recipient).confirmed)
        return 'Confirm the named recipient before pasting. If more than one fits, ask.'
  }
}

/** Once a held picture and the destination are known, refuse substitutions. */
export function pictureToolIssue(work: PictureWork, tool: Tool, captured: boolean, state: LiveState | undefined) {
  const destination = work.destination
  if (captured && destination.kind === 'paste' && destination.app && tool.kind === 'open' && tool.app !== destination.app)
    return 'The picture is already held. Open ' + destination.app + ' to place it.'
  if (tool.kind === 'picture') {
    if (tool.steps.some(step => step.do === 'grab') && (captured || work.reuse))
      return 'Use the picture already held for this request.'
    for (const step of tool.steps) {
      if (step.do === 'grab' || step.do === 'open' || step.do === 'text') continue
      if (step.do !== destination.kind) return 'This request needs ' + destination.kind + ' for the held picture.'
      if (step.do === 'paste' && destination.kind === 'paste') {
        if (destination.app && (state?.front !== destination.app || state?.app !== destination.app))
          return 'Place the picture only in ' + destination.app + '.'
        if (destination.recipient && !pictureRecipient(state?.tree ?? '', destination.recipient).confirmed)
          return 'Choose the requested conversation before pasting. Ask if it cannot be verified.'
      }
    }
  }
  if (captured && destination.kind === 'paste' && tool.kind === 'act') {
    if (tool.action.do === 'type' || tool.action.do === 'key') return 'Place the picture through the picture tool before typing or pressing keys.'
    if (destination.recipient && tool.action.do === 'click') {
      const { choose, confirmed } = pictureRecipient(state?.tree ?? '', destination.recipient)
      const target = rows(state?.tree ?? '').find(row => row.id === tool.action.id)
      if (target?.id !== choose && !(confirmed && target?.role === 'textarea'))
        return 'Only the named recipient’s row or confirmed draft field can be selected here.'
    }
  }
}
