// Carries out a many-window request: opens what is missing, lines it up, then
// gives each window its job. One failure never stops the others.
import { setTimeout as sleep } from 'node:timers/promises'
import type { ComputerAction } from '@shared/computer'
import { isFrame, type Frame } from '../shot-map'
import type { LiveState } from './session'
import type { RunInTerminal } from './terminal-run'
import { choiceMatchesWords, chooseKeyboard, hasKeyboardMenu, verifyKeyboardChange, type KeyboardView } from './keyboard-menu'
import { emptyTab } from './tabs'
import { places, suits, type BatchTool, type Job } from './window-batch'
import { commandKey, namesAllWindows, namesWindowSet, sharedCommand, verifyPosition, WindowPlanError, type PositionedWindow } from './window-authority'
import { displayOf, grid, place } from './window-layout'
import { manipulate, type WindowHost, type WindowInfo, type WindowRef } from './window-tools'

const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen']
const small = (n: number) => words[n]!.toLowerCase()
const list = (items: string[]) => items.length < 2 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items.at(-1)
const nth = (numbers: number[]) => 'the ' + list(numbers.map(n => places[n - 1] ?? String(n))) + (numbers.length > 1 ? ' ones' : ' one')

export interface BatchContext {
  host: WindowHost
  last: WindowRef[]
  signal: AbortSignal
  /** Was it started by this request? Then its first window is ours to use. */
  fresh(app: string): boolean
  open(app: string): Promise<unknown>
  act(app: string, action: ComputerAction): Promise<unknown>
  read(app: string): Promise<LiveState>
  runTerminal?: RunInTerminal
  voice?: { words: string; batch: VoiceBatch }
  progress(title: string): (ok: boolean, reason?: string) => void
}
export interface VoiceBatch {
  commands: Map<string, { key: string; outcome: 'filled' | 'declined' | 'unverified' }>
  choices?: Map<string, { requested: string; label?: string; committed?: boolean }>
  group?: { refs: WindowRef[]; apps: string[] }
}
/** `uneventful`: everything asked for is on the screen, so a call needs no words for it. */
export interface Outcome { app: string; result: string; say: string; uneventful?: boolean; failed?: boolean }

async function until<T>(signal: AbortSignal, ms: number, look: () => Promise<T | undefined>) {
  const end = Date.now() + ms
  for (;;) {
    const found = await look()
    signal.throwIfAborted()
    if (found !== undefined || Date.now() >= end) return found
    await sleep(60, undefined, { signal })
  }
}

// The step's own title repeats what the user asked for. Only the cause is news.
const reason = (error: unknown) => error instanceof Error ? error.message.replace(/^Step \d+ \([\s\S]*?\) failed: /, '') : 'Something went wrong.'
const title = (work: Job, app: string) => work.do === 'run' ? 'Run ' + work.value + ' in ' + app
  : work.do === 'visit' ? 'Open ' + work.value + ' in ' + app : work.do === 'folder' ? 'Show ' + work.value
  : work.do === 'choose' ? 'Choose ' + work.value + ' in ' + app : work.do === 'key' ? 'Press ' + work.value + ' in ' + app : 'Type in ' + app

// Raise the exact window and prove it is the one in front before any key.
async function front(ctx: BatchContext, ref: WindowRef) {
  let win = (await ctx.host.windows(ref.app, [{ op: 'raise', id: ref.id }])).find(w => w.id === ref.id)
  ctx.signal.throwIfAborted()
  if (!win) throw Error('That window is gone.')
  if (win.order !== 0 || win.minimized) win = await until(ctx.signal, 500, async () =>
    (await ctx.host.windows(ref.app)).find(w => w.id === ref.id && w.order === 0 && !w.minimized))
  if (!win) throw Error('I couldn’t bring that window to the front.')
  return win
}

