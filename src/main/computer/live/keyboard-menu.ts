import { setTimeout as sleep } from 'node:timers/promises'
import type { LiveState } from './session'
import { hasPasswordField } from './view'

const fold = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? ''
const marker = /^(?:[>›❯❱▶▸→➜⏵❮]|\(\*\)|\[x\])\s*/iu
const uncertainMarker = /^(?![$%])[^\p{L}\p{N}\s]{1,2}\s+(?=[\p{L}\p{N}])/u
const optionNumber = /^(\d+)[.):]\s*/
const negative = /^(?:no|never|cancel|back|decline|skip|exit|don't|do not)\b/i
const generic = /^(?:a|an|the|this|that|one|choice|option|menu|window|terminal|folder|please|click|hit|pick|choose|select|press|in|all|each|every|for|to|on|my|i|you)$/i

export function choiceMatchesWords(choice: string, words: string) {
  const want = fold(choice).split(' ').filter(word => word && !generic.test(word))
  const said = fold(words).split(' ')
  const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth']
  if (negative.test(choice) && !said.some(word => negative.test(word))) return false
  return want.some(word => said.includes(word) ||
    (/^[1-9]$/.test(word) && said.includes(ordinals[Number(word) - 1]!))) ||
    (/^(?:yes|ok|continue|approve|confirm)\b/i.test(choice) && said.some(word => /^(?:yes|ok|continue|approve|confirm)$/.test(word)))
}

interface Row { text: string; selected: boolean; left?: number; y?: number; height?: number }

// OCR labels keep their positions. Merge glyphs read on their own (including
// a selection arrow) back into the line before looking for the marker.
function rows(state: LiveState): Row[] {
  const left = (box: { left?: number; x: number }) => box.left ?? box.x
  const boxes = [...state.spots?.values() ?? []].sort((a, b) => a.y - b.y || left(a) - left(b))
  if (boxes.length) {
    const groups: (typeof boxes)[] = []
    for (const box of boxes) {
      const last = groups.at(-1)
      if (last && box.y - last[0]!.y <= 5) last.push(box)
      else groups.push([box])
    }
    return groups.map(group => {
      group.sort((a, b) => left(a) - left(b))
      const start = group[0]!
      return { text: group.map(box => box.label).join(' ').trim(), selected: false,
        left: start.left, height: start.height, y: start.y }
    })
  }
  return state.tree.split('\n').flatMap(line => {
    const row = /^\s*[ep]\d+\s+(\S+)(?:\s+("(?:[^"\\]|\\.)*"))?(?:\s+=\s+("(?:[^"\\]|\\.)*"))?(.*)$/.exec(line)
    if (!row) return []
    const [, role, label, value, flags] = row
    const text = role === 'textarea' ? value ?? label : label
    if (!text) return []
    try {
      const selected = /^(?:row|cell|menuitem|radio|radiobutton|option)$/.test(role!) && /\bselected\b/.test(flags!)
      return (JSON.parse(text) as string).split(/\r?\n/).map(line => ({ text: line.trim(), selected,
        ...(role === 'textarea' && { left: line.length - line.trimStart().length }) }))
    }
    catch { return [] }
  })
}

function oneOcrEdit(left: string, right: string) {
  if (Math.min(left.length, right.length) < 5 || Math.abs(left.length - right.length) > 1) return false
  if (left.length > right.length) [left, right] = [right, left]
  const i = [...left].findIndex((letter, at) => letter !== right[at])
  if (i < 0) return true
  return left.slice(i + Number(left.length === right.length)) === right.slice(i + 1)
}

function contained(label: string, wanted: string, pictured: boolean) {
  if ((' ' + label + ' ').includes(' ' + wanted + ' ')) return true
  if (!pictured) return false
  const words = label.split(' ')
  const sought = wanted.split(' ')
  return words.some((_word, i) => {
    const group = words.slice(i, i + sought.length).join(' ')
    return oneOcrEdit(group, wanted)
  })
}

function selection(state: LiveState, wanted: string) {
  const pictured = !!state.spots?.size
  const items = rows(state).map(row => {
    const mark = marker.exec(row.text)?.[0] ?? (pictured ? uncertainMarker.exec(row.text)?.[0] : undefined)
    const text = mark ? row.text.slice(mark.length) : row.text
    return { ...row, text: text.replace(optionNumber, ''), marked: row.selected || !!mark,
      number: optionNumber.exec(text)?.[1], markLength: mark?.length ?? 0 }
  })
  const literal = fold(wanted)
  if (!literal) return
  const nextTo = (a: typeof items[number], b: typeof items[number]) => {
    if (!a.text || !b.text) return false
    if (a.y !== undefined && b.y !== undefined) {
      const height = Math.max(a.height ?? 14, b.height ?? 14)
      return Math.abs(a.y - b.y) <= height * 2.1 &&
        (a.left === undefined || b.left === undefined || Math.abs(a.left - b.left) <= height * (a.marked || b.marked ? 1.6 : 0.6))
    }
    return a.left === undefined || b.left === undefined || Math.abs(a.left + a.markLength - b.left - b.markLength) <= 1
  }
  const matching = items.flatMap((target, index) => {
    const text = fold(target.text)
    const exact = text === literal || target.number === literal
    if (!exact && (!text || negative.test(target.text) && !negative.test(wanted) ||
        !contained(text, literal, pictured))) return []
    let first = index, last = index
    while (first > 0 && nextTo(items[first - 1]!, items[first]!)) first--
    while (last + 1 < items.length && nextTo(items[last]!, items[last + 1]!)) last++
    const marked = items.slice(first, last + 1).flatMap((row, i) => row.marked ? [i + first] : [])
    if (marked.length !== 1 || first === last) return []
    const active = marked[0]!
    return [{ exact, target: target.text, active: items[active]!.text, delta: index - active,
      probe: active < last ? 1 : -1, pictured,
      prompt: items.slice(0, Math.min(index, active)).map(item => item.text).join('\n').slice(-400) }]
  })
  const exact = matching.filter(match => match.exact)
  if (exact.length === 1) return exact[0]
  if (matching.length !== 1) return
  return matching[0]
}

export interface KeyboardView {
  signal: AbortSignal
  read(): Promise<LiveState>
  key(keys: string, repeat?: number): Promise<unknown>
  authorize?(label: string, prompt: string): Promise<boolean | undefined>
}

export interface VerifiedChoice {
  label: string
  view: string[]
}

const secretPrompt = /\b(?:enter|type|provide|confirm|repeat) (?:your |the |a |new )?(?:password|passphrase|pin|verification code)\b|^\s*(?:password|passphrase|pin|verification code)(?: for [^:\n"]+)?\s*[:?]/i

export function privateKeyboardView(state: LiveState) {
  return hasPasswordField(state.tree) || rows(state).some(row => secretPrompt.test(row.text))
}

export function keyboardText(state: LiveState) {
  return rows(state).map(row => fold(row.text)).filter(Boolean)
}

export function hasKeyboardMenu(state: LiveState) {
  const seen = rows(state)
  if (seen.length > 1 && seen.filter(row => row.selected || marker.test(row.text)).length === 1) return true
  return !!state.spots?.size && seen.some(({ text }) => {
    const sign = uncertainMarker.exec(text)
    return !!sign && !!selection(state, text.slice(sign[0].length))
  })
}

async function observe(host: KeyboardView) {
  const state = await host.read()
  host.signal.throwIfAborted()
  if (privateKeyboardView(state)) throw Error('A private field is on screen.')
  return state
}

const settle = (host: KeyboardView) => sleep(80, undefined, { signal: host.signal })

/** Enter is dispatched once, with a freshly observed marker on the requested option. */
export async function chooseKeyboard(host: KeyboardView, wanted: string, previous?: VerifiedChoice): Promise<VerifiedChoice> {
  let state = await observe(host)
  if (previous) {
    const text = keyboardText(state)
    const sameView = previous.view.every((line, i) => line === text[i])
    const named = (' ' + fold(previous.label) + ' ').includes(' ' + fold(wanted) + ' ')
    if (sameView && named) return previous
  }
  let menu = selection(state, wanted)
  if (!menu) {
    await settle(host)
    state = await observe(host)
    menu = selection(state, wanted)
    if (!menu) throw Error('The window doesn’t show one matching choice with a selection marker.')
  }
  const label = menu.target
  const approvalView = keyboardText(state)
  let approved = false
  if (host.authorize) {
    const allowed = await host.authorize(label, menu.prompt)
    if (allowed === false) throw Error('The option was left unchanged.')
    if (allowed) {
      approved = true
      state = await observe(host)
      menu = selection(state, wanted)
    }
  }
  let moved = !menu?.pictured
  let probe = menu?.probe ?? 1
  for (let attempt = 0; menu && (menu.delta || !moved) && attempt < 3; attempt++) {
    if (menu.target !== label || Math.abs(menu.delta) > 16) break
    const distance = moved ? menu.delta : Math.sign(menu.delta) || probe
    await host.key(distance < 0 ? 'up' : 'down', Math.abs(distance))
    state = await observe(host)
    let next = selection(state, wanted)
    if (next?.delta !== menu.delta - distance) {
      await settle(host)
      state = await observe(host)
      next = selection(state, wanted)
    }
    if (!next || next.active === menu.active || next.delta !== menu.delta - distance) {
      // The first probe can reach the edge of a menu without moving.
      if (!attempt && !menu.delta && next?.active === menu.active && next.delta === 0) {
        probe = -probe
        continue
      }
      break
    }
    moved = true
    menu = next
  }
  if (!moved || !menu || menu.target !== label || menu.delta !== 0) throw Error('I couldn’t confirm that the marker was on ' + label + '.')
  const before = keyboardText(state)
  if (approved && (before.length !== approvalView.length || before.some((line, i) => line !== approvalView[i])))
    throw Error('The menu changed while waiting for approval.')
  await host.key('return')
  for (let attempt = 0; attempt < 2; attempt++) {
    const after = await observe(host)
    const text = keyboardText(after)
    const newLines = text.filter(line => !before.includes(line))
    // A terminal can leave the old menu in its scrollback. New output
    // after that whole menu also proves that the input reached the window.
    const appended = text.length > before.length && before.every((line, index) => line === text[index])
    if (newLines.length && (!selection(after, wanted) || appended)) return { label, view: text }
    if (!attempt) await settle(host)
  }
  throw Error('The screen still didn’t confirm the choice ' + label + '.')
}

export async function verifyKeyboardChange(host: KeyboardView, command: () => Promise<unknown>, text?: string, initial?: LiveState) {
  const state = initial ?? await observe(host)
  if (privateKeyboardView(state)) throw Error('A private field is on screen.')
  const contents = ({ text, selected }: Row) => JSON.stringify([text, selected])
  const before = rows(state).map(contents)
  const expected = text && fold(text)
  if (!before.length) throw Error('I couldn’t read the window before sending input.')
  await command()
  for (let attempt = 0; attempt < 2; attempt++) {
    const after = rows(await observe(host))
    if (after.some(row => !before.includes(contents(row)) &&
        (!expected || (' ' + fold(row.text) + ' ').includes(' ' + expected + ' ')))) return
    if (!attempt) await settle(host)
  }
  throw Error('The screen didn’t confirm the input.')
}
