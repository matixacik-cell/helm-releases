import { setTimeout as sleep } from 'node:timers/promises'
import type { ComputerAction } from '@shared/computer'
import { changed, LiveHalt, type ExpectedPrompt, type LiveState } from './session'
import { hasPasswordField } from './view'
import { spokenCount } from './window-authority'

export type NewChats = { kind: 'newChats'; app: string; prompts: string[] }

export function promptClient(app?: string) {
  return !!app && ['Claude', 'ChatGPT', 'Grok Bot', 'Gemini', 'Copilot'].includes(app)
}

export function parseChats(arg: string): NewChats | undefined {
  let data
  try { data = JSON.parse(arg) } catch { return }
  const { app, prompts } = data ?? {}
  if (!promptClient(app) || !Array.isArray(prompts) || prompts.length > 16 ||
      prompts.some(text => typeof text !== 'string' || /[\x00-\x1f]/.test(text) ||
        (prompts.length > 1 && !text.trim())) || new Set(prompts).size !== prompts.length) return
  return { kind: 'newChats', app, prompts }
}

/** A checked, empty composer, never an address bar, a search field or a draft. */
export function emptyComposer(state?: LiveState) {
  if (!state?.focused || !promptClient(state.app) || state.front !== state.app || state.closed || hasPasswordField(state.tree)) return
  const row = state.tree.split('\n').find(line => line.trimStart().startsWith(state.focused + ' textarea '))
  if (row && / focused$/.test(row) && !/ = (?!"" focused$)/.test(row)) return state.focused
}

type Host = {
  signal: AbortSignal
  read(): Promise<LiveState>
  act(action: ComputerAction, before: LiveState): Promise<string>
  submit(field: string, before: LiveState, prompt: ExpectedPrompt): Promise<void>
}

// Each request has its own blank composer and goes through the normal send
// checks. A failed or uncertain send must never cause a retry of the batch.
export async function newChats({ app, prompts }: NewChats, words: string | undefined, host: Host) {
  // A single chat is only ever opened or drafted. Delivery requires an
  // explicit count plus normal per-draft authorization by ComputerService.
  const multiple = prompts.length > 1
  if (!words || multiple && !spokenCount(words, prompts.length))
    throw new LiveHalt('I couldn’t verify the requested number of chats.')
  let sent = 0
  try {
    let current = await host.read()
    const pid = current.pid
    const check = (s: LiveState) => {
      if (!pid || s.pid !== pid || s.app !== app || s.front !== app || s.closed || hasPasswordField(s.tree) ||
          /^\s*e\d+ (?:dialog|sheet|popover)\b/im.test(s.tree)) throw new LiveHalt('The chat window changed.')
    }
    const waitFor = async (before: LiveState, ready: (state: LiveState) => boolean, why: string) => {
      const until = performance.now() + 1800
      do {
        const state = await host.read()
        check(state)
        if (!changed(before, state) && ready(state)) return state
        await sleep(75, undefined, { signal: host.signal })
      } while (performance.now() < until)
      throw new LiveHalt(why)
    }
    for (const text of prompts.length ? prompts : ['']) {
      check(current)
      const buttons = [...current.tree.matchAll(/^\s*(e\d+) (?:button|link) "(?:start (?:a )?)?new (?:chat|conversation|session|thread)"/gim)]
      if (buttons.length !== 1) throw new LiveHalt('I couldn’t identify the new chat button.')
      await host.act({ do: 'click', id: buttons[0]![1] }, current)
      const blank = await waitFor(current, state => !!emptyComposer(state) && state.tree !== current.tree,
        'I couldn’t verify a fresh message box.')
      if (!text) return 'Started a new chat in ' + app + '.'
      const field = blank.focused!
      await host.act({ do: 'type', id: field, text }, blank)
      if (!multiple) return 'Drafted a prompt in a new chat in ' + app + ' and left it unsent.'
      await host.submit(field, blank, { text, number: sent + 1, total: prompts.length })
      sent++
      current = await waitFor(blank, state => state.tree !== blank.tree &&
        !state.tree.includes(' = ' + JSON.stringify(text)), 'The app hasn’t cleared the last prompt.')
    }
    return 'Submitted ' + sent + ' separate prompts in ' + app + '.'
  } catch (error) {
    host.signal.throwIfAborted()
    if (!multiple) throw error
    throw new LiveHalt('I pressed Return for ' + sent + ' of ' + prompts.length + ' prompts. ' +
      (error instanceof LiveHalt ? error.message : 'I couldn’t continue.'))
  }
}