function keyboard(ctx: BatchContext, ref: WindowRef): KeyboardView {
  const { app, id } = ref
  const focused = async () => {
    ctx.signal.throwIfAborted()
    const windows = await ctx.host.windows(app)
    if (!windows.some(win => win.id === id && win.order === 0 && !win.minimized)) throw Error('The keyboard moved to another window.')
  }
  return {
    signal: ctx.signal,
    read: async () => {
      const state = await ctx.read(app)
      await focused()
      if (state.front !== app) throw Error('The keyboard moved to another app.')
      return state
    },
    key: async (keys, repeat) => {
      await focused()
      return ctx.act(app, { do: 'key', keys, repeat })
    },
    ...(ctx.host.authorizeChoice && { authorize: (label, prompt) =>
      ctx.host.authorizeChoice!(app, label, prompt, ref.n) })
  }
}

export async function chooseWindow(ctx: BatchContext, ref: WindowRef, value: string) {
  if (ctx.voice && !choiceMatchesWords(value, ctx.voice.words))
    throw new WindowPlanError('The proposed option needs to match what the caller asked to choose.')
  const batch = ctx.voice?.batch
  const choices = batch && (batch.choices ??= new Map())
  const id = ref.app + '\0' + ref.id
  const previous = choices?.get(id)
  if (previous?.label && commandKey(previous.requested) === commandKey(value)) return previous.label
  if (previous?.committed) throw Error('A choice was already attempted in this window. Check its current text first.')
  const attempt: { requested: string; label?: string; committed?: boolean } = { requested: value }
  choices?.set(id, attempt)
  await front(ctx, ref)
  const view = keyboard(ctx, ref)
  const choice = await chooseKeyboard({
    ...view,
    key: (keys, repeat) => {
      if (keys === 'return') attempt.committed = true
      return view.key(keys, repeat)
    },
    ...(view.authorize && { authorize: async (target, prompt) => {
      const allowed = await view.authorize!(target, prompt)
      if (allowed === false) attempt.committed = true
      if (allowed) await front(ctx, ref)
      return allowed
    } })
  }, value, ref.choice)
  ref.choice = choice
  attempt.label = choice.label
  return choice.label
}

async function fill(ctx: BatchContext, ref: WindowRef, work: Job, check?: () => Promise<void>, terminal = false) {
  const { app } = ref
  if (work.refused) throw Error(work.refused)
  if (work.do === 'run') {
    const send = async (text: string) => {
      await front(ctx, ref)
      await check?.()
      return ctx.act(app, { do: 'type', text: text + '\n' })
    }
    if (ctx.runTerminal) await ctx.runTerminal(ref, work.value, send)
    else {
      if (work.value.includes('\n')) throw Error('Run multi-line terminal commands through a Live call.')
      await send(work.value)
    }
    ref.has = (ref.has ? ref.has + '; ' + work.value : work.value).slice(-160)
    return
  }
  if (work.do === 'choose') {
    const label = await chooseWindow(ctx, ref, work.value)
    if (ref.has?.split('; ').at(-1) !== label) ref.has = (ref.has ? ref.has + '; ' + label : label).slice(-160)
    return
  }
  const before = await front(ctx, ref)
  if (work.do === 'key') {
    const view = keyboard(ctx, ref)
    await verifyKeyboardChange(view, () => view.key(work.value))
    return
  }
  if (work.do === 'text') {
    const send = () => ctx.act(app, { do: 'type', text: work.value })
    if (terminal) {
      const view = keyboard(ctx, ref)
      const state = await view.read()
      if (hasKeyboardMenu(state)) throw Error('A keyboard menu is open. Say which option to choose.')
      await verifyKeyboardChange(view, send, work.value, state)
    } else await send()
  }
  else if (work.do === 'visit') {
    await ctx.act(app, { do: 'key', keys: 'cmd+l' })
    await ctx.act(app, { do: 'type', text: work.value })
    await ctx.act(app, { do: 'key', keys: 'return' })
  } else {
    await ctx.act(app, { do: 'key', keys: 'cmd+shift+g' })
    // The sheet slides in. Text sent earlier would select files instead.
    await sleep(160, undefined, { signal: ctx.signal })
    await ctx.act(app, { do: 'type', text: work.value })
    await ctx.act(app, { do: 'key', keys: 'return' })
    const name = work.value.replace(/\/+$/, '').split('/').at(-1)!.toLowerCase()
    const there = await until(ctx.signal, 1200, async () => {
      const win = (await ctx.host.windows(app)).find(w => w.id === ref.id)
      return win && (win.title.toLowerCase() === name || /^[~/]?$/.test(name) && win.title !== before.title) || undefined
    })
    if (!there) {
      await ctx.act(app, { do: 'key', keys: 'escape' })
      throw Error('I couldn’t find the folder ' + work.value + '.')
    }
  }
  ref.has = work.value.slice(0, 160)
}

async function approved(ctx: BatchContext, work: Job, ref: WindowRef, refs: WindowRef[], number: number) {
  if (!work.confirm) return {}
  const voice = ctx.voice
  const command = work.value
  const pinned = refs.map((w, i) => ({ app: w.app, id: w.id, number: w.n ?? i + 1 }))
  const target = pinned.find(w => w.app === ref.app && w.id === ref.id && w.number === number)
  if (!target) throw new WindowPlanError('The intended terminal window is unavailable.')
  const snapshot = async (aboutToType = false) => {
    const listed = new Map(await Promise.all([...new Set(pinned.map(w => w.app))].map(async app =>
      [app, await ctx.host.windows(app)] as const)))
    ctx.signal.throwIfAborted()
    return pinned.flatMap((w): PositionedWindow[] => {
      const actual = listed.get(w.app)?.find(win => win.id === w.id && !win.minimized &&
        (!aboutToType || w !== target || win.order === 0))
      return actual ? [{ number: w.number, frame: actual.frame }] : []
    })
  }
  const before = await snapshot()
  if (!before.some(w => w.number === number)) throw new WindowPlanError('The intended terminal window is unavailable.')
  const position = voice && verifyPosition(command, voice.words, before, number)
  const label = position ? 'the ' + position + ' window' : nth([number]).replace(/ one$/, ' window')
  const ok = await ctx.host.confirm('run ' + command + ' in ' + label, command)
  ctx.signal.throwIfAborted()
  return ok ? { check: async () => {
    if (ref.app !== target.app || ref.id !== target.id || work.value !== command)
      throw new WindowPlanError('The command or window changed after approval.')
    const after = await snapshot(true)
    if (!after.some(w => w.number === number)) throw new WindowPlanError('The approved terminal window is unavailable.')
    if (voice) verifyPosition(command, voice.words, after, number)
  } } : undefined
}

async function fillOnce(ctx: BatchContext, ref: WindowRef, work: Job, refs: WindowRef[], number: number, terminal?: boolean) {
  const voice = work.do === 'run' ? ctx.voice : undefined
  const key = commandKey(work.value)
  const window = ref.app + '\0' + ref.id
  const sent = voice?.batch.commands
  const previous = sent?.get(window)
  if (previous) {
    if (previous.key === key && previous.outcome !== 'unverified') return previous.outcome
    throw new WindowPlanError('This window already received its shell job in this request.')
  }
  if (sent && [...sent.values()].some(entry => entry.key === key) && !sharedCommand(voice!.words))
    throw new WindowPlanError('That shell command already went to its window in this request.')
  const approval = await approved(ctx, work, ref, refs, number)
  // An answer to an approval applies once, including a refusal. A revised
  // model plan cannot try a different shell command in the same slot.
  sent?.set(window, { key, outcome: approval ? 'unverified' : 'declined' })
  if (!approval) return 'declined'
  const end = ctx.progress(title(work, ref.app))
  try { await fill(ctx, ref, work, approval.check, terminal) } catch (error) { end(false, reason(error)); throw error }
  sent?.set(window, { key, outcome: 'filled' })
  end(true)
  return 'filled'
}

function noun(slots: Slot[]) {
  const s = slots.length === 1 ? '' : 's'
  if (slots.every(slot => slot.shell)) return 'terminal' + s
  if (new Set(slots.map(slot => slot.app)).size > 1) return 'window' + s
  return slots[0]!.app.replace(/^(?:Google|Microsoft) /, '') + ' window' + s
}

interface Slot { app: string; job?: Job; shell?: boolean; number: number; ref?: WindowRef; info?: WindowInfo; state: 'missing' | 'up' | 'filled' | 'failed' | 'declined'; why?: string }

export async function setUp(tool: Extract<BatchTool, { kind: 'windows' }>, ctx: BatchContext): Promise<Outcome> {
  const { host, signal, last } = ctx
  const voice = ctx.voice
  const shells = tool.windows.some(w => w.shell || w.job?.do === 'run')
  if (voice && shells) {
    const jobs = tool.windows.flatMap(w => w.job?.do === 'run' ? [commandKey(w.job.value)] : [])
    if (new Set(jobs).size !== jobs.length && !sharedCommand(voice.words))
      throw new WindowPlanError('A shell command was repeated in several windows. Assign each window just its own job.')
    const total = tool.windows.length
    const expected = grid([0, 0, 1600, 1000], total, [], tool.layout === 'columns' ? total : tool.layout === 'rows' ? 1 : undefined)
      .map((frame, i) => ({ number: i + 1, frame }))
    tool.windows.forEach(({ job }, i) => {
      if (job?.confirm) verifyPosition(job.value, voice.words, expected, i + 1)
    })
  }
  if (voice?.batch.group) {
    const { refs, apps } = voice.batch.group
    if (apps.length !== tool.windows.length || apps.some((app, i) => app !== tool.windows[i]?.app))
      throw new WindowPlanError('The windows are already assigned for this request. Use those same window numbers.')
    for (const ref of refs) {
      const job = tool.windows[ref.n! - 1]?.job
      if (job) await fillOnce(ctx, ref, job, refs, ref.n!, tool.windows[ref.n! - 1]?.shell)
    }
    return { app: refs.at(-1)!.app, say: 'The existing windows are up.', result: 'Batch finished in the existing numbered windows.', uneventful: true }
  }
  const [screens, { running }] = await Promise.all([host.screens(), host.apps()])
  signal.throwIfAborted()
  if (!screens.length || screens.some(s => !isFrame(s))) throw Error('I couldn’t read the usable displays.')
  if (tool.display && !screens[tool.display - 1]) throw Error('That display is unavailable.')
  const slots: Slot[] = tool.windows.map((w, i) => ({ ...w, number: i + 1, state: 'missing' }))
  const known = new Map<string, Set<string>>()
  const spare = new Map<string, WindowInfo>()
  const trouble = new Map<string, number>()
  const errors = new Map<string, string>()

  async function prepare(app: string) {
    if (known.has(app)) return
    known.set(app, new Set())
    const cold = !running.includes(app)
    if (cold) await ctx.open(app)
    let current = await host.windows(app)
    if (cold || ctx.fresh(app)) {
      // A new app shows its first window a moment after it starts.
      current = await until(signal, 2500, async () => {
        const now = await host.windows(app)
        return now.some(w => !w.minimized) ? now : undefined
      }) ?? []
      const first = current.find(w => !w.minimized)
      if (first) spare.set(app, first)
    }
    for (const w of current) known.get(app)!.add(w.id)
  }

  // A window that came with the launch may hold restored work. Only an
  // empty one can take an address or text.
  async function reuse(slot: Slot) {
    const first = spare.get(slot.app)
    if (!first) return
    spare.delete(slot.app)
    if (slot.job?.do === 'visit' || slot.job?.do === 'text') {
      const state = await ctx.read(slot.app)
      const blank = slot.job.do === 'visit' ? emptyTab(state) : /^\s*e\d+ textarea\b(?:(?! = ).)*(?: = "")?(?: focused)?$/m.test(state.tree)
      if (!blank) return
    }
    return first
  }

  for (const slot of slots) {
    const { app } = slot
    try {
      if ((trouble.get(app) ?? 0) > 1) throw Error(errors.get(app))
      await prepare(app)
      let win = await reuse(slot)
      if (!win) {
        const ids = known.get(app)!
        const added = (await host.windows(app, [{ op: 'new' }])).filter(w => !ids.has(w.id)).sort((a, b) => a.order - b.order)
        win = added[0]
        for (const w of added) ids.add(w.id)
      }
      if (!win) throw Error('I couldn’t confirm a new window in ' + app + '.')
      slot.info = win
      slot.ref = { app, id: win.id, n: slot.number }
      slot.state = 'up'
      trouble.delete(app)
    } catch (error) {
      signal.throwIfAborted()
      trouble.set(app, (trouble.get(app) ?? 0) + 1)
      errors.set(app, slot.why = reason(error))
    }
  }
  // A slow app can show a window after its confirmation ran out.
  for (const app of new Set(slots.filter(s => !s.ref && known.has(s.app)).map(s => s.app))) {
    const late = (await host.windows(app).catch(() => [])).filter(w => !w.minimized && !known.get(app)!.has(w.id))
    signal.throwIfAborted()
    for (const slot of slots.filter(s => !s.ref && s.app === app)) {
      const win = late.shift()
      if (!win) break
      Object.assign(slot, { info: win, ref: { app, id: win.id, n: slot.number }, state: 'up', why: undefined })
    }
  }
  const up = slots.filter(s => s.ref && s.info)
  if (!up.length) throw Error(slots.find(s => s.why)?.why ?? 'I couldn’t open those windows.')
  last.splice(0, last.length, ...up.map(s => s.ref!))
  const refs = last.slice()
  if (voice && shells) voice.batch.group = { refs, apps: slots.map(s => s.app) }

  let untidy = ''
  try {
    const screen = screens[tool.display ? tool.display - 1 : displayOf(up[0]!.info!.frame, screens)]!
    const readPlaced = async (frames?: Frame[]) => {
      const placed = new Map<string, Frame>()
      for (const app of new Set(up.map(s => s.app))) {
        const after = await host.windows(app, frames && up.flatMap((s, i) => s.app === app ? [{ op: 'set' as const, id: s.ref!.id, frame: frames[i]! }] : []))
        signal.throwIfAborted()
        for (const w of after) placed.set(app + w.id, w.frame)
      }
      return up.map(s => {
        const frame = placed.get(s.app + s.ref!.id)
        if (!frame) throw Error('A window closed while I was placing it.')
        return frame
      })
    }
    const frames = slots.length === 1 && !tool.display ? [up[0]!.info!.frame] : await place(screen, up.map(s => s.info!.frame),
      minimum => grid(screen, up.length, minimum, tool.layout === 'columns' ? up.length : tool.layout === 'rows' ? 1 : undefined),
      readPlaced, () => readPlaced())
    up.forEach((s, i) => { s.ref!.frame = frames[i] })
  } catch (error) {
    signal.throwIfAborted()
    untidy = reason(error)
  }

  // Everything harmless starts first. A question never holds it up.
  const work = up.filter((s): s is Slot & { job: Job; ref: WindowRef } => !!s.job)
  for (const slot of [...work.filter(s => !s.job.confirm), ...work.filter(s => s.job.confirm)]) {
    try {
      slot.state = await fillOnce(ctx, slot.ref, slot.job, refs, slot.number, slot.shell)
    } catch (error) {
      if (error instanceof WindowPlanError) throw error
      signal.throwIfAborted()
      slot.state = 'failed'
      slot.why = reason(error)
    }
  }

  const filled = up.filter(s => s.state === 'filled' && s.job?.do === 'run').length
  const missing = slots.filter(s => s.state === 'missing').map(s => s.number)
  const declined = slots.filter(s => s.state === 'declined').map(s => s.number)
  const say = [
    words[up.length] + ' ' + noun(up) + ' up' +
      (filled ? filled === up.length ? ', ' + (filled > 2 ? 'all ' : filled > 1 ? 'both ' : '') + 'running' : ', ' + small(filled) + ' running' : '') + '.',
    missing.length && 'I couldn’t open ' + nth(missing) + '.',
    ...slots.filter(s => s.state === 'failed').map(s => 'In ' + nth([s.number]) + ', ' + s.why),
    declined.length && 'I left ' + nth(declined) + ' empty.',
    untidy && 'They aren’t lined up: ' + untidy
  ].filter(Boolean).join(' ')
  return { app: up.at(-1)!.app, say, uneventful: !untidy && slots.every(s => s.state === 'up' || s.state === 'filled'), result: 'Batch finished. ' + slots.map(s => s.number + ' ' + s.app + ': ' +
    (s.state === 'missing' ? 'not opened' : s.state === 'filled' ? 'done ' + s.job!.value : s.state === 'up' ? 'open, empty' : s.state)).join('; ') }
}

export async function adjust(tool: Extract<BatchTool, { kind: 'nth' }>, ctx: BatchContext): Promise<Outcome> {
  const { host, signal } = ctx
  const last = ctx.voice?.batch.group?.refs ?? ctx.last
  if (tool.all && ctx.voice && !namesAllWindows(ctx.voice.words))
    throw new WindowPlanError('Which window numbers did the caller name? Use every window only when they asked for the whole set.')
  const keyboardJob = tool.job?.do === 'choose' || tool.job?.do === 'key'
  const all = tool.all || keyboardJob && ctx.voice && namesAllWindows(ctx.voice.words)
  const numbers = all ? last.map((w, index) => w.n ?? index + 1) : tool.numbers
  if (!numbers.length) throw Error('I don’t have a numbered window set to use.')
  const refs = numbers.map(n => {
    const ref = last.find((w, i) => (w.n ?? i + 1) === n)
    if (!ref) throw Error('I don’t have a ' + (places[n - 1] ?? n + 'th') + ' window to use.')
    return ref
  })
  const which = all ? 'all ' + refs.length + ' windows' : nth(numbers)
  const app = refs.at(-1)!.app
  const priorChoices = tool.job?.do === 'choose' ? refs.map(ref => ref.choice) : undefined
  const done = (say: string, uneventful = true) => ({ app, say, uneventful, result: 'Done: ' + say })
  if (tool.job) {
    const work = tool.job
    if (work.do === 'run' && ctx.voice && !ctx.voice.batch.group && namesWindowSet.test(ctx.voice.words) && !namesAllWindows(ctx.voice.words))
      throw new WindowPlanError('This request names a new set of terminals. Set those up before giving a numbered window a shell job.')
    const odd = refs.findIndex(ref => !suits(work, ref.app, tool.terminals))
    if (odd >= 0) throw Error('I can’t do that in ' + nth([numbers[odd]!]) + '. It’s a ' + refs[odd]!.app + ' window.')
    const failures = new Map<string, number[]>()
    for (const [i, ref] of refs.entries()) {
      try {
        if (await fillOnce(ctx, ref, work, last, numbers[i]!, tool.terminals?.includes(ref.app)) === 'declined')
          return done('I left ' + nth([numbers[i]!]) + ' alone.', false)
      } catch (error) {
        signal.throwIfAborted()
        if (!keyboardJob || error instanceof WindowPlanError) throw error
        const why = reason(error)
        const missed = failures.get(why) ?? []
        missed.push(numbers[i]!)
        failures.set(why, missed)
      }
    }
    if (failures.size) {
      const say = [...failures].map(([why, missed]) => 'Window' + (missed.length === 1 ? ' ' : 's ') + list(missed.map(String)) + '. ' + why).join(' ')
      return { app, say, result: say, failed: true }
    }
    if (priorChoices) return done(refs.every((ref, i) => ref.choice === priorChoices[i])
      ? 'That choice is already confirmed in ' + which + '.' : 'Selected the matching option in ' + which + '.', false)
    if (work.do === 'key') return done('Confirmed the key changed ' + which + '.', false)
    return done(work.do === 'run' ? 'Running in ' + which + '.' : work.do === 'text' ? 'Typed in ' + which + '.' : 'It’s open in ' + which + '.')
  }
  const op = tool.op
  if (ctx.voice?.batch.group && op !== 'raise')
    throw new WindowPlanError('The windows are already placed for this request. Keep their existing positions.')
  if (op === 'close') {
    for (const [i, ref] of refs.entries()) {
      if ((await host.apps()).front !== ref.app) await ctx.act(ref.app, { do: 'focus_app', app: ref.app })
      await front(ctx, ref)
      await ctx.act(ref.app, { do: 'click', id: await host.closeButton(ref.app, ref.id) })
      const gone = await until(signal, 900, async () => (await host.windows(ref.app)).every(w => w.id !== ref.id) || undefined)
      if (!gone) throw Error(ref.app + ' is asking before it closes ' + nth([numbers[i]!]) + '.')
      // Everyone else keeps their number. The user can still see the gap.
      last.forEach((w, at) => { w.n ??= at + 1 })
      last.splice(last.indexOf(ref), 1)
    }
    return done('Closed ' + which + '.')
  }
  if (op === 'swap') {
    const current = new Map<string, WindowInfo[]>()
    for (const name of new Set(refs.map(r => r.app))) current.set(name, await host.windows(name))
    const frames = refs.map(r => current.get(r.app)!.find(w => w.id === r.id)?.frame)
    if (!frames[0] || !frames[1]) throw Error('One of those windows is gone.')
    const wanted = [frames[1], frames[0]]
    for (const name of current.keys()) {
      const after = await host.windows(name, refs.flatMap((r, i) => r.app === name ? [{ op: 'set' as const, id: r.id, frame: wanted[i]! }] : []))
      for (const [i, r] of refs.entries()) {
        const frame = r.app === name && after.find(w => w.id === r.id)?.frame
        if (frame && Math.abs(frame[0] - wanted[i]![0]) + Math.abs(frame[1] - wanted[i]![1]) > 4) throw Error('The app refused the window position.')
      }
    }
    // Numbers follow the places on screen, as the user counts them.
    last.forEach((w, at) => { w.n ??= at + 1 })
    const [a, b] = refs as [WindowRef, WindowRef]
    ;[a.n, b.n, a.frame, b.frame] = [b.n, a.n, wanted[0], wanted[1]]
    last.sort((x, y) => x.n! - y.n!)
    return done('Swapped ' + which + '.')
  }
  if (op === 'raise' || op === 'minimize' || op === 'fullscreen') {
    for (const ref of refs) {
      const win = (await host.windows(ref.app, [{ op, id: ref.id }])).find(w => w.id === ref.id)
      if (!win || (op === 'raise' ? win.order !== 0 : op === 'minimize' ? !win.minimized : !win.fullscreen))
        throw Error('I couldn’t verify the change to ' + which + '.')
    }
    return done(op === 'raise' ? which[0]!.toUpperCase() + which.slice(1) + (refs.length > 1 ? ' are' : ' is') + ' in front.'
      : op === 'minimize' ? 'Minimized ' + which + '.' : 'Full screen for ' + which + '.')
  }
  const group = refs.map(r => ({ ...r }))
  await manipulate({ kind: 'arrange', layout: op, targets: ['these'], count: group.length }, host, group, ctx.open, true)
  for (const ref of refs) ref.frame = group.find(g => g.app === ref.app && g.id === ref.id)?.frame ?? ref.frame
  await front(ctx, refs[0]!)
  return done(op === 'bigger' || op === 'smaller' ? 'Made ' + which + ' ' + op + '.' : 'Moved ' + which + '.')
}
